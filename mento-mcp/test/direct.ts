/**
 * /mcp/direct test (external MCP clients): auto-login, apply without X-Mento-Confirm, new manage tools,
 * and that /mcp keeps the strict confirm rule. Starts its own mento-mcp with MOCK_BACKEND=1.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { request } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const PORT = 4294;
const BASE = `http://localhost:${PORT}`;
let passed = 0;
let failed = 0;
function check(name: string, cond: unknown, info?: unknown) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}`, info !== undefined ? JSON.stringify(info).slice(0, 500) : '');
  }
}

async function connect(path: '/mcp' | '/mcp/direct', headers: Record<string, string> = {}) {
  const client = new Client({ name: 'mento-direct-test', version: '0.0.1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(BASE + path), { requestInit: { headers } }));
  return client;
}
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r: any = await client.callTool({ name, arguments: args });
  return { isError: !!r.isError, data: r.structuredContent ?? r.content?.[0]?.text, text: r.content?.[0]?.text ?? '' };
}
async function start(env: Record<string, string>) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    env: { ...process.env, PORT: String(PORT), MOCK_BACKEND: '1', DEMO_TODAY: '2026-12-06', LOG_LEVEL: 'silent', ...env },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const until = Date.now() + 15000;
  while (Date.now() < until) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return child;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
const stop = (c: ChildProcess | null) => new Promise<void>((r) => (c && c.exitCode === null ? (c.once('exit', () => r()), c.kill()) : r()));
const initBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '0' } } });
const rawPost = (path: string, headers: Record<string, string>) =>
  fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: initBody });

async function main() {
  let child: ChildProcess | null = null;
  try {
    // ------------------------------------------------------------ disabled by default
    child = await start({ MCP_DIRECT_ENABLED: '0' });
    console.log('\n/mcp/direct disabled');
    check('POST /mcp/direct → 404 when MCP_DIRECT_ENABLED is off', (await rawPost('/mcp/direct', {})).status === 404);
    await stop(child);

    child = await start({ MCP_DIRECT_ENABLED: '1', MCP_DIRECT_EMAIL: 'haneul@example.com', MCP_DIRECT_PASSWORD: 'mock-pass', PROPOSAL_TTL_MS: '4000' });
    console.log('\n/mcp/direct guards');
    // fetch() cannot override Host, so use node:http
    const hostStatus = await new Promise<number>((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port: PORT, path: '/mcp/direct', method: 'POST', headers: { Host: 'evil.example.com', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      r.on('error', reject);
      r.end(initBody);
    });
    check('foreign Host header (DNS rebinding) → 403', hostStatus === 403, hostStatus);
    check('foreign Origin header → 403', (await rawPost('/mcp/direct', { Origin: 'https://evil.example.com' })).status === 403);
    check('localhost Origin allowed', (await rawPost('/mcp/direct', { Origin: 'http://localhost:5174' })).status === 200);

    console.log('\nauto-login + tools');
    const direct = await connect('/mcp/direct'); // no Authorization header at all
    const { tools } = await direct.listTools();
    const names = tools.map((t) => t.name);
    check('tools/list works without Authorization (auto-login)', tools.length > 20, tools.length);
    check('new tools listed', ['create_project', 'update_task', 'add_checklist_items', 'add_project_member'].every((n) => names.includes(n)), names);
    const apply = tools.find((t) => t.name === 'apply_proposal')!;
    check('apply_proposal: destructiveHint true, readOnlyHint false', apply.annotations?.destructiveHint === true && apply.annotations?.readOnlyHint === false, apply.annotations);
    check('apply_proposal: direct description (ask the user first)', /동의/.test(apply.description ?? ''), apply.description);
    check('write tools are not destructive (proposal only)', tools.find((t) => t.name === 'create_project')?.annotations?.destructiveHint === false);
    const ctx = await call(direct, 'get_context');
    check('get_context: logged in as 김하늘', JSON.stringify(ctx.data).includes('김하늘'), ctx.data);

    console.log('\ncreate_project → apply (no X-Mento-Confirm)');
    const cp = await call(direct, 'create_project', {
      name: 'MCP 테스트', description: '외부 MCP 클라이언트 테스트', startDate: '2026-12-07', endDate: '2027-01-29',
      members: [{ user: '박민수', role: 'manager' }, { user: 'daon@example.com', role: 'member' }, { user: '김하늘', role: 'admin' }],
    });
    check('create_project → proposal', !cp.isError && cp.data.proposalId && cp.data.kind === 'create_project', cp.data);
    check('proposal lists creator as admin + 2 members (creator not duplicated)', cp.data.changes?.filter((x: any) => x.field === 'member').length === 3, cp.data.changes);
    const before = (await call(direct, 'list_projects')).data.items.length;
    check('nothing created before apply', !(await call(direct, 'list_projects')).data.items.some((p: any) => p.name === 'MCP 테스트'));
    const ap = await call(direct, 'apply_proposal', { proposalId: cp.data.proposalId });
    const project = ap.data.created?.find((x: any) => x.type === 'project');
    check('apply_proposal on /mcp/direct → done', !ap.isError && ap.data.status === 'done', ap.data);
    check('created[] has the project id + frontend link', project?.id && /^http:\/\/localhost:5174\//.test(project.url), ap.data.created);
    check('project listed after apply', (await call(direct, 'list_projects')).data.items.length === before + 1);
    const again = await call(direct, 'apply_proposal', { proposalId: cp.data.proposalId });
    check('second apply → ALREADY_APPLIED', again.isError && /ALREADY_APPLIED/.test(again.text), again.text);
    const pid = project.id;
    const mem = await call(direct, 'list_members', { projectId: pid });
    check('members: 김하늘 admin, 박민수 manager, 정다온 member', ['김하늘', '박민수', '정다온'].every((n) => JSON.stringify(mem.data).includes(n)), mem.data);

    console.log('\ncreate_task + add_checklist_items + update_task in the new project');
    const ct = await call(direct, 'create_task', { projectId: pid, title: '온보딩 화면', assignee: '정다온', start: '2026-12-08', due: '2026-12-11', checklist: ['와이어프레임'] });
    check('create_task → proposal', !ct.isError && ct.data.proposalId, ct.data);
    const ctA = await call(direct, 'apply_proposal', { proposalId: ct.data.proposalId });
    const task = ctA.data.created?.find((x: any) => x.type === 'task');
    check('task created, link /kanban/task/:id', task?.id && task.url.endsWith(`/kanban/task/${task.id}`), ctA.data);
    const ck = await call(direct, 'add_checklist_items', { taskId: task.id, items: ['API 연결', '반응형 확인', 'API 연결'] });
    check('add_checklist_items → proposal (deduped to 2)', !ck.isError && ck.data.changes.filter((x: any) => x.field === 'checklist:add').length === 2, ck.data);
    const ckA = await call(direct, 'apply_proposal', { proposalId: ck.data.proposalId });
    check('checklist items created', ckA.data.status === 'done' && ckA.data.created.filter((x: any) => x.type === 'checklist_item').length === 2, ckA.data);
    const ut = await call(direct, 'update_task', { taskId: task.id, title: '온보딩 화면 개발', due: '2026-12-15', assignee: '박민수', priority: 'high' });
    check('update_task → proposal with field changes', !ut.isError && ['title', 'endDate', 'assignee', 'priority'].every((f) => ut.data.changes.some((x: any) => x.field === f)), ut.data);
    const utA = await call(direct, 'apply_proposal', { proposalId: ut.data.proposalId });
    const got = await call(direct, 'get_task', { taskId: task.id });
    const gt = got.data.task ?? got.data;
    check('task updated (title, due, assignee, checklist 0/3)', utA.data.status === 'done' && gt.title === '온보딩 화면 개발' && gt.endDate === '2026-12-15' && gt.assignee?.name === '박민수' && gt.checklist === '0/3', gt);
    const ow = await call(direct, 'update_task', { taskId: 't6', assignee: '박민수', due: '2026-12-20' });
    check('update_task to an overloaded assignee warns', !ow.isError && ow.data.warnings.some((w: string) => /과부하/.test(w)), ow.data);
    const nc = await call(direct, 'update_task', { taskId: task.id, title: '온보딩 화면 개발' });
    check('update_task with no change → NO_CHANGE', nc.isError && /NO_CHANGE/.test(nc.text), nc.text);

    console.log('\nadd_project_member');
    const am = await call(direct, 'add_project_member', { projectId: pid, user: '오세훈', role: 'member' });
    check('add_project_member → proposal', !am.isError && am.data.kind === 'add_project_member', am.data);
    check('add_project_member apply → done', (await call(direct, 'apply_proposal', { proposalId: am.data.proposalId })).data.status === 'done');
    const dup = await call(direct, 'add_project_member', { projectId: pid, user: '오세훈', role: 'member' });
    check('already a member → ALREADY_MEMBER', dup.isError && /ALREADY_MEMBER/.test(dup.text), dup.text);

    console.log('\npermissions and ownership');
    const viewer = await connect('/mcp/direct', { Authorization: 'Bearer mock-u6' }); // an Authorization header is used as-is
    const vctx = await call(viewer, 'get_context');
    check('explicit Authorization is used instead of auto-login', JSON.stringify(vctx.data).includes('한서준'), vctx.data);
    const vp = await call(viewer, 'create_project', { name: 'x', startDate: '2026-12-07', endDate: '2026-12-31' });
    check('non-admin create_project → PERMISSION_DENIED', vp.isError && /PERMISSION_DENIED/.test(vp.text), vp.text);
    const vu = await call(viewer, 'update_task', { taskId: 't1', title: 'x' });
    check('viewer update_task → PERMISSION_DENIED', vu.isError && /PERMISSION_DENIED/.test(vu.text), vu.text);
    const vc = await call(viewer, 'add_checklist_items', { taskId: 't1', items: ['x'] });
    check('viewer add_checklist_items → PERMISSION_DENIED', vc.isError && /PERMISSION_DENIED/.test(vc.text), vc.text);
    const member = await connect('/mcp/direct', { Authorization: 'Bearer mock-u3', 'X-Mento-Project': 'p1' });
    const mp = await call(member, 'create_task', { title: '다른 사람 제안', assignee: '정다온', start: '2026-12-08', due: '2026-12-09' });
    check('member creates a proposal', !mp.isError && mp.data.proposalId, mp.data);
    const steal = await call(direct, 'apply_proposal', { proposalId: mp.data.proposalId });
    check("another user's proposal → PERMISSION_DENIED", steal.isError && /PERMISSION_DENIED/.test(steal.text), steal.text);
    const ma = await call(member, 'add_project_member', { user: '오세훈' });
    check('member add_project_member → PERMISSION_DENIED', ma.isError && /PERMISSION_DENIED/.test(ma.text), ma.text);

    console.log('\n/mcp keeps the strict confirm rule');
    const strict = await connect('/mcp', { Authorization: 'Bearer mock-u1', 'X-Mento-Project': 'p1' });
    const sp = await call(strict, 'create_task', { title: '엄격 모드', assignee: '정다온', start: '2026-12-08', due: '2026-12-09' });
    const sa = await call(strict, 'apply_proposal', { proposalId: sp.data.proposalId });
    check('/mcp apply without X-Mento-Confirm → CONFIRMATION_REQUIRED', sa.isError && /CONFIRMATION_REQUIRED/.test(sa.text), sa.text);
    const strictConfirm = await connect('/mcp', { Authorization: 'Bearer mock-u1', 'X-Mento-Confirm': sp.data.proposalId });
    check('/mcp apply with X-Mento-Confirm → done', (await call(strictConfirm, 'apply_proposal', { proposalId: sp.data.proposalId })).data.status === 'done');
    const st = (await strict.listTools()).tools.find((t) => t.name === 'apply_proposal')!;
    check('/mcp keeps the agent description for apply_proposal', /확인 경로에서만/.test(st.description ?? ''), st.description);
    const noAuth = await connect('/mcp');
    const na = await call(noAuth, 'get_context');
    check('/mcp without Authorization does not auto-login', na.isError && /UNAUTHENTICATED/.test(na.text), na.text);

    console.log('\nexpiry');
    const ex = await call(direct, 'create_project', { name: '만료 테스트', startDate: '2026-12-07', endDate: '2026-12-31' });
    await new Promise((r) => setTimeout(r, 4300));
    const exA = await call(direct, 'apply_proposal', { proposalId: ex.data.proposalId });
    check('expired proposal → PROPOSAL_EXPIRED', exA.isError && /PROPOSAL_EXPIRED/.test(exA.text), exA.text);
    await stop(child);

    // ------------------------------------------------------------ bad credentials
    child = await start({ MCP_DIRECT_ENABLED: '1', MCP_DIRECT_EMAIL: 'haneul@example.com', MCP_DIRECT_PASSWORD: 'wrong' });
    console.log('\nauto-login failure');
    const bad = await rawPost('/mcp/direct', {});
    const badBody = await bad.text();
    check('wrong password → 401, password not echoed', bad.status === 401 && !badBody.includes('wrong'), { status: bad.status, badBody });
  } finally {
    await stop(child);
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
