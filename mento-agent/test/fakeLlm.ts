/**
 * Fake OpenAI-compatible server + fake backend /internal/llm-config, so the real LLM path
 * (LangChain createAgent → tool calls → MCP → streaming) runs without an API key.
 * The script picks tools from the conversation, so it only answers follow-ups correctly when
 * the agent really sends history.
 */
import { createServer, type Server } from 'node:http';

export interface FakeState {
  configured: boolean;
  requests: any[];
  /** Delay between a streamed tool call's first chunk (id + name) and its argument chunks, like a real model. */
  argDelayMs: number;
  /** When each streamed tool call started and finished streaming. */
  toolStreams: { name: string; firstAt: number; lastAt: number }[];
}

const words = (s: unknown) => (typeof s === 'string' ? s : Array.isArray(s) ? s.map((c: any) => c.text ?? '').join('') : '');

function decide(body: any): { content?: string; toolCalls?: { name: string; args: any }[] } {
  const msgs: any[] = body.messages;
  const tools: string[] = (body.tools ?? []).map((t: any) => t.function?.name);
  const sys = words(msgs.find((m) => m.role === 'system')?.content);

  // 1) memory extraction (structured output via function calling)
  if (tools.includes('save_memories')) {
    const convo = msgs.map((m) => words(m.content)).join('\n');
    const memories = /앞으로|선호|항상/.test(convo)
      ? [
          { scope: 'project', kind: 'decision', text: '지연 보고는 담당자별로 묶어서 보기로 함' },
          { scope: 'user', kind: 'preference', text: '사용자는 짧은 요약을 선호함' },
          { scope: 'user', kind: 'fact', text: '박민수 연락처는 010-1234-5678' },
        ]
      : [];
    const used = /\[mem2\]/.test(convo) && /결제/.test(convo) ? ['mem2', 'nope'] : [];
    return { toolCalls: [{ name: 'save_memories', args: { memories, usedMemoryIds: used } }] };
  }
  // 2) rolling summary
  if (sys.includes('대화 요약가야')) return { content: '- 사용자가 지연 Task를 물었고 API 연동(D+2, 박민수)이 가장 늦음\n- 박민수 일정 조정을 검토 중' };

  // 3) agent loop
  const lastUserIdx = msgs.map((m) => m.role).lastIndexOf('user');
  const question = words(msgs[lastUserIdx].content);
  const earlier = msgs.slice(0, lastUserIdx).filter((m) => m.role !== 'system').map((m) => words(m.content)).join('\n');
  const after = msgs.slice(lastUserIdx + 1);
  const toolMsgs = after.filter((m) => m.role === 'tool');
  const calledNames = after.flatMap((m) => (m.tool_calls ?? []).map((tc: any) => tc.function.name));

  if (!calledNames.includes('get_context')) {
    if (/그중/.test(question) && !/지연/.test(earlier)) return { content: '무엇 중에서 말씀하시는지 모르겠어요. 먼저 어떤 목록을 볼지 알려 주세요.' };
    return { toolCalls: [{ name: 'get_context', args: {} }] };
  }
  if (calledNames.length === 1) {
    if (/그중/.test(question) && /지연/.test(earlier)) {
      const name = /박민수/.test(question) ? '박민수' : '이지은';
      return { toolCalls: [{ name: 'search_tasks', args: { delayed: true, assignee: name } }] };
    }
    if (/알림/.test(question)) {
      // "그거 담당자한테 알림 보내줘": targets are the task cards of the previous answer in history
      const ids = [...earlier.matchAll(/\(([0-9a-f-]{36}|t\d+)/g)].map((m) => m[1]);
      if (!ids.length) return { content: '어떤 Task의 담당자에게 알릴지 알려 주세요.' };
      return { toolCalls: [...new Set(ids)].map((taskId) => ({ name: 'notify_assignee', args: { taskId, message: '지연 중인 Task의 진행 상황과 예상 완료일을 공유해 주세요.' } })) };
    }
    if (/조정/.test(question)) return { toolCalls: [{ name: 'propose_reschedule', args: { assignee: '박민수' } }] };
    if (/지연/.test(question)) return { toolCalls: [{ name: 'search_tasks', args: { delayed: true } }] };
    if (/현황/.test(question)) return { toolCalls: [{ name: 'get_project_overview', args: {} }] };
    if (/결제/.test(question)) return { toolCalls: [{ name: 'search', args: { query: '결제' } }] };
    return { content: '도와드릴 내용을 조금 더 알려 주세요.' };
  }
  const last = words(toolMsgs.at(-1)?.content);
  let data: any = null;
  try { data = JSON.parse(last); } catch {}
  if (!data) return { content: `처리하지 못했어요: ${last.replace(/^\[\w+\]\s*/, '')}` };
  if (data.proposalId) return { content: `${data.summary}. 확인 카드에서 적용을 누르면 반영돼요.` };
  if (data.counts) return { content: `진행률 ${data.progress}%, 지연 ${data.delayedCount}건이에요.` };
  if (data.items && data.mode !== undefined && data.items[0]?.task) return { content: `${data.items.map((x: any) => x.task.title).join(', ')}에서 언급됐어요.${data.mode === 'keyword' ? ' 키워드 검색 결과입니다.' : ''}` };
  if (data.items) return { content: `지연된 Task가 ${data.total}건 있어요: ${data.items.map((t: any) => `${t.title} ${t.badge} · ${t.assignee?.name}`).join(', ')}` };
  return { content: '확인했어요.' };
}

export function startFake(port: number): Promise<{ server: Server; state: FakeState }> {
  const state: FakeState = { configured: true, requests: [], argDelayMs: 0, toolStreams: [] };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');

    if (req.url?.startsWith('/api/v1/internal/llm-config')) {
      if (req.headers['x-internal-token'] !== 'test-internal') { res.writeHead(401).end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(state.configured ? { chat: { baseUrl: `http://localhost:${port}/v1`, apiKey: 'sk-test', model: 'fake-model', temperature: 0, maxTokens: 512 } } : { chat: { baseUrl: null, model: null } }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(raw);
      state.requests.push(body);
      const d = decide(body);
      const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
      const toolCalls = d.toolCalls?.map((tc, i) => ({ index: i, id: `call_${Date.now()}_${i}`, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.args) } }));
      const finish = toolCalls ? 'tool_calls' : 'stop';
      const cid = `cmpl_${state.requests.length}_${Date.now()}`;
      if (!body.stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: cid, object: 'chat.completion', created: 0, model: 'fake-model', choices: [{ index: 0, message: { role: 'assistant', content: d.content ?? null, tool_calls: toolCalls?.map(({ index, ...t }) => t) }, finish_reason: finish }], usage }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (delta: any, finish_reason: string | null = null, extra: any = {}) =>
        res.write(`data: ${JSON.stringify({ id: cid, object: 'chat.completion.chunk', created: 0, model: 'fake-model', choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`);
      send({ role: 'assistant', content: '' });
      if (toolCalls) {
        // like OpenAI: first chunk carries id + name, the arguments follow in pieces
        for (const tc of toolCalls) {
          const firstAt = Date.now();
          send({ tool_calls: [{ index: tc.index, id: tc.id, type: 'function', function: { name: tc.function.name, arguments: '' } }] });
          if (state.argDelayMs) await new Promise((r) => setTimeout(r, state.argDelayMs));
          const argsText = tc.function.arguments;
          const half = Math.ceil(argsText.length / 2);
          for (const piece of [argsText.slice(0, half), argsText.slice(half)]) if (piece) send({ tool_calls: [{ index: tc.index, function: { arguments: piece } }] });
          state.toolStreams.push({ name: tc.function.name, firstAt, lastAt: Date.now() });
        }
      }
      else for (let i = 0; i < d.content!.length; i += 8) send({ content: d.content!.slice(i, i + 8) });
      send({}, finish);
      if (body.stream_options?.include_usage) res.write(`data: ${JSON.stringify({ id: cid, object: 'chat.completion.chunk', created: 0, model: 'fake-model', choices: [], usage })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((r) => server.listen(port, () => r({ server, state })));
}
