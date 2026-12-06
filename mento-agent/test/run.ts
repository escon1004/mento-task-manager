/**
 * mento-agent end-to-end test (no API key, no backend needed):
 *   mento-mcp (MOCK_BACKEND=1)  ←  agent (mock mode)   and   agent (llm mode)  →  fake OpenAI server
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { startFake } from './fakeLlm.js';

const MCP_PORT = 4297; // for the mock agent
const MCP_PORT_LLM = 4298; // separate fixture state for the llm agent
const FAKE_PORT = 4296;
const MOCK_AGENT = 4195;
const LLM_AGENT = 4196;
const ADMIN = 'mock-u1'; // 김하늘 admin
const VIEWER = 'mock-u6'; // 한서준 viewer

let passed = 0;
let failed = 0;
function check(name: string, cond: unknown, info?: unknown) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}`, info !== undefined ? JSON.stringify(info).slice(0, 600) : ''); }
}

const children: ChildProcess[] = [];
function start(cwd: string, env: Record<string, string>) {
  const c = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd, env: { ...process.env, LOG_LEVEL: 'silent', ...env }, stdio: ['ignore', 'inherit', 'inherit'] });
  children.push(c);
}
async function waitFor(url: string, ms = 20000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`not up: ${url}`);
}

const user = (token: string) =>
  token === VIEWER ? { id: 'u6', name: '한서준', role: 'viewer', canProjectMemory: false } : { id: 'u1', name: '김하늘', role: 'admin', canProjectMemory: true };

function body(token: string, content: string, extra: Record<string, unknown> = {}) {
  return { conversationId: 'conv1', projectId: 'p1', content, user: user(token), history: [], summary: null, needsSummary: false, memories: [], ...extra };
}

async function sse(port: number, token: string, b: unknown) {
  const res = await fetch(`http://localhost:${port}/v1/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: `Bearer ${token}`, 'X-Request-Id': `t-${Date.now()}` },
    body: JSON.stringify(b),
  });
  // read incrementally so each event keeps its arrival time (`at`)
  const events: { event?: string; data: any; at: number }[] = [];
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done: end } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (!block.trim()) continue;
      const ev = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      events.push({ event: ev, data: data ? JSON.parse(data) : null, at: Date.now() });
    }
    if (end) break;
  }
  const done = events.find((e) => e.event === 'done')?.data;
  const error = events.find((e) => e.event === 'error')?.data;
  const deltaText = events.filter((e) => e.event === 'delta').map((e) => e.data.text).join('');
  return { status: res.status, events, done, error, deltaText };
}

async function action(port: number, token: string, a: unknown, confirm: boolean) {
  const res = await fetch(`http://localhost:${port}/v1/actions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ projectId: 'p1', confirm, action: a }),
  });
  return res.json() as Promise<any>;
}

function orderOk(events: { event?: string }[]) {
  const names = events.map((e) => e.event);
  const doneIdx = names.indexOf('done');
  return doneIdx === names.length - 1 && names.slice(0, doneIdx).every((n) => n === 'delta' || n === 'tool') && names.includes('delta');
}

async function main() {
  const { server, state } = await startFake(FAKE_PORT);
  start('../mento-mcp', { PORT: String(MCP_PORT), MOCK_BACKEND: '1', DEMO_TODAY: '2026-12-06' });
  start('../mento-mcp', { PORT: String(MCP_PORT_LLM), MOCK_BACKEND: '1', DEMO_TODAY: '2026-12-06' });
  const common = { MCP_URL: `http://localhost:${MCP_PORT}/mcp`, BACKEND_URL: `http://localhost:${FAKE_PORT}/api/v1`, INTERNAL_TOKEN: 'test-internal', LLM_CONFIG_TTL_MS: '0' };
  start('.', { ...common, PORT: String(MOCK_AGENT), AGENT_MODE: 'mock' });
  start('.', { ...common, MCP_URL: `http://localhost:${MCP_PORT_LLM}/mcp`, PORT: String(LLM_AGENT), AGENT_MODE: 'llm' });
  await Promise.all([waitFor(`http://localhost:${MCP_PORT}/health`), waitFor(`http://localhost:${MCP_PORT_LLM}/health`), waitFor(`http://localhost:${MOCK_AGENT}/health`), waitFor(`http://localhost:${LLM_AGENT}/health`)]);

  try {
    // ---------------- mock mode ----------------
    console.log('\nmock mode (AGENT_MODE=mock, real MCP tools)');
    const m1 = await sse(MOCK_AGENT, ADMIN, body(ADMIN, '현재 프로젝트 현황 알려줘'));
    check('"현재 프로젝트 현황 알려줘" → overview answer', m1.done?.message.content.includes('진행률') && m1.done.message.model === 'mento-mock', m1);
    check('SSE order: delta/tool… → done last', orderOk(m1.events), m1.events.map((e) => e.event));
    check('delta text equals final content', m1.deltaText === m1.done?.message.content);
    check('done has memoryCandidates [] and usedMemoryIds []', Array.isArray(m1.done?.memoryCandidates) && m1.done.memoryCandidates.length === 0 && Array.isArray(m1.done.usedMemoryIds));

    const m2 = await sse(MOCK_AGENT, ADMIN, body(ADMIN, '지연된 task 알려줘'));
    check('"지연된 task 알려줘" → 2 delayed task cards (t6 D+2, t10 D+1)', m2.done?.message.tasks.map((t: any) => `${t.taskId}:${t.badge}`).join(',') === 't6:D+2,t10:D+1', m2.done?.message);
    check('admin gets suggestion chips (알림, 일정 조정 제안)', m2.done?.message.actions.map((a: any) => a.type).join(',') === 'notify_assignees,propose_reschedule', m2.done?.message.actions);

    const m3 = await sse(MOCK_AGENT, ADMIN, body(ADMIN, '박민수 일정 조정해줘'));
    const card = m3.done?.message.actions[0];
    check('"박민수 일정 조정해줘" → confirm card (apply_proposal with changes)', card?.type === 'apply_proposal' && card.changes.some((c: any) => c.taskId === 't6' && c.to === '2026-12-06'), m3.done?.message);
    check('answer says it is only a proposal', /확인 카드/.test(m3.done?.message.content ?? ''));

    const vm = await sse(MOCK_AGENT, VIEWER, body(VIEWER, '박민수 일정 조정해줘'));
    check('viewer: no change proposal, explains permission', vm.done?.message.actions.length === 0 && /권한/.test(vm.done?.message.content ?? ''), vm.done?.message);
    const vm2 = await sse(MOCK_AGENT, VIEWER, body(VIEWER, '지연된 task 알려줘'));
    check('viewer: can read delayed tasks but gets no chips', vm2.done?.message.tasks.length === 2 && vm2.done.message.actions.length === 0, vm2.done?.message);

    const ms = await sse(MOCK_AGENT, ADMIN, body(ADMIN, '누가 제일 바빠?', { needsSummary: true, history: [{ role: 'user', content: '안녕' }, { role: 'agent', content: '안녕하세요' }] }));
    check('mock + needsSummary → newSummary string', typeof ms.done?.newSummary === 'string' && ms.done.newSummary.length > 0, ms.done);
    check('workload answer marks 박민수 overloaded', /박민수.*과부하/.test(ms.done?.message.content ?? ''));

    const mf = await sse(MOCK_AGENT, ADMIN, body(ADMIN, '그중 박민수 거만', { history: [{ role: 'user', content: '지연된 거 알려줘' }, { role: 'agent', content: '지연된 Task가 2건 있어요.' }] }));
    check('mock follow-up "그중 박민수 거만" → only 박민수 delayed task', mf.done?.message.tasks.map((t: any) => t.taskId).join(',') === 't6', mf.done?.message);

    const msr = await sse(MOCK_AGENT, ADMIN, body(ADMIN, '결제 오류 얘기 어디서 했지?'));
    check('mock search → "키워드 검색 결과입니다" when mode=keyword', /키워드 검색 결과입니다/.test(msr.done?.message.content ?? ''), msr.done?.message.content);

    const json = await fetch(`http://localhost:${MOCK_AGENT}/v1/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${ADMIN}` }, body: JSON.stringify(body(ADMIN, '지연된 task 알려줘')) });
    const jb: any = await json.json();
    check('JSON mode (Accept: application/json) returns the done body', json.status === 200 && jb.message?.tasks?.length === 2, jb);

    console.log('\nconfirm path (POST /v1/actions)');
    const rchip = m2.done.message.actions.find((a: any) => a.type === 'propose_reschedule');
    const rprev = await action(MOCK_AGENT, ADMIN, rchip, true);
    check('reschedule chip always returns needs_confirmation + confirm card', rprev.status === 'needs_confirmation' && rprev.message.actions[0]?.type === 'apply_proposal', rprev);
    const preview = await action(MOCK_AGENT, ADMIN, card, false);
    check('confirm:false → needs_confirmation with changes', preview.status === 'needs_confirmation' && preview.changes.length > 0, preview);
    const vApply = await action(MOCK_AGENT, VIEWER, card, true);
    check("viewer cannot apply admin's proposal", vApply.status === 'failed', vApply);
    const applied = await action(MOCK_AGENT, ADMIN, card, true);
    check('confirm:true → done', applied.status === 'done', applied);
    const again = await action(MOCK_AGENT, ADMIN, card, true);
    check('second confirm → failed (already applied)', again.status === 'failed' && /이미/.test(again.message.content), again);
    const chip = m2.done.message.actions.find((a: any) => a.type === 'notify_assignees');
    const notify = await action(MOCK_AGENT, ADMIN, chip, true);
    check('notify chip with confirm:true sends notifications', notify.status === 'done' && /알림을 보냈어요/.test(notify.message.content), notify);

    // ---------------- llm mode ----------------
    console.log('\nllm mode (LangChain createAgent + fake OpenAI-compatible server)');
    state.requests.length = 0;
    const l1 = await sse(LLM_AGENT, ADMIN, body(ADMIN, '지연된 거 알려줘'));
    check('answer streamed, model id from llm-config', l1.done?.message.model === 'fake-model' && /지연된 Task가 2건/.test(l1.done.message.content), l1);
    check('SSE order: delta/tool… → done last', orderOk(l1.events), l1.events.map((e) => e.event));
    check('tool events emitted (get_context, search_tasks)', l1.events.filter((e) => e.event === 'tool' && e.data.status === 'done').map((e) => e.data.name).join(',') === 'get_context,search_tasks', l1.events.filter((e) => e.event === 'tool'));
    check('task cards from tool results (t6, t10)', l1.done?.message.tasks.map((t: any) => t.taskId).join(',') === 't6,t10', l1.done?.message.tasks);
    const toolEv = l1.events.filter((e) => e.event === 'tool').map((e) => `${e.data.name}:${e.data.status}`);
    check('exactly one running + one done per tool call, running first', toolEv.join(',') === 'get_context:running,get_context:done,search_tasks:running,search_tasks:done', toolEv);

    // 'running' must reach the client while the model is still streaming the tool call's arguments
    state.argDelayMs = 600;
    state.toolStreams.length = 0;
    const slow = await sse(LLM_AGENT, ADMIN, body(ADMIN, '지연된 거 알려줘'));
    state.argDelayMs = 0;
    const st = state.toolStreams.find((x) => x.name === 'search_tasks');
    const runAt = slow.events.find((e) => e.event === 'tool' && e.data.name === 'search_tasks' && e.data.status === 'running')?.at;
    check('tool running is emitted on the first tool_call chunk (before its arguments finish)', !!st && !!runAt && runAt < st.lastAt - 200, { runAt, st });
    check('slow stream: still one running + one done per call', slow.events.filter((e) => e.event === 'tool' && e.data.status === 'running').length === 2 && slow.events.filter((e) => e.event === 'tool' && e.data.status === 'done').length === 2, slow.events.filter((e) => e.event === 'tool'));
    check('chips from get_context permissions', l1.done?.message.actions.length === 2);
    check('token usage reported', l1.done?.usage.inputTokens > 0 && l1.done.usage.outputTokens > 0, l1.done?.usage);
    const first = state.requests.find((r) => r.stream);
    check('apply_* tools are not offered to the model', !first.tools.some((t: any) => t.function.name.startsWith('apply_')) && first.tools.some((t: any) => t.function.name === 'search_tasks'));
    check('system prompt has the rules (Korean, get_context, keyword note, memory rule)', /get_context/.test(first.messages[0].content) && /키워드 검색 결과입니다/.test(first.messages[0].content) && /기억이 현재 데이터/.test(first.messages[0].content));

    console.log('\nmulti-turn (short-term memory)');
    const history = [{ role: 'user', content: '지연된 거 알려줘' }, { role: 'agent', content: l1.done.message.content, tasks: l1.done.message.tasks }];
    state.requests.length = 0;
    const l2 = await sse(LLM_AGENT, ADMIN, body(ADMIN, '그중 박민수 거만', { history }));
    check('follow-up uses history → only 박민수 task (t6)', l2.done?.message.tasks.map((t: any) => t.taskId).join(',') === 't6' && /API 연동/.test(l2.done.message.content), l2.done?.message);
    const sent = state.requests.find((r) => r.stream).messages;
    check('model received system → history(2) → question', sent[0].role === 'system' && sent[1].role === 'user' && sent[1].content === '지연된 거 알려줘' && sent[2].role === 'assistant' && /답변에 붙은 Task/.test(sent[2].content) && sent[3].content === '그중 박민수 거만', sent.slice(0, 4).map((m: any) => [m.role, String(m.content).slice(0, 40)]));
    const noHist = await sse(LLM_AGENT, ADMIN, body(ADMIN, '그중 박민수 거만'));
    check('without history the same question cannot be resolved', noHist.done?.message.tasks.length === 0, noHist.done?.message);

    console.log('\nsummary + long-term memory');
    state.requests.length = 0;
    const l3 = await sse(LLM_AGENT, ADMIN, body(ADMIN, '결제 관련 얘기 찾아줘. 앞으로 지연 보고는 담당자별로 묶어줘', {
      history, summary: '- 이전: 프로젝트 현황을 물음', needsSummary: true,
      memories: [{ id: 'mem2', scope: 'project', text: '결제 API는 1월 말까지 박민수가 맡기로 결정함' }],
    }));
    check('needsSummary → newSummary', typeof l3.done?.newSummary === 'string' && l3.done.newSummary.length > 0, l3.done);
    const sys = state.requests.find((r) => r.stream).messages[0].content;
    check('summary and 참고 기억 injected into system prompt', sys.includes('이전 대화 요약') && sys.includes('- 이전: 프로젝트 현황을 물음') && sys.includes('참고 기억') && sys.includes('[mem2]'));
    check('admin memoryCandidates keep project scope, PII dropped', l3.done?.memoryCandidates.some((m: any) => m.scope === 'project') && !l3.done.memoryCandidates.some((m: any) => /010-/.test(m.text)), l3.done?.memoryCandidates);
    check('usedMemoryIds only lists known ids', JSON.stringify(l3.done?.usedMemoryIds) === '["mem2"]', l3.done?.usedMemoryIds);
    check('newSummary/memory computed after streaming, before done', orderOk(l3.events));

    const v3 = await sse(LLM_AGENT, VIEWER, body(VIEWER, '앞으로 지연 보고는 담당자별로 묶어줘. 지연된 거 알려줘'));
    check('viewer memoryCandidates never contain project scope', v3.done?.memoryCandidates.length > 0 && v3.done.memoryCandidates.every((m: any) => m.scope === 'user'), v3.done?.memoryCandidates);
    check('viewer gets no chips in llm mode', v3.done?.message.actions.length === 0, v3.done?.message.actions);

    console.log('\nwrites in llm mode');
    const l4 = await sse(LLM_AGENT, ADMIN, body(ADMIN, '박민수 일정 조정해줘'));
    check('admin: confirm card from propose_reschedule', l4.done?.message.actions[0]?.type === 'apply_proposal', l4.done?.message);
    const v4 = await sse(LLM_AGENT, VIEWER, body(VIEWER, '박민수 일정 조정해줘'));
    check('viewer: tool error explained, no proposal', v4.done?.message.actions.length === 0 && /권한/.test(v4.done?.message.content ?? ''), v4.done?.message);

    console.log('\nerrors');
    state.configured = false;
    const nc = await sse(LLM_AGENT, ADMIN, body(ADMIN, '지연된 거 알려줘'));
    check('AGENT_MODE=llm without settings → error LLM_NOT_CONFIGURED', nc.error?.code === 'LLM_NOT_CONFIGURED', nc.events);
    state.configured = true;
    const bad = await fetch(`http://localhost:${LLM_AGENT}/v1/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    check('no user token → 401', bad.status === 401);
  } finally {
    for (const c of children) c.kill();
    server.close();
  }
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  for (const c of children) c.kill();
  process.exit(1);
});
