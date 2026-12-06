import { randomUUID } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { RequestContext } from './backend.js';
import { config } from './config.js';
import { today } from './dates.js';
import { directToken } from './directAuth.js';
import { allTools, createServer } from './server.js';

const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name];
  return (Array.isArray(v) ? v[0] : v) ?? null;
};

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/**
 * /mcp/direct acts with a logged-in account, so it only serves local MCP clients: loopback peer, a localhost
 * Host header and no foreign browser Origin (guards against DNS rebinding / web pages posting to localhost).
 */
function directRefusal(req: IncomingMessage): string | null {
  if (!LOOPBACK.has(req.socket.remoteAddress ?? '')) return 'loopback only';
  const host = header(req, 'host');
  if (host && !LOCAL_HOST.test(host)) return 'host not allowed';
  const origin = header(req, 'origin');
  if (origin && origin !== 'null') {
    try {
      if (!LOCAL_HOST.test(new URL(origin).host)) return 'origin not allowed';
    } catch {
      return 'origin not allowed';
    }
  }
  return null;
}

function contextOf(req: IncomingMessage): RequestContext {
  const auth = header(req, 'authorization');
  return {
    token: auth?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null,
    projectId: header(req, 'x-mento-project'),
    requestId: header(req, 'x-request-id') ?? randomUUID(),
    confirmProposalId: header(req, 'x-mento-confirm'),
  };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : undefined;
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

const http = createHttpServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/health') {
    return sendJson(res, 200, { ok: true, service: 'mento-mcp', mockBackend: config.mockBackend, today: today(), tools: allTools.length });
  }
  const direct = url.pathname === '/mcp/direct';
  if (url.pathname !== '/mcp' && !(direct && config.directEnabled)) return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
  if (direct) {
    const why = directRefusal(req);
    if (why) return sendJson(res, 403, { jsonrpc: '2.0', error: { code: -32001, message: `Forbidden: ${why}` }, id: null });
  }

  if (req.method !== 'POST') {
    // Stateless server: no standalone SSE stream or session to delete.
    return sendJson(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  }

  const ctx = contextOf(req);
  if (direct) {
    // External client: no per-call confirm header (the client's tool approval is the confirm step).
    ctx.direct = true;
    ctx.confirmProposalId = null;
    ctx.projectId ??= config.directProjectId;
    if (!ctx.token) {
      try {
        ctx.token = await directToken();
      } catch (e: any) {
        console.error(`[mcp] direct: auto-login failed (${e?.code ?? ''} ${e?.message ?? e})`);
        return sendJson(res, 401, { jsonrpc: '2.0', error: { code: -32001, message: `Auto-login failed: ${e?.message ?? 'unknown'}` }, id: null });
      }
      ctx.renewToken = () => directToken(true);
    }
  }
  let body: unknown;
  try {
    body = await readJson(req);
  } catch {
    return sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
  }
  const server = createServer(ctx);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (e) {
    console.error('[mcp] request failed', e);
    if (!res.headersSent) sendJson(res, 500, { jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
  }
});

http.listen(config.port, () => {
  if (config.directEnabled) console.log(`[mcp] direct endpoint for external MCP clients: http://localhost:${config.port}/mcp/direct (loopback only, auto-login ${config.directEmail ? 'on' : 'off'})`);
  console.log(`[mcp] mento-mcp listening on http://localhost:${config.port}/mcp  backend=${config.mockBackend ? 'MOCK' : config.backendUrl}  today=${today()}  tools=${allTools.length}`);
});
