/**
 * In-process stand-in for the Mento backend (MOCK_BACKEND=1).
 * Follows API_REQUEST.md shapes plus the MCP endpoints requested from the backend
 * (task query params, /activities, /members/{userId}/status, /overview, /progress-trend).
 *
 * Auth: `Authorization: Bearer mock-<userId>` (e.g. mock-u1 = 김하늘 admin, mock-u6 = 한서준 viewer in p1).
 */
import { addDays, diffDays, today, weekdayKo, weekStart } from '../dates.js';
import {
  activities, members, memories, milestones, notifications, permissionMatrix, projects, tasks, users,
  type MActivity, type MMember, type MTask, type Role,
} from './data.js';

interface Res { status: number; body: any }
class HttpErr extends Error {
  constructor(public status: number, public code: string, message: string, public details: unknown = null) { super(message); }
}

const ok = (body: any, status = 200): Res => ({ status, body });
const notFound = (what = '대상') => new HttpErr(404, 'NOT_FOUND', `${what}을(를) 찾을 수 없어요`);
const PERM_LABEL: Record<string, string> = {
  'project.gantt': '간트 일정 수정', 'task.create': 'Task 생성', 'task.editOwn': '담당 Task 수정·상태 변경',
  'task.editAll': '모든 Task 수정', 'task.checklist': '체크리스트 편집', 'view.boards': '대시보드·칸반·간트 조회',
  'view.schedule': '팀원 일정 조회',
};
const denied = (perm: string) =>
  new HttpErr(403, 'PERMISSION_DENIED', `이 작업을 할 권한이 없어요. '${PERM_LABEL[perm] ?? perm}' 권한이 필요해요`, { permission: perm });

const userById = (id: string | null) => users.find((u) => u.id === id) ?? null;
const userBrief = (id: string | null) => {
  const u = userById(id);
  return u ? { id: u.id, name: u.name, email: u.email, job: u.job, color: u.color } : null;
};
const STATUS_KO: Record<string, string> = { todo: '할 일', progress: '진행중', review: '검토', done: '완료' };

// ---------- computed values (server is the source of truth) ----------
// Final rules (mento-master, 2026-12-06):
//  progress = round(done / total × 100); empty checklist → done 100, otherwise 0
//  overload = unfinished owned tasks (todo + progress + review) ≥ 6
export const OVERLOAD_THRESHOLD = 6;

function progressOf(t: MTask) {
  const total = t.checklist.length;
  if (total === 0) return t.status === 'done' ? 100 : 0;
  return Math.round((t.checklist.filter((c) => c.done).length / total) * 100);
}
function delayOf(t: MTask) {
  if (t.status === 'done') return 0;
  if (t.expectedEndDate) return Math.max(0, diffDays(t.endDate, t.expectedEndDate));
  return Math.max(0, diffDays(t.endDate, today()));
}
export function taskSummary(t: MTask) {
  const delayDays = delayOf(t);
  return {
    id: t.id, projectId: t.projectId, title: t.title, label: t.label, group: t.group, status: t.status, priority: t.priority,
    assigneeId: t.assigneeId, participantIds: t.participantIds, startDate: t.startDate, endDate: t.endDate,
    expectedEndDate: t.expectedEndDate, boardOrder: t.boardOrder, dependsOn: t.dependsOn,
    checklistDone: t.checklist.filter((c) => c.done).length, checklistTotal: t.checklist.length,
    progress: progressOf(t), delayDays, isDelayed: delayDays > 0, updatedAt: t.updatedAt,
  };
}
function taskDetail(t: MTask) {
  return { ...taskSummary(t), description: t.description, checklist: t.checklist, createdBy: t.createdBy, createdAt: t.createdAt };
}
const activeTasksOf = (projectId: string, userId: string) =>
  tasks.filter((t) => t.projectId === projectId && t.assigneeId === userId && t.status !== 'done');

function onVacation(m: MMember, date: string) {
  return !!(m.vacationUntil && (m.vacationFrom ?? '0000-00-00') <= date && date <= m.vacationUntil);
}
function memberView(m: MMember) {
  const t0 = today();
  const active = m.userId ? activeTasksOf(m.projectId, m.userId) : [];
  const mine = m.userId ? tasks.filter((t) => t.projectId === m.projectId && t.assigneeId === m.userId) : [];
  const vacation = onVacation(m, t0);
  return {
    projectId: m.projectId, userId: m.userId, user: userBrief(m.userId), email: m.email, role: m.role,
    status: m.userId === null ? 'invited' : vacation ? 'vacation' : 'active',
    vacationUntil: vacation ? m.vacationUntil : null, invitationId: m.invitationId ?? null, invitedAt: m.invitedAt ?? null,
    activeTaskCount: active.length,
    isOverloaded: active.length >= OVERLOAD_THRESHOLD,
    // extra fields requested for MCP list_members
    taskCount: mine.length,
    progress: mine.length ? Math.round(mine.reduce((s, t) => s + progressOf(t), 0) / mine.length) : 0,
    delayedCount: active.filter((t) => delayOf(t) > 0).length,
  };
}

// ---------- auth & permissions ----------
function authUser(token: string | null) {
  if (!token) throw new HttpErr(401, 'UNAUTHENTICATED', '로그인이 필요해요');
  const m = /^mock-(u\d+)$/.exec(token);
  const u = m ? userById(m[1]) : null;
  if (!u) throw new HttpErr(401, 'TOKEN_EXPIRED', '로그인이 만료됐어요. 다시 로그인해 주세요');
  return u;
}
function membership(projectId: string, userId: string) {
  const p = projects.find((x) => x.id === projectId);
  const m = members.find((x) => x.projectId === projectId && x.userId === userId);
  if (!p || !m) throw notFound('프로젝트');
  return { project: p, role: m.role };
}
const permsOf = (role: Role) => Object.keys(permissionMatrix).filter((k) => permissionMatrix[k][role]);
function need(role: Role, perm: string) {
  if (!permissionMatrix[perm]?.[role]) throw denied(perm);
}
function projectView(p: (typeof projects)[number], userId: string) {
  const m = members.find((x) => x.projectId === p.id && x.userId === userId)!;
  const pts = tasks.filter((t) => t.projectId === p.id);
  return {
    id: p.id, name: p.name, mark: p.mark, description: p.description, color: p.color, startDate: p.startDate, endDate: p.endDate,
    myRole: m.role, memberCount: members.filter((x) => x.projectId === p.id && x.userId).length, taskCount: pts.length,
    progress: pts.length ? Math.round(pts.reduce((s, t) => s + progressOf(t), 0) / pts.length) : 0,
    lastOpenedAt: null, createdAt: '2026-11-01T10:00:00+09:00', updatedAt: '2026-12-01T10:00:00+09:00',
  };
}
function taskWithAccess(taskId: string, userId: string) {
  const t = tasks.find((x) => x.id === taskId);
  if (!t) throw notFound('Task');
  const { role } = membership(t.projectId, userId);
  return { t, role };
}

// ---------- list helpers ----------
function paginate<T>(items: T[], q: URLSearchParams, def = 20) {
  const limit = Math.min(Number(q.get('limit') ?? def) || def, 100);
  const offset = Number(q.get('cursor') ?? 0) || 0;
  const page = items.slice(offset, offset + limit);
  return { items: page, total: items.length, nextCursor: offset + limit < items.length ? String(offset + limit) : null };
}
const PRIO: Record<string, number> = { high: 0, medium: 1, low: 2 };
const due = (t: MTask) => t.expectedEndDate ?? t.endDate;

function queryTasks(projectId: string, q: URLSearchParams) {
  let list = tasks.filter((t) => t.projectId === projectId);
  const status = q.get('status')?.split(',').filter(Boolean);
  if (status?.length) list = list.filter((t) => status.includes(t.status));
  const assigneeId = q.get('assigneeId');
  if (assigneeId) list = list.filter((t) => t.assigneeId === assigneeId);
  const memberId = q.get('memberId');
  if (memberId) list = list.filter((t) => t.assigneeId === memberId || t.participantIds.includes(memberId));
  const label = q.get('label');
  if (label) list = list.filter((t) => t.label === label);
  const text = q.get('q')?.toLowerCase();
  if (text) list = list.filter((t) => t.title.toLowerCase().includes(text) || t.description.toLowerCase().includes(text));
  if (q.get('delayed') === 'true') list = list.filter((t) => delayOf(t) > 0);
  if (q.get('delayed') === 'false') list = list.filter((t) => delayOf(t) === 0);
  const dueFrom = q.get('dueFrom');
  const dueTo = q.get('dueTo');
  if (dueFrom) list = list.filter((t) => t.endDate >= dueFrom);
  if (dueTo) list = list.filter((t) => t.endDate <= dueTo);
  const from = q.get('from');
  const to = q.get('to');
  if (from) list = list.filter((t) => due(t) >= from);
  if (to) list = list.filter((t) => t.startDate <= to);
  const sort = q.get('sort') ?? 'board';
  const cmp: Record<string, (a: MTask, b: MTask) => number> = {
    board: (a, b) => a.boardOrder - b.boardOrder || a.id.localeCompare(b.id, undefined, { numeric: true }),
    due: (a, b) => due(a).localeCompare(due(b)) || PRIO[a.priority] - PRIO[b.priority],
    delay: (a, b) => delayOf(b) - delayOf(a) || due(a).localeCompare(due(b)),
    priority: (a, b) => PRIO[a.priority] - PRIO[b.priority] || due(a).localeCompare(due(b)),
    updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
    progress: (a, b) => progressOf(a) - progressOf(b),
  };
  list = [...list].sort(cmp[sort] ?? cmp.board);
  if (!q.has('limit') && !q.has('cursor')) return { items: list.map(taskSummary), total: list.length, nextCursor: null };
  const page = paginate(list, q);
  return { ...page, items: page.items.map(taskSummary) };
}

/**
 * Stand-in for GET /projects/{id}/tasks/search (backend: Qdrant dense + BM25, RRF, group_by taskId).
 * The fixture has no embeddings, so mode=auto answers as the backend's fallback does: mode 'keyword'.
 * MOCK_SEARCH_MODE=hybrid pretends hybrid ran (to exercise mode passthrough).
 */
function hybridSearch(projectId: string, q: URLSearchParams) {
  const started = Date.now();
  const text = (q.get('q') ?? '').trim();
  if (!text) throw new HttpErr(400, 'VALIDATION_ERROR', '검색어를 입력해 주세요');
  const requested = q.get('mode') ?? 'auto';
  if (!['auto', 'hybrid', 'semantic', 'keyword'].includes(requested)) throw new HttpErr(400, 'VALIDATION_ERROR', '알 수 없는 검색 방식이에요');
  const mode = requested === 'semantic' || requested === 'hybrid' || requested === 'auto' ? (process.env.MOCK_SEARCH_MODE ?? 'keyword') : 'keyword';
  const source = q.get('source') ?? 'all'; // tasks | comments | all
  const status = q.get('status')?.split(',').filter(Boolean);
  const assigneeId = q.get('assigneeId');
  const limit = Math.min(Number(q.get('limit') ?? 20) || 20, 100);
  const terms = text.toLowerCase().split(/\s+/).filter(Boolean);

  const snippetOf = (s: string) => {
    const lower = s.toLowerCase();
    const first = Math.min(...terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0));
    const start = Math.max(0, first - 30);
    const snippet = (start > 0 ? '…' : '') + s.slice(start, start + 120) + (start + 120 < s.length ? '…' : '');
    const highlights: [number, number][] = [];
    const sl = snippet.toLowerCase();
    for (const t of terms) for (let i = sl.indexOf(t); i >= 0; i = sl.indexOf(t, i + t.length)) highlights.push([i, i + t.length]);
    return { snippet, highlights: highlights.sort((a, b) => a[0] - b[0]) };
  };
  const hits = (s: string) => terms.filter((t) => s.toLowerCase().includes(t)).length;

  const items = [];
  for (const t of tasks.filter((x) => x.projectId === projectId)) {
    if (status?.length && !status.includes(t.status)) continue;
    if (assigneeId && t.assigneeId !== assigneeId) continue;
    const matches: any[] = [];
    let score = 0;
    if (source !== 'comments') {
      const fields: [string, string, number][] = [['title', t.title, 3], ['description', t.description, 2], ...t.checklist.map((c) => ['checklist', c.text, 1] as [string, string, number])];
      for (const [field, value, w] of fields) {
        const h = hits(value);
        if (h) { score += h * w; matches.push({ field, ...snippetOf(value) }); }
      }
    }
    if (source !== 'tasks') {
      for (const a of activities.filter((x) => x.taskId === t.id && x.type === 'comment')) {
        const h = hits(a.comment!.body);
        if (h) { score += h * 2; matches.push({ field: 'comment', activityId: a.id, ...snippetOf(a.comment!.body) }); }
      }
    }
    if (!matches.length) continue;
    // like the backend: sources = retrievers that found it ('dense' | 'sparse'); field kind lives in matches[].field
    const sources = mode === 'keyword' ? ['sparse'] : ['dense', 'sparse'];
    items.push({ task: taskSummary(t), score, sources, matches: matches.slice(0, 5) });
  }
  items.sort((a, b) => b.score - a.score);
  const max = items[0]?.score ?? 1;
  return {
    mode,
    tookMs: Date.now() - started,
    items: items.slice(0, limit).map((x) => ({ ...x, score: Math.round((x.score / max) * 1000) / 1000 })),
  };
}

function recordActivity(a: Omit<MActivity, 'id' | 'createdAt'>) {
  activities.unshift({ ...a, id: `a${activities.length + 100}`, createdAt: new Date().toISOString() });
}

// ---------- router ----------
export function mockRequest(method: string, url: string, body: any, token: string | null): Res {
  try {
    return route(method.toUpperCase(), new URL(url, 'http://mock'), body ?? {}, token);
  } catch (e) {
    if (e instanceof HttpErr) return { status: e.status, body: { error: { code: e.code, message: e.message, details: e.details } } };
    return { status: 500, body: { error: { code: 'INTERNAL', message: '서버 오류가 발생했어요', details: String(e) } } };
  }
}

/** Mock login for /mcp/direct tests: any fixture user with MOCK_PASSWORD (default 'mock-pass'). */
function mockLogin(body: any): Res {
  const u = users.find((x) => x.email === body?.email);
  if (!u || body?.password !== (process.env.MOCK_PASSWORD ?? 'mock-pass'))
    throw new HttpErr(401, 'INVALID_CREDENTIALS', '이메일 또는 비밀번호가 맞지 않아요');
  return ok({ accessToken: `mock-${u.id}`, expiresIn: 900, user: userBrief(u.id) });
}

function route(method: string, url: URL, body: any, token: string | null): Res {
  if (method === 'POST' && url.pathname === '/auth/login') return mockLogin(body);
  const me = authUser(token);
  const q = url.searchParams;
  const seg = url.pathname.split('/').filter(Boolean);
  const is = (m: string, pattern: string) => {
    if (m !== method) return null;
    const p = pattern.split('/').filter(Boolean);
    if (p.length !== seg.length) return null;
    const params: Record<string, string> = {};
    for (let i = 0; i < p.length; i++) {
      if (p[i].startsWith(':')) params[p[i].slice(1)] = decodeURIComponent(seg[i]);
      else if (p[i] !== seg[i]) return null;
    }
    return params;
  };
  let m: Record<string, string> | null;

  if ((m = is('GET', '/me'))) {
    return ok({ user: userBrief(me.id), workspace: { id: 'w1', name: 'Mento', myRole: me.workspaceRole ?? 'member' } });
  }
  if ((m = is('GET', '/projects'))) {
    const text = q.get('q')?.toLowerCase();
    const mine = projects.filter((p) => members.some((x) => x.projectId === p.id && x.userId === me.id));
    return ok({ items: mine.filter((p) => !text || p.name.toLowerCase().includes(text)).map((p) => projectView(p, me.id)) });
  }
  if ((m = is('GET', '/projects/:pid'))) {
    const { project } = membership(m.pid, me.id);
    return ok(projectView(project, me.id));
  }
  if ((m = is('GET', '/projects/:pid/me/permissions'))) {
    const { role } = membership(m.pid, me.id);
    return ok({ role, permissions: permsOf(role) });
  }
  if ((m = is('GET', '/projects/:pid/overview'))) {
    const { project, role } = membership(m.pid, me.id);
    need(role, 'view.boards');
    const t0 = today();
    const pts = tasks.filter((t) => t.projectId === project.id);
    const notDone = pts.filter((t) => t.status !== 'done');
    const delayed = notDone.filter((t) => delayOf(t) > 0).sort((a, b) => delayOf(b) - delayOf(a));
    const dueSoon = notDone.filter((t) => delayOf(t) === 0 && t.endDate >= t0 && diffDays(t0, t.endDate) <= 3).sort((a, b) => a.endDate.localeCompare(b.endDate));
    const mv = members.filter((x) => x.projectId === project.id && x.userId).map(memberView);
    const total = project.endDate ? diffDays(project.startDate, project.endDate) : 0;
    return ok({
      project: projectView(project, me.id),
      period: {
        startDate: project.startDate, endDate: project.endDate,
        elapsedPercent: total > 0 ? Math.min(100, Math.max(0, Math.round((diffDays(project.startDate, t0) / total) * 100))) : 0,
        daysLeft: diffDays(t0, project.endDate),
      },
      progress: pts.length ? Math.round(pts.reduce((s, t) => s + progressOf(t), 0) / pts.length) : 0,
      counts: {
        total: pts.length,
        todo: pts.filter((t) => t.status === 'todo').length,
        progress: pts.filter((t) => t.status === 'progress').length,
        review: pts.filter((t) => t.status === 'review').length,
        done: pts.filter((t) => t.status === 'done').length,
      },
      delayedCount: delayed.length,
      dueSoonCount: dueSoon.length,
      delayedTasks: delayed.slice(0, 5).map(taskSummary),
      dueSoonTasks: dueSoon.slice(0, 5).map(taskSummary),
      milestones: milestones.filter((x) => x.projectId === project.id).sort((a, b) => a.date.localeCompare(b.date))
        .map((x) => ({ id: x.id, name: x.name, date: x.date, group: x.group, daysLeft: diffDays(t0, x.date) })),
      overloadedMembers: mv.filter((x) => x.isOverloaded).map((x) => ({ userId: x.userId, name: x.user!.name, activeTaskCount: x.activeTaskCount })),
      onVacation: mv.filter((x) => x.status === 'vacation').map((x) => ({ userId: x.userId, name: x.user!.name, vacationUntil: x.vacationUntil })),
      overloadThreshold: OVERLOAD_THRESHOLD,
    });
  }
  if ((m = is('GET', '/projects/:pid/tasks'))) {
    const { role } = membership(m.pid, me.id);
    need(role, 'view.boards');
    return ok(queryTasks(m.pid, q));
  }
  if ((m = is('POST', '/projects/:pid/tasks'))) {
    const { role } = membership(m.pid, me.id);
    need(role, 'task.create');
    if (!body.title || !body.label || !body.assigneeId || !body.startDate || !body.endDate)
      throw new HttpErr(400, 'VALIDATION_ERROR', '제목, 라벨, 담당자, 시작일, 종료일은 꼭 필요해요');
    if (body.startDate > body.endDate) throw new HttpErr(400, 'VALIDATION_ERROR', '종료일이 시작일보다 빨라요', [{ field: 'endDate', reason: 'BEFORE_START' }]);
    const assignee = members.find((x) => x.projectId === m!.pid && x.userId === body.assigneeId);
    if (!assignee || assignee.role === 'viewer') throw new HttpErr(400, 'VALIDATION_ERROR', '담당자는 이 프로젝트의 멤버여야 해요 (뷰어 제외)');
    const id = `t${100 + tasks.length}`;
    const status = body.status ?? 'todo';
    const t: MTask = {
      id, projectId: m.pid, title: body.title, label: body.label, group: ['front', 'back'].includes(body.label) ? 'dev' : body.label,
      status, priority: body.priority ?? 'medium', assigneeId: body.assigneeId, participantIds: body.participantIds ?? [],
      startDate: body.startDate, endDate: body.endDate, expectedEndDate: null, dependsOn: [], description: body.description ?? '',
      boardOrder: Math.max(0, ...tasks.filter((x) => x.projectId === m!.pid && x.status === status).map((x) => x.boardOrder)) + 1024,
      checklist: [], createdBy: me.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    (body.checklist ?? []).forEach((c: any, i: number) =>
      t.checklist.push({ id: `c${1000 + tasks.length * 10 + i}`, taskId: id, text: c.text, done: false, dueDate: c.dueDate ?? t.endDate, assigneeId: c.assigneeId ?? t.assigneeId, order: i + 1, doneAt: null, doneBy: null }));
    tasks.push(t);
    recordActivity({ projectId: m.pid, taskId: id, type: 'created', actorId: me.id, text: `${me.name} 님이 '${t.title}'을(를) 만듦`, comment: null });
    return ok(taskDetail(t), 201);
  }
  if ((m = is('GET', '/tasks/:tid'))) {
    const { t, role } = taskWithAccess(m.tid, me.id);
    need(role, 'view.boards');
    return ok(taskDetail(t));
  }
  if ((m = is('GET', '/tasks/:tid/activities'))) {
    const { t, role } = taskWithAccess(m.tid, me.id);
    need(role, 'view.boards');
    const page = paginate(activities.filter((a) => a.taskId === t.id), q);
    return ok({ items: page.items, nextCursor: page.nextCursor });
  }
  if ((m = is('POST', '/tasks/:tid/move'))) {
    const { t, role } = taskWithAccess(m.tid, me.id);
    const own = t.assigneeId === me.id || t.participantIds.includes(me.id);
    need(role, own ? 'task.editOwn' : 'task.editAll');
    if (!STATUS_KO[body.status]) throw new HttpErr(400, 'VALIDATION_ERROR', '알 수 없는 상태예요');
    const from = t.status;
    t.status = body.status;
    t.boardOrder = Math.max(0, ...tasks.filter((x) => x.projectId === t.projectId && x.status === t.status).map((x) => x.boardOrder)) + 1024;
    t.updatedAt = new Date().toISOString();
    recordActivity({ projectId: t.projectId, taskId: t.id, type: 'status_changed', actorId: me.id, text: `${me.name} 님이 '${t.title}'을(를) ${STATUS_KO[t.status]}(으)로 옮김`, from, to: t.status, comment: null });
    return ok(taskSummary(t));
  }
  if ((m = is('PATCH', '/tasks/:tid'))) {
    const { t, role } = taskWithAccess(m.tid, me.id);
    const own = t.assigneeId === me.id || t.participantIds.includes(me.id);
    const dateFields = ['startDate', 'endDate', 'expectedEndDate'].filter((k) => k in body);
    const otherFields = Object.keys(body).filter((k) => !dateFields.includes(k));
    if (dateFields.length) need(role, 'project.gantt');
    if (otherFields.length) need(role, own ? 'task.editOwn' : 'task.editAll');
    const before = { startDate: t.startDate, endDate: t.endDate };
    Object.assign(t, body);
    if (t.startDate > t.endDate) throw new HttpErr(400, 'VALIDATION_ERROR', '종료일이 시작일보다 빨라요');
    t.updatedAt = new Date().toISOString();
    if (dateFields.length)
      recordActivity({ projectId: t.projectId, taskId: t.id, type: 'date_changed', actorId: me.id, text: `${me.name} 님이 '${t.title}' 기간을 ${t.startDate} ~ ${t.endDate}로 바꿈`, from: `${before.startDate}~${before.endDate}`, to: `${t.startDate}~${t.endDate}`, comment: null });
    return ok(taskSummary(t));
  }
  if ((m = is('PATCH', '/tasks/:tid/checklist/:iid'))) {
    const { t, role } = taskWithAccess(m.tid, me.id);
    const item = t.checklist.find((c) => c.id === m!.iid);
    if (!item) throw notFound('체크리스트 항목');
    const onlyToggle = Object.keys(body).every((k) => k === 'done');
    if (!(onlyToggle && item.assigneeId === me.id)) {
      const own = t.assigneeId === me.id || t.participantIds.includes(me.id);
      need(role, 'task.checklist');
      if (!own) need(role, 'task.editAll');
    }
    if ('done' in body) {
      item.done = !!body.done;
      item.doneAt = item.done ? new Date().toISOString() : null;
      item.doneBy = item.done ? me.id : null;
      recordActivity({ projectId: t.projectId, taskId: t.id, type: item.done ? 'checklist_done' : 'checklist_undone', actorId: me.id, text: `${me.name} 님이 '${item.text}'을(를) ${item.done ? '완료함' : '완료 해제함'}`, comment: null });
    }
    t.updatedAt = new Date().toISOString();
    const s = taskSummary(t);
    return ok({ item, task: { id: t.id, checklistDone: s.checklistDone, checklistTotal: s.checklistTotal, progress: s.progress, delayDays: s.delayDays, isDelayed: s.isDelayed, updatedAt: t.updatedAt } });
  }
  if ((m = is('GET', '/projects/:pid/members'))) {
    const { role } = membership(m.pid, me.id);
    need(role, 'view.boards');
    const order: Role[] = ['admin', 'manager', 'member', 'viewer'];
    const list = members.filter((x) => x.projectId === m!.pid).map(memberView).sort((a, b) =>
      (a.userId ? 0 : 1) - (b.userId ? 0 : 1) || order.indexOf(a.role) - order.indexOf(b.role) || (a.user?.name ?? a.email).localeCompare(b.user?.name ?? b.email));
    const text = q.get('q')?.toLowerCase();
    const r = q.get('role');
    const items = list.filter((x) => (!text || (x.user?.name ?? '').toLowerCase().includes(text) || x.email.includes(text)) && (!r || x.role === r));
    return ok({ items, summary: { memberCount: list.filter((x) => x.userId).length, invitedCount: list.filter((x) => !x.userId).length } });
  }
  if ((m = is('GET', '/projects/:pid/members/:uid/status'))) {
    const { role } = membership(m.pid, me.id);
    need(role, 'view.schedule');
    const mm = members.find((x) => x.projectId === m!.pid && x.userId === m!.uid);
    if (!mm) throw notFound('팀원');
    const from = q.get('from') ?? weekStart(today());
    const to = q.get('to') ?? addDays(from, 4);
    const mine = tasks.filter((t) => t.projectId === m!.pid && t.assigneeId === m!.uid);
    const inRange = mine.filter((t) => t.status !== 'done' && t.startDate <= to && due(t) >= from);
    const days = [];
    for (let dd = from; dd <= to; dd = addDays(dd, 1)) {
      const wd = weekdayKo(dd);
      if (wd === '토' || wd === '일') continue;
      const n = inRange.filter((t) => t.startDate <= dd && dd <= due(t)).length;
      days.push({ date: dd, label: `${wd} ${Number(dd.slice(8))}`, taskCount: n || null, vacation: onVacation(mm, dd) });
    }
    return ok({
      member: memberView(mm), range: { from, to },
      tasks: inRange.sort((a, b) => due(a).localeCompare(due(b))).map(taskSummary),
      delayedTasks: mine.filter((t) => delayOf(t) > 0).map(taskSummary),
      vacation: mm.vacationUntil ? { from: mm.vacationFrom ?? null, until: mm.vacationUntil } : null,
      days, heavyThreshold: 4,
    });
  }
  if ((m = is('GET', '/projects/:pid/schedule/weekly'))) {
    const { role } = membership(m.pid, me.id);
    need(role, 'view.schedule');
    const ws = q.get('weekStart') ?? weekStart(today());
    const days = [0, 1, 2, 3, 4].map((i) => addDays(ws, i)).map((dd) => ({ date: dd, label: `${weekdayKo(dd)} ${Number(dd.slice(8))}` }));
    const rows = members.filter((x) => x.projectId === m!.pid && x.userId).map((mm) => ({
      userId: mm.userId,
      cells: days.map(({ date }) => {
        const vac = onVacation(mm, date);
        const n = tasks.filter((t) => t.projectId === mm.projectId && t.assigneeId === mm.userId && t.status !== 'done' && t.startDate <= date && date <= due(t)).length;
        return { date, taskCount: vac ? null : n || null, vacation: vac };
      }),
    }));
    return ok({ weekStart: ws, days, rows, heavyThreshold: 4 });
  }
  if ((m = is('GET', '/projects/:pid/activities'))) {
    const { role } = membership(m.pid, me.id);
    need(role, 'view.boards');
    const since = q.get('since');
    const types = q.get('types')?.split(',').filter(Boolean);
    const uid = q.get('userId');
    const list = activities.filter((a) => a.projectId === m!.pid && (!since || a.createdAt.slice(0, 10) >= since) && (!types?.length || types.includes(a.type)) && (!uid || a.actorId === uid))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return ok(paginate(list, q));
  }
  if ((m = is('GET', '/projects/:pid/milestones'))) {
    const { role } = membership(m.pid, me.id);
    need(role, 'view.boards');
    return ok({ items: milestones.filter((x) => x.projectId === m!.pid).map(({ projectId, ...rest }) => rest) });
  }
  if ((m = is('GET', '/projects/:pid/progress-trend'))) {
    const { role } = membership(m.pid, me.id);
    need(role, 'view.boards');
    const weeks = Math.min(Number(q.get('weeks') ?? 4) || 4, 12);
    const items = tasks.filter((t) => t.projectId === m!.pid).flatMap((t) => t.checklist);
    const thisWeek = weekStart(today());
    const out = [];
    for (let i = weeks - 1; i >= 0; i--) {
      const ws = addDays(thisWeek, -7 * i);
      const we = addDays(ws, 6);
      const doneIn = items.filter((c) => c.doneAt && c.doneAt.slice(0, 10) >= ws && c.doneAt.slice(0, 10) <= we).length;
      const cumulative = items.filter((c) => c.doneAt && c.doneAt.slice(0, 10) <= we).length;
      const doneTasks = activities.filter((a) => a.projectId === m!.pid && a.type === 'status_changed' && a.to === 'done' && a.createdAt.slice(0, 10) >= ws && a.createdAt.slice(0, 10) <= we).length;
      out.push({ weekStart: ws, weekEnd: we, doneChecklistItems: doneIn, doneTasks, progressPercent: items.length ? Math.round((cumulative / items.length) * 100) : 0 });
    }
    return ok({ weeks: out });
  }
  if ((m = is('GET', '/projects/:pid/tasks/search'))) {
    const { role } = membership(m.pid, me.id);
    need(role, 'view.boards');
    return ok(hybridSearch(m.pid, q));
  }
  if ((m = is('GET', '/agent/memories/search'))) {
    // Stand-in for the backend's memory search (mento_memories collection, dense + BM25).
    const text = (q.get('q') ?? '').trim().toLowerCase();
    const pid = q.get('projectId');
    if (pid) membership(pid, me.id);
    const scope = q.get('scope');
    const limit = Math.min(Number(q.get('limit') ?? 5) || 5, 20);
    const terms = text.split(/\s+/).filter(Boolean);
    const visible = memories.filter((x) => (x.scope === 'user' ? x.userId === me.id : x.projectId === pid && members.some((mm) => mm.projectId === x.projectId && mm.userId === me.id)));
    const scored = visible
      .filter((x) => !scope || x.scope === scope)
      .map((x) => ({ x, hits: terms.filter((t) => x.text.toLowerCase().includes(t)).length }))
      .filter((s) => !terms.length || s.hits > 0)
      .sort((a, b) => b.hits - a.hits);
    const max = scored[0]?.hits || 1;
    return ok({
      mode: process.env.MOCK_SEARCH_MODE ?? 'keyword',
      items: scored.slice(0, limit).map(({ x, hits }) => ({ id: x.id, scope: x.scope, text: x.text, score: Math.round((hits / max) * 1000) / 1000, createdAt: x.createdAt })),
    });
  }
  if ((m = is('GET', '/search'))) {
    const text = (q.get('q') ?? '').toLowerCase();
    if (text.length < 2) throw new HttpErr(400, 'VALIDATION_ERROR', '검색어는 2자 이상이어야 해요');
    const pid = q.get('projectId');
    const myProjects = members.filter((x) => x.userId === me.id).map((x) => x.projectId).filter((p) => !pid || p === pid);
    if (pid && !myProjects.length) throw notFound('프로젝트');
    const limit = Number(q.get('limit') ?? 10) || 10;
    const pname = (id: string) => projects.find((p) => p.id === id)!.name;
    return ok({
      tasks: tasks.filter((t) => myProjects.includes(t.projectId) && (t.title.toLowerCase().includes(text) || t.description.toLowerCase().includes(text) || t.checklist.some((c) => c.text.toLowerCase().includes(text))))
        .slice(0, limit).map((t) => ({ id: t.id, projectId: t.projectId, projectName: pname(t.projectId), title: t.title, status: t.status, assigneeId: t.assigneeId })),
      users: users.filter((u) => members.some((x) => x.userId === u.id && myProjects.includes(x.projectId)) && (u.name.includes(text) || u.email.includes(text)))
        .slice(0, limit).map((u) => ({ id: u.id, name: u.name, email: u.email, color: u.color })),
      // extra (requested): comment hits for MCP `search` scope=comments
      comments: activities.filter((a) => a.type === 'comment' && myProjects.includes(a.projectId) && a.comment!.body.toLowerCase().includes(text))
        .slice(0, limit).map((a) => ({ id: a.id, taskId: a.taskId, projectId: a.projectId, taskTitle: tasks.find((t) => t.id === a.taskId)?.title ?? null, body: a.comment!.body, actorId: a.actorId, createdAt: a.createdAt })),
    });
  }
  if ((m = is('GET', '/users'))) {
    const text = q.get('q')?.toLowerCase();
    return ok({ items: users.filter((u) => !text || u.name.includes(text) || u.email.includes(text)).map((u) => ({ ...userBrief(u.id), email: u.email, projectCount: members.filter((x) => x.userId === u.id).length })) });
  }
  if ((m = is('POST', '/projects'))) {
    if (me.workspaceRole !== 'admin') throw new HttpErr(403, 'PERMISSION_DENIED', '워크스페이스 관리자만 할 수 있어요');
    if (!body.name || !body.startDate || !body.endDate || !/^#[0-9A-Fa-f]{6}$/.test(body.color ?? '')) throw new HttpErr(400, 'VALIDATION_ERROR', '입력값을 확인해 주세요');
    if (body.startDate > body.endDate) throw new HttpErr(400, 'VALIDATION_ERROR', '종료일이 시작일보다 빨라요');
    const list: { userId: string; role: Role }[] = body.members ?? [];
    if (list.some((x) => !users.some((u) => u.id === x.userId))) throw new HttpErr(400, 'VALIDATION_ERROR', '워크스페이스에 없는 팀원이 있어요');
    const id = `p${100 + projects.length}`;
    projects.push({ id, name: body.name, mark: body.mark ?? body.name.slice(0, 1), color: body.color, description: body.description ?? '', startDate: body.startDate, endDate: body.endDate });
    members.push({ projectId: id, userId: me.id, email: me.email, role: 'admin' });
    for (const x of list.filter((x) => x.userId !== me.id)) members.push({ projectId: id, userId: x.userId, email: userById(x.userId)!.email, role: x.role });
    return ok(projectView(projects.at(-1)!, me.id), 201);
  }
  if ((m = is('POST', '/projects/:pid/members'))) {
    const { role } = membership(m.pid, me.id);
    need(role, 'member.invite');
    const u = userById(body.userId);
    if (!u) throw notFound('사용자');
    if (members.some((x) => x.projectId === m!.pid && x.userId === u.id)) throw new HttpErr(409, 'ALREADY_MEMBER', '이미 프로젝트 멤버예요');
    const mm: MMember = { projectId: m.pid, userId: u.id, email: u.email, role: body.role };
    members.push(mm);
    return ok(memberView(mm), 201);
  }
  if ((m = is('POST', '/tasks/:tid/checklist'))) {
    const { t, role } = taskWithAccess(m.tid, me.id);
    need(role, 'task.checklist');
    if (!(t.assigneeId === me.id || t.participantIds.includes(me.id))) need(role, 'task.editAll');
    if (!body.text) throw new HttpErr(400, 'VALIDATION_ERROR', '항목 내용을 입력해 주세요');
    const item = { id: `c${5000 + t.checklist.length}${t.id}`, taskId: t.id, text: body.text, done: false, dueDate: body.dueDate ?? t.endDate, assigneeId: body.assigneeId ?? t.assigneeId, order: t.checklist.length + 1, doneAt: null, doneBy: null };
    t.checklist.push(item);
    t.updatedAt = new Date().toISOString();
    const s = taskSummary(t);
    return ok({ item, task: { id: t.id, checklistDone: s.checklistDone, checklistTotal: s.checklistTotal, progress: s.progress } }, 201);
  }
  if ((m = is('POST', '/notifications'))) {
    const t = body.taskId ? taskWithAccess(body.taskId, me.id) : null;
    const pid = body.projectId ?? t?.t.projectId;
    const { role } = membership(pid, me.id);
    need(role, 'task.editAll');
    if (!members.some((x) => x.projectId === pid && x.userId === body.userId)) throw new HttpErr(400, 'VALIDATION_ERROR', '알림 받는 사람이 프로젝트 멤버가 아니에요');
    const n = { id: `n${notifications.length + 1}`, type: body.type ?? 'agent_nudge', projectId: pid, taskId: body.taskId ?? null, userId: body.userId, actorId: me.id, text: body.text, createdAt: new Date().toISOString(), readAt: null as null };
    notifications.push(n);
    return ok(n, 201);
  }

  throw new HttpErr(404, 'NOT_FOUND', `알 수 없는 API예요: ${method} ${url.pathname}`);
}
