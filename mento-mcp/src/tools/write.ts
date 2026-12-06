import { z } from 'zod';
import { config } from '../config.js';
import { addDays, diffDays, today } from '../dates.js';
import { createProposal, getProposal, publicView, type BackendOp, type Change, type Proposal } from '../proposals.js';
import { Ctx, LABEL_KO, STATUS_KO, ToolError, taskOut } from './common.js';
import type { ToolDef } from './types.js';

const PERM_KO: Record<string, string> = {
  'project.gantt': '간트 일정 수정', 'task.create': 'Task 생성', 'task.editOwn': '담당 Task 수정·상태 변경',
  'task.editAll': '모든 Task 수정', 'task.checklist': '체크리스트 편집', 'member.invite': '멤버 초대',
};

/** Check the caller's permission before building a proposal, so viewers never get one. */
export async function requirePerm(c: Ctx, projectId: string, perm: string) {
  const p = await c.permissions(projectId);
  if (!p.permissions.includes(perm))
    throw new ToolError('PERMISSION_DENIED', `이 작업을 할 권한이 없어요. 현재 역할(${p.role})에는 '${PERM_KO[perm] ?? perm}' 권한이 없어서 변경 제안을 만들 수 없어요`, 403);
  return p;
}

export const isOwn = (t: any, userId: string) => t.assigneeId === userId || (t.participantIds ?? []).includes(userId);
export const JOB_LABEL: Record<string, string> = { 백엔드: 'back', 프론트엔드: 'front', 디자인: 'design', QA: 'qa', PM: 'plan' };

export const writeTools: ToolDef[] = [
  {
    name: 'update_task_status',
    title: 'Task 상태 변경 제안',
    description: 'Task 상태(할 일·진행중·검토·완료) 변경을 제안합니다. 바로 바뀌지 않고 확인 카드가 만들어집니다. 예: "로그인 화면 개발 검토로 옮겨줘", "API 연동 완료 처리해줘"',
    input: { taskId: z.string(), status: z.enum(['todo', 'progress', 'review', 'done']) },
    readOnly: false,
    async run(c, a) {
      const t = await c.api.get(`/tasks/${a.taskId}`);
      const me = await c.me();
      await requirePerm(c, t.projectId, isOwn(t, me.user.id) ? 'task.editOwn' : 'task.editAll');
      if (t.status === a.status) throw new ToolError('NO_CHANGE', `'${t.title}'은(는) 이미 ${STATUS_KO[a.status]} 상태예요`);
      const warnings: string[] = [];
      if (a.status === 'done' && t.checklistDone < t.checklistTotal)
        warnings.push(`체크리스트가 ${t.checklistDone}/${t.checklistTotal}만 끝났어요. 완료로 옮겨도 진행률은 ${t.progress}%로 유지돼요`);
      const p = createProposal({
        kind: 'update_task_status', projectId: t.projectId, userId: me.user.id,
        summary: `'${t.title}' 상태를 ${STATUS_KO[t.status]} → ${STATUS_KO[a.status]}(으)로 변경`,
        changes: [{ taskId: t.id, taskTitle: t.title, field: 'status', from: t.status, to: a.status }],
        warnings, ops: [{ method: 'POST', path: `/tasks/${t.id}/move`, body: { status: a.status, beforeTaskId: null, afterTaskId: null } }],
      });
      return publicView(p);
    },
  },
  {
    name: 'toggle_checklist_item',
    title: '체크리스트 체크 제안',
    description: '체크리스트 항목의 완료/해제를 제안합니다(확인 후 적용). 예: "로그인 API 연결 완료로 체크해줘". taskId를 알면 함께 넣으세요(get_task 결과의 checklistItems[].id).',
    input: { itemId: z.string(), done: z.boolean(), taskId: z.string().optional().describe('항목이 속한 Task (알면 넣기)') },
    readOnly: false,
    async run(c, a) {
      let t: any = null;
      if (a.taskId) t = await c.api.get(`/tasks/${a.taskId}`);
      else {
        // TODO(backend): GET /checklist-items/{itemId} would avoid this scan.
        const pid = c.projectId();
        for (const s of (await c.api.get(`/projects/${pid}/tasks`)).items as any[]) {
          if (s.checklistTotal === 0) continue;
          const d = await c.api.get(`/tasks/${s.id}`);
          if (d.checklist.some((i: any) => i.id === a.itemId)) { t = d; break; }
        }
      }
      const item = t?.checklist.find((i: any) => i.id === a.itemId);
      if (!item) throw new ToolError('NOT_FOUND', '체크리스트 항목을 찾을 수 없어요', 404);
      const me = await c.me();
      if (item.assigneeId !== me.user.id) {
        await requirePerm(c, t.projectId, 'task.checklist');
        if (!isOwn(t, me.user.id)) await requirePerm(c, t.projectId, 'task.editAll');
      } else await requirePerm(c, t.projectId, 'view.boards');
      if (item.done === a.done) throw new ToolError('NO_CHANGE', `'${item.text}'은(는) 이미 ${a.done ? '완료' : '미완료'} 상태예요`);
      const doneAfter = t.checklistDone + (a.done ? 1 : -1);
      const p = createProposal({
        kind: 'toggle_checklist_item', projectId: t.projectId, userId: me.user.id,
        summary: `'${t.title}'의 '${item.text}' ${a.done ? '완료 체크' : '완료 해제'}`,
        changes: [
          { taskId: t.id, taskTitle: t.title, field: `checklist:${item.id}`, from: item.done, to: a.done },
          { taskId: t.id, taskTitle: t.title, field: 'checklist', from: `${t.checklistDone}/${t.checklistTotal}`, to: `${doneAfter}/${t.checklistTotal}` },
        ],
        warnings: a.done && doneAfter === t.checklistTotal && t.status !== 'done' ? ['체크리스트가 모두 끝나요. 상태를 검토로 옮길지 물어보세요'] : [],
        ops: [{ method: 'PATCH', path: `/tasks/${t.id}/checklist/${item.id}`, body: { done: a.done } }],
      });
      return publicView(p);
    },
  },
  {
    name: 'create_task',
    title: 'Task 생성 제안',
    description: '새 Task 생성을 제안합니다(확인 후 생성). 예: "정다온한테 결제 화면 개발 Task 12/9~12/12로 만들어줘". assignee는 이름도 됩니다. label을 빼면 담당자 직무로 정합니다.',
    input: {
      projectId: z.string().optional(),
      title: z.string().min(1).max(100),
      assignee: z.string().describe('담당자 userId 또는 이름'),
      start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('시작일 YYYY-MM-DD'),
      due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('종료일 YYYY-MM-DD'),
      label: z.enum(['plan', 'design', 'front', 'back', 'qa']).optional(),
      priority: z.enum(['high', 'medium', 'low']).optional(),
      description: z.string().max(2000).optional(),
      checklist: z.array(z.string().min(1).max(200)).optional().describe('체크리스트 항목 문구'),
    },
    readOnly: false,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      await requirePerm(c, pid, 'task.create');
      if (a.start > a.due) throw new ToolError('VALIDATION_ERROR', '종료일이 시작일보다 빨라요');
      const m = await c.resolveMember(pid, a.assignee);
      if (m.role === 'viewer') throw new ToolError('VALIDATION_ERROR', `${m.user.name} 님은 뷰어라 담당자로 지정할 수 없어요`);
      const me = await c.me();
      const label = a.label ?? JOB_LABEL[m.user.job] ?? 'plan';
      const body = {
        title: a.title, label, status: 'todo', priority: a.priority ?? 'medium', assigneeId: m.userId, participantIds: [],
        startDate: a.start, endDate: a.due, description: a.description ?? '',
        checklist: (a.checklist ?? []).map((text: string) => ({ text })),
      };
      const warnings: string[] = [];
      if (m.isOverloaded) warnings.push(`${m.user.name} 님은 이미 진행 중 작업이 ${m.activeTaskCount}건으로 과부하예요`);
      if (m.status === 'vacation') warnings.push(`${m.user.name} 님은 ${m.vacationUntil}까지 휴가예요`);
      const p = createProposal({
        kind: 'create_task', projectId: pid, userId: me.user.id,
        summary: `새 Task '${a.title}' 생성 (${m.user.name}, ${a.start} ~ ${a.due}, ${LABEL_KO[label]})`,
        changes: [{ taskId: null, taskTitle: a.title, field: 'create', from: null, to: { ...body, assignee: { id: m.userId, name: m.user.name } } }],
        warnings, ops: [{ method: 'POST', path: `/projects/${pid}/tasks`, body, creates: 'task', label: a.title }],
      });
      return publicView(p);
    },
  },
  {
    name: 'propose_reschedule',
    title: '일정 조정 제안',
    description:
      '지연된 Task의 종료일을 현실적인 날짜로 옮기고, 그 때문에 밀리는 후속 Task(선행 관계, 같은 담당자의 다음 작업)를 함께 계산한 조정안을 만듭니다. 저장하지 않고 확인 카드만 만듭니다. 예: "박민수 일정 조정해줘", "API 연동 일정 다시 잡아줘". taskId 대신 assignee(이름)를 주면 그 사람의 가장 많이 지연된 Task로 계산합니다.',
    input: {
      taskId: z.string().optional(),
      assignee: z.string().optional().describe('taskId 대신: 이 사람의 가장 많이 지연된 Task'),
      newEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('원하는 새 종료일 (생략하면 예상 종료일 또는 남은 체크리스트로 계산)'),
      projectId: z.string().optional(),
    },
    readOnly: false,
    async run(c, a) {
      let taskId: string | undefined = a.taskId;
      if (!taskId) {
        if (!a.assignee) throw new ToolError('VALIDATION_ERROR', 'taskId나 assignee 중 하나는 필요해요');
        const pid = c.projectId(a.projectId);
        await requirePerm(c, pid, 'project.gantt');
        const m = await c.resolveMember(pid, a.assignee);
        const r = await c.api.get(`/projects/${pid}/tasks`, { assigneeId: m.userId, delayed: true, sort: 'delay', limit: 1 });
        if (!r.items.length) throw new ToolError('NO_DELAYED_TASK', `${m.user.name} 님에게는 지연된 Task가 없어요. 조정할 Task와 새 종료일을 알려 주세요`);
        taskId = r.items[0].id as string;
      }
      const t = await c.api.get(`/tasks/${taskId}`);
      const pid = t.projectId as string;
      await requirePerm(c, pid, 'project.gantt');
      if (t.status === 'done') throw new ToolError('NO_CHANGE', `'${t.title}'은(는) 이미 완료됐어요`);
      const t0 = today();
      const duration = diffDays(t.startDate, t.endDate) + 1;
      let newEnd: string = a.newEndDate
        ?? t.expectedEndDate
        ?? (t.isDelayed ? addDays(t0, Math.max(1, Math.ceil(duration * (1 - t.progress / 100)))) : null);
      if (!newEnd) throw new ToolError('NOT_DELAYED', `'${t.title}'은(는) 지연되지 않았어요. 옮길 새 종료일을 알려 주세요`);
      if (newEnd < t.startDate) throw new ToolError('VALIDATION_ERROR', '새 종료일이 시작일보다 빨라요');
      const shift = diffDays(t.endDate, newEnd);

      const [all, names, members, milestones] = await Promise.all([
        c.api.get(`/projects/${pid}/tasks`).then((r) => r.items as any[]),
        c.names(pid),
        c.members(pid),
        c.api.get(`/projects/${pid}/milestones`).then((r) => r.items as any[]).catch(() => []),
      ]);
      const changes: Change[] = [];
      const ops: BackendOp[] = [];
      const moved = new Map<string, { start: string; end: string }>();
      const push = (x: any, start: string, end: string, clearExpected: boolean) => {
        moved.set(x.id, { start, end });
        if (start !== x.startDate) changes.push({ taskId: x.id, taskTitle: x.title, field: 'startDate', from: x.startDate, to: start });
        if (end !== x.endDate) changes.push({ taskId: x.id, taskTitle: x.title, field: 'endDate', from: x.endDate, to: end });
        if (clearExpected && x.expectedEndDate) changes.push({ taskId: x.id, taskTitle: x.title, field: 'expectedEndDate', from: x.expectedEndDate, to: null });
        const body: Record<string, unknown> = { endDate: end };
        if (start !== x.startDate) body.startDate = start;
        if (clearExpected && x.expectedEndDate) body.expectedEndDate = null;
        ops.push({ method: 'PATCH', path: `/tasks/${x.id}`, body });
      };
      push(t, t.startDate, newEnd, true);

      if (shift > 0) {
        // 1) not-started dependents (transitive) that would start before their predecessor ends
        const queue = [t.id];
        while (queue.length) {
          const id = queue.shift()!;
          const predEnd = moved.get(id)!.end;
          for (const x of all.filter((y) => (y.dependsOn ?? []).includes(id) && y.status === 'todo' && !moved.has(y.id))) {
            if (x.startDate <= predEnd) {
              const start = addDays(predEnd, 1);
              push(x, start, addDays(start, diffDays(x.startDate, x.endDate)), false);
              queue.push(x.id);
            }
          }
        }
        // 2) the same assignee's not-started work planned after the original end date loses `shift` days
        for (const x of all.filter((y) => y.assigneeId === t.assigneeId && y.status === 'todo' && y.startDate > t.endDate && !moved.has(y.id)))
          push(x, addDays(x.startDate, shift), addDays(x.endDate, shift), false);
      }

      const warnings: string[] = [];
      for (const [id, r] of moved) {
        const x = id === t.id ? t : all.find((y) => y.id === id);
        for (const ms of milestones)
          if ((x.expectedEndDate ?? x.endDate) <= ms.date && r.end > ms.date) warnings.push(`'${x.title}'이(가) 마일스톤 '${ms.name}'(${ms.date}) 이후로 밀려요`);
        const m = members.find((mm) => mm.userId === x.assigneeId);
        if (m?.vacationUntil && r.start <= m.vacationUntil) warnings.push(`'${x.title}' 담당자 ${m.user.name} 님이 ${m.vacationUntil}까지 휴가예요`);
      }
      const owner = members.find((mm) => mm.userId === t.assigneeId);
      if (owner?.isOverloaded) warnings.push(`${owner.user.name} 님은 진행 중 작업이 ${owner.activeTaskCount}건으로 과부하예요. 일부 Task를 다른 사람에게 넘기는 것도 고려해 보세요`);

      const me = await c.me();
      const p = createProposal({
        kind: 'reschedule', projectId: pid, userId: me.user.id,
        summary: `'${t.title}' 종료일 ${t.endDate} → ${newEnd}${moved.size > 1 ? `, 후속 Task ${moved.size - 1}건 함께 조정` : ''}`,
        changes, warnings, ops,
      });
      return { ...publicView(p), task: taskOut(t, names), shiftDays: shift, affectedTaskCount: moved.size };
    },
  },
  {
    name: 'notify_assignee',
    title: '담당자에게 알림 제안',
    description: 'Task 담당자에게 보낼 알림을 제안합니다(확인 후 발송). 예: "박민수한테 API 연동 늦어진다고 알려줘", "지연 담당자에게 알림 보내줘"',
    input: { taskId: z.string(), message: z.string().min(1).max(500).describe('알림 문구 (한국어, 정중하게)') },
    readOnly: false,
    async run(c, a) {
      const t = await c.api.get(`/tasks/${a.taskId}`);
      await requirePerm(c, t.projectId, 'task.editAll');
      const names = await c.names(t.projectId);
      const me = await c.me();
      const p = createProposal({
        kind: 'notify_assignee', projectId: t.projectId, userId: me.user.id,
        summary: `${names.get(t.assigneeId) ?? '담당자'} 님에게 '${t.title}' 알림 보내기`,
        changes: [{ taskId: t.id, taskTitle: t.title, field: 'notification', from: null, to: { userId: t.assigneeId, name: names.get(t.assigneeId) ?? null, message: a.message } }],
        warnings: [],
        ops: [{ method: 'POST', path: '/notifications', body: { projectId: t.projectId, taskId: t.id, userId: t.assigneeId, type: 'agent_nudge', text: a.message } }],
      });
      return publicView(p);
    },
  },
];

/** Link hint for something created (the frontend keeps the selected project in app state, not in the URL). */
function linkOf(kind: BackendOp['creates'], id: string | null, taskId: string | null) {
  const base = config.frontendUrl;
  if (kind === 'task' && id) return `${base}/kanban/task/${id}`;
  if (kind === 'checklist_item' && taskId) return `${base}/kanban/task/${taskId}`;
  if (kind === 'member') return `${base}/members`;
  return `${base}/dashboard`;
}

function createdId(kind: BackendOp['creates'], r: any): string | null {
  if (kind === 'checklist_item') return r?.item?.id ?? r?.id ?? null;
  if (kind === 'member') return r?.userId ?? r?.id ?? null;
  return r?.id ?? r?.task?.id ?? null;
}

async function applyProposal(c: Ctx, proposalId: string, onlyKind?: Proposal['kind']) {
  // /mcp: only the backend's confirm path (X-Mento-Confirm) may apply.
  // /mcp/direct: the external client's own tool-approval prompt (destructiveHint) is the confirm step.
  if (!c.req.direct && c.req.confirmProposalId !== proposalId)
    throw new ToolError('CONFIRMATION_REQUIRED', '이 변경은 사용자가 확인 카드에서 적용을 눌러야 실행돼요', 403);
  const p = getProposal(proposalId);
  if (!p) throw new ToolError('PROPOSAL_NOT_FOUND', '제안을 찾을 수 없어요. 다시 요청해 주세요', 404);
  if (onlyKind && p.kind !== onlyKind) throw new ToolError('WRONG_PROPOSAL_KIND', '일정 조정 제안이 아니에요. apply_proposal을 쓰세요');
  if (p.appliedAt) throw new ToolError('ALREADY_APPLIED', '이미 적용된 제안이에요', 409);
  if (Date.parse(p.expiresAt) < Date.now()) throw new ToolError('PROPOSAL_EXPIRED', '제안이 만료됐어요. 다시 요청해 주세요', 410);
  const me = await c.me();
  if (me.user.id !== p.userId) throw new ToolError('PERMISSION_DENIED', '다른 사용자가 만든 제안은 적용할 수 없어요', 403);

  // Executed with the user's own token: the backend checks permissions again.
  const results: any[] = [];
  for (const op of p.ops) {
    try {
      results.push({ ok: true, path: op.path, result: await c.api.request(op.method, op.path, { body: op.body }) });
    } catch (e: any) {
      results.push({ ok: false, path: op.path, error: { code: e.code ?? 'INTERNAL', message: e.message } });
      break;
    }
  }
  const allOk = results.length === p.ops.length && results.every((r) => r.ok);
  // a partly applied proposal is also closed: retrying it would create the first items twice
  if (results.some((r) => r.ok)) p.appliedAt = new Date().toISOString();
  const created = p.ops
    .map((op, i) => ({ op, r: results[i] }))
    .filter(({ op, r }) => op.creates && r?.ok)
    .map(({ op, r }) => {
      const id = createdId(op.creates, r.result);
      const taskId = op.creates === 'checklist_item' ? (r.result?.task?.id ?? op.path.split('/')[2] ?? null) : null;
      return { type: op.creates, id, label: op.label ?? null, ...(taskId ? { taskId } : {}), url: linkOf(op.creates, id, taskId) };
    });
  const notDone = p.ops.slice(results.filter((r) => r.ok).length).filter((op) => op.creates).map((op) => ({ type: op.creates, label: op.label ?? null }));
  return {
    proposalId: p.proposalId,
    kind: p.kind,
    status: allOk ? 'done' : results.some((r) => r.ok) ? 'partial' : 'failed',
    summary: p.summary,
    changes: p.changes,
    results: results.map((r) => (r.ok ? { ok: true, path: r.path, id: r.result?.id ?? r.result?.task?.id ?? null } : r)),
    created,
    ...(allOk ? {} : { notCreated: notDone }),
    ...(created.some((x) => x.type === 'project') ? { hint: `프론트엔드(${config.frontendUrl})에서 프로젝트 선택 메뉴로 새 프로젝트를 고르면 보여요` } : {}),
    message: allOk ? '변경을 적용했어요' : `일부만 적용됐어요: ${results.find((r) => !r.ok)?.error.message}`,
  };
}

export const applyTools: ToolDef[] = [
  {
    name: 'apply_reschedule',
    title: '일정 조정안 적용',
    description: '사용자가 확인 카드에서 적용을 누른 일정 조정안(propose_reschedule의 proposalId)을 실제로 반영합니다. 확인 경로에서만 호출됩니다.',
    directDescription: 'propose_reschedule로 만든 일정 조정안을 반영합니다. 사용자에게 바뀌는 일정을 보여 주고 동의를 받은 뒤에만 호출하세요(apply_proposal로도 됩니다).',
    input: { proposalId: z.string() },
    readOnly: false,
    confirmOnly: true,
    run: (c, a) => applyProposal(c, a.proposalId, 'reschedule'),
  },
  {
    name: 'apply_proposal',
    title: '변경 제안 적용',
    description: '사용자가 확인한 변경 제안(상태 변경, 체크리스트, Task 생성, 알림, 일정 조정)을 실제로 반영합니다. 확인 경로에서만 호출됩니다.',
    directDescription:
      '변경 제안(proposalId)을 실제로 반영합니다. 제안 도구가 돌려준 summary·changes·warnings를 사용자에게 보여 주고 동의를 받은 뒤에만 호출하세요. ' +
      '제안은 15분 안에 한 번만 적용할 수 있어요. 결과의 created[]에 새 프로젝트/Task id와 프론트엔드 링크가 있어요. 예: "그대로 만들어줘" → apply_proposal',
    input: { proposalId: z.string() },
    readOnly: false,
    confirmOnly: true,
    run: (c, a) => applyProposal(c, a.proposalId),
  },
];
