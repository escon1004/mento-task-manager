import { buildActions, buildTaskCards } from './cards.js';
import { log } from './log.js';
import { McpSession } from './mcp.js';
import type { AgentAction, AgentRequest, DoneBody, Emitter, ToolRecord } from './types.js';

export const MOCK_MODEL = 'mento-mock';

type Intent = 'notify' | 'reschedule' | 'delayed' | 'workload' | 'member' | 'overview' | 'search' | 'help';

function intentOf(text: string, hasName: boolean): Intent | null {
  if (/알림|재촉|독촉|리마인드/.test(text)) return 'notify';
  if (/조정|미뤄|미루|연기|일정.*(바꿔|다시|옮겨)|리스케/.test(text)) return 'reschedule';
  if (/지연|늦/.test(text)) return 'delayed';
  if (/업무량|바빠|바쁜|과부하|워크로드|일이 많/.test(text)) return 'workload';
  if (/찾아|검색|어디서|얘기|논의/.test(text)) return 'search';
  if (hasName) return 'member';
  if (/현황|상황|진행|어때|요약|브리핑/.test(text)) return 'overview';
  return null;
}

const line = (t: any) => `- ${t.title} ${t.badge ?? ''} · ${t.assignee?.name ?? '담당자 없음'} (진행률 ${t.progress}%)`.replace('  ', ' ');
const more = (total: number, shown: number) => (total > shown ? `\n외 ${total - shown}건` : '');
const errText = (r: ToolRecord) => String(r.data?.error?.message ?? r.data?.error ?? '').replace(/^\[\w+\]\s*/, '');

async function streamText(emit: Emitter, text: string) {
  for (let i = 0; i < text.length; i += 12) {
    emit.delta(text.slice(i, i + 12));
    await new Promise((r) => setTimeout(r, 8));
  }
}

/**
 * AGENT_MODE=mock: no LLM. Match the question to a scenario, call the real MCP tools
 * (so Agent → MCP → backend and permission checks are real), answer from a template.
 */
export async function runMock(req: AgentRequest, token: string, emit: Emitter): Promise<DoneBody> {
  const mcp = new McpSession({ token, projectId: req.projectId, requestId: req.requestId! });
  const results: ToolRecord[] = [];
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    emit.tool(name, 'running');
    const r = await mcp.call(name, args);
    emit.tool(name, r.isError ? 'error' : 'done');
    results.push({ name, args, isError: r.isError, data: r.isError ? { error: r.data?.error ?? { message: r.text } } : r.data });
    return results.at(-1)!;
  };

  try {
    const ctx = await call('get_context');
    if (ctx.isError) {
      const text = `요청을 처리할 수 없어요: ${errText(ctx)}`;
      await streamText(emit, text);
      return done(text, results, [], req);
    }
    const permissions: string[] = ctx.data.permissions ?? [];
    const membersRes = await mcp.call('list_members', { limit: 100 });
    const members: any[] = membersRes.isError ? [] : membersRes.data.items.filter((m: any) => m.name);
    const findName = (s: string) => members.find((m) => s.includes(m.name))?.name ?? null;

    const text = req.content;
    let name = findName(text);
    let intent = intentOf(text, !!name);
    // Light follow-up support ("그중 박민수 거만"): reuse the previous question's intent.
    if ((!intent || intent === 'member') && /그중|그거|거만|것만|만\s*$/.test(text)) {
      const prev = [...req.history].reverse().find((h) => h.role === 'user');
      const prevIntent = prev ? intentOf(prev.content, !!findName(prev.content)) : null;
      if (prevIntent && prevIntent !== 'member') intent = prevIntent;
    }
    intent ??= 'help';

    let answer = '';
    switch (intent) {
      case 'overview': {
        const r = await call('get_project_overview');
        if (r.isError) { answer = `프로젝트 현황을 볼 수 없어요: ${errText(r)}`; break; }
        const o = r.data;
        const parts = [
          `${o.project.name} 진행률은 ${o.progress}%예요. 전체 ${o.counts.total}건 중 완료 ${o.counts.done} · 진행중 ${o.counts.progress} · 검토 ${o.counts.review} · 할 일 ${o.counts.todo}건이에요.`,
        ];
        if (o.delayedCount) parts.push(`\n지연 ${o.delayedCount}건\n${o.delayedTasks.slice(0, 3).map(line).join('\n')}${more(o.delayedCount, Math.min(3, o.delayedTasks.length))}`);
        else parts.push('\n지연된 Task는 없어요.');
        if (o.dueSoonCount) parts.push(`\n3일 안에 마감 ${o.dueSoonCount}건: ${o.dueSoonTasks.slice(0, 3).map((t: any) => `${t.title}(${t.badge})`).join(', ')}`);
        if (o.overloadedMembers.length) parts.push(`\n과부하: ${o.overloadedMembers.map((m: any) => `${m.name}(진행 중 ${m.activeTaskCount}건)`).join(', ')}`);
        if (o.onVacation.length) parts.push(`휴가: ${o.onVacation.map((m: any) => `${m.name}(~${m.vacationUntil})`).join(', ')}`);
        const next = o.milestones.find((m: any) => m.daysLeft >= 0);
        if (next) parts.push(`다음 마일스톤: ${next.name} ${next.date} (D-${next.daysLeft})`);
        answer = parts.join('\n');
        break;
      }
      case 'delayed': {
        const r = await call('search_tasks', { delayed: true, ...(name ? { assignee: name } : {}) });
        if (r.isError) { answer = `지연된 Task를 조회할 수 없어요: ${errText(r)}`; break; }
        const d = r.data;
        const who = name ? `${name} 님의 ` : '';
        answer = d.total
          ? `${who}지연된 Task가 ${d.total}건 있어요.\n${d.items.slice(0, 5).map(line).join('\n')}${more(d.total, Math.min(5, d.items.length))}`
          : `${who}지연된 Task는 없어요.`;
        break;
      }
      case 'workload': {
        const r = await call('list_members');
        if (r.isError) { answer = `팀원 업무량을 볼 수 없어요: ${errText(r)}`; break; }
        const list = (r.data.items as any[]).filter((m) => m.name && m.role !== 'viewer').sort((a, b) => b.activeTaskCount - a.activeTaskCount);
        const over = list.filter((m) => m.isOverloaded);
        answer = [
          over.length ? `과부하인 팀원이 ${over.length}명 있어요.` : '과부하인 팀원은 없어요.',
          ...list.map((m) => `- ${m.name} ${m.job ?? ''}: 진행 중 ${m.activeTaskCount}건${m.isOverloaded ? ' (과부하)' : ''}${m.delayedCount ? `, 지연 ${m.delayedCount}건` : ''}${m.status === 'vacation' ? `, 휴가 ~${m.vacationUntil}` : ''}`),
        ].join('\n');
        break;
      }
      case 'member': {
        const r = await call('get_member_status', { userId: name });
        if (r.isError) { answer = `${name} 님 일정을 볼 수 없어요: ${errText(r)}`; break; }
        const s = r.data;
        answer = [
          `${s.member.name} 님(${s.member.job}) ${s.range.from} ~ ${s.range.to}: 담당 ${s.tasks.length}건, 진행 중 ${s.member.activeTaskCount}건${s.member.isOverloaded ? ' (과부하)' : ''}.`,
          s.delayedTasks.length ? `지연 ${s.delayedTasks.length}건:\n${s.delayedTasks.map(line).join('\n')}` : '지연된 Task는 없어요.',
          s.vacation ? `휴가: ${s.vacation.from ?? ''} ~ ${s.vacation.until}` : '',
          `요일별: ${s.days.map((d: any) => `${d.label} ${d.vacation ? '휴가' : d.taskCount ?? '-'}`).join(' · ')}`,
        ].filter(Boolean).join('\n');
        break;
      }
      case 'reschedule': {
        const args = name ? { assignee: name } : await (async () => {
          const top = await call('search_tasks', { delayed: true, sort: 'delay', limit: 1 });
          return top.isError || !top.data.items.length ? null : { taskId: top.data.items[0].id };
        })();
        if (!args) { answer = '조정할 지연 Task가 없어요. 어떤 Task를 언제로 옮길지 알려 주세요.'; break; }
        const r = await call('propose_reschedule', args);
        if (r.isError) { answer = `일정 조정안을 만들 수 없어요: ${errText(r)}`; break; }
        const p = r.data;
        const fmt = (c: any) => `- ${c.taskTitle} ${({ startDate: '시작일', endDate: '종료일', expectedEndDate: '예상 종료일' } as any)[c.field] ?? c.field} ${c.from ?? '없음'} → ${c.to ?? '없음'}`;
        answer = [
          `${p.task.title}(${p.task.badge ?? ''} · ${p.task.assignee?.name}) 일정 조정안을 만들었어요.`,
          ...p.changes.map(fmt),
          ...(p.warnings.length ? ['', ...p.warnings.map((w: string) => `⚠ ${w}`)] : []),
          '',
          '확인 카드에서 적용을 누르면 반영돼요.',
        ].join('\n');
        break;
      }
      case 'search': {
        const q = text.replace(/["'“”‘’?？.!]/g, ' ').split(/\s+/)
          .filter((w) => w && !/^(찾아줘|찾아|검색|검색해줘|어디서|했지|했었지|얘기|이야기|관련|논의|알려줘|줘|좀|있어|나온|거|건)$/.test(w))
          .map((w) => w.replace(/(얘기|이야기|관련|논의|에서|으로|에|를|을|은|는|이|가)$/, ''))
          .filter((w) => w.length >= 2).join(' ');
        const r = await call('search', { query: q || text });
        if (r.isError) { answer = `검색할 수 없어요: ${errText(r)}`; break; }
        const d = r.data;
        answer = d.items.length
          ? [`'${d.query}' 검색 결과 ${d.items.length}건이에요.`, ...d.items.slice(0, 5).map((x: any) => `- ${x.task.title}: ${x.matches.map((m: any) => `[${({ title: '제목', description: '설명', checklist: '체크리스트', comment: '댓글' } as any)[m.field] ?? m.field}] ${m.snippet}`).slice(0, 2).join(' / ')}`)].join('\n')
          : `'${d.query}'로 찾은 결과가 없어요.`;
        if (d.mode === 'keyword') answer += '\n키워드 검색 결과입니다.';
        break;
      }
      case 'notify': {
        // Targets: the task cards of the previous answer ("그거"), else the delayed tasks.
        const prevCards = [...req.history].reverse().find((h) => h.role === 'agent' && h.tasks?.length)?.tasks ?? [];
        const r = await call('search_tasks', { delayed: true, ...(name ? { assignee: name } : {}) });
        if (r.isError) { answer = `알림 대상을 찾을 수 없어요: ${errText(r)}`; break; }
        const delayedItems = r.data.items as any[];
        const ids = new Set(prevCards.map((t) => t.taskId));
        const targets = ids.size ? delayedItems.filter((t) => ids.has(t.id)) : delayedItems;
        if (!targets.length) { answer = '알림을 보낼 지연 Task가 없어요.'; break; }
        if (!permissions.includes('task.editAll')) { answer = '담당자에게 알림을 보낼 권한이 없어요. 모든 Task 수정 권한이 있는 매니저 이상만 보낼 수 있어요.'; break; }
        answer = [`아래 ${targets.length}건의 담당자에게 알림을 보낼까요? 버튼을 누르면 보내요.`, ...targets.map(line)].join('\n');
        await streamText(emit, answer);
        return done(answer, results, permissions, req, [{ id: `act_${Date.now().toString(36)}`, type: 'notify_assignees', label: '담당자에게 알림', params: { taskIds: targets.map((t) => t.id) } }]);
      }
      default:
        answer = '지금은 오프라인(mock) 모드라 정해진 질문에 답할 수 있어요. 예: "현재 프로젝트 현황 알려줘", "지연된 task 알려줘", "그거 담당자한테 알림 보내줘", "누가 제일 바빠?", "박민수 일정 조정해줘", "이지은 이번 주 뭐 해?", "결제 오류 얘기 어디서 했지?"';
    }
    await streamText(emit, answer);
    return done(answer, results, permissions, req);
  } finally {
    await mcp.close();
  }
}

function done(answer: string, results: ToolRecord[], permissions: string[], req: AgentRequest, actions?: AgentAction[]): DoneBody {
  const body: DoneBody = {
    message: { content: answer, tasks: buildTaskCards(results, answer), actions: actions ?? buildActions(results, permissions), model: MOCK_MODEL },
    memoryCandidates: [],
    usedMemoryIds: [],
    usage: { inputTokens: 0, outputTokens: 0 },
  };
  if (req.needsSummary) {
    // Mock: a plain join of the last three turns instead of a model summary.
    const turns = [...req.history, { role: 'user', content: req.content }, { role: 'agent', content: answer }].slice(-6);
    body.newSummary = turns.map((h) => `${h.role === 'user' ? '사용자' : 'Agent'}: ${h.content.split('\n')[0].slice(0, 80)}`).join('\n');
  }
  log(req.requestId!, `mock done tools=${results.length}`);
  return body;
}
