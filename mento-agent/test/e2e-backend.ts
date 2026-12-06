/**
 * Agent E2E through the real backend (backend → mento-agent → mento-mcp → backend).
 *   E2E_PASSWORD=<seed password> E2E_LABEL=llm npx tsx test/e2e-backend.ts
 * Env: BACKEND_URL (default http://localhost:4000/api/v1), E2E_PROJECT (default: the seed project '모바일 앱 리뉴얼'),
 *      E2E_SET_LLM=1 to point 설정 > LLM at the fake OpenAI server (E2E_FAKE_URL, default http://localhost:4296/v1),
 *      E2E_OUT=<file> to write the report as UTF-8 (the Windows console is cp949).
 * Creates conversations, messages and notifications in the backend DB; changes no task.
 */
import { writeFileSync } from 'node:fs';

const B = process.env.BACKEND_URL ?? 'http://localhost:4000/api/v1';
const PASSWORD = process.env.E2E_PASSWORD;
if (!PASSWORD) throw new Error('E2E_PASSWORD is required');
const LABEL = process.env.E2E_LABEL ?? 'agent';

const out: string[] = [];
let passed = 0;
let failed = 0;
const log = (s: string) => { out.push(s); };
const check = (name: string, ok: boolean, detail?: unknown) => {
  ok ? passed++ : failed++;
  log(`  ${ok ? '✓' : '✗'} ${name}${!ok && detail !== undefined ? `\n      ${JSON.stringify(detail).slice(0, 600)}` : ''}`);
};
const note = (s: string) => log(`    ${s}`);

async function login(email: string) {
  const r = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) });
  const b: any = await r.json();
  if (!r.ok) throw new Error(`login ${email}: ${r.status}`);
  return (b.accessToken ?? b.token ?? b.tokens?.accessToken) as string;
}
async function api(token: string, method: string, path: string, body?: unknown) {
  const r = await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}
/** POST a message with Accept: text/event-stream and collect the events */
async function send(token: string, projectId: string, cid: string, content: string) {
  const r = await fetch(`${B}/projects/${projectId}/agent/conversations/${cid}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ content }),
  });
  const raw = await r.text();
  const events: { event: string; data: any }[] = [];
  for (const block of raw.split('\n\n')) {
    const ev = /^event: (.+)$/m.exec(block)?.[1];
    const data = /^data: (.+)$/m.exec(block)?.[1];
    if (ev && data) events.push({ event: ev, data: JSON.parse(data) });
  }
  const done = events.find((e) => e.event === 'done')?.data;
  const error = events.find((e) => e.event === 'error')?.data;
  const deltas = events.filter((e) => e.event === 'delta').map((e) => e.data.text).join('');
  const tools = events.filter((e) => e.event === 'tool').map((e) => `${e.data.name}:${e.data.status}`);
  return { status: r.status, events, done, error, deltas, tools, raw };
}
const ok2xx = (s: number) => s === 200 || s === 201;
const notifications = async (token: string) => {
  const r = await api(token, 'GET', '/notifications?limit=100');
  return (r.json?.items ?? r.json ?? []) as any[];
};

async function main() {
  const [admin, viewer, outsider, minsu] = await Promise.all(['haneul@example.com', 'seojun@partner.example.com', 'minji@example.com', 'minsu@example.com'].map(login));

  let projectId = process.env.E2E_PROJECT;
  if (!projectId) {
    const ps = await api(admin, 'GET', '/projects');
    const list = (ps.json.items ?? ps.json) as any[];
    projectId = (list.find((p) => p.name === '모바일 앱 리뉴얼') ?? list[0]).id as string;
  }
  log(`[${LABEL}] backend=${B} project=${projectId}`);

  if (process.env.E2E_SET_LLM === '1') {
    const cur = await api(admin, 'GET', '/settings/llm');
    const r = await api(admin, 'PUT', '/settings/llm', {
      chat: { provider: 'custom', baseUrl: process.env.E2E_FAKE_URL ?? 'http://localhost:4296/v1', apiKey: 'sk-fake-e2e', model: 'fake-model', temperature: 0, maxTokens: 1024 },
      embedding: { sameAsChat: true, model: cur.json.embedding?.model ?? 'fake-embedding' },
      baseUpdatedAt: cur.json.updatedAt ?? null,
    });
    check('PUT /settings/llm → fake OpenAI server', r.status === 200, r.json);
  }

  // ---------------------------------------------------------------- admin multi-turn
  log('\nadmin multi-turn: 지연 → 그거 담당자한테 알림 → confirm');
  const minsuBefore = (await notifications(minsu)).length;
  const conv = await api(admin, 'POST', `/projects/${projectId}/agent/conversations`, {});
  check('POST conversations → 201', conv.status === 201, conv.json);
  const cid = conv.json.id as string;

  const t1 = await send(admin, projectId, cid, '지연된 task 알려줘');
  check('turn 1: SSE user_message … done', t1.status === 200 && !!t1.done && t1.events[0]?.event === 'user_message', { status: t1.status, error: t1.error, raw: t1.raw.slice(0, 300) });
  const r1 = t1.done ?? {};
  note(`turn 1 model=${r1.model} tools=[${t1.tools.join(', ')}] deltas=${t1.deltas.length} chars`);
  note(`turn 1 content: ${String(r1.content).replace(/\n/g, ' / ')}`);
  check('turn 1: answered by mento-agent (tool events streamed from the agent)', t1.tools.some((t) => t.startsWith('search_tasks')), t1.tools);
  check('turn 1: 2 delayed task cards (API 연동, QA 시나리오 작성)', (r1.tasks ?? []).length === 2 && r1.tasks.some((t: any) => t.title === 'API 연동'), r1.tasks);
  check('turn 1: deltas streamed', t1.deltas.length > 0);

  const t2 = await send(admin, projectId, cid, '그거 담당자한테 알림 보내줘');
  const r2 = t2.done ?? {};
  check('turn 2: done', t2.status === 200 && !!t2.done, { error: t2.error, raw: t2.raw.slice(0, 300) });
  note(`turn 2 model=${r2.model} tools=[${t2.tools.join(', ')}]`);
  note(`turn 2 content: ${String(r2.content).replace(/\n/g, ' / ')}`);
  const acts: any[] = r2.actions ?? [];
  note(`turn 2 actions: ${JSON.stringify(acts.map((a) => ({ id: a.id, type: a.type, kind: a.kind, label: a.label, taskIds: a.params?.taskIds, summary: a.summary })))}`);
  check('turn 2: "그거" resolved from history → notify action(s) for the 2 delayed tasks',
    acts.length > 0 && acts.every((a) => a.type === 'notify_assignees' || (a.type === 'apply_proposal' && a.kind === 'notify_assignee')), acts);
  check('turn 2: action ids issued by backend', acts.every((a) => typeof a.id === 'string' && a.id.length > 0), acts);
  check('nothing sent before confirm', (await notifications(minsu)).length === minsuBefore);

  // history stored by backend
  const hist = await api(admin, 'GET', `/projects/${projectId}/agent/conversations/${cid}/messages`);
  check('GET messages: 4 stored (user, agent, user, agent)', hist.json?.items?.length === 4, hist.json?.items?.map((m: any) => m.role));

  // viewer cannot run someone else's action; outsider cannot see project
  if (acts[0]) {
    const v = await api(viewer, 'POST', `/projects/${projectId}/agent/actions/${acts[0].id}`, { confirm: true });
    check("viewer runs admin's action → 404", v.status === 404, v.json);
  }

  // confirm (preview first for the first action)
  if (acts[0]) {
    const pv = await api(admin, 'POST', `/projects/${projectId}/agent/actions/${acts[0].id}`, { confirm: false });
    note(`preview: ${pv.status} status=${pv.json?.status} msg=${pv.json?.message?.content ?? pv.json?.reply?.content}`);
    check('confirm:false → needs_confirmation (no send)', ok2xx(pv.status) && pv.json?.status === 'needs_confirmation' && (await notifications(minsu)).length === minsuBefore, pv.json);
  }
  for (const a of acts) {
    const r = await api(admin, 'POST', `/projects/${projectId}/agent/actions/${a.id}`, { confirm: true });
    note(`confirm ${a.type}/${a.kind ?? '-'}: ${r.status} status=${r.json?.status} msg=${r.json?.message?.content ?? r.json?.reply?.content ?? r.json?.error?.message}`);
    check(`confirm:true ${a.label ?? a.type} → done`, ok2xx(r.status) && r.json?.status === 'done', r.json);
  }
  const minsuAfter = await notifications(minsu);
  const fresh = minsuAfter.slice(0, minsuAfter.length - minsuBefore);
  note(`박민수 new notifications: ${JSON.stringify(fresh.map((n) => n.text ?? n.message ?? n))}`);
  check('박민수 received a notification', minsuAfter.length > minsuBefore, { before: minsuBefore, after: minsuAfter.length });
  const viaShown = fresh.some((n) => /Agent\(김하늘 요청\)/.test(JSON.stringify(n)));
  note(`${viaShown ? 'OK' : 'MISMATCH'}: MCP-applied notification text ${viaShown ? 'shows' : 'does not show'} 'Agent(김하늘 요청)' ${viaShown ? '' : '(backend POST /notifications stores text as sent, ignores X-Mento-Via)'}`);
  if (acts[0]) {
    const again = await api(admin, 'POST', `/projects/${projectId}/agent/actions/${acts[0].id}`, { confirm: true });
    check('second confirm → 409 (already done)', again.status === 409, again.json);
  }

  // ---------------------------------------------------------------- viewer
  log('\nviewer (read-only)');
  const vc = await api(viewer, 'POST', `/projects/${projectId}/agent/conversations`, {});
  const vcid = vc.json.id as string;
  const v1 = await send(viewer, projectId, vcid, '지연된 task 알려줘');
  check('viewer turn 1: can read delayed tasks', (v1.done?.tasks ?? []).length === 2, { error: v1.error, content: v1.done?.content });
  const v2 = await send(viewer, projectId, vcid, '그거 담당자한테 알림 보내줘');
  note(`viewer turn 2 content: ${String(v2.done?.content).replace(/\n/g, ' / ')}`);
  note(`viewer turn 2 actions: ${JSON.stringify(v2.done?.actions ?? [])}`);
  check('viewer turn 2: no notify action offered', !(v2.done?.actions ?? []).some((a: any) => a.type === 'notify_assignees' || a.kind === 'notify_assignee'), v2.done?.actions);
  check('viewer turn 2: answer says no permission', /권한/.test(String(v2.done?.content)), v2.done?.content);

  // ---------------------------------------------------------------- outsider
  log('\nnon-member');
  const oc = await api(outsider, 'POST', `/projects/${projectId}/agent/conversations`, {});
  check('outsider POST conversations → 404', oc.status === 404, oc.json);
  const om = await api(outsider, 'POST', `/projects/${projectId}/agent/messages`, { content: '지연된 task 알려줘' });
  check('outsider POST messages → 404', om.status === 404, om.json);
  const oconv = await api(outsider, 'POST', `/projects/${projectId}/agent/conversations/${cid}/messages`, { content: '지연된 task 알려줘' });
  check("outsider posts into admin's conversation → 404", oconv.status === 404, oconv.json);

  log(`\n${passed} passed, ${failed} failed`);
}

main()
  .catch((e) => { failed++; log(`FATAL ${e?.stack ?? e}`); })
  .finally(() => {
    const text = out.join('\n') + '\n';
    if (process.env.E2E_OUT) writeFileSync(process.env.E2E_OUT, text, 'utf8');
    else process.stdout.write(text);
    process.exitCode = failed ? 1 : 0;
  });
