import { z } from 'zod';
import { addDays, diffDays, today } from '../dates.js';
import { ToolError, page, ref, taskOut } from './common.js';
import type { ToolDef } from './types.js';

const projectId = z.string().optional().describe('프로젝트 ID. 생략하면 선택한 프로젝트');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const analysisTools: ToolDef[] = [
  {
    name: 'get_timeline',
    title: '간트 타임라인',
    description: '기간 안의 간트 데이터(Task 기간, 예상 종료일, 선행 관계, 마일스톤과 그 전에 끝나야 할 Task). 예: "다음 마일스톤 맞출 수 있어?", "이번 달 일정 흐름 보여줘"',
    input: { projectId, from: date.optional().describe('기본: 오늘'), to: date.optional().describe('기본: 오늘 + 28일') },
    readOnly: true,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      const from = a.from ?? today();
      const to = a.to ?? addDays(from, 28);
      const [tasks, ms, names] = await Promise.all([
        c.api.get(`/projects/${pid}/tasks`, { from, to }).then((r) => r.items as any[]),
        c.api.get(`/projects/${pid}/milestones`).then((r) => r.items as any[]),
        c.names(pid),
      ]);
      const milestones = ms.filter((m) => m.date >= from && m.date <= to).map((m) => {
        const before = tasks.filter((t) => (m.group == null || t.group === m.group) && t.startDate <= m.date && t.status !== 'done');
        const atRisk = before.filter((t) => (t.expectedEndDate ?? t.endDate) > m.date || t.isDelayed);
        return { ...m, daysLeft: diffDays(today(), m.date), openTaskCount: before.length, atRiskTasks: atRisk.map((t) => ({ id: t.id, title: t.title, assignee: ref(t.assigneeId, names), badge: t.isDelayed ? `D+${t.delayDays}` : null, end: t.expectedEndDate ?? t.endDate })) };
      });
      return {
        range: { from, to },
        tasks: tasks.sort((x, y) => x.startDate.localeCompare(y.startDate)).map((t) => ({ ...taskOut(t, names), group: t.group })),
        milestones,
        total: tasks.length,
      };
    },
  },
  {
    name: 'get_blockers',
    title: '막힌 Task',
    description: '선행 Task가 아직 끝나지 않아 막혀 있거나 막힐 Task와 그 원인 Task. 예: "뭐 때문에 막혀 있어?", "API 연동 늦어지면 어디까지 영향 가?"',
    input: { projectId },
    readOnly: true,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      const [tasks, names] = await Promise.all([c.api.get(`/projects/${pid}/tasks`).then((r) => r.items as any[]), c.names(pid)]);
      const byId = new Map(tasks.map((t) => [t.id, t]));
      const items = tasks
        .filter((t) => t.status !== 'done')
        .map((t) => {
          const blockers = (t.dependsOn ?? []).map((id: string) => byId.get(id)).filter((d: any) => d && d.status !== 'done');
          if (!blockers.length) return null;
          const latest = blockers.map((d: any) => d.expectedEndDate ?? d.endDate).sort().at(-1)!;
          return {
            task: taskOut(t, names),
            blockedBy: blockers.map((d: any) => taskOut(d, names)),
            /** start date is on/before the blocker's (expected) end → already conflicting */
            conflict: t.startDate <= latest,
            earliestStart: addDays(latest, 1),
          };
        })
        .filter(Boolean);
      return { items, total: items.length, nextCursor: null };
    },
  },
  {
    name: 'get_progress_trend',
    title: '진행률 추이',
    description: '주별 완료한 체크리스트·Task 수와 누적 진행률 추이. 예: "지난주보다 나아졌어?", "요즘 속도 어때?"',
    input: { projectId, weeks: z.number().int().min(2).max(12).optional().describe('최근 몇 주 (기본 4)') },
    readOnly: true,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      const r = await c.api.get(`/projects/${pid}/progress-trend`, { weeks: a.weeks ?? 4 });
      const w = r.weeks as any[];
      const last = w.at(-1);
      const prev = w.at(-2);
      return {
        weeks: w,
        thisWeek: last ?? null,
        lastWeek: prev ?? null,
        change: last && prev ? {
          doneChecklistItems: last.doneChecklistItems - prev.doneChecklistItems,
          progressPercentPoints: last.progressPercent - prev.progressPercent,
        } : null,
        note: '이번 주는 아직 진행 중이라 수치가 더 늘 수 있어요',
      };
    },
  },
  {
    name: 'search',
    title: '검색 (어디서 언급됐는지)',
    description:
      'Task 제목·설명·체크리스트와 댓글에서 어디서 언급됐는지 찾습니다(하이브리드 검색: 키워드+의미). Task별로 맞은 위치(matches: field, snippet)를 돌려줍니다. 조건으로 Task 목록을 뽑을 때는 search_tasks를 쓰세요. 예: "결제 오류 얘기 어디서 했지?", "로그인 관련 논의 찾아줘". 응답 mode가 keyword면 의미 검색 없이 키워드로만 찾은 결과예요.',
    input: {
      query: z.string().min(1).describe('검색어'),
      scope: z.enum(['tasks', 'comments', 'all']).optional().describe('tasks: Task 본문만, comments: 댓글만, all: 모두 (기본)'),
      projectId,
      limit: z.number().int().min(1).max(50).optional().describe('기본 20'),
    },
    readOnly: true,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      const scope = a.scope ?? 'all';
      if (!a.query.trim()) throw new ToolError('VALIDATION_ERROR', '검색어를 입력해 주세요');
      const [r, names] = await Promise.all([
        c.api.get(`/projects/${pid}/tasks/search`, { q: a.query.trim(), mode: 'auto', source: scope, limit: Math.min(a.limit ?? 20, 50) }),
        c.names(pid),
      ]);
      const items = (r.items as any[]).map((h) => ({
        task: taskOut(h.task, names),
        score: h.score,
        sources: h.sources ?? [],
        matches: (h.matches ?? []).map((m: any) => ({ field: m.field, snippet: m.snippet, highlights: m.highlights ?? [], activityId: m.activityId ?? null })),
      }));
      return { query: a.query, scope, mode: r.mode, tookMs: r.tookMs ?? null, items, total: items.length, nextCursor: null };
    },
  },
  {
    name: 'search_memory',
    title: '기억 검색',
    description:
      '이전 대화에서 저장된 장기 기억(사용자 선호, 결정 사항, 반복되는 사실)을 검색합니다. 관련 기억 상위 몇 건은 이미 시스템 프롬프트에 들어 있으니, 더 찾아야 할 때만 쓰세요. 기억이 도구의 현재 데이터와 다르면 현재 데이터를 믿으세요. 예: "지난번에 결제 API 담당 어떻게 정했지?", "내가 전에 말한 보고 방식 기억해?"',
    input: {
      query: z.string().min(1),
      scope: z.enum(['user', 'project']).optional().describe('user: 나만의 기억, project: 프로젝트 공용 기억. 생략하면 둘 다'),
      limit: z.number().int().min(1).max(20).optional().describe('기본 5'),
      projectId,
    },
    readOnly: true,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      const r = await c.api.get('/agent/memories/search', { q: a.query, projectId: pid, scope: a.scope, limit: a.limit ?? 5 });
      const items = (r.items as any[]).map((m) => ({ id: m.id, scope: m.scope, text: m.text, score: m.score ?? null, createdAt: m.createdAt ?? null }));
      return { query: a.query, mode: r.mode ?? null, items, total: items.length, nextCursor: null };
    },
  },
];
