/**
 * E2E against the real backend (MOCK_BACKEND off). Logs in the seed accounts itself.
 *   E2E_PASSWORD=<seed password> npx tsx test/e2e-backend.ts
 * Env: BACKEND_URL (default http://localhost:4000/api/v1), MCP_URL (default http://localhost:4200/mcp), E2E_OUT (UTF-8 report file)
 * Mutates demo data (applies one reschedule, sends one notification): run `npm run demo:reset` in mento-backend afterwards if needed.
 */
import { writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const B = process.env.BACKEND_URL ?? 'http://localhost:4000/api/v1';
const MCP = process.env.MCP_URL ?? 'http://localhost:4200/mcp';
const PASSWORD = process.env.E2E_PASSWORD;
if (!PASSWORD) throw new Error('E2E_PASSWORD is required');

const out: string[] = [];
let passed = 0;
let failed = 0;
const say = (s: string) => { out.push(s); console.log(s); };
function check(name: string, cond: unknown, info?: unknown) {
  if (cond) { passed++; say(`  ✓ ${name}`); }
  else { failed++; say(`  ✗ ${name} ${info !== undefined ? JSON.stringify(info).slice(0, 700) : ''}`); }
}

async function login(email: string) {
  const r = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) });
  const b: any = await r.json();
  if (!r.ok) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(b)}`);
  return b.accessToken as string;
}
async function api(token: string, path: string) {
  const r = await fetch(B + path, { headers: { Authorization: `Bearer ${token}` } });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}
async function connect(token: string, project: string, extra: Record<string, string> = {}) {
  const c = new Client({ name: 'mento-e2e', version: '0.0.1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(MCP), { requestInit: { headers: { Authorization: `Bearer ${token}`, 'X-Mento-Project': project, 'X-Request-Id': `e2e-${Date.now()}`, ...extra } } }));
  return c;
}
async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
  const r: any = await c.callTool({ name, arguments: args });
  return { isError: !!r.isError, data: r.structuredContent ?? (() => { try { return JSON.parse(r.content?.[0]?.text); } catch { return r.content?.[0]?.text; } })(), text: r.content?.[0]?.text ?? '' };
}

async function main() {
  const [admin, viewer, member, outsider] = await Promise.all(['haneul@example.com', 'seojun@partner.example.com', 'daon@example.com', 'minji@example.com'].map(login));
  const projects = (await api(admin, '/projects')).body.items as any[];
  const p1 = projects.find((p) => p.name === '모바일 앱 리뉴얼');
  say(`backend=${B} mcp=${MCP} p1=${p1.id}`);
  const a = await connect(admin, p1.id);

  say('\nread tools (admin, real data)');
  const ctx = await call(a, 'get_context');
  check('get_context: 2026-12-06, 김하늘 admin, p1', ctx.data?.today === '2026-12-06' && ctx.data.user?.name === '김하늘' && ctx.data.user.role === 'admin' && ctx.data.project?.name === '모바일 앱 리뉴얼', ctx.data);
  const ov = await call(a, 'get_project_overview');
  check('overview: 48 tasks, delayed 2 (API 연동 D+2, QA 시나리오 작성 D+1)', !ov.isError && ov.data.counts.total === 48 && ov.data.delayedCount === 2 && ov.data.delayedTasks.map((t: any) => `${t.title} ${t.badge}`).join(',') === 'API 연동 D+2,QA 시나리오 작성 D+1', ov.isError ? ov.text : { counts: ov.data.counts, delayed: ov.data.delayedTasks?.map((t: any) => `${t.title} ${t.badge}`) });
  check('overview: milestone 릴리즈 2026-12-14', !ov.isError && ov.data.milestones.some((m: any) => m.name === '릴리즈' && m.date === '2026-12-14'), ov.data?.milestones);
  check('overview: delayed task assignee names resolved', !ov.isError && ov.data.delayedTasks.every((t: any) => t.assignee?.name), ov.data?.delayedTasks?.map((t: any) => t.assignee));
  say(`    progress=${ov.data?.progress} overloaded=${JSON.stringify(ov.data?.overloadedMembers)} vacation=${JSON.stringify(ov.data?.onVacation)}`);

  const delayed = await call(a, 'search_tasks', { delayed: true });
  check('search_tasks(delayed): total 2', !delayed.isError && delayed.data.total === 2, delayed.isError ? delayed.text : delayed.data.items.map((t: any) => t.title));
  const pg1 = await call(a, 'search_tasks', { limit: 5 });
  check('search_tasks paging: 5 items, total 48, opaque nextCursor', !pg1.isError && pg1.data.items.length === 5 && pg1.data.total === 48 && typeof pg1.data.nextCursor === 'string', pg1.isError ? pg1.text : { n: pg1.data.items.length, total: pg1.data.total, next: pg1.data.nextCursor });
  if (pg1.data?.nextCursor) {
    const pg2 = await call(a, 'search_tasks', { limit: 5, cursor: pg1.data.nextCursor });
    check('search_tasks page 2 differs', !pg2.isError && pg2.data.items[0]?.id !== pg1.data.items[0]?.id && pg2.data.items.length === 5, pg2.isError ? pg2.text : pg2.data.items.map((t: any) => t.title));
  }
  const byName = await call(a, 'search_tasks', { assignee: '박민수', status: ['progress'] });
  check('search_tasks(assignee 박민수, progress)', !byName.isError && byName.data.total > 0 && byName.data.items.every((t: any) => t.assignee.name === '박민수'), byName.isError ? byName.text : byName.data.items.map((t: any) => `${t.title}/${t.assignee?.name}`));
  const hq = await call(a, 'search_tasks', { query: '결제', assignee: '박민수', delayed: true });
  check('search_tasks(query 결제 + 박민수 + delayed) → hybrid path, mode passthrough', !hq.isError && ['keyword', 'hybrid', 'semantic'].includes(hq.data.mode) && hq.data.items.every((t: any) => t.isDelayed && t.assignee.name === '박민수'), hq.isError ? hq.text : { mode: hq.data.mode, items: hq.data.items.map((t: any) => t.title) });
  say(`    hybrid: mode=${hq.data?.mode} items=${JSON.stringify(hq.data?.items?.map((t: any) => ({ title: t.title, sources: t.sources, fields: t.matches?.map((m: any) => m.field) })))}`);
  const se = await call(a, 'search', { query: '결제' });
  check('search(결제): mode + items[{task, matches[{field, snippet}]}]', !se.isError && se.data.mode && se.data.items.length > 0 && se.data.items.every((x: any) => x.task?.title && x.matches.every((m: any) => m.field && typeof m.snippet === 'string')), se.isError ? se.text : se.data);
  say(`    search: mode=${se.data?.mode} ${JSON.stringify(se.data?.items?.slice(0, 3).map((x: any) => ({ t: x.task.title, sources: x.sources, m: x.matches.map((m: any) => m.field) })))}`);
  const sc = await call(a, 'search', { query: '결제', scope: 'comments' });
  check('search(scope=comments) → only comment matches', !sc.isError && sc.data.items.every((x: any) => x.matches.every((m: any) => m.field === 'comment')), sc.isError ? sc.text : sc.data.items.map((x: any) => x.matches.map((m: any) => m.field)));

  const ms = await call(a, 'get_member_status', { userId: '이지은' });
  check('get_member_status(이지은): vacation through 12-08, 5 weekdays', !ms.isError && ms.data.vacation?.until === '2026-12-08' && ms.data.days.length === 5, ms.isError ? ms.text : { vacation: ms.data.vacation, days: ms.data.days });
  const lm = await call(a, 'list_members');
  check('list_members: names, isOverloaded, taskCount/progress/delayedCount present', !lm.isError && lm.data.items.filter((m: any) => m.userId).every((m: any) => m.name && typeof m.isOverloaded === 'boolean' && m.taskCount !== null && m.progress !== null && m.delayedCount !== null), lm.isError ? lm.text : lm.data.items.map((m: any) => [m.name, m.activeTaskCount, m.taskCount, m.progress, m.delayedCount, m.isOverloaded]));
  const sch = await call(a, 'get_team_schedule', { week: 'next' });
  check('get_team_schedule(next): weekStart 2026-12-07, 5 days', !sch.isError && sch.data.weekStart === '2026-12-07' && sch.data.days.length === 5 && sch.data.rows.every((r: any) => r.user?.name), sch.isError ? sch.text : sch.data);
  const act = await call(a, 'get_recent_activity', { since: '2026-11-01', limit: 5 });
  check('get_recent_activity: items with actor + task names, total', !act.isError && act.data.items.length > 0 && act.data.items.every((x: any) => x.actor?.name && x.task?.title), act.isError ? act.text : act.data.items.slice(0, 2));
  const tr = await call(a, 'get_progress_trend', { weeks: 4 });
  check('get_progress_trend: 4 weeks', !tr.isError && tr.data.weeks.length === 4, tr.isError ? tr.text : tr.data);
  const tl = await call(a, 'get_timeline', { from: '2026-12-01', to: '2026-12-31' });
  check('get_timeline: tasks + milestones', !tl.isError && tl.data.tasks.length > 0 && Array.isArray(tl.data.milestones), tl.isError ? tl.text : { n: tl.data.tasks.length });
  const bl = await call(a, 'get_blockers');
  check('get_blockers runs', !bl.isError, bl.text);
  const t6 = delayed.data.items.find((t: any) => t.title === 'API 연동');
  const gt = await call(a, 'get_task', { taskId: t6.id, include: ['checklist', 'comments', 'activity', 'dependencies'] });
  check('get_task(API 연동) with all includes', !gt.isError && Array.isArray(gt.data.checklistItems) && Array.isArray(gt.data.comments) && Array.isArray(gt.data.dependsOnTasks), gt.isError ? gt.text : Object.keys(gt.data));
  const mem = await call(a, 'search_memory', { query: '결제' });
  check('search_memory: {mode, items[]}', !mem.isError && 'mode' in mem.data && Array.isArray(mem.data.items), mem.text);
  const lp = await call(a, 'list_projects');
  check('list_projects: progress present', !lp.isError && lp.data.items.every((p: any) => typeof p.progress === 'number'), lp.isError ? lp.text : lp.data.items.map((p: any) => [p.name, p.progress]));

  say('\nviewer / member / outsider');
  const v = await connect(viewer, p1.id);
  check('viewer can read (search_tasks delayed)', !(await call(v, 'search_tasks', { delayed: true })).isError);
  for (const [name, args] of [
    ['update_task_status', { taskId: t6.id, status: 'review' }],
    ['propose_reschedule', { taskId: t6.id }],
    ['create_task', { title: 'E2E 뷰어', assignee: '김하늘', start: '2026-12-09', due: '2026-12-10' }],
    ['notify_assignee', { taskId: t6.id, message: '테스트' }],
    ['toggle_checklist_item', { taskId: t6.id, itemId: gt.data.checklistItems.find((i: any) => !i.done)?.id ?? 'x', done: true }],
  ] as const) {
    const r = await call(v, name, args as any);
    check(`viewer ${name} → PERMISSION_DENIED`, r.isError && r.data?.error?.code === 'PERMISSION_DENIED', r.text);
  }
  await v.close();
  const mb = await connect(member, p1.id);
  const mr = await call(mb, 'propose_reschedule', { taskId: t6.id });
  check('member propose_reschedule → PERMISSION_DENIED (no project.gantt)', mr.isError && mr.data?.error?.code === 'PERMISSION_DENIED', mr.text);
  await mb.close();
  const o = await connect(outsider, p1.id);
  const or = await call(o, 'get_project_overview');
  check('non-member → NOT_FOUND', or.isError && or.data?.error?.code === 'NOT_FOUND', or.text);
  say(`    outsider message: ${or.text}`);
  await o.close();

  say('\nproposal → confirm → apply (admin)');
  const prop = await call(a, 'propose_reschedule', { assignee: '박민수' });
  check('propose_reschedule(박민수) → proposal with changes', !prop.isError && prop.data.proposalId && prop.data.changes.length > 0, prop.text);
  say(`    ${prop.data?.summary} :: ${JSON.stringify(prop.data?.changes?.map((c: any) => `${c.taskTitle} ${c.field} ${c.from}→${c.to}`))} warnings=${JSON.stringify(prop.data?.warnings)}`);
  const before = (await api(admin, `/tasks/${t6.id}`)).body;
  check('nothing changed before confirm', before.endDate === t6.endDate, { before: before.endDate, t6: t6.endDate });
  const noConfirm = await call(a, 'apply_proposal', { proposalId: prop.data.proposalId });
  check('apply without X-Mento-Confirm refused', noConfirm.isError && noConfirm.data?.error?.code === 'CONFIRMATION_REQUIRED', noConfirm.text);
  const ac = await connect(admin, p1.id, { 'X-Mento-Confirm': prop.data.proposalId });
  const ap = await call(ac, 'apply_proposal', { proposalId: prop.data.proposalId });
  check('apply with confirm → done', !ap.isError && ap.data.status === 'done', ap.isError ? ap.text : ap.data);
  await ac.close();
  const after = (await api(admin, `/tasks/${t6.id}`)).body;
  check('backend task changed after apply', after.endDate !== before.endDate || after.expectedEndDate !== before.expectedEndDate, { before: [before.endDate, before.expectedEndDate], after: [after.endDate, after.expectedEndDate] });
  const acts = (await api(admin, `/tasks/${t6.id}/activities?limit=5`)).body.items as any[];
  check("activity text shows 'Agent(김하늘 요청)'", acts.some((x) => /Agent\(김하늘 요청\)/.test(x.text)), acts.map((x) => x.text));
  say(`    latest activity: ${acts[0]?.text}`);

  const np = await call(a, 'notify_assignee', { taskId: t6.id, message: 'E2E: API 연동 진행 상황 공유 부탁드려요' });
  check('notify_assignee → proposal', !np.isError && np.data.kind === 'notify_assignee', np.text);
  const nc = await connect(admin, p1.id, { 'X-Mento-Confirm': np.data.proposalId });
  const na = await call(nc, 'apply_proposal', { proposalId: np.data.proposalId });
  check('notify apply → done (POST /notifications)', !na.isError && na.data.status === 'done', na.isError ? na.text : na.data);
  await nc.close();
  await a.close();

  say(`\n${passed} passed, ${failed} failed`);
  if (process.env.E2E_OUT) writeFileSync(process.env.E2E_OUT, out.join('\n'), 'utf8');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); if (process.env.E2E_OUT) writeFileSync(process.env.E2E_OUT, out.join('\n') + '\n' + String(e?.stack ?? e), 'utf8'); process.exit(1); });
