// SSE relay latency: a fake agent emits `tool running`, waits (slow tool), `tool done`, then deltas.
// The browser side must see the tool event > 100 ms before the first delta (no buffering in the relay).
// Throwaway DB .data/sse-timing.db, backend :4014, fake agent :4197.   npm run test:sse
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = 4014;
const AGENT_PORT = 4197;
const TOOL_MS = 600;
const BASE = `http://localhost:${PORT}/api/v1`;
const env = {
  ...process.env,
  ENV_FILE: '.env.demo',
  DATABASE_URL: 'file:../.data/sse-timing.db',
  PORT: String(PORT),
  AGENT_MODE: 'llm',
  AGENT_URL: `http://localhost:${AGENT_PORT}`,
  DEMO_TODAY: '2026-12-06',
  QDRANT_URL: 'http://localhost:6399',
  LOG_LEVEL: 'warn',
  LOG_PRETTY: 'false',
};
mkdirSync(resolve(root, '.data'), { recursive: true });
for (const f of ['sse-timing.db', 'sse-timing.db-wal', 'sse-timing.db-shm']) rmSync(resolve(root, '.data', f), { force: true });
const sh = (args) => {
  const r = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', args, { cwd: root, env, stdio: 'pipe', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(r.stdout?.toString(), r.stderr?.toString());
    process.exit(1);
  }
};
sh(['prisma', 'migrate', 'deploy']);
sh(['tsx', 'prisma/seed.ts']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sent = {};
const fake = createServer(async (req, res) => {
  for await (const _ of req); // drain body
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  res.flushHeaders();
  const ev = (event, data) => {
    sent[`${event}:${data.status ?? data.text}`] = Date.now();
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  await sleep(50);
  ev('tool', { name: 'list_tasks', status: 'running' });
  await sleep(TOOL_MS);
  ev('tool', { name: 'list_tasks', status: 'done' });
  await sleep(300);
  for (const t of ['지연된 ', 'task가 ', '2건 있어요']) {
    ev('delta', { text: t });
    await sleep(30);
  }
  res.write(`event: done\ndata: ${JSON.stringify({ message: { content: '지연된 task가 2건 있어요', tasks: [], actions: [], model: 'fake' }, memoryCandidates: [], usedMemoryIds: [], usage: { inputTokens: 1, outputTokens: 1 } })}\n\n`);
  res.end();
});
await new Promise((ok) => fake.listen(AGENT_PORT, ok));
const server = spawn(process.execPath, ['dist/main.js'], { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit'] });

let failed = 0;
try {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + '/health')).ok) break; } catch { /* not up */ }
    await sleep(500);
  }
  const api = async (method, path, token, body) =>
    (await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) })).json();
  const token = (await api('POST', '/auth/login', null, { email: 'haneul@example.com', password: 'mento1234' })).accessToken;
  await api('PUT', '/settings/llm', token, { chat: { baseUrl: 'http://localhost:11434/v1', model: 'x' }, embedding: { sameAsChat: true, model: 'e' }, baseUpdatedAt: null });
  const p1 = (await api('GET', '/projects', token)).items.find((p) => p.name === '모바일 앱 리뉴얼');
  const conv = await api('POST', `/projects/${p1.id}/agent/conversations`, token, {});

  const t0 = Date.now();
  const res = await fetch(`${BASE}/projects/${p1.id}/agent/conversations/${conv.id}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ content: '지연된 task 알려줘' }),
  });
  console.log(`content-type: ${res.headers.get('content-type')}, content-encoding: ${res.headers.get('content-encoding') ?? '-'}, x-accel-buffering: ${res.headers.get('x-accel-buffering')}`);
  const got = [];
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    const now = Date.now();
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? 'null');
      got.push({ event, key: `${event}:${data?.status ?? data?.text ?? ''}`, at: now - t0 });
    }
  }
  for (const g of got) console.log(`  +${String(g.at).padStart(5)} ms  ${g.key}${sent[g.key] ? `  (relay lag ${t0 + g.at - sent[g.key]} ms)` : ''}`);
  const running = got.find((g) => g.key === 'tool:running');
  const doneT = got.find((g) => g.key === 'tool:done');
  const firstDelta = got.find((g) => g.event === 'delta');
  const gap = firstDelta && running ? firstDelta.at - running.at : -1;
  const gapDone = doneT && running ? doneT.at - running.at : -1;
  console.log(`tool running → first delta: ${gap} ms (need > 100), running → done: ${gapDone} ms (tool took ${TOOL_MS})`);
  if (!(gap > 100)) failed++;
  if (!(gapDone > TOOL_MS - 100)) failed++;
  const maxLag = Math.max(...got.filter((g) => sent[g.key]).map((g) => t0 + g.at - sent[g.key]));
  console.log(`max relay lag: ${maxLag} ms`);
  if (maxLag > 100) failed++;
} catch (e) {
  failed++;
  console.error(e);
} finally {
  server.kill();
  fake.close();
}
console.log(failed ? `\nFAIL (${failed})` : '\nPASS: tool events are relayed as they happen');
process.exit(failed ? 1 : 0);
