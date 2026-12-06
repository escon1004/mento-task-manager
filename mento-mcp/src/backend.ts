import { config } from './config.js';
import { mockRequest } from './mock/router.js';

/** Per-request context taken from the agent's HTTP headers. */
export interface RequestContext {
  /** The user's own short-lived access token, passed to the backend unchanged. */
  token: string | null;
  /** Default project (X-Mento-Project). */
  projectId: string | null;
  requestId: string;
  /** Set only on the confirm path (X-Mento-Confirm: <proposalId>). */
  confirmProposalId: string | null;
  /** Request came in on /mcp/direct (external MCP client; the client's tool approval is the confirm step). */
  direct?: boolean;
  /** /mcp/direct auto-login: gets a fresh token after a 401. */
  renewToken?: () => Promise<string>;
}

export class BackendError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: unknown = null,
  ) {
    super(message);
  }
}

type Query = Record<string, string | number | boolean | string[] | null | undefined>;

function buildQuery(q?: Query): string {
  if (!q) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      if (v.length) p.set(k, v.join(','));
    } else p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

const DEFAULT_MESSAGES: Record<number, [string, string]> = {
  400: ['VALIDATION_ERROR', '요청 형식이 올바르지 않아요'],
  401: ['UNAUTHENTICATED', '로그인이 필요해요'],
  403: ['PERMISSION_DENIED', '이 작업을 할 권한이 없어요'],
  404: ['NOT_FOUND', '대상을 찾을 수 없어요'],
  409: ['CONFLICT', '다른 사람이 먼저 수정했어요'],
  429: ['RATE_LIMITED', '요청이 너무 많아요. 잠시 후 다시 시도해 주세요'],
};

/**
 * Thin REST client. In MOCK_BACKEND mode the same calls are answered by an
 * in-process fixture router that follows the backend's response shapes.
 */
export class Backend {
  constructor(private ctx: RequestContext) {}

  async request<T = any>(method: string, path: string, opts: { query?: Query; body?: unknown } = {}): Promise<T> {
    try {
      return await this.once<T>(method, path, opts);
    } catch (e) {
      // /mcp/direct with auto-login: the cached token may have expired or been revoked → log in again once
      if (e instanceof BackendError && e.status === 401 && this.ctx.renewToken) {
        this.ctx.token = await this.ctx.renewToken();
        return this.once<T>(method, path, opts);
      }
      throw e;
    }
  }

  private async once<T>(method: string, path: string, opts: { query?: Query; body?: unknown }): Promise<T> {
    const started = Date.now();
    const qs = buildQuery(opts.query);
    let status: number;
    let data: any;

    if (config.mockBackend) {
      const r = mockRequest(method, path + qs, opts.body, this.ctx.token);
      status = r.status;
      data = r.body;
    } else {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'X-Request-Id': this.ctx.requestId,
      };
      if (this.ctx.token) headers.Authorization = `Bearer ${this.ctx.token}`;
      // Lets the backend record applied changes as "Agent(<user> 요청)" in the activity log.
      if (this.ctx.confirmProposalId || this.ctx.direct) headers['X-Mento-Via'] = 'agent';
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      let res: Response;
      try {
        res = await fetch(config.backendUrl + path + qs, {
          method,
          headers,
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
          signal: AbortSignal.timeout(config.backendTimeoutMs),
        });
      } catch (e: any) {
        log(this.ctx, method, path + qs, 0, Date.now() - started);
        throw new BackendError(502, 'BACKEND_UNAVAILABLE', '백엔드 서버에 연결할 수 없어요', String(e?.message ?? e));
      }
      status = res.status;
      const text = await res.text();
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
    }

    log(this.ctx, method, path + qs, status, Date.now() - started);
    if (status >= 400) {
      const err = data?.error;
      const [dc, dm] = DEFAULT_MESSAGES[status] ?? ['INTERNAL', '서버 오류가 발생했어요'];
      throw new BackendError(status, err?.code ?? dc, err?.message ?? dm, err?.details ?? null);
    }
    return data as T;
  }

  get<T = any>(path: string, query?: Query) {
    return this.request<T>('GET', path, { query });
  }
  post<T = any>(path: string, body?: unknown) {
    return this.request<T>('POST', path, { body: body ?? {} });
  }
  patch<T = any>(path: string, body: unknown) {
    return this.request<T>('PATCH', path, { body });
  }
  delete<T = any>(path: string) {
    return this.request<T>('DELETE', path);
  }
}

function log(ctx: RequestContext, method: string, path: string, status: number, ms: number) {
  if (process.env.LOG_LEVEL === 'silent') return;
  console.log(`[mcp] req=${ctx.requestId} backend ${method} ${path} -> ${status} ${ms}ms${config.mockBackend ? ' (mock)' : ''}`);
}
