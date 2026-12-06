// Agent proxy E2E with a fake mento-agent (conversations, history, summary, memory, actions).
// Throwaway DB .data/agent-e2e.db, backend on :4012, fake agent on :4199.  npm run test:agent
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = 4012;
const AGENT_PORT = 4199;
const BASE = `http://localhost:${PORT}/api/v1`;
const env = {
  ...process.env,
  ENV_FILE: '.env.demo',
  DATABASE_URL: 'file:../.data/agent-e2e.db',
  PORT: String(PORT),
  AGENT_MODE: 'llm',
  AGENT_URL: `http://localhost:${AGENT_PORT}`,
  DEMO_TODAY: '2026-12-06',
  QDRANT_URL: 'http://localhost:6399', // nothing there → SQLite fallback
  LOG_LEVEL: 'warn',
  LOG_PRETTY: 'false',
};
mkdirSync(resolve(root, '.data'), { recursive: true });
for (const f of ['agent-e2e.db', 'agent-e2e.db-wal', 'agent-e2e.db-shm']) rmSync(resolve(root, '.data', f), { force: true });
const sh = (args) => {
  const r = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', args, { cwd: root, env, stdio: 'pipe', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(r.stdout?.toString(), r.stderr?.toString());
    process.exit(1);
  }
};
sh(['prisma', 'migrate', 'deploy']);
sh(['tsx', 'prisma/seed.ts']);

// ---------------------------------------------------------------- fake agent
const requests = [];
const actionRequests = [];
let agentMode = 'normal'; // normal | conflict
const readBody = (req) => new Promise((ok) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => ok(b ? JSON.parse(b) : {})); });
const fake = createServer(async (req, res) => {
  const body = await readBody(req);
  if (req.url === '/v1/actions') {
    actionRequests.push({ headers: req.headers, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ status: body.confirm ? 'done' : 'needs_confirmation', message: { content: body.confirm ? '적용했어요.' : '적용할까요?', tasks: [], actions: [], model: null }, changes: body.action.changes ?? [] }));
  }
  requests.push({ headers: req.headers, body });
  if (agentMode === 'conflict') {
    res.writeHead(409, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: { code: 'LLM_NOT_CONFIGURED', message: 'x' } }));
  }
  const c = body.content;
  const done = {
    message: {
      content: `답변: ${c}`,
      tasks: [],
      actions: c.includes('조정')
        ? [{ id: 'p-1', type: 'apply_proposal', label: '일정 조정 적용', proposalId: 'prop-123', kind: 'reschedule', summary: 'Task 1개 일정 변경', changes: [{ taskId: 't', field: 'endDate', from: '2026-12-08', to: '2026-12-10' }], warnings: [] }]
        : [],
      model: 'fake-model',
    },
    newSummary: body.needsSummary ? `요약(${body.history.length})` : undefined,
    memoryCandidates: c.includes('기억해') ? [{ scope: c.includes('프로젝트') ? 'project' : 'user', kind: 'preference', text: c.replace('기억해', '').trim() }] : [],
    usedMemoryIds: body.memories.map((m) => m.id),
    usage: { inputTokens: 10, outputTokens: 5 },
  };
  if ((req.headers.accept ?? '').includes('text/event-stream')) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`event: tool\ndata: ${JSON.stringify({ name: 'search_tasks', status: 'running' })}\n\n`);
    res.write(`event: delta\ndata: ${JSON.stringify({ text: '답변: ' })}\n\n`);
    res.write(`event: delta\ndata: ${JSON.stringify({ text: c })}\n\n`);
    res.write(`event: done\ndata: ${JSON.stringify(done)}\n\n`);
    return res.end();
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(done));
});
await new Promise((ok) => fake.listen(AGENT_PORT, ok));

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
    console.log(`  FAIL ${name}`, extra !== undefined ? JSON.stringify(extra).slice(0, 500) : '');
  }
};
async function api(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json, text };
}
const login = async (email) => (await api('POST', '/auth/login', { body: { email, password: 'mento1234' } })).json.accessToken;
const jwtPayload = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());

try {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + '/health')).ok) break; } catch { /* not up */ }
    await sleep(500);
  }
  const admin = await login('haneul@example.com');
  const daon = await login('daon@example.com'); // member
  const viewer = await login('seojun@partner.example.com');
  const outsider = await login('minji@example.com');
  const p1 = (await api('GET', '/projects', { token: admin })).json.items.find((p) => p.name === '모바일 앱 리뉴얼');
  const conv = (t, title) => api('POST', `/projects/${p1.id}/agent/conversations`, { token: t, body: title ? { title } : {} }).then((r) => r.json);
  const send = (t, cid, content) => api('POST', `/projects/${p1.id}/agent/conversations/${cid}/messages`, { token: t, body: { content } });

  console.log('LLM not configured');
  const c0 = await conv(admin);
  const nc = await send(admin, c0.id, '안녕');
  check('AGENT_MODE=llm without chat model → 409 LLM_NOT_CONFIGURED', nc.status === 409 && nc.json.error.code === 'LLM_NOT_CONFIGURED', nc.json);
  const llm = await api('PUT', '/settings/llm', { token: admin, body: { chat: { baseUrl: 'http://localhost:11434/v1', model: 'llama3' }, embedding: { sameAsChat: true, model: 'nomic-embed-text' }, baseUpdatedAt: null } });
  check('configure chat model', llm.status === 200, llm.json);

  console.log('multi-turn');
  const c1 = await conv(admin);
  const t1 = await send(admin, c1.id, '첫 번째 질문이에요 아주 길게 써서 제목이 잘리는지 확인합니다');
  check('turn 1 JSON: reply from fake agent', t1.status === 200 && t1.json.reply.content.startsWith('답변: 첫 번째') && t1.json.reply.model === 'fake-model', t1.json);
  const r1 = requests.at(-1);
  check('turn 1 request: empty history, ids, user, memories', r1.body.conversationId === c1.id && r1.body.projectId === p1.id && r1.body.history.length === 0 && r1.body.user.role === 'admin' && r1.body.user.canProjectMemory === true && Array.isArray(r1.body.memories) && r1.body.needsSummary === false, r1.body);
  const tok = r1.headers.authorization?.replace('Bearer ', '');
  const pl = tok ? jwtPayload(tok) : {};
  check('Authorization: 5-minute delegated token (via=agent)', pl.via === 'agent' && pl.pid === p1.id && pl.exp - pl.iat === 300, pl);
  check('X-Request-Id forwarded', !!r1.headers['x-request-id'] && r1.body.requestId === r1.headers['x-request-id'], r1.headers['x-request-id']);
  await send(admin, c1.id, '두 번째 질문');
  const r2 = requests.at(-1);
  check('turn 2 history carries turn 1 (user, agent; oldest first)', r2.body.history.length === 2 && r2.body.history[0].role === 'user' && r2.body.history[0].content.startsWith('첫 번째') && r2.body.history[1].role === 'agent' && r2.body.history[1].content.startsWith('답변: 첫 번째'), r2.body.history);
  const list = await api('GET', `/projects/${p1.id}/agent/conversations`, { token: admin });
  const t30 = list.json.items.find((c) => c.id === c1.id)?.title;
  check('title = first question, 30 chars + …', t30 === '첫 번째 질문이에요 아주 길게 써서 제목이 잘리는지 확인합니다'.slice(0, 30) + '…', t30);

  console.log('SSE relay');
  const sse = await fetch(`${BASE}/projects/${p1.id}/agent/conversations/${c1.id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${admin}` }, body: JSON.stringify({ content: '스트리밍' }) });
  const sseText = await sse.text();
  const order = [...sseText.matchAll(/event: (\w+)/g)].map((m) => m[1]);
  check('SSE: user_message → tool → delta → delta → done', order.join(',') === 'user_message,tool,delta,delta,done', order);
  const dn = JSON.parse(/event: done\ndata: (.*)\n/.exec(sseText)?.[1] ?? 'null');
  check('SSE done {message, conversation} with usedMemoryIds', dn?.message?.content === '답변: 스트리밍' && dn.conversation?.id === c1.id && Array.isArray(dn.message.usedMemoryIds), dn);
  check('SSE tool event relayed as-is', sseText.includes('"name":"search_tasks","status":"running"'));

  console.log('isolation');
  const other = await api('GET', `/projects/${p1.id}/agent/conversations/${c1.id}/messages`, { token: daon });
  check("another user's conversation → 404", other.status === 404, other.json);
  const otherSend = await send(daon, c1.id, '남의 대화');
  check("send into another user's conversation → 404", otherSend.status === 404);
  const outsiderList = await api('GET', `/projects/${p1.id}/agent/conversations`, { token: outsider });
  check('non-member conversations → 404', outsiderList.status === 404);

  console.log('memory');
  await send(admin, c1.id, '기억해 나는 간트 차트를 주 단위로 보는 걸 좋아해');
  await send(admin, c1.id, '프로젝트 기억해 QA는 매주 목요일에 한다');
  const mem = await api('GET', `/agent/memories?projectId=${p1.id}`, { token: admin });
  const userMem = mem.json.items.find((m) => m.scope === 'user');
  const projMem = mem.json.items.find((m) => m.scope === 'project');
  check('candidates stored: user + project (admin)', !!userMem && !!projMem && mem.json.counts.all === 2 && mem.json.counts.user === 1 && mem.json.counts.project === 1, mem.json);
  check('own memory shows own conversation source', userMem?.source.conversationId === c1.id && !!userMem?.source.conversationTitle && userMem.canDelete === true, userMem);
  await send(admin, c1.id, '기억해 나는 간트 차트를 주 단위로 보는 걸 좋아해');
  const mem2 = await api('GET', '/agent/memories', { token: admin });
  check('same text again → updated, not duplicated', mem2.json.counts.user === 1, mem2.json.counts);
  const c2 = await conv(admin);
  await send(admin, c2.id, '간트 차트 어떻게 볼까');
  const r3 = requests.at(-1);
  check('new conversation gets relevant memories in context', r3.body.history.length === 0 && r3.body.memories.some((m) => m.id === userMem?.id), r3.body.memories);
  const memAfter = (await api('GET', '/agent/memories', { token: admin })).json.items.find((m) => m.id === userMem?.id);
  check('usedMemoryIds → lastUsedAt set', !!memAfter?.lastUsedAt, memAfter);
  const ms = await api('GET', `/agent/memories/search?q=${encodeURIComponent('간트 차트')}&projectId=${p1.id}`, { token: admin });
  check('memory search (keyword fallback)', ms.status === 200 && ms.json.mode === 'keyword' && ms.json.items[0]?.id === userMem?.id && typeof ms.json.items[0].score === 'number', ms.json);

  // privacy: daon sees the project memory but not admin's conversation
  const dm = await api('GET', `/agent/memories?projectId=${p1.id}`, { token: daon });
  const dProj = dm.json.items.find((m) => m.id === projMem?.id);
  check("teammate sees project memory; source conversation hidden, createdAt kept", !!dProj && dProj.source.conversationId === null && dProj.source.conversationTitle === null && !!dProj.source.createdAt && dm.json.items.every((m) => m.id !== userMem?.id), dm.json.items);
  check('member cannot delete project memory (canDelete false)', dProj?.canDelete === false, dProj);
  const delProj = await api('DELETE', `/agent/memories/${projMem?.id}`, { token: daon });
  check('member DELETE project memory → 403', delProj.status === 403, delProj.json);
  const delOther = await api('DELETE', `/agent/memories/${userMem?.id}`, { token: daon });
  check("DELETE another user's memory → 404", delOther.status === 404, delOther.json);
  const outsiderMem = await api('GET', `/agent/memories?projectId=${p1.id}`, { token: outsider });
  check('non-member memories for project → 404', outsiderMem.status === 404);

  // viewer: project candidate downgraded to user scope
  const cv = await conv(viewer);
  await send(viewer, cv.id, '프로젝트 기억해 디자인 리뷰는 금요일');
  const rv = requests.at(-1);
  check('viewer context: canProjectMemory false', rv.body.user.role === 'viewer' && rv.body.user.canProjectMemory === false, rv.body.user);
  const vm = await api('GET', '/agent/memories', { token: viewer });
  const vOwn = vm.json.items.filter((m) => m.text.includes('디자인 리뷰'));
  check("viewer's project-scope candidate stored as user scope", vOwn.length === 1 && vOwn[0].scope === 'user' && vm.json.counts.project === 1, vm.json.items);

  // memory off → no memories in context, no candidates stored
  const as = await api('GET', '/settings/agent', { token: admin });
  await api('PUT', '/settings/agent', { token: admin, body: { memoryEnabled: false, baseUpdatedAt: as.json.updatedAt } });
  await send(admin, c2.id, '기억해 간트는 일 단위가 좋아');
  const roff = requests.at(-1);
  const memOff = await api('GET', '/agent/memories', { token: admin });
  check('memory off: empty memories in context, candidate dropped', roff.body.memories.length === 0 && memOff.json.counts.user === 1, [roff.body.memories, memOff.json.counts]);
  const as2 = await api('GET', '/settings/agent', { token: admin });
  await api('PUT', '/settings/agent', { token: admin, body: { memoryEnabled: true, baseUpdatedAt: as2.json.updatedAt } });

  const del = await api('DELETE', `/agent/memories/${userMem?.id}`, { token: admin });
  check('owner deletes own memory → 204', del.status === 204);

  console.log('summary');
  const cs = await conv(daon);
  let sawNeeds = null;
  for (let i = 1; i <= 16; i++) {
    await send(daon, cs.id, `요약 테스트 ${i}`);
    if (requests.at(-1).body.needsSummary && sawNeeds === null) sawNeeds = i;
  }
  check('needsSummary once > 30 messages since summary (turn 16)', sawNeeds === 16, sawNeeds);
  await send(daon, cs.id, '요약 이후');
  const rs = requests.at(-1);
  check('newSummary stored → sent as summary, needsSummary reset', rs.body.summary === '요약(20)' && rs.body.needsSummary === false, { summary: rs.body.summary, needs: rs.body.needsSummary });

  console.log('actions (agent)');
  const ca = await conv(admin);
  const ar = await send(admin, ca.id, '일정 조정해줘');
  const act = ar.json.reply.actions[0];
  check('agent action stored with own id, fields exposed', !!act && act.id !== 'p-1' && act.type === 'apply_proposal' && act.proposalId === 'prop-123' && act.changes.length === 1, act);
  const pre = await api('POST', `/projects/${p1.id}/agent/actions/${act.id}`, { token: admin, body: { confirm: false } });
  const ar1 = actionRequests.at(-1);
  check('confirm:false → /v1/actions with stored action unchanged', ar1.body.confirm === false && ar1.body.action.proposalId === 'prop-123' && ar1.body.action.id === 'p-1' && ar1.body.projectId === p1.id && jwtPayload(ar1.headers.authorization.slice(7)).via === 'agent', ar1.body);
  check('agent response passed through + stored reply (200)', pre.status === 200 ? pre.json.status === 'needs_confirmation' && pre.json.message.content === '적용할까요?' && pre.json.reply?.conversationId === ca.id : false, pre.json);
  const ok = await api('POST', `/projects/${p1.id}/agent/actions/${act.id}`, { token: admin, body: { confirm: true } });
  check('confirm:true → done', ok.json.status === 'done' && ok.json.changes.length === 1, ok.json);
  const actOther = await api('POST', `/projects/${p1.id}/agent/actions/${act.id}`, { token: daon, body: { confirm: true } });
  check("another user's action → 404", actOther.status === 404);

  console.log('agent errors / fallback');
  agentMode = 'conflict';
  const cf = await send(admin, ca.id, '409 테스트');
  check('agent 409 → 409 LLM_NOT_CONFIGURED', cf.status === 409 && cf.json.error.code === 'LLM_NOT_CONFIGURED', cf.json);
  agentMode = 'normal';
  await new Promise((ok) => fake.close(ok));
  const fb = await send(daon, cs.id, '지연된 task 알려줘');
  check('agent down → built-in mock answers (2 delayed; member gets no chips)', fb.status === 200 && fb.json.reply.model === 'mento-mock' && fb.json.reply.tasks.length === 2 && fb.json.reply.actions.length === 0, fb.json.reply);
} catch (e) {
  failures.push(String(e?.stack ?? e));
  console.error(e);
} finally {
  server.kill();
  fake.close();
}
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
