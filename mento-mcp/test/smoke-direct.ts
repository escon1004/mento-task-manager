/**
 * Smoke test of /mcp/direct against a running mento-mcp + real backend, as an external client would use it
 * (no Authorization header: mento-mcp logs in with MCP_DIRECT_EMAIL). Creates project "MCP 테스트" with one
 * task + checklist, verifies it through the backend REST API, then archives and deletes it.
 *   E2E_PASSWORD=<seed password> npx tsx test/smoke-direct.ts
 * Env: MCP_DIRECT_URL (default http://localhost:4200/mcp/direct), BACKEND_URL (default http://localhost:4000/api/v1),
 *      KEEP=1 to keep the project, E2E_OUT=<file> for a UTF-8 report.
 */
import { writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const URL_ = process.env.MCP_DIRECT_URL ?? 'http://localhost:4200/mcp/direct';
const B = process.env.BACKEND_URL ?? 'http://localhost:4000/api/v1';
const PASSWORD = process.env.E2E_PASSWORD;
if (!PASSWORD) throw new Error('E2E_PASSWORD is required (for verification and cleanup through the backend)');

const out: string[] = [];
let passed = 0;
let failed = 0;
const say = (s: string) => out.push(s);
const check = (name: string, ok: unknown, info?: unknown) => {
  ok ? passed++ : failed++;
  say(`  ${ok ? '✓' : '✗'} ${name}${!ok && info !== undefined ? `\n      ${JSON.stringify(info).slice(0, 600)}` : ''}`);
};

async function main() {
  const login: any = await (await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'haneul@example.com', password: PASSWORD }) })).json();
  const H = { Authorization: `Bearer ${login.accessToken}`, 'Content-Type': 'application/json' };
  const rest = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(B + path, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text();
    return { status: r.status, json: t ? JSON.parse(t) : null };
  };

  const client = new Client({ name: 'smoke-direct', version: '0.0.1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(URL_))); // no headers at all
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, data: r.structuredContent, text: r.content?.[0]?.text ?? '' };
  };
  say(`smoke /mcp/direct → ${URL_} (backend ${B})`);
  const { tools } = await client.listTools();
  check(`tools/list without Authorization: ${tools.length} tools`, tools.length >= 25);
  const ctx = await call('get_context');
  check('auto-login as 김하늘', JSON.stringify(ctx.data).includes('김하늘'), ctx.text);

  let projectId: string | null = null;
  try {
    const cp = await call('create_project', { name: 'MCP 테스트', description: '외부 MCP 클라이언트 스모크 테스트 (삭제 예정)', startDate: '2026-12-07', endDate: '2026-12-31', members: [{ user: '박민수', role: 'member' }] });
    check('create_project → proposal', !cp.isError && cp.data?.proposalId, cp.text);
    const ap = await call('apply_proposal', { proposalId: cp.data.proposalId });
    const proj = ap.data?.created?.find((x: any) => x.type === 'project');
    projectId = proj?.id ?? null;
    check('apply_proposal (no X-Mento-Confirm) → project created', ap.data?.status === 'done' && projectId, ap.text);
    say(`    created: ${JSON.stringify(ap.data?.created)} hint: ${ap.data?.hint}`);

    const ct = await call('create_task', { projectId, title: 'MCP 스모크 Task', assignee: '박민수', start: '2026-12-08', due: '2026-12-11', checklist: ['첫 항목'] });
    check('create_task → proposal', !ct.isError && ct.data?.proposalId, ct.text);
    const ctA = await call('apply_proposal', { proposalId: ct.data.proposalId });
    const task = ctA.data?.created?.find((x: any) => x.type === 'task');
    check('task created', ctA.data?.status === 'done' && task?.id, ctA.text);
    say(`    task: ${JSON.stringify(task)}`);
    const ck = await call('add_checklist_items', { taskId: task.id, items: ['둘째 항목', '셋째 항목'] });
    const ckA = await call('apply_proposal', { proposalId: ck.data?.proposalId });
    check('add_checklist_items applied', ckA.data?.status === 'done', ckA.text);
    const ut = await call('update_task', { taskId: task.id, priority: 'high', due: '2026-12-14' });
    const utA = await call('apply_proposal', { proposalId: ut.data?.proposalId });
    check('update_task applied', utA.data?.status === 'done', utA.text);
    const again = await call('apply_proposal', { proposalId: ut.data?.proposalId });
    check('second apply refused (ALREADY_APPLIED)', again.isError && /ALREADY_APPLIED/.test(again.text), again.text);

    // verify through the backend itself
    const p = await rest('GET', `/projects/${projectId}`);
    check('GET /projects/:id → MCP 테스트', p.status === 200 && p.json?.name === 'MCP 테스트', p);
    const mem = await rest('GET', `/projects/${projectId}/members`);
    check('members: 김하늘 admin + 박민수 member', mem.json?.items?.some((m: any) => m.user?.name === '김하늘' && m.role === 'admin') && mem.json?.items?.some((m: any) => m.user?.name === '박민수' && m.role === 'member'), mem.json);
    const t = await rest('GET', `/tasks/${task.id}`);
    check('GET /tasks/:id → priority high, end 12-14, checklist 3', t.json?.priority === 'high' && t.json?.endDate === '2026-12-14' && t.json?.checklist?.length === 3, t.json);
    const acts = await rest('GET', `/tasks/${task.id}/activities`);
    const texts = (acts.json?.items ?? []).map((a: any) => a.text);
    say(`    activity: ${JSON.stringify(texts)}`);
    check("activity shows 'Agent(김하늘 요청)'", texts.some((x: string) => /Agent\(김하늘 요청\)/.test(x)), texts);
  } finally {
    if (projectId && process.env.KEEP !== '1') {
      const ar = await rest('POST', `/projects/${projectId}/archive`);
      const del = await rest('DELETE', `/projects/${projectId}`);
      check(`cleanup: archive ${ar.status}, delete ${del.status}`, ar.status === 204 && del.status === 204, { ar, del });
      const gone = await rest('GET', `/projects/${projectId}`);
      check('project gone (404)', gone.status === 404, gone.status);
    }
  }
  say(`\n${passed} passed, ${failed} failed`);
}

main()
  .catch((e) => { failed++; say(`FATAL ${e?.stack ?? e}`); })
  .finally(() => {
    const text = out.join('\n') + '\n';
    if (process.env.E2E_OUT) writeFileSync(process.env.E2E_OUT, text, 'utf8');
    else process.stdout.write(text);
    process.exitCode = failed ? 1 : 0;
  });
