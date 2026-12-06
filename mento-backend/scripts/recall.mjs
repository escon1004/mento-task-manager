// recall@5 for task search over 10 query pairs built on the seed (searchMock descriptions + comments),
// per mode (keyword / semantic / hybrid), plus "a non-member project never appears".
//   npm run test:recall            (QDRANT_URL defaults to http://localhost:6333)
// Semantic/hybrid need Qdrant: a fake OpenAI-compatible embedding server (character-bigram hashing, 256-d) is started
// so the dense path runs without a real model. Without Qdrant the backend answers mode=keyword (SQLite fallback):
// the script then reports semantic/hybrid as "fallback" and only enforces the keyword threshold.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = 4013;
const EMB_PORT = 4198;
const BASE = `http://localhost:${PORT}/api/v1`;
const QDRANT_URL = process.env.QDRANT_URL || 'http://localhost:6333';
const env = {
  ...process.env,
  ENV_FILE: '.env.demo',
  DATABASE_URL: 'file:../.data/recall.db',
  PORT: String(PORT),
  AGENT_MODE: 'mock',
  DEMO_TODAY: '2026-12-06',
  QDRANT_URL,
  LOG_LEVEL: 'warn',
  LOG_PRETTY: 'false',
};
mkdirSync(resolve(root, '.data'), { recursive: true });
for (const f of ['recall.db', 'recall.db-wal', 'recall.db-shm']) rmSync(resolve(root, '.data', f), { force: true });
const sh = (args) => {
  const r = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', args, { cwd: root, env, stdio: 'pipe', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(r.stdout?.toString(), r.stderr?.toString());
    process.exit(1);
  }
};
sh(['prisma', 'migrate', 'deploy']);
sh(['tsx', 'prisma/seed.ts']);

// ---- fake embedding server: /v1/embeddings, /v1/models
const DIM = 256;
function embed(text) {
  const v = new Array(DIM).fill(0);
  const s = text.toLowerCase().replace(/\s+/g, ' ');
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    if (g.includes(' ')) continue;
    const h = createHash('md5').update(g).digest();
    v[h.readUInt16LE(0) % DIM] += h[2] & 1 ? 1 : -1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}
const emb = createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    if (req.url.endsWith('/models')) return res.end(JSON.stringify({ data: [{ id: 'fake-embed' }] }));
    const body = JSON.parse(b || '{}');
    const input = Array.isArray(body.input) ? body.input : [body.input];
    res.end(JSON.stringify({ data: input.map((t, index) => ({ index, embedding: embed(String(t)) })), model: 'fake-embed' }));
  });
});
await new Promise((ok) => emb.listen(EMB_PORT, ok));

const PAIRS = [
  ['결제 오류', 'API 연동'],
  ['로그인 에러', '로그인 화면 개발'],
  ['QA 일정', 'QA 시나리오 작성'],
  ['환불 규정', '결제 정책 정리'],
  ['푸시 알림 발송', '알림 서버 구축'],
  ['회원 테이블 구조', 'DB 스키마 설계'],
  ['컴포넌트 규칙', '디자인 시스템 정리'],
  ['온보딩 그림', '온보딩 일러스트'],
  ['도넛 차트', '대시보드 차트'],
  ['이해관계자 인터뷰', '요구사항 정의'],
];

const server = spawn(process.execPath, ['dist/main.js'], { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, path, { token, body } = {}) {
  const res = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}
let failed = 0;
try {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + '/health')).ok) break; } catch { /* not up */ }
    await sleep(500);
  }
  const login = async (email) => (await api('POST', '/auth/login', { body: { email, password: 'mento1234' } })).json.accessToken;
  const token = await login('haneul@example.com');
  const qdrantUp = await fetch(QDRANT_URL).then((r) => r.ok).catch(() => false);
  console.log(`Qdrant ${QDRANT_URL}: ${qdrantUp ? 'up' : 'not reachable → SQLite fallback'}`);

  if (qdrantUp) {
    await api('PUT', '/settings/llm', {
      token,
      body: { chat: { baseUrl: `http://localhost:${EMB_PORT}/v1`, model: 'none' }, embedding: { sameAsChat: true, model: 'fake-embed', dimension: DIM }, baseUpdatedAt: null },
    });
    const job = await api('POST', '/settings/search/reindex', { token });
    for (let i = 0; i < 120; i++) {
      const j = await api('GET', `/settings/search/reindex/${job.json.jobId}`, { token });
      if (j.json.status === 'done' || j.json.status === 'failed') {
        console.log(`reindex ${j.json.status}: ${j.json.processed}/${j.json.total}`, j.json.error ?? '');
        break;
      }
      await sleep(500);
    }
  }

  const projects = (await api('GET', '/projects', { token })).json.items;
  const p1 = projects.find((p) => p.name === '모바일 앱 리뉴얼');
  for (const mode of ['keyword', 'semantic', 'hybrid']) {
    let hits = 0;
    let answered = null;
    const misses = [];
    for (const [q, want] of PAIRS) {
      const r = await api('GET', `/projects/${p1.id}/tasks/search?mode=${mode}&limit=5&q=${encodeURIComponent(q)}`, { token });
      answered = r.json.mode;
      const titles = r.json.items.map((i) => i.task.title);
      if (titles.includes(want)) hits++;
      else misses.push(`${q} → [${titles.join(', ')}]`);
    }
    const recall = hits / PAIRS.length;
    const fellBack = answered !== mode;
    console.log(`${mode.padEnd(8)} recall@5 = ${recall.toFixed(2)} (${hits}/${PAIRS.length})${fellBack ? ` — answered as ${answered} (fallback)` : ''}`);
    for (const m of misses) console.log(`         miss: ${m}`);
    const threshold = mode === 'semantic' ? 0.6 : 0.8;
    if (!fellBack && recall < threshold) {
      failed++;
      console.log(`  FAIL ${mode} recall below ${threshold}`);
    }
  }

  // isolation: a query that only matches another project's tasks never shows up in p1, and non-members get 404
  const other = await api('GET', `/projects/${p1.id}/tasks/search?q=${encodeURIComponent('챗봇 FAQ 티켓')}&limit=20`, { token });
  const p1Ids = new Set((await api('GET', `/projects/${p1.id}/tasks`, { token })).json.items.map((t) => t.id));
  const leak = other.json.items.filter((i) => !p1Ids.has(i.task.id) || i.task.projectId !== p1.id);
  console.log(`isolation: other-project query in p1 → ${other.json.items.length} items, ${leak.length} from other projects`);
  if (leak.length) failed++;
  const outsider = await login('minji@example.com');
  const o = await api('GET', `/projects/${p1.id}/tasks/search?q=${encodeURIComponent('결제')}`, { token: outsider });
  console.log(`isolation: non-member search → ${o.status}`);
  if (o.status !== 404) failed++;
  const p2 = projects.find((p) => p.name !== p1.name);
  if (p2) {
    const own = await api('GET', `/projects/${p2.id}/tasks/search?q=${encodeURIComponent('결제 오류')}&limit=20`, { token });
    const bad = own.json.items.filter((i) => i.task.projectId !== p2.id);
    console.log(`isolation: '${p2.name}' search for a p1 term → ${bad.length} foreign items`);
    if (bad.length) failed++;
  }
} catch (e) {
  failed++;
  console.error(e);
} finally {
  server.kill();
  emb.close();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nrecall checks passed');
process.exit(failed ? 1 : 0);
