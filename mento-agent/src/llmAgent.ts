import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages';
import { MultiServerMCPClient } from '@langchain/mcp-adapters';
import { ChatOpenAI } from '@langchain/openai';
import { createAgent, modelCallLimitMiddleware } from 'langchain';
import { buildActions, buildTaskCards, permissionsFrom } from './cards.js';
import { config } from './config.js';
import { extractMemories, summarize } from './extract.js';
import type { ChatConfig } from './llmConfig.js';
import { log } from './log.js';
import { McpSession } from './mcp.js';
import { historyText, systemPrompt } from './prompt.js';
import type { AgentRequest, DoneBody, Emitter, ToolRecord } from './types.js';

/** LangChain v1 createAgent graph node that calls the model. */
const MODEL_NODE = 'model_request';

export class LlmError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export function chatModel(cfg: ChatConfig, streaming: boolean) {
  return new ChatOpenAI({
    model: cfg.model,
    apiKey: cfg.apiKey || 'not-needed', // local servers (Ollama, vLLM) accept any key
    temperature: cfg.temperature,
    maxTokens: cfg.maxTokens,
    streaming,
    streamUsage: config.streamUsage,
    timeout: config.llmTimeoutMs,
    maxRetries: 1,
    configuration: { baseURL: cfg.baseUrl },
  });
}

function parseToolContent(content: unknown): any {
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: any) => c.text ?? '').join('') : '';
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** One turn with LangChain: createAgent (ReAct loop over MCP tools) streamed as SSE deltas. */
export async function runLlm(req: AgentRequest, token: string, cfg: ChatConfig, emit: Emitter, signal: AbortSignal): Promise<DoneBody> {
  const requestId = req.requestId!;
  const mcp = new MultiServerMCPClient({
    prefixToolNameWithServerName: false,
    throwOnLoadError: true,
    servers: {
      mento: {
        transport: 'http',
        url: config.mcpUrl,
        headers: { Authorization: `Bearer ${token}`, 'X-Mento-Project': req.projectId, 'X-Request-Id': requestId },
      },
    },
  } as any);

  const usage = { inputTokens: 0, outputTokens: 0 };
  const results: ToolRecord[] = [];
  const pendingArgs = new Map<string, { name: string; args: any }>();
  const seen = new Set<string>();
  // tool calls already announced as 'running' (by tool_call id, or "<message id>:<index>" when a chunk has no id)
  const announced = new Set<string>();
  const announce = (name: string, keys: (string | null | undefined)[]) => {
    const ks = keys.filter((k): k is string => !!k);
    if (ks.some((k) => announced.has(k))) {
      for (const k of ks) announced.add(k);
      return;
    }
    for (const k of ks) announced.add(k);
    emit.tool(name, 'running');
  };
  let answer = '';
  let streamed = '';

  try {
    // apply_* run only on the confirm path (POST /v1/actions), never by the model.
    const tools = (await mcp.getTools()).filter((t) => !t.name.startsWith('apply_'));
    const model = chatModel(cfg, true);
    const agent = createAgent({
      model,
      tools,
      middleware: [modelCallLimitMiddleware({ runLimit: config.maxTurns, exitBehavior: 'end' })],
    });

    // System prompt as a plain-string SystemMessage: some OpenAI-compatible servers reject content-block arrays.
    const messages: BaseMessage[] = [
      new SystemMessage(systemPrompt(req)),
      ...req.history.map((h) => (h.role === 'user' ? new HumanMessage(h.content) : new AIMessage(historyText(h)))),
      new HumanMessage(req.content),
    ];

    const stream = await agent.stream({ messages } as any, {
      streamMode: ['messages', 'updates'],
      signal,
      // each model turn = before_model + model_request + after_model + tools graph steps
      recursionLimit: config.maxTurns * 5 + 5,
      configurable: { thread_id: req.conversationId ?? requestId },
    } as any);

    for await (const [mode, chunk] of stream as any) {
      if (mode === 'messages') {
        const [msg, meta] = chunk;
        if (meta?.langgraph_node !== MODEL_NODE) continue;
        // 'running' as soon as the model starts a tool call (its first chunk carries the name),
        // not after the whole tool_call message with long arguments has streamed
        for (const tc of msg.tool_call_chunks ?? []) {
          if (tc.name) announce(tc.name, [tc.id, msg.id != null && tc.index != null ? `${msg.id}:${tc.index}` : null]);
        }
        const text = typeof msg.content === 'string' ? msg.content : Array.isArray(msg.content) ? msg.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('') : '';
        if (text) {
          streamed += text;
          emit.delta(text);
        }
        continue;
      }
      // updates: only the model and tools nodes (middleware nodes repeat earlier messages)
      for (const [node, update] of Object.entries<any>(chunk)) {
        if (node !== MODEL_NODE && node !== 'tools') continue;
        for (const m of update?.messages ?? []) {
          const type = m._getType?.() ?? m.type;
          const key = m.id ?? m.tool_call_id ?? null;
          if (key && seen.has(`${type}:${key}`)) continue;
          if (key) seen.add(`${type}:${key}`);
          if (node === MODEL_NODE && type === 'ai') {
            const u = m.usage_metadata;
            if (u) {
              usage.inputTokens += u.input_tokens ?? 0;
              usage.outputTokens += u.output_tokens ?? 0;
            }
            if (m.tool_calls?.length) {
              m.tool_calls.forEach((tc: any, i: number) => {
                pendingArgs.set(tc.id, { name: tc.name, args: tc.args });
                // fallback for models/servers that do not stream tool_call chunks
                announce(tc.name, [tc.id, m.id != null ? `${m.id}:${i}` : null]);
              });
            } else {
              const text = typeof m.content === 'string' ? m.content : (m.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('');
              if (text) answer = text;
            }
          } else if (type === 'tool') {
            const call = pendingArgs.get(m.tool_call_id);
            const isError = m.status === 'error';
            results.push({ name: m.name ?? call?.name ?? 'unknown', args: call?.args ?? {}, isError, data: isError ? { error: String(m.content) } : parseToolContent(m.content) });
            emit.tool(m.name ?? call?.name ?? 'unknown', isError ? 'error' : 'done');
          }
        }
      }
    }
  } catch (e: any) {
    if (signal.aborted) throw new LlmError('ABORTED', '요청이 취소됐어요');
    if (e?.name === 'GraphRecursionError' || /Recursion limit/.test(String(e?.message))) {
      // Too many steps: answer with what was streamed so far (handled below).
      log(requestId, 'llm stopped: step limit reached');
    } else {
    log(requestId, `llm error: ${e?.message ?? e}`);
    throw new LlmError('LLM_UNAVAILABLE', '모델 서버에 연결할 수 없어요');
    }
  } finally {
    await mcp.close().catch(() => {});
  }

  answer = answer || streamed;
  if (!answer.trim()) {
    answer = '도구를 여러 번 불렀지만 답을 마치지 못했어요. 질문을 조금 더 구체적으로 해 주세요.';
    emit.delta(answer);
  }

  // Chips need permissions: use get_context from this turn, or ask MCP directly.
  let permissions = permissionsFrom(results);
  if (!permissions && results.some((r) => !r.isError)) {
    const s = new McpSession({ token, projectId: req.projectId, requestId });
    const ctx = await s.call('get_context');
    await s.close();
    permissions = ctx.isError ? [] : (ctx.data?.permissions ?? []);
  }

  const done: DoneBody = {
    message: { content: answer, tasks: buildTaskCards(results, answer), actions: buildActions(results, permissions), model: cfg.model },
    memoryCandidates: [],
    usedMemoryIds: [],
    usage,
  };

  // After the answer is streamed, before done: summary (when asked) and memory extraction.
  const plain = chatModel(cfg, false);
  const [newSummary, mem] = await Promise.all([
    req.needsSummary ? summarize(plain, req, answer, usage) : Promise.resolve(undefined),
    extractMemories(plain, req, answer, usage),
  ]);
  if (req.needsSummary) done.newSummary = newSummary ?? null;
  done.memoryCandidates = mem.candidates;
  done.usedMemoryIds = mem.usedMemoryIds;

  log(requestId, `llm done model=${cfg.model} tools=${results.length} tokens in=${usage.inputTokens} out=${usage.outputTokens}`);
  return done;
}
