// End-to-end smoke test against a throwaway SQLite DB (.data/smoke.db) on port 4010.
// npm run test:smoke   (builds first)
import { spawn, spawnSync } from 'node:child_process';
import { rmSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = 4010;
const BASE = `http://localhost:${PORT}/api/v1`;
const env = {
  ...process.env,
  ENV_FILE: '.env.demo',
  DATABASE_URL: 'file:../.data/smoke.db',
  PORT: String(PORT),
  AGENT_MODE: 'mock',
  DEMO_TODAY: '2026-12-06',
  LOG_LEVEL: 'warn',
  LOG_PRETTY: 'false',
};
mkdirSync(resolve(root, '.data'), { recursive: true });
for (const f of ['smoke.db', 'smoke.db-wal', 'smoke.db-shm', 'smoke.db-journal']) rmSync(resolve(root, '.data', f), { force: true });
const sh = (args) => {
  const r = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', args, { cwd: root, env, stdio: 'pipe', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(r.stdout?.toString(), r.stderr?.toString());
    process.exit(1);
  }
};
sh(['prisma', 'migrate', 'deploy']);
sh(['tsx', 'prisma/seed.ts']);

const server = spawn(process.execPath, ['dist/main.js'], { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
const failures = [];
const check = (name, cond, extra) => {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}`, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : '');
  }
};

async function api(method, path, { token, body, headers = {}, cookie } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}
const login = async (email) => (await api('POST', '/auth/login', { body: { email, password: 'mento1234' } })).json.accessToken;

try {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE + '/health')).ok) break;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }

  console.log('auth');
  const bad = await api('POST', '/auth/login', { body: { email: 'haneul@example.com', password: 'wrong' } });
  check('wrong password → 401 INVALID_CREDENTIALS', bad.status === 401 && bad.json.error.code === 'INVALID_CREDENTIALS', bad.json);
  const lr = await api('POST', '/auth/login', { body: { email: ' Haneul@Example.com ', password: 'mento1234', remember: true } });
  check('login (email trimmed + lowercased)', lr.status === 200 && lr.json.accessToken && lr.json.user.name === '김하늘', lr.json);
  const token = lr.json.accessToken;
  const cookie = lr.headers.get('set-cookie')?.split(';')[0];
  check('refresh cookie set (HttpOnly)', !!cookie && /HttpOnly/i.test(lr.headers.get('set-cookie')));
  const rf = await api('POST', '/auth/refresh', { cookie });
  check('refresh → new access token', rf.status === 200 && !!rf.json.accessToken, rf.json);
  const rf2 = await api('POST', '/auth/refresh', { cookie });
  check('reused (rotated) refresh token → 401 REFRESH_INVALID', rf2.status === 401 && rf2.json.error.code === 'REFRESH_INVALID', rf2.json);
  const noTok = await api('GET', '/me');
  check('no token → 401 UNAUTHENTICATED', noTok.status === 401 && noTok.json.error.code === 'UNAUTHENTICATED');
  const me = await api('GET', '/me', { token });
  check('GET /me workspace admin', me.status === 200 && me.json.workspace.myRole === 'admin', me.json);

  console.log('projects');
  const projects = await api('GET', '/projects', { token });
  const p1 = projects.json.items.find((p) => p.name === '모바일 앱 리뉴얼');
  check('project list: 5 projects, 모바일 앱 리뉴얼 first (most recent)', projects.json.items.length === 5 && projects.json.items[0].id === p1?.id, projects.json.items.map((p) => p.name));
  check('p1 myRole admin, 6 members, 48 tasks', p1.myRole === 'admin' && p1.memberCount === 6 && p1.taskCount === 48, p1);

  const dash = await api('GET', `/projects/${p1.id}/dashboard`, { token });
  const s = dash.json.stats;
  check('dashboard stats 48/21/17/4 · 44% · delayed 2 · dueToday 1', s.total === 48 && s.done === 21 && s.progress === 17 && s.review === 4 && s.todo === 10 && s.donePercent === 44 && s.delayed === 2 && s.dueToday === 1, s);
  check('dashboard period "12월 1주차"', dash.json.period.label === '12월 1주차' && dash.json.period.weekStart === '2026-11-30', dash.json.period);
  const mp = Object.fromEntries(dash.json.memberProgress.map((m) => [m.name, m.progress]));
  check('member progress 72/38/64/88/51', mp['김하늘'] === 72 && mp['박민수'] === 38 && mp['정다온'] === 64 && mp['최유진'] === 88 && mp['이지은'] === 51, mp);
  check('upcoming (delayed or due ≤3d): 로그인 화면 개발, API 연동, QA 시나리오 작성, 대시보드 차트', dash.json.upcomingTasks.map((t) => t.title).join(',') === '로그인 화면 개발,API 연동,QA 시나리오 작성,대시보드 차트', dash.json.upcomingTasks.map((t) => t.title));

  console.log('tasks');
  const tl = await api('GET', `/projects/${p1.id}/tasks`, { token });
  const byTitle = (t) => tl.json.items.find((x) => x.title === t);
  check('task list returns 48 with total', tl.json.items.length === 48 && tl.json.total === 48);
  check('API 연동 D+2, QA 시나리오 작성 D+1', byTitle('API 연동').delayDays === 2 && byTitle('QA 시나리오 작성').delayDays === 1);
  const delayed = await api('GET', `/projects/${p1.id}/tasks?delayed=true&sort=delayDays`, { token });
  check('?delayed=true → 2 tasks sorted by delay', delayed.json.items.map((t) => t.title).join(',') === 'API 연동,QA 시나리오 작성', delayed.json.items.map((t) => t.title));
  const paged = await api('GET', `/projects/${p1.id}/tasks?limit=10`, { token });
  check('limit=10 → 10 items, total 48, nextCursor', paged.json.items.length === 10 && paged.json.total === 48 && !!paged.json.nextCursor);
  const q = await api('GET', `/projects/${p1.id}/tasks?q=${encodeURIComponent('로그인')}`, { token });
  check('?q=로그인 search', q.json.items.some((t) => t.title === '로그인 화면 개발'), q.json.items.map((t) => t.title));

  const loginTask = byTitle('로그인 화면 개발');
  const detail = await api('GET', `/tasks/${loginTask.id}`, { token });
  check('task detail with 5 checklist items, progress 60', detail.json.checklist.length === 5 && detail.json.progress === 60, detail.json.progress);

  const mv = await api('POST', `/tasks/${loginTask.id}/move`, { token, body: { status: 'review', beforeTaskId: null, afterTaskId: null } });
  check('move to review (bottom of column)', mv.status === 200 && mv.json.status === 'review', mv.json);
  const top = await api('POST', `/tasks/${loginTask.id}/move`, { token, body: { status: 'review', beforeTaskId: byTitle('디자인 시스템 정리').id } });
  const reviewCol = (await api('GET', `/projects/${p1.id}/tasks?status=review`, { token })).json.items;
  check('move above 디자인 시스템 정리 → first in review column', top.status === 200 && reviewCol[0].id === loginTask.id, reviewCol.map((t) => t.title));

  const item = detail.json.checklist.find((c) => c.text === '로그인 API 연결');
  const tg = await api('PATCH', `/tasks/${loginTask.id}/checklist/${item.id}`, { token, body: { done: true } });
  check('checklist toggle → item done, task progress 80', tg.status === 200 && tg.json.item.done && tg.json.task.progress === 80 && tg.json.task.checklistDone === 4, tg.json);
  const add = await api('POST', `/tasks/${loginTask.id}/checklist`, { token, body: { text: '접근성 점검' } });
  check('add checklist item → 4/6, progress 67', add.status === 201 && add.json.task.checklistTotal === 6 && add.json.task.progress === 67, add.json);
  const acts = await api('GET', `/tasks/${loginTask.id}/activities`, { token });
  check('activity has status_changed + checklist_done', acts.json.items.some((a) => a.type === 'status_changed') && acts.json.items.some((a) => a.type === 'checklist_done'), acts.json.items.map((a) => a.type));

  const myTasks = await api('GET', `/projects/${p1.id}/my-tasks`, { token });
  check('my-tasks returns count', myTasks.status === 200 && myTasks.json.count === myTasks.json.items.length && myTasks.json.count > 0, myTasks.json.count);
  const ms = await api('GET', `/projects/${p1.id}/milestones`, { token });
  check('milestone 릴리즈 12-14 (qa)', ms.json.items[0]?.date === '2026-12-14' && ms.json.items[0]?.group === 'qa', ms.json);

  console.log('members / schedule / permissions');
  const members = await api('GET', `/projects/${p1.id}/members`, { token });
  check('members: 6 + 1 invited, invited last', members.json.summary.memberCount === 6 && members.json.summary.invitedCount === 1 && members.json.items.at(-1).status === 'invited', members.json.summary);
  const jieun = members.json.items.find((m) => m.user?.name === '이지은');
  check('이지은 status vacation until 12-08', jieun.status === 'vacation' && jieun.vacationUntil === '2026-12-08', jieun);
  const sched = await api('GET', `/projects/${p1.id}/schedule/weekly`, { token });
  const jieunRow = sched.json.rows.find((r) => r.userId === jieun.userId);
  check('weekly schedule: 12-07 week, 이지은 vacation Mon/Tue', sched.json.weekStart === '2026-12-07' && jieunRow.cells[0].vacation && jieunRow.cells[1].vacation && !jieunRow.cells[2].vacation, jieunRow);
  const perms = await api('GET', `/projects/${p1.id}/permissions`, { token });
  check('permissions: 13 definitions, member count incl. invite', perms.json.definitions.length === 13 && perms.json.roles.find((r) => r.role === 'member').memberCount === 4, perms.json.roles);
  const save = await api('PUT', `/projects/${p1.id}/permissions`, { token, body: { matrix: { 'view.schedule': { admin: false, manager: true, member: true, viewer: false } }, baseUpdatedAt: perms.json.updatedAt } });
  check('save permissions (admin forced true)', save.status === 200 && save.json.matrix['view.schedule'].viewer === false && save.json.matrix['view.schedule'].admin === true, save.json.matrix?.['view.schedule']);
  const stale = await api('PUT', `/projects/${p1.id}/permissions`, { token, body: { matrix: { 'view.schedule': { admin: true, manager: true, member: true, viewer: true } }, baseUpdatedAt: '2026-01-01T00:00:00+09:00' } });
  check('stale baseUpdatedAt → 409 CONFLICT with latest', stale.status === 409 && stale.json.error.code === 'CONFLICT' && !!stale.json.error.details.latest, stale.json.error?.code);
  const lastAdmin = await api('PATCH', `/projects/${p1.id}/members/${me.json.user.id}`, { token, body: { role: 'manager' } });
  check('demote last admin → 422 LAST_ADMIN', lastAdmin.status === 422 && lastAdmin.json.error.code === 'LAST_ADMIN', lastAdmin.json);

  console.log('authorization');
  const viewer = await login('seojun@partner.example.com');
  const vMove = await api('POST', `/tasks/${byTitle('API 연동').id}/move`, { token: viewer, body: { status: 'done' } });
  check('viewer move → 403 PERMISSION_DENIED (task.editAll)', vMove.status === 403 && vMove.json.error.code === 'PERMISSION_DENIED' && vMove.json.error.details.permission === 'task.editAll', vMove.json);
  const vCreate = await api('POST', `/projects/${p1.id}/tasks`, { token: viewer, body: { title: 'x', label: 'qa', assigneeId: me.json.user.id, startDate: '2026-12-07', endDate: '2026-12-08' } });
  check('viewer create task → 403 task.create', vCreate.status === 403 && vCreate.json.error.details.permission === 'task.create', vCreate.json);
  const vRead = await api('GET', `/projects/${p1.id}/tasks`, { token: viewer });
  check('viewer can read tasks', vRead.status === 200);
  const vSched = await api('GET', `/projects/${p1.id}/schedule/weekly`, { token: viewer });
  check('viewer schedule after toggle off → 403 view.schedule', vSched.status === 403 && vSched.json.error.details.permission === 'view.schedule', vSched.json);
  const vMyPerms = await api('GET', `/projects/${p1.id}/me/permissions`, { token: viewer });
  check('viewer me/permissions = [view.boards]', JSON.stringify(vMyPerms.json.permissions) === '["view.boards"]', vMyPerms.json);

  const outsider = await login('minji@example.com');
  const oProj = await api('GET', `/projects/${p1.id}`, { token: outsider });
  check('non-member project → 404 NOT_FOUND', oProj.status === 404 && oProj.json.error.code === 'NOT_FOUND', oProj.json);
  const oTask = await api('GET', `/tasks/${loginTask.id}`, { token: outsider });
  check('non-member task → 404', oTask.status === 404, oTask.json);
  const oTasks = await api('GET', `/projects/${p1.id}/tasks`, { token: outsider });
  check('non-member task list → 404', oTasks.status === 404);
  const oCreate = await api('POST', '/projects', { token: outsider, body: { name: 'x', startDate: '2026-12-01', endDate: '2026-12-02', color: '#6366F1' } });
  check('non-admin create project → 403', oCreate.status === 403, oCreate.json);

  const member = await login('daon@example.com'); // 정다온, member, owns 로그인 화면 개발
  const ownMove = await api('POST', `/tasks/${loginTask.id}/move`, { token: member, body: { status: 'progress' } });
  check('member moves own task (editOwn)', ownMove.status === 200, ownMove.json);
  const otherMove = await api('POST', `/tasks/${byTitle('알림 서버 구축').id}/move`, { token: member, body: { status: 'progress' } });
  check('member moves other task → 403 task.editAll', otherMove.status === 403 && otherMove.json.error.details.permission === 'task.editAll', otherMove.json);
  const minsu = await login('minsu@example.com'); // assignee of the checklist item, also participant
  const own = await api('PATCH', `/tasks/${loginTask.id}/checklist/${item.id}`, { token: minsu, body: { done: false } });
  check('item assignee can toggle own item', own.status === 200 && own.json.task.progress === 50, own.json);

  console.log('create project / task');
  const np = await api('POST', '/projects', { token, body: { name: 'smoke project', startDate: '2026-12-14', endDate: '2027-02-26', color: '#0EA5E9', members: [{ userId: me.json.user.id, role: 'member' }] } });
  check('create project: creator forced admin, listed first', np.status === 201 && np.json.myRole === 'admin' && (await api('GET', '/projects', { token })).json.items[0].id === np.json.id, np.json);
  const dup = await api('POST', '/projects', { token, body: { name: 'x', startDate: '2026-12-14', endDate: '2026-12-01', color: '#0EA5E9' } });
  check('endDate < startDate → 400 VALIDATION_ERROR with field', dup.status === 400 && dup.json.error.details.some((d) => d.field === 'endDate'), dup.json);
  const nt = await api('POST', `/projects/${p1.id}/tasks`, { token, body: { title: '결제 화면 개발', label: 'front', assigneeId: me.json.user.id, startDate: '2026-12-09', endDate: '2026-12-12', checklist: [{ text: 'UI 마크업' }] } });
  check('create task → group dev, checklist default due/assignee', nt.status === 201 && nt.json.group === 'dev' && nt.json.checklist[0].dueDate === '2026-12-12', nt.json);

  console.log('agent (mock)');
  const am = await api('POST', `/projects/${p1.id}/agent/messages`, { token, body: { content: '이번 주 지연된 task 알려줘' } });
  check('agent reply: 2 delayed cards + 2 actions (objects)', am.status === 200 && am.json.reply.tasks.length === 2 && am.json.reply.actions.length === 2 && !!am.json.reply.actions[0].id, am.json);
  const proposal = am.json.reply.actions.find((a) => a.type === 'propose_reschedule');
  const preview = await api('POST', `/projects/${p1.id}/agent/actions/${proposal.id}`, { token, body: { confirm: false } });
  check('reschedule preview → needs_confirmation + changes', preview.json.status === 'needs_confirmation' && preview.json.changes.length > 0, preview.json);
  const apply = await api('POST', `/projects/${p1.id}/agent/actions/${proposal.id}`, { token, body: { confirm: true } });
  check('reschedule apply → done', apply.json.status === 'done', apply.json);
  const hist = await api('GET', `/projects/${p1.id}/agent/messages`, { token });
  check('agent history stored (oldest first)', hist.json.items.length >= 3 && hist.json.items[0].role === 'user', hist.json.items.map((m) => m.role));
  const sseRes = await fetch(`${BASE}/projects/${p1.id}/agent/messages`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify({ content: '진행 현황 요약해줘' }) });
  const sseText = await sseRes.text();
  check('agent SSE: user_message, delta, done', /event: user_message/.test(sseText) && /event: delta/.test(sseText) && /event: done/.test(sseText), sseText.slice(0, 300));

  console.log('misc');
  const notif = await api('GET', '/notifications', { token: minsu });
  check('daily job created task_delayed for 박민수', notif.json.items.some((n) => n.type === 'task_delayed'), notif.json.items.map((n) => n.type));
  const search = await api('GET', `/search?q=${encodeURIComponent('로그인')}`, { token });
  check('search tasks + users', search.status === 200 && search.json.tasks.length > 0, search.json);
  const llm = await api('GET', '/settings/llm', { token });
  check('LLM settings empty (baseUrl null)', llm.status === 200 && llm.json.chat.baseUrl === null, llm.json);
  const llmSave = await api('PUT', '/settings/llm', { token, body: { chat: { baseUrl: 'http://localhost:11434/v1/', apiKey: 'sk-test-1234abcd', model: 'llama3' }, embedding: { sameAsChat: true, model: 'nomic-embed-text' }, baseUpdatedAt: null } });
  check('LLM save: key hidden, last4 only, trailing slash removed', llmSave.status === 200 && llmSave.json.chat.apiKeyLast4 === 'abcd' && !JSON.stringify(llmSave.json).includes('sk-test') && llmSave.json.chat.baseUrl === 'http://localhost:11434/v1', llmSave.json);
  const ssrf = await api('POST', '/settings/llm/test', { token, body: { target: 'chat', baseUrl: 'http://169.254.169.254/latest', model: 'x' } });
  check('SSRF: metadata address blocked', ssrf.status === 200 && ssrf.json.ok === false && ssrf.json.error.code === 'BLOCKED_HOST', ssrf.json);
  const internalNo = await api('GET', '/internal/llm-config');
  check('internal endpoint without token → 401', internalNo.status === 401);
  const internalOk = await api('GET', '/internal/llm-config', { headers: { 'x-internal-token': 'mento-demo-internal-token' } });
  check('internal endpoint returns decrypted key', internalOk.status === 200 && internalOk.json.chat.apiKey === 'sk-test-1234abcd', internalOk.json?.chat);
  console.log('mcp extras');
  const ov = await api('GET', `/projects/${p1.id}/overview`, { token });
  check('overview shape (period/progress/counts/onVacation)', ov.status === 200 && typeof ov.json.period.elapsedPercent === 'number' && typeof ov.json.progress === 'number' && ov.json.counts.total === 49 && ov.json.onVacation.some((v) => v.name === '이지은') && ov.json.milestones[0]?.daysLeft === 8, ov.json && { period: ov.json.period, counts: ov.json.counts, onVacation: ov.json.onVacation, ms: ov.json.milestones });
  const sorted = await api('GET', `/projects/${p1.id}/tasks?sort=delay&delayed=true`, { token });
  check('sort=delay alias', sorted.status === 200 && sorted.json.items[0]?.delayDays >= (sorted.json.items[1]?.delayDays ?? 0), sorted.json.items?.map((t) => t.delayDays));
  const prio = await api('GET', `/projects/${p1.id}/tasks?sort=priority&limit=5`, { token });
  check('sort=priority + limit', prio.status === 200 && prio.json.items.length === 5 && prio.json.items[0].priority === 'high', prio.json.items?.map((t) => t.priority));
  const mem2 = await api('GET', `/projects/${p1.id}/members`, { token });
  const mrow = mem2.json.items.find((m) => m.userId);
  check('members carry taskCount/progress/delayedCount', typeof mrow.taskCount === 'number' && typeof mrow.progress === 'number' && typeof mrow.delayedCount === 'number', mrow);
  const jstat = await api('GET', `/projects/${p1.id}/members/${jieun.userId}/status`, { token });
  check('member status: range 12-07~12-11, vacation, weekday days', jstat.status === 200 && jstat.json.range.from === '2026-12-07' && jstat.json.range.to === '2026-12-11' && jstat.json.vacation?.until === '2026-12-08' && jstat.json.days.length === 5 && jstat.json.days[0].vacation && jstat.json.heavyThreshold === 4, jstat.json && { range: jstat.json.range, vacation: jstat.json.vacation, days: jstat.json.days });
  const pacts = await api('GET', `/projects/${p1.id}/activities?since=2026-11-01&types=status_changed&limit=5`, { token });
  check('project activities: total + from/to', pacts.status === 200 && typeof pacts.json.total === 'number' && pacts.json.items.every((a) => a.type === 'status_changed') && 'from' in (pacts.json.items[0] ?? { from: 1 }), pacts.json);
  const trend = await api('GET', `/projects/${p1.id}/progress-trend?weeks=4`, { token });
  check('progress-trend: 4 weeks ending this week', trend.status === 200 && trend.json.weeks.length === 4 && trend.json.weeks[3].weekStart === '2026-11-30' && trend.json.weeks.some((w) => w.doneChecklistItems > 0), trend.json);
  const plist = await api('GET', '/projects', { token });
  check('project list carries progress', plist.json.items.every((p) => typeof p.progress === 'number'), plist.json.items.map((p) => p.progress));
  const nudge = await api('POST', '/notifications', { token, body: { taskId: byTitle('API 연동').id, userId: byTitle('API 연동').assigneeId, type: 'agent_nudge', text: '진행 상황 공유 부탁해요' } });
  check('POST /notifications agent_nudge → 201', nudge.status === 201 && nudge.json.type === 'agent_nudge', nudge.json);
  const nudgeV = await api('POST', '/notifications', { token: viewer, body: { projectId: p1.id, userId: me.json.user.id, text: 'x' } });
  check('viewer POST /notifications → 403 task.editAll', nudgeV.status === 403 && nudgeV.json.error.details.permission === 'task.editAll', nudgeV.json);
  const sc = await api('GET', `/search?q=${encodeURIComponent('결제 오류')}`, { token });
  check('search comments: 결제 오류', sc.json.comments?.some((c) => c.body.includes('결제 오류')), sc.json.comments);
  const ci = await api('GET', `/checklist-items/${item.id}`, { token });
  check('GET /checklist-items/{id}', ci.status === 200 && ci.json.taskId === loginTask.id && ci.json.projectId === p1.id, ci.json);
  const ciO = await api('GET', `/checklist-items/${item.id}`, { token: outsider });
  check('checklist item non-member → 404', ciO.status === 404, ciO.json);
  const viaMove = await api('POST', `/tasks/${loginTask.id}/move`, { token, body: { status: 'review' }, headers: { 'x-mento-via': 'agent' } });
  const viaActs = await api('GET', `/tasks/${loginTask.id}/activities?limit=1`, { token });
  check('X-Mento-Via: agent → "Agent(김하늘 요청)"', viaMove.status === 200 && viaActs.json.items[0].text.startsWith('Agent(김하늘 요청)') && viaActs.json.items[0].actorKind === 'agent', viaActs.json.items[0]);
  const internalBearer = await api('GET', '/internal/llm-config', { headers: { authorization: 'Bearer mento-demo-internal-token' } });
  check('internal llm-config with Bearer INTERNAL_TOKEN', internalBearer.status === 200 && internalBearer.json.chat.model === 'llama3', internalBearer.json?.chat);
  check('LLM save returns settings key', !!llmSave.json.settings?.chat && llmSave.json.reindex.required === false, llmSave.json.settings);

  console.log('task search (Qdrant down → SQLite keyword)');
  const ts1 = await api('GET', `/projects/${p1.id}/tasks/search?q=${encodeURIComponent('결제 오류')}`, { token });
  check('search 결제 오류 → API 연동 first, comment match', ts1.status === 200 && ts1.json.mode === 'keyword' && ts1.json.items[0]?.task.title === 'API 연동' && ts1.json.items[0].matches.some((m) => m.field === 'comment' && m.activityId), ts1.json.items?.slice(0, 3).map((i) => [i.task.title, i.matches]));
  const ts2 = await api('GET', `/projects/${p1.id}/tasks/search?q=${encodeURIComponent('결제')}&source=tasks`, { token });
  check('source=tasks → no comment matches', ts2.status === 200 && ts2.json.items.every((i) => i.matches.every((m) => m.field !== 'comment')), ts2.json.items?.map((i) => i.matches.map((m) => m.field)));
  const ts3 = await api('GET', `/projects/${p1.id}/tasks/search?q=${encodeURIComponent('결제')}`, { token: outsider });
  check('task search non-member → 404', ts3.status === 404);
  const hl = ts1.json.items[0]?.matches[0];
  check('highlights point at the query in snippet', !!hl && hl.highlights.length > 0 && hl.highlights.every(([a, b]) => b > a && b <= hl.snippet.length), hl);
  const ssGet = await api('GET', '/settings/search', { token });
  check('GET /settings/search shape', ssGet.status === 200 && ssGet.json.qdrant.collection === 'mento_tasks' && ssGet.json.search.defaultMode === 'hybrid' && typeof ssGet.json.index.counts.sparseOnly === 'number' && ssGet.json.updatedAt === null, ssGet.json);
  const ssPutM = await api('PUT', '/settings/search', { token: member, body: { ...ssGet.json, qdrant: { url: 'http://localhost:6333', collection: 'mento_tasks' }, baseUpdatedAt: null } });
  check('PUT /settings/search non-admin → 403', ssPutM.status === 403, ssPutM.json);
  const ssPut = await api('PUT', '/settings/search', { token, body: { qdrant: { url: 'http://localhost:6333', apiKey: 'qdrant-key-9876', collection: 'mento_tasks' }, search: { ...ssGet.json.search, candidates: 60 }, baseUpdatedAt: null } });
  check('PUT /settings/search → settings + reindex, key last4 only', ssPut.status === 200 && ssPut.json.settings.qdrant.apiKeyLast4 === '9876' && !JSON.stringify(ssPut.json).includes('qdrant-key') && ssPut.json.reindex.required === true && !!ssPut.json.reindex.jobId, ssPut.json);
  const ssStale = await api('PUT', '/settings/search', { token, body: { qdrant: { url: 'http://localhost:6333', collection: 'mento_tasks' }, search: ssGet.json.search, baseUpdatedAt: null } });
  check('PUT /settings/search stale → 409', ssStale.status === 409, ssStale.json);
  const job = await api('GET', `/settings/search/reindex/${ssPut.json.reindex.jobId}`, { token });
  check('reindex job status readable', job.status === 200 && ['queued', 'running', 'done', 'failed'].includes(job.json.status), job.json);
  const sst = await api('POST', '/settings/search/test', { token, body: { url: 'http://localhost:6399' } });
  check('search test (nothing listening) → ok:false NETWORK', sst.status === 200 && sst.json.ok === false && sst.json.error.code === 'NETWORK', sst.json);

  console.log('conversations / memories (mock agent)');
  const c1 = await api('POST', `/projects/${p1.id}/agent/conversations`, { token, body: {} });
  check('create conversation', c1.status === 201 && c1.json.title === '새 대화', c1.json);
  const cm = await api('POST', `/projects/${p1.id}/agent/conversations/${c1.json.id}/messages`, { token, body: { content: '이번 주 지연된 task 알려줘' } });
  check('message into conversation; title from first question', cm.status === 200 && cm.json.reply.conversationId === c1.json.id, cm.json);
  const clist = await api('GET', `/projects/${p1.id}/agent/conversations`, { token });
  check('conversation list: titled, most recent first', clist.json.items[0].id === c1.json.id && clist.json.items[0].title === '이번 주 지연된 task 알려줘', clist.json.items);
  const cOther = await api('GET', `/projects/${p1.id}/agent/conversations/${c1.json.id}/messages`, { token: minsu });
  check("another user's conversation → 404", cOther.status === 404, cOther.json);
  const memList = await api('GET', '/agent/memories', { token });
  check('memories list shape', memList.status === 200 && Array.isArray(memList.json.items) && typeof memList.json.counts.all === 'number', memList.json);
  const agS = await api('GET', '/settings/agent', { token });
  check('GET /settings/agent', agS.status === 200 && agS.json.memoryEnabled === true && agS.json.updatedAt === null, agS.json);
  const agP = await api('PUT', '/settings/agent', { token, body: { memoryEnabled: false, baseUpdatedAt: null } });
  const agP2 = await api('PUT', '/settings/agent', { token, body: { memoryEnabled: true, baseUpdatedAt: null } });
  check('PUT /settings/agent then stale → 409', agP.status === 200 && agP.json.memoryEnabled === false && agP2.status === 409, [agP.json, agP2.json]);
  const agM = await api('PUT', '/settings/agent', { token: member, body: { memoryEnabled: true, baseUpdatedAt: agP.json.updatedAt } });
  check('PUT /settings/agent non-admin → 403', agM.status === 403);

  console.log('round 3: actions / SSE done / include=checklist / nudge prefix / mock chips');
  const cr = await api('POST', `/projects/${p1.id}/agent/conversations`, { token, body: {} });
  const delayedMsg = await api('POST', `/projects/${p1.id}/agent/conversations/${cr.json.id}/messages`, { token, body: { content: '지연된 task 알려줘' } });
  check('JSON send carries conversation{id,title,lastMessageAt} + usedMemoryIds', delayedMsg.json.conversation?.id === cr.json.id && delayedMsg.json.conversation.title === '지연된 task 알려줘' && Array.isArray(delayedMsg.json.reply.usedMemoryIds), delayedMsg.json.conversation);
  const notifyA = delayedMsg.json.reply.actions.find((a) => a.type === 'notify_assignees');
  const reschedA = delayedMsg.json.reply.actions.find((a) => a.type === 'propose_reschedule');
  const nBefore = (await api('GET', '/notifications', { token: minsu })).json.items.filter((n) => n.type === 'agent_nudge').length;
  const nPrev = await api('POST', `/projects/${p1.id}/agent/actions/${notifyA.id}`, { token, body: { confirm: false } });
  const nMid = (await api('GET', '/notifications', { token: minsu })).json.items.filter((n) => n.type === 'agent_nudge').length;
  check('mock notify confirm:false → 200 needs_confirmation, nothing sent', nPrev.status === 200 && nPrev.json.status === 'needs_confirmation' && nMid === nBefore, [nPrev.status, nPrev.json.status, nBefore, nMid]);
  const nOk = await api('POST', `/projects/${p1.id}/agent/actions/${notifyA.id}`, { token, body: { confirm: true } });
  const nAfter = (await api('GET', '/notifications', { token: minsu })).json.items.filter((n) => n.type === 'agent_nudge');
  check('mock notify confirm:true → done, nudge sent with Agent prefix', nOk.status === 200 && nOk.json.status === 'done' && nAfter.length > nBefore && nAfter[0].text.startsWith('Agent(김하늘 요청)'), [nOk.json.status, nAfter[0]?.text]);
  const nAgain = await api('POST', `/projects/${p1.id}/agent/actions/${notifyA.id}`, { token, body: { confirm: true } });
  check('applied action again → 409', nAgain.status === 409, nAgain.json);
  const cancel = await api('POST', `/projects/${p1.id}/agent/actions/${reschedA.id}`, { token, body: { cancel: true } });
  check('cancel:true → 200 cancelled', cancel.status === 200 && cancel.json.status === 'cancelled', cancel.json);
  const afterCancel = await api('POST', `/projects/${p1.id}/agent/actions/${reschedA.id}`, { token, body: { confirm: true } });
  check('cancelled action → 409', afterCancel.status === 409, afterCancel.json);
  const histR = await api('GET', `/projects/${p1.id}/agent/conversations/${cr.json.id}/messages`, { token });
  const stored = histR.json.items.flatMap((m) => m.actions).find((a) => a.id === reschedA.id);
  check('history shows action status cancelled after reload', stored?.status === 'cancelled', stored);
  const sse3 = await fetch(`${BASE}/projects/${p1.id}/agent/conversations/${cr.json.id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify({ content: '진행 현황 요약해줘' }) });
  const sse3Text = await sse3.text();
  const doneData = JSON.parse(/event: done\ndata: (.*)\n/.exec(sse3Text)?.[1] ?? 'null');
  const evOrder = [...sse3Text.matchAll(/event: (\w+)/g)].map((m) => m[1]);
  check('mock SSE: tool running/done before delta', evOrder[0] === 'user_message' && evOrder[1] === 'tool' && evOrder[2] === 'tool' && evOrder.includes('delta') && evOrder.at(-1) === 'done', evOrder);
  check('SSE done = {message, conversation} (+ message fields spread)', doneData?.message?.id && doneData.conversation?.id === cr.json.id && doneData.conversation.title && doneData.id === doneData.message.id && Array.isArray(doneData.message.usedMemoryIds), doneData && { keys: Object.keys(doneData), conversation: doneData.conversation });
  const vConv = await api('POST', `/projects/${p1.id}/agent/conversations`, { token: viewer, body: {} });
  const vMsg = await api('POST', `/projects/${p1.id}/agent/conversations/${vConv.json.id}/messages`, { token: viewer, body: { content: '지연된 task 알려줘' } });
  check('viewer (no task.editAll) gets delayed cards but no chips', vMsg.status === 200 && vMsg.json.reply.tasks.length > 0 && vMsg.json.reply.actions.length === 0, vMsg.json.reply);
  const withCl = await api('GET', `/projects/${p1.id}/tasks?include=checklist`, { token });
  const lt = withCl.json.items.find((t) => t.id === loginTask.id);
  check('include=checklist: ordered items per task', lt?.checklist?.length === lt?.checklistTotal && lt.checklist.every((c, i, a) => !i || a[i - 1].order <= c.order) && 'text' in lt.checklist[0] && 'done' in lt.checklist[0], lt?.checklist);
  check('without include → no checklist array', !('checklist' in tl.json.items[0]));
  const emptyQ = await api('GET', `/projects/${p1.id}/tasks?q=`, { token });
  check('empty q → no filter (200, all tasks)', emptyQ.status === 200 && emptyQ.json.total >= 48, emptyQ.json);
  const viaNudge = await api('POST', '/notifications', { token, headers: { 'x-mento-via': 'agent' }, body: { taskId: byTitle('API 연동').id, userId: byTitle('API 연동').assigneeId, type: 'agent_nudge', text: '확인 부탁해요' } });
  check('POST /notifications via agent → "Agent(김하늘 요청): …"', viaNudge.status === 201 && viaNudge.json.text === 'Agent(김하늘 요청): 확인 부탁해요', viaNudge.json);
  check('POST /notifications as user → text unchanged', nudge.json.text === '진행 상황 공유 부탁해요', nudge.json.text);

  console.log('round 3: P2');
  const wm = await api('GET', '/members', { token });
  const wmJ = wm.json.items.find((m) => m.user.name === '이지은');
  check('GET /members: deduped users with per-project roles', wm.status === 200 && new Set(wm.json.items.map((m) => m.user.id)).size === wm.json.items.length && wm.json.items.some((m) => m.projects.length > 1) && wmJ?.status === 'vacation', wm.json.items.slice(0, 2));
  const convGet = await api('GET', `/agent/conversations/${cr.json.id}`, { token });
  const convOther = await api('GET', `/agent/conversations/${cr.json.id}`, { token: minsu });
  check('GET /agent/conversations/{id}: own 200, other 404', convGet.status === 200 && convGet.json.title === '지연된 task 알려줘' && convOther.status === 404, [convGet.json, convOther.status]);
  const msr = await api('GET', `/agent/memories/search?q=${encodeURIComponent('간트')}`, { token });
  check('memory search has counts + nextCursor null', msr.status === 200 && typeof msr.json.counts?.all === 'number' && msr.json.nextCursor === null, msr.json);
  const mIds = await api('GET', '/agent/memories?ids=nope1,nope2', { token });
  check('memories ?ids= unknown → empty items', mIds.status === 200 && mIds.json.items.length === 0, mIds.json);
  const lt7 = await api('POST', '/settings/llm/test', { token, body: { target: 'embedding', sameAsChat: true, baseUrl: 'http://169.254.169.254/x', model: 'e' } });
  check('LLM test: spec input (baseUrl used for sameAsChat embedding)', lt7.status === 200 && lt7.json.ok === false && lt7.json.error.code === 'BLOCKED_HOST', lt7.json);
  const cors = await fetch(`${BASE}/health`, { headers: { origin: 'http://localhost:5175' } });
  check('CORS allows localhost:5175', cors.headers.get('access-control-allow-origin') === 'http://localhost:5175', cors.headers.get('access-control-allow-origin'));

  const oa = await fetch(`${BASE}/openapi.json`);
  const oaj = await oa.json();
  check('openapi.json served (3.1, >50 paths)', oa.ok && oaj.openapi === '3.1.0' && Object.keys(oaj.paths).length > 50, Object.keys(oaj.paths ?? {}).length);
} catch (e) {
  failures.push(String(e?.stack ?? e));
  console.error(e);
} finally {
  server.kill();
}
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
