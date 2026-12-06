/**
 * MCP smoke test with the official SDK client.
 *
 * Default: starts mento-mcp itself with MOCK_BACKEND=1 on a spare port.
 * Against a running server + real backend:
 *   MCP_URL=http://localhost:4200/mcp TEST_PROJECT=<id> TEST_ADMIN_TOKEN=... TEST_VIEWER_TOKEN=... npm test
 * (data-specific checks are skipped then).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const external = !!process.env.MCP_URL;
const PORT = 4299;
const MCP_URL = process.env.MCP_URL ?? `http://localhost:${PORT}/mcp`;
const PROJECT = process.env.TEST_PROJECT ?? 'p1';
const ADMIN = process.env.TEST_ADMIN_TOKEN ?? 'mock-u1'; // 김하늘 admin
const VIEWER = process.env.TEST_VIEWER_TOKEN ?? 'mock-u6'; // 한서준 viewer
const MEMBER = process.env.TEST_MEMBER_TOKEN ?? 'mock-u3'; // 정다온 member

let passed = 0;
let failed = 0;
function check(name: string, cond: unknown, info?: unknown) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}`, info !== undefined ? JSON.stringify(info).slice(0, 400) : '');
  }
}

async function connect(token: string | null, extraHeaders: Record<string, string> = {}) {
  const headers: Record<string, string> = { 'X-Mento-Project': PROJECT, 'X-Request-Id': `test-${Date.now()}`, ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  const client = new Client({ name: 'mento-mcp-test', version: '0.0.1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { requestInit: { headers } }));
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r: any = await client.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text ?? '';
  let data: any = r.structuredContent;
  if (!data) try { data = JSON.parse(text); } catch { data = text; }
  return { isError: !!r.isError, data, text };
}

async function waitForHealth(url: string, ms = 15000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server did not start: ${url}`);
}

async function main() {
  let child: ChildProcess | null = null;
  if (!external) {
    child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      env: { ...process.env, PORT: String(PORT), MOCK_BACKEND: '1', DEMO_TODAY: '2026-12-06', LOG_LEVEL: 'silent' },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    await waitForHealth(`http://localhost:${PORT}/health`);
  }
  try {
    console.log(`\nmento-mcp test → ${MCP_URL}${external ? '' : ' (mock backend)'}\n`);
    const admin = await connect(ADMIN);

    console.log('tools/list');
    const { tools } = await admin.listTools();
    const names = tools.map((t) => t.name);
    const expected = ['get_context', 'list_projects', 'get_project_overview', 'search_tasks', 'get_task', 'list_members', 'get_member_status', 'get_team_schedule', 'get_recent_activity',
      'update_task_status', 'toggle_checklist_item', 'create_task', 'propose_reschedule', 'apply_reschedule', 'notify_assignee', 'get_timeline', 'get_blockers', 'get_progress_trend', 'search', 'search_memory'];
    check(`all ${expected.length} spec tools are listed (${tools.length} total)`, expected.every((n) => names.includes(n)), expected.filter((n) => !names.includes(n)));
    const llmTools = tools.filter((t) => !t.name.startsWith('apply_'));
    check('every LLM-facing tool description has an example question', llmTools.every((t) => /예:/.test(t.description ?? '')), llmTools.filter((t) => !/예:/.test(t.description ?? '')).map((t) => t.name));
    check('apply_* tools are marked confirm-only (_meta mento/kind=apply)', tools.filter((t) => t.name.startsWith('apply_')).every((t) => (t._meta as any)?.['mento/kind'] === 'apply'));
    check('read tools carry readOnlyHint', tools.filter((t) => t.name.startsWith('get_') || t.name.startsWith('list_')).every((t) => t.annotations?.readOnlyHint === true));

    console.log('\nread tools (admin)');
    const ctx = await call(admin, 'get_context');
    check('get_context returns today and project', !ctx.isError && /^\d{4}-\d{2}-\d{2}$/.test(ctx.data.today) && ctx.data.project?.id === PROJECT, ctx.data);
    if (!external) check('DEMO_TODAY is used', ctx.data.today === '2026-12-06');

    const projects = await call(admin, 'list_projects');
    check('list_projects has items + total', !projects.isError && projects.data.total === projects.data.items.length && projects.data.items.length > 0);

    const ov = await call(admin, 'get_project_overview');
    check('get_project_overview has progress and counts', !ov.isError && typeof ov.data.progress === 'number' && ov.data.counts?.total > 0, ov.text);
    if (!external) check('overview: 2 delayed, 박민수 overloaded', ov.data.delayedCount === 2 && ov.data.overloadedMembers.some((m: any) => m.name === '박민수'), ov.data);

    const delayed = await call(admin, 'search_tasks', { delayed: true });
    check('search_tasks(delayed) returns items/total/nextCursor', !delayed.isError && 'total' in delayed.data && 'nextCursor' in delayed.data, delayed.text);
    check('task items have ids+names, dates, computed values', delayed.data.items.every((t: any) => t.assignee?.name && /^\d{4}-\d{2}-\d{2}$/.test(t.endDate) && typeof t.progress === 'number' && t.delayDays > 0));
    if (!external) check('delayed = API 연동 D+2, QA 시나리오 작성 D+1', delayed.data.items.map((t: any) => `${t.title} ${t.badge}`).join(',') === 'API 연동 D+2,QA 시나리오 작성 D+1', delayed.data.items.map((t: any) => `${t.title} ${t.badge}`));

    const paged = await call(admin, 'search_tasks', { limit: 3 });
    check('search_tasks paging: 3 items, total > 3, nextCursor set', paged.data.items.length === 3 && paged.data.total > 3 && paged.data.nextCursor, paged.data);
    if (paged.data.nextCursor) {
      const p2 = await call(admin, 'search_tasks', { limit: 3, cursor: paged.data.nextCursor });
      check('second page differs', p2.data.items[0]?.id !== paged.data.items[0]?.id);
    }
    if (!external) {
      const byName = await call(admin, 'search_tasks', { assignee: '박민수', status: ['progress'] });
      check('search_tasks resolves assignee by name', !byName.isError && byName.data.items.every((t: any) => t.assignee.name === '박민수') && byName.data.total === 3, byName.data);

      const task = await call(admin, 'get_task', { taskId: 't8', include: ['checklist', 'comments', 'activity', 'dependencies'] });
      check('get_task has checklist, dependencies', !task.isError && task.data.checklistItems.length === 5 && task.data.dependsOnTasks[0]?.id === 't6', task.text);
    }

    const members = await call(admin, 'list_members');
    check('list_members has isOverloaded and total', !members.isError && members.data.items.every((m: any) => typeof m.isOverloaded === 'boolean') && members.data.total >= 1, members.text);

    if (!external) {
      const ms = await call(admin, 'get_member_status', { userId: '이지은' });
      check('get_member_status by name shows vacation', !ms.isError && ms.data.vacation?.until === '2026-12-08' && ms.data.days.length === 5, ms.data);
    }
    const sched = await call(admin, 'get_team_schedule', { week: 'next' });
    check('get_team_schedule(next) returns 5 days', !sched.isError && sched.data.days.length === 5, sched.text);
    const act = await call(admin, 'get_recent_activity', { since: '2026-12-01' });
    check('get_recent_activity returns items with actor names', !act.isError && Array.isArray(act.data.items), act.text);

    console.log('\nphase 2 tools');
    const tl = await call(admin, 'get_timeline', { from: '2026-12-01', to: '2026-12-31' });
    check('get_timeline returns tasks + milestones', !tl.isError && Array.isArray(tl.data.tasks) && Array.isArray(tl.data.milestones), tl.text);
    const bl = await call(admin, 'get_blockers');
    check('get_blockers returns items', !bl.isError && Array.isArray(bl.data.items), bl.text);
    if (!external) check('get_blockers: 로그인 화면 개발 blocked by API 연동', bl.data.items.some((x: any) => x.task.id === 't8' && x.blockedBy[0].id === 't6'));
    const tr = await call(admin, 'get_progress_trend');
    check('get_progress_trend returns weeks', !tr.isError && tr.data.weeks?.length === 4, tr.text);
    const se = await call(admin, 'search', { query: '결제 오류' });
    check('search returns mode + items[{task, score, sources, matches}]', !se.isError && ['hybrid', 'semantic', 'keyword'].includes(se.data.mode) && se.data.items.every((x: any) => x.task?.id && Array.isArray(x.matches)), se.text);
    if (!external) {
      check('search finds the 결제 오류 comment (matches.field=comment, activityId)', se.data.items.some((x: any) => x.matches.some((m: any) => m.field === 'comment' && m.activityId)), se.data);
      const sc = await call(admin, 'search', { query: '결제', scope: 'comments' });
      check('scope=comments returns only comment matches', sc.data.items.every((x: any) => x.matches.every((m: any) => m.field === 'comment')), sc.data);
      const hs = await call(admin, 'search_tasks', { query: '결제', assignee: '박민수', delayed: true });
      check('search_tasks(query+assignee+delayed) → hybrid path, post-filtered', !hs.isError && hs.data.mode && hs.data.items.length >= 1 && hs.data.items.every((t: any) => t.assignee.name === '박민수' && t.isDelayed && t.matches.length), hs.data);
      const nq = await call(admin, 'search_tasks', { query: '결제', delayed: false });
      check('search_tasks(query, delayed:false) excludes delayed', nq.data.items.every((t: any) => !t.isDelayed), nq.data);
    }
    const mem = await call(admin, 'search_memory', { query: '결제' });
    check('search_memory returns {mode, items[{id, scope, text, score, createdAt}]}', !mem.isError && 'mode' in mem.data && mem.data.items.every((x: any) => x.id && x.scope && x.text), mem.text);
    if (!external) {
      const vm = await connect(VIEWER);
      const vmr = await call(vm, 'search_memory', { query: '김하늘' });
      check("another user's user-scope memory is not visible", !vmr.isError && !vmr.data.items.some((x: any) => x.id === 'mem1'), vmr.data);
      await vm.close();
    }

    console.log('\nwrite tools → proposals only');
    if (!external) {
      const prop = await call(admin, 'propose_reschedule', { assignee: '박민수' });
      check('propose_reschedule returns proposalId + changes', !prop.isError && prop.data.proposalId && prop.data.changes.length > 0, prop.text);
      check('reschedule: API 연동 12-04 → 12-06, 알림 서버 구축 starts 12-12',
        prop.data.changes.some((c: any) => c.taskId === 't6' && c.field === 'endDate' && c.to === '2026-12-06') &&
        prop.data.changes.some((c: any) => c.taskId === 't9' && c.field === 'startDate' && c.to === '2026-12-12'), prop.data.changes);
      const before = await call(admin, 'get_task', { taskId: 't9' });
      check('nothing changed before confirmation', before.data.startDate === '2026-12-10');

      const noConfirm = await call(admin, 'apply_reschedule', { proposalId: prop.data.proposalId });
      check('apply without the confirm header is refused', noConfirm.isError && noConfirm.data.error.code === 'CONFIRMATION_REQUIRED', noConfirm.text);

      const viewerApply = await connect(VIEWER, { 'X-Mento-Confirm': prop.data.proposalId });
      const va = await call(viewerApply, 'apply_reschedule', { proposalId: prop.data.proposalId });
      check("another user can't apply someone else's proposal", va.isError, va.text);
      await viewerApply.close();

      const confirmed = await connect(ADMIN, { 'X-Mento-Confirm': prop.data.proposalId });
      const applied = await call(confirmed, 'apply_reschedule', { proposalId: prop.data.proposalId });
      check('apply with confirmation succeeds', !applied.isError && applied.data.status === 'done', applied.text);
      const again = await call(confirmed, 'apply_reschedule', { proposalId: prop.data.proposalId });
      check('applying twice is refused', again.isError && again.data.error.code === 'ALREADY_APPLIED', again.text);
      await confirmed.close();
      const after = await call(admin, 'get_task', { taskId: 't9' });
      check('change is visible after apply (t9 starts 12-12)', after.data.startDate === '2026-12-12', after.data);

      const st = await call(admin, 'update_task_status', { taskId: 't7', status: 'done' });
      check('update_task_status returns a proposal', !st.isError && st.data.kind === 'update_task_status' && st.data.requiresConfirmation, st.text);
      const ct = await call(admin, 'create_task', { title: '결제 화면 개발', assignee: '정다온', start: '2026-12-09', due: '2026-12-12' });
      check('create_task returns a proposal (label from job: front)', !ct.isError && ct.data.changes[0].to.label === 'front', ct.text);
      const nt = await call(admin, 'notify_assignee', { taskId: 't6', message: 'API 연동 일정 확인 부탁드려요' });
      check('notify_assignee returns a proposal', !nt.isError && nt.data.kind === 'notify_assignee', nt.text);
      const tg = await call(admin, 'toggle_checklist_item', { itemId: (await call(admin, 'get_task', { taskId: 't8' })).data.checklistItems[3].id, done: true });
      check('toggle_checklist_item finds the task and returns a proposal', !tg.isError && tg.data.kind === 'toggle_checklist_item', tg.text);
    }

    console.log('\nviewer: read OK, write refused');
    const viewer = await connect(VIEWER);
    const vr = await call(viewer, 'search_tasks', { delayed: true });
    check('viewer can read', !vr.isError, vr.text);
    const writes: [string, Record<string, unknown>][] = [
      ['update_task_status', { taskId: external ? delayed.data.items[0]?.id : 't6', status: 'review' }],
      ['propose_reschedule', { taskId: external ? delayed.data.items[0]?.id : 't6' }],
      ['create_task', { title: '뷰어 테스트', assignee: external ? ctx.data.user.id : '김하늘', start: '2026-12-09', due: '2026-12-10' }],
      ['notify_assignee', { taskId: external ? delayed.data.items[0]?.id : 't6', message: '테스트' }],
    ];
    for (const [name, args] of writes) {
      const r = await call(viewer, name, args);
      check(`viewer ${name} → PERMISSION_DENIED (Korean message)`, r.isError && r.data.error?.code === 'PERMISSION_DENIED' && /권한/.test(r.data.error.message), r.text);
    }
    await viewer.close();

    if (!external) {
      console.log('\nmember (no project.gantt)');
      const member = await connect(MEMBER);
      const mr = await call(member, 'propose_reschedule', { taskId: 't6' });
      check('member cannot get a reschedule proposal', mr.isError && mr.data.error.code === 'PERMISSION_DENIED', mr.text);
      const ms = await call(member, 'update_task_status', { taskId: 't8', status: 'review' });
      check('member can propose a status change on own task', !ms.isError, ms.text);
      await member.close();

      console.log('\nerrors');
      const anon = await connect(null);
      const ar = await call(anon, 'get_context');
      check('no token → UNAUTHENTICATED tool error', ar.isError && ar.data.error.code === 'UNAUTHENTICATED', ar.text);
      await anon.close();
      const nf = await call(admin, 'get_task', { taskId: 'nope' });
      check('unknown task → NOT_FOUND with Korean message', nf.isError && nf.data.error.code === 'NOT_FOUND' && /찾을 수 없어요/.test(nf.data.error.message), nf.text);
      const other = await connect(ADMIN, { 'X-Mento-Project': 'p999' });
      const op = await call(other, 'get_project_overview');
      check('non-member project → NOT_FOUND', op.isError && op.data.error.code === 'NOT_FOUND', op.text);
      await other.close();
    }
    await admin.close();
  } finally {
    child?.kill();
  }
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
