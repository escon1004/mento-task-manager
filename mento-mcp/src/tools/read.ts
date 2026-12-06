import { z } from 'zod';
import { addDays, today, weekdayKo, weekStart } from '../dates.js';
import { Ctx, ROLE_KO, ToolError, page, ref, taskOut, clampLimit } from './common.js';
import type { ToolDef } from './types.js';

const projectId = z.string().optional().describe('프로젝트 ID. 생략하면 사용자가 지금 선택한 프로젝트');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD 형식');

export const readTools: ToolDef[] = [
  {
    name: 'get_context',
    title: '현재 맥락',
    description:
      '오늘 날짜, 내 이름·역할·권한, 선택한 프로젝트를 돌려줍니다. 모든 질문의 출발점이니 대화에서 가장 먼저 호출하세요. 날짜("이번 주", "어제")를 추측하지 말고 여기의 today를 기준으로 계산하세요. 예: "오늘 며칠이야?", "나 무슨 권한 있어?"',
    input: {},
    readOnly: true,
    async run(c: Ctx) {
      const t0 = today();
      const me = await c.me();
      let project = null;
      let permissions: string[] = [];
      let role: string | null = null;
      if (c.req.projectId) {
        const [p, perm] = await Promise.all([c.api.get(`/projects/${c.req.projectId}`), c.permissions(c.req.projectId)]);
        project = { id: p.id, name: p.name, startDate: p.startDate, endDate: p.endDate };
        permissions = perm.permissions;
        role = perm.role;
      }
      const ws = weekStart(t0);
      return {
        today: t0,
        weekday: weekdayKo(t0),
        thisWeek: { start: ws, end: addDays(ws, 6) },
        timezone: 'Asia/Seoul',
        user: { id: me.user.id, name: me.user.name, role, roleLabel: role ? ROLE_KO[role] : null, workspaceRole: me.workspace?.myRole ?? null },
        project,
        permissions,
        canWrite: permissions.some((p) => p.startsWith('task.') || p === 'project.gantt'),
      };
    },
  },
  {
    name: 'list_projects',
    title: '내 프로젝트 목록',
    description: '내가 멤버인 프로젝트 목록과 내 역할, 진행률. 예: "내 프로젝트 뭐 있어?", "고객센터 프로젝트 ID가 뭐야?"',
    input: { query: z.string().optional().describe('프로젝트 이름 일부') },
    readOnly: true,
    async run(c, a) {
      const r = await c.api.get('/projects', { q: a.query });
      const items = r.items.map((p: any) => ({
        id: p.id, name: p.name, myRole: p.myRole, myRoleLabel: ROLE_KO[p.myRole], startDate: p.startDate, endDate: p.endDate,
        progress: p.progress ?? null, memberCount: p.memberCount, taskCount: p.taskCount, isCurrent: p.id === c.req.projectId,
      }));
      return { items, total: items.length, nextCursor: null };
    },
  },
  {
    name: 'get_project_overview',
    title: '프로젝트 현황',
    description:
      '프로젝트 기간, 전체 진행률, 상태별 건수, 지연·마감 임박 건수와 대표 Task, 마일스톤, 과부하·휴가 인원. 예: "현재 프로젝트 현황 알려줘", "프로젝트 잘 되고 있어?" 지연이 있으면 search_tasks(delayed:true)로 전체 목록을, 과부하가 있으면 list_members로 자세히 보세요.',
    input: { projectId },
    readOnly: true,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      const [o, names] = await Promise.all([c.api.get(`/projects/${pid}/overview`), c.names(pid)]);
      return {
        project: { id: o.project.id, name: o.project.name, myRole: o.project.myRole },
        period: o.period,
        progress: o.progress,
        counts: o.counts,
        delayedCount: o.delayedCount,
        dueSoonCount: o.dueSoonCount,
        delayedTasks: o.delayedTasks.map((t: any) => taskOut(t, names)),
        dueSoonTasks: o.dueSoonTasks.map((t: any) => taskOut(t, names)),
        milestones: o.milestones,
        overloadedMembers: o.overloadedMembers,
        onVacation: o.onVacation,
        overloadThreshold: o.overloadThreshold,
      };
    },
  },
  {
    name: 'search_tasks',
    title: 'Task 찾기',
    description:
      'Task를 찾는 단일 도구입니다. 주제·내용으로 찾을 때는 query(하이브리드 검색: 키워드+의미), 조건만 있을 때는 query 없이 필터를 쓰세요. 둘을 함께 써도 됩니다. 지연 질문은 delayed:true, 마감 질문은 dueFrom/dueTo, 사람 질문은 assignee(이름도 됨). 예: "지연된 거?" → delayed:true / "박민수 진행중 작업?" → assignee:"박민수", status:["progress"] / "이번 주 마감?" → dueFrom, dueTo / "박민수가 맡은 결제 관련 지연 건" → query:"결제", assignee:"박민수", delayed:true. query를 쓰면 응답의 mode(hybrid|semantic|keyword)와 각 Task의 matches(어디서 맞았는지)가 함께 옵니다. 결과의 total이 전체 건수이니 items 개수로 "전부 N건"이라 말하지 마세요.',
    input: {
      projectId,
      query: z.string().optional().describe('주제·내용 검색어 (하이브리드 검색). 조건만 있으면 생략'),
      status: z.array(z.enum(['todo', 'progress', 'review', 'done'])).optional().describe('상태 (여러 개 가능)'),
      assignee: z.string().optional().describe('담당자 userId 또는 이름'),
      label: z.enum(['plan', 'design', 'front', 'back', 'qa']).optional(),
      dueFrom: date.optional().describe('마감일(endDate) 이후'),
      dueTo: date.optional().describe('마감일(endDate) 이전'),
      delayed: z.boolean().optional().describe('true면 지연된 Task만'),
      sort: z.enum(['due', 'delay', 'priority', 'updated', 'progress', 'board']).optional().describe('기본: delayed면 delay, 아니면 due'),
      limit: z.number().int().min(1).max(100).optional().describe('기본 20'),
      cursor: z.string().optional().describe('이전 결과의 nextCursor'),
    },
    readOnly: true,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      const assignee = a.assignee ? await c.resolveMember(pid, a.assignee) : null;
      const filter = { ...a, projectId: pid, assignee: assignee ? { id: assignee.userId, name: assignee.user.name } : undefined };

      if (a.query?.trim()) {
        // Hybrid search path (backend owns Qdrant): status/assignee go to the API, the rest are post-filters.
        const postFilter = a.delayed !== undefined || a.label || a.dueFrom || a.dueTo;
        const [r, names] = await Promise.all([
          c.api.get(`/projects/${pid}/tasks/search`, {
            q: a.query.trim(), mode: 'auto', status: a.status, assigneeId: assignee?.userId,
            limit: postFilter ? 100 : clampLimit(a.limit),
          }),
          c.names(pid),
        ]);
        let hits = r.items as any[];
        if (a.delayed !== undefined) hits = hits.filter((h) => !!h.task.isDelayed === a.delayed);
        if (a.label) hits = hits.filter((h) => h.task.label === a.label);
        if (a.dueFrom) hits = hits.filter((h) => h.task.endDate >= a.dueFrom);
        if (a.dueTo) hits = hits.filter((h) => h.task.endDate <= a.dueTo);
        const p = page(hits, a.limit, a.cursor);
        return {
          filter,
          mode: r.mode,
          tookMs: r.tookMs ?? null,
          items: p.items.map((h: any) => ({ ...taskOut(h.task, names), score: h.score, sources: h.sources ?? [], matches: h.matches ?? [] })),
          total: p.total,
          nextCursor: p.nextCursor,
        };
      }

      const [r, names] = await Promise.all([
        c.api.get(`/projects/${pid}/tasks`, {
          q: a.query, status: a.status, assigneeId: assignee?.userId, label: a.label, dueFrom: a.dueFrom, dueTo: a.dueTo,
          delayed: a.delayed, sort: a.sort ?? (a.delayed ? 'delay' : 'due'), limit: clampLimit(a.limit), cursor: a.cursor,
        }),
        c.names(pid),
      ]);
      // Backend may ignore paging (older build): page client-side so total/nextCursor are always right.
      const result = r.total !== undefined && r.items.length <= clampLimit(a.limit) ? r : page(r.items, a.limit, a.cursor);
      return {
        filter,
        mode: null,
        items: result.items.map((t: any) => taskOut(t, names)),
        total: result.total ?? result.items.length,
        nextCursor: result.nextCursor ?? null,
      };
    },
  },
  {
    name: 'get_task',
    title: 'Task 상세',
    description:
      'Task 하나의 상세(설명, 체크리스트, 댓글, 활동, 선행·후행 Task). 예: "로그인 화면 개발 어디까지 됐어?", "API 연동 왜 늦어?" taskId를 모르면 먼저 search_tasks(query)로 찾으세요.',
    input: {
      taskId: z.string(),
      include: z.array(z.enum(['checklist', 'comments', 'activity', 'dependencies'])).optional().describe('기본: checklist, dependencies'),
    },
    readOnly: true,
    async run(c, a) {
      const inc = new Set(a.include ?? ['checklist', 'dependencies']);
      const t = await c.api.get(`/tasks/${a.taskId}`);
      const names = await c.names(t.projectId);
      const out: any = { ...taskOut(t, names), projectId: t.projectId, description: t.description, createdBy: ref(t.createdBy, names), createdAt: t.createdAt };
      if (inc.has('checklist'))
        out.checklistItems = t.checklist.map((i: any) => ({ id: i.id, text: i.text, done: i.done, dueDate: i.dueDate, assignee: ref(i.assigneeId, names), doneAt: i.doneAt?.slice(0, 10) ?? null }));
      if (inc.has('comments') || inc.has('activity')) {
        const acts = (await c.api.get(`/tasks/${a.taskId}/activities`, { limit: 50 })).items;
        if (inc.has('comments'))
          out.comments = acts.filter((x: any) => x.type === 'comment').map((x: any) => ({ id: x.id, author: ref(x.actorId, names), body: x.comment?.body, date: x.createdAt.slice(0, 10), createdAt: x.createdAt }));
        if (inc.has('activity'))
          out.activity = acts.filter((x: any) => x.type !== 'comment').map((x: any) => ({ id: x.id, type: x.type, actor: ref(x.actorId, names), text: x.text, date: x.createdAt.slice(0, 10) }));
      }
      if (inc.has('dependencies')) {
        const all = (await c.api.get(`/projects/${t.projectId}/tasks`)).items as any[];
        const byId = new Map(all.map((x) => [x.id, x]));
        out.dependsOnTasks = (t.dependsOn ?? []).map((id: string) => byId.get(id)).filter(Boolean).map((x: any) => taskOut(x, names));
        out.blocksTasks = all.filter((x) => (x.dependsOn ?? []).includes(t.id)).map((x) => taskOut(x, names));
      }
      return out;
    },
  },
  {
    name: 'list_members',
    title: '팀원 목록·업무량',
    description:
      '멤버별 역할, 담당 건수, 진행률, 지연 건수, 휴가, 과부하 여부(isOverloaded). 예: "누가 바빠?", "업무량 어때?", "팀원 누구 있어?"',
    input: { projectId, limit: z.number().int().min(1).max(100).optional(), cursor: z.string().optional() },
    readOnly: true,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      const list = (await c.members(pid)).map((m) => ({
        userId: m.userId, name: m.user?.name ?? null, email: m.email, job: m.user?.job ?? null, role: m.role, roleLabel: ROLE_KO[m.role],
        status: m.status, vacationUntil: m.vacationUntil, activeTaskCount: m.activeTaskCount ?? 0, taskCount: m.taskCount ?? null,
        progress: m.progress ?? null, delayedCount: m.delayedCount ?? null, isOverloaded: !!m.isOverloaded,
      }));
      const p = page(list, a.limit, a.cursor);
      return { ...p, overloadedCount: list.filter((m) => m.isOverloaded).length };
    },
  },
  {
    name: 'get_member_status',
    title: '팀원 한 명의 상황',
    description: '한 사람의 담당 Task, 지연, 휴가, 요일별 일정. 예: "이지은 이번 주 뭐 해?", "박민수 상황 어때?" userId 대신 이름을 넣어도 됩니다.',
    input: {
      projectId,
      userId: z.string().describe('userId 또는 이름'),
      from: date.optional().describe('기본: 이번 주 월요일'),
      to: date.optional().describe('기본: 이번 주 금요일'),
    },
    readOnly: true,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      const m = await c.resolveMember(pid, a.userId);
      const [s, names] = await Promise.all([c.api.get(`/projects/${pid}/members/${m.userId}/status`, { from: a.from, to: a.to }), c.names(pid)]);
      return {
        member: { userId: s.member.userId, name: s.member.user.name, job: s.member.user.job, role: s.member.role, status: s.member.status, activeTaskCount: s.member.activeTaskCount, isOverloaded: s.member.isOverloaded },
        range: s.range,
        tasks: s.tasks.map((t: any) => taskOut(t, names)),
        delayedTasks: s.delayedTasks.map((t: any) => taskOut(t, names)),
        vacation: s.vacation,
        days: s.days,
        heavyThreshold: s.heavyThreshold,
      };
    },
  },
  {
    name: 'get_team_schedule',
    title: '팀 주간 일정',
    description: '팀 전체의 요일별 담당 Task 수와 휴가 (평일 5일). 예: "이번 주 팀 일정 어때?", "다음 주 누가 휴가야?"',
    input: { projectId, week: z.string().optional().describe("'this' | 'next' | 'last' 또는 그 주의 날짜(YYYY-MM-DD). 기본 this") },
    readOnly: true,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      const base = weekStart(today());
      const w = a.week ?? 'this';
      const ws = w === 'this' ? base : w === 'next' ? addDays(base, 7) : w === 'last' ? addDays(base, -7) : /^\d{4}-\d{2}-\d{2}$/.test(w) ? weekStart(w) : null;
      if (!ws) throw new ToolError('VALIDATION_ERROR', "week는 'this', 'next', 'last' 또는 YYYY-MM-DD 날짜여야 해요");
      const [s, names] = await Promise.all([c.api.get(`/projects/${pid}/schedule/weekly`, { weekStart: ws }), c.names(pid)]);
      return {
        weekStart: s.weekStart,
        days: s.days,
        rows: s.rows.map((r: any) => ({
          user: ref(r.userId, names),
          cells: r.cells,
          heavyDays: r.cells.filter((x: any) => (x.taskCount ?? 0) >= s.heavyThreshold).map((x: any) => x.date),
          vacationDays: r.cells.filter((x: any) => x.vacation).map((x: any) => x.date),
        })),
        heavyThreshold: s.heavyThreshold,
      };
    },
  },
  {
    name: 'get_recent_activity',
    title: '최근 변경 이력',
    description: '누가 무엇을 바꿨는지(이전 → 이후). 예: "어제 뭐 바뀌었어?", "이번 주 완료된 거?", "박민수가 최근에 한 일?"',
    input: {
      projectId,
      since: date.optional().describe('이 날짜 이후 (기본: 7일 전)'),
      types: z.array(z.enum(['status', 'done', 'comment', 'schedule', 'checklist', 'assignee'])).optional(),
      userId: z.string().optional().describe('한 사람이 한 변경만 (userId 또는 이름)'),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().optional(),
    },
    readOnly: true,
    async run(c, a) {
      const pid = c.projectId(a.projectId);
      const TYPE_MAP: Record<string, string[]> = {
        status: ['status_changed'], done: ['status_changed', 'checklist_done'], comment: ['comment'],
        schedule: ['date_changed'], checklist: ['checklist_done', 'checklist_undone'], assignee: ['assignee_changed'],
      };
      const types = a.types ? [...new Set((a.types as string[]).flatMap((t) => TYPE_MAP[t]))] : undefined;
      const user = a.userId ? await c.resolveMember(pid, a.userId) : null;
      const since = a.since ?? addDays(today(), -7);
      const onlyDone = a.types?.length === 1 && a.types[0] === 'done';
      const [r, names, tasks] = await Promise.all([
        c.api.get(`/projects/${pid}/activities`, { since, types, userId: user?.userId, limit: onlyDone ? 100 : clampLimit(a.limit), cursor: onlyDone ? undefined : a.cursor }),
        c.names(pid),
        c.api.get(`/projects/${pid}/tasks`).then((x) => new Map((x.items as any[]).map((t) => [t.id, t.title]))),
      ]);
      let items = r.items as any[];
      if (onlyDone) items = items.filter((x) => x.type === 'checklist_done' || x.to === 'done');
      const out = items.map((x) => ({
        id: x.id, type: x.type, task: { id: x.taskId, title: tasks.get(x.taskId) ?? null }, actor: ref(x.actorId, names),
        text: x.text, from: x.from ?? null, to: x.to ?? null, comment: x.comment?.body ?? null, date: x.createdAt.slice(0, 10), createdAt: x.createdAt,
      }));
      if (onlyDone) return { since, ...page(out, a.limit, a.cursor) };
      return { since, items: out, total: r.total ?? out.length, nextCursor: r.nextCursor ?? null };
    },
  },
];
