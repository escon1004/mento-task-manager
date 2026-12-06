import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { runAction, type ActionRequest } from './actions.js';
import { config } from './config.js';
import { LlmError, runLlm } from './llmAgent.js';
import { getChatConfig } from './llmConfig.js';
import { log } from './log.js';
import { runMock } from './mockAgent.js';
import type { AgentRequest, DoneBody, Emitter } from './types.js';

const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name];
  return (Array.isArray(v) ? v[0] : v) ?? null;
};

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
const errorBody = (code: string, message: string) => ({ error: { code, message } });

function validate(body: any): string | null {
  if (!body || typeof body !== 'object') return '요청 본문이 비어 있어요';
  if (!body.projectId) return 'projectId가 필요해요';
  if (typeof body.content !== 'string' || !body.content.trim() || body.content.length > 2000) return 'content는 1~2000자여야 해요';
  if (!body.user?.id) return 'user가 필요해요';
  return null;
}

function normalize(body: any, requestId: string): AgentRequest {
  return {
    conversationId: body.conversationId ?? null,
    projectId: String(body.projectId),
    requestId,
    content: body.content.trim(),
    user: {
      id: body.user.id,
      name: body.user.name ?? '',
      role: body.user.role ?? 'member',
      canProjectMemory: !!body.user.canProjectMemory,
    },
    history: Array.isArray(body.history) ? body.history.slice(-20).filter((h: any) => h && typeof h.content === 'string') : [],
    summary: body.summary ?? null,
    needsSummary: !!body.needsSummary,
    memories: Array.isArray(body.memories) ? body.memories.slice(0, 5) : [],
  };
}

/** POST /v1/messages — one agent turn. SSE (default) or JSON (Accept: application/json). */
async function handleMessage(req: IncomingMessage, res: ServerResponse) {
  const requestId = header(req, 'x-request-id') ?? randomUUID();
  const token = header(req, 'authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return sendJson(res, 401, errorBody('UNAUTHENTICATED', '사용자 토큰이 필요해요'));
  let body: any;
  try {
    body = await readJson(req);
  } catch {
    return sendJson(res, 400, errorBody('VALIDATION_ERROR', '요청 본문이 JSON이 아니에요'));
  }
  const invalid = validate(body);
  if (invalid) return sendJson(res, 400, errorBody('VALIDATION_ERROR', invalid));
  const areq = normalize(body, body.requestId ?? requestId);
  const sse = !(header(req, 'accept') ?? '').includes('application/json');
  const started = Date.now();

  // Pick mode: llm when configured (or forced), mock otherwise.
  const chat = config.mode === 'mock' ? null : await getChatConfig(areq.requestId!);
  if (config.mode === 'llm' && !chat) {
    const e = errorBody('LLM_NOT_CONFIGURED', '설정 > LLM 에서 모델을 연결하세요');
    if (!sse) return sendJson(res, 409, e);
    res.writeHead(200, sseHeaders);
    writeEvent(res, 'error', e.error);
    return res.end();
  }
  log(areq.requestId!, `message conv=${areq.conversationId} project=${areq.projectId} mode=${chat ? 'llm' : 'mock'} history=${areq.history.length} memories=${areq.memories.length}`);

  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) abort.abort();
  });

  if (sse) {
    res.writeHead(200, sseHeaders);
    res.flushHeaders?.();
  }
  const emit: Emitter = sse
    ? { delta: (text) => writeEvent(res, 'delta', { text }), tool: (name, status) => writeEvent(res, 'tool', { name, status }) }
    : { delta: () => {}, tool: () => {} };

  try {
    const done: DoneBody = chat ? await runLlm(areq, token, chat, emit, abort.signal) : await runMock(areq, token, emit);
    log(areq.requestId!, `turn finished in ${Date.now() - started}ms usage in=${done.usage.inputTokens} out=${done.usage.outputTokens}`);
    if (sse) {
      writeEvent(res, 'done', done);
      res.end();
    } else sendJson(res, 200, done);
  } catch (e: any) {
    const code = e instanceof LlmError ? e.code : 'INTERNAL';
    const message = e instanceof LlmError ? e.message : 'Agent 처리 중 오류가 발생했어요';
    if (!(e instanceof LlmError)) console.error('[agent] turn failed', e);
    if (sse) {
      if (!res.writableEnded) {
        writeEvent(res, 'error', { code, message });
        res.end();
      }
    } else sendJson(res, code === 'LLM_UNAVAILABLE' ? 502 : 500, errorBody(code, message));
  }
}

const sseHeaders = { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' };
function writeEvent(res: ServerResponse, event: string, data: unknown) {
  if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** POST /v1/actions — chip / confirm card from a previous answer. */
async function handleAction(req: IncomingMessage, res: ServerResponse) {
  const requestId = header(req, 'x-request-id') ?? randomUUID();
  const token = header(req, 'authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return sendJson(res, 401, errorBody('UNAUTHENTICATED', '사용자 토큰이 필요해요'));
  let body: ActionRequest;
  try {
    body = await readJson(req);
  } catch {
    return sendJson(res, 400, errorBody('VALIDATION_ERROR', '요청 본문이 JSON이 아니에요'));
  }
  if (!body?.projectId || !body.action?.type) return sendJson(res, 400, errorBody('VALIDATION_ERROR', 'projectId와 action이 필요해요'));
  try {
    sendJson(res, 200, await runAction(token, { ...body, confirm: !!body.confirm, requestId: body.requestId ?? requestId }));
  } catch (e) {
    console.error('[agent] action failed', e);
    sendJson(res, 500, errorBody('INTERNAL', '동작을 처리하지 못했어요'));
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/health') {
    const chat = config.mode === 'mock' ? null : await getChatConfig('health');
    return sendJson(res, 200, { ok: true, service: 'mento-agent', mode: config.mode, effectiveMode: chat ? 'llm' : config.mode === 'llm' ? 'llm (not configured)' : 'mock', model: chat?.model ?? null, mcpUrl: config.mcpUrl });
  }
  if (req.method === 'POST' && url.pathname === '/v1/messages') return handleMessage(req, res);
  if (req.method === 'POST' && url.pathname === '/v1/actions') return handleAction(req, res);
  sendJson(res, 404, errorBody('NOT_FOUND', 'Not found'));
});

server.listen(config.port, () => {
  console.log(`[agent] mento-agent listening on http://localhost:${config.port}  mode=${config.mode}  mcp=${config.mcpUrl}  backend=${config.backendUrl}`);
});
