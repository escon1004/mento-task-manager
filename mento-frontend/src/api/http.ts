/**
 * Fetch wrapper for the Mento API (`{ error: { code, message, details } }` errors, Bearer token,
 * one silent refresh via the httpOnly refresh cookie on 401).
 */
export const USE_MOCK = /^(1|true|yes)$/i.test(String(import.meta.env.VITE_USE_MOCK ?? ''));
/** relative by default so the Vite dev proxy (/api → :4000) avoids CORS */
export const API_BASE = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/+$/, '');

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: unknown = null,
  ) {
    super(message);
  }
}

const TOKEN_KEY = 'mento.token';
let token: string | null = localStorage.getItem(TOKEN_KEY) ?? sessionStorage.getItem(TOKEN_KEY);
let remember = !!localStorage.getItem(TOKEN_KEY);

export const tokens = {
  get: () => token,
  set(t: string | null, keep = remember) {
    token = t;
    remember = keep;
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    if (t) (keep ? localStorage : sessionStorage).setItem(TOKEN_KEY, t);
  },
};

/** AppContext listens: a 401 that a refresh can't fix sends the user to the login screen */
export const UNAUTHORIZED_EVENT = 'mento:unauthorized';
/** AppShell listens: 403 / 404 / 5xx messages shown as a toast */
export const ERROR_EVENT = 'mento:error';
export const notifyError = (message: string) => window.dispatchEvent(new CustomEvent(ERROR_EVENT, { detail: message }));

export interface RequestOptions {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  /** don't toast 403/404/5xx (the caller shows its own message) */
  quiet?: boolean;
  headers?: Record<string, string>;
  /** return the raw Response (SSE) */
  raw?: boolean;
}

const qs = (q?: RequestOptions['query']) => {
  if (!q) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

let refreshing: Promise<boolean> | null = null;
function refresh(): Promise<boolean> {
  refreshing ??= fetch(`${API_BASE}/auth/refresh`, { method: 'POST', credentials: 'include' })
    .then(async (r) => {
      if (!r.ok) return false;
      const b = (await r.json()) as { accessToken: string };
      tokens.set(b.accessToken);
      return true;
    })
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

async function toError(r: Response): Promise<ApiError> {
  let body: { error?: { code?: string; message?: string; details?: unknown } } | null = null;
  try {
    body = await r.json();
  } catch {
    /* not JSON */
  }
  const e = body?.error;
  const fallback = r.status === 403 ? '이 작업을 할 권한이 없어요' : r.status === 404 ? '찾을 수 없어요' : r.status >= 500 ? '서버에 문제가 생겼어요. 잠시 후 다시 시도해 주세요' : '요청을 처리하지 못했어요';
  return new ApiError(r.status, e?.code ?? `HTTP_${r.status}`, e?.message ?? fallback, e?.details ?? null);
}

export async function request<T>(path: string, o: RequestOptions = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...o.headers };
  if (o.body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  let r: Response;
  try {
    r = await fetch(`${API_BASE}${path}${qs(o.query)}`, {
      method: o.method ?? 'GET',
      headers,
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
      credentials: 'include',
    });
  } catch {
    const err = new ApiError(0, 'NETWORK', '서버에 연결할 수 없어요. 백엔드가 실행 중인지 확인하세요');
    if (!o.quiet) notifyError(err.message);
    throw err;
  }
  if (r.status === 401 && !path.startsWith('/auth/')) {
    if (!retried && (await refresh())) return request<T>(path, o, true);
    tokens.set(null);
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw await toError(r);
  }
  if (!r.ok) {
    const err = await toError(r);
    if (!o.quiet && (r.status === 403 || r.status === 404 || r.status >= 500)) notifyError(err.message);
    throw err;
  }
  if (o.raw) return r as unknown as T;
  if (r.status === 204) return undefined as T;
  const text = await r.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Reads a `text/event-stream` body and calls onEvent per `event:`/`data:` block. */
export async function readSse(r: Response, onEvent: (event: string, data: unknown) => void) {
  const reader = r.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let i: number;
    while ((i = buf.indexOf('\n\n')) !== -1) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = /^event: ?(.*)$/m.exec(block)?.[1]?.trim() ?? 'message';
      const data = block
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.replace(/^data: ?/, ''))
        .join('\n');
      if (!data) continue;
      let parsed: unknown = data;
      try {
        parsed = JSON.parse(data);
      } catch {
        /* plain text */
      }
      onEvent(event, parsed);
    }
  }
}
