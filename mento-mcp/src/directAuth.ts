import { randomUUID } from 'node:crypto';
import { Backend, BackendError } from './backend.js';
import { config } from './config.js';

/**
 * Auto-login for /mcp/direct: external MCP clients can only send static headers and a backend access token
 * lasts 15 minutes, so mento-mcp logs in with MCP_DIRECT_EMAIL / MCP_DIRECT_PASSWORD (local .env only)
 * and keeps the access token until shortly before it expires. The password is never logged or returned.
 */
let cached: { token: string; expiresAt: number } | null = null;
let pending: Promise<string> | null = null;

const REFRESH_MARGIN_MS = 60_000;

async function login(): Promise<string> {
  if (!config.directEmail || !config.directPassword)
    throw new BackendError(401, 'UNAUTHENTICATED', 'MCP_DIRECT_EMAIL / MCP_DIRECT_PASSWORD가 설정되지 않았어요 (mento-mcp/.env)');
  const api = new Backend({ token: null, projectId: null, requestId: `direct-login-${randomUUID().slice(0, 8)}`, confirmProposalId: null });
  const r = await api.post<{ accessToken: string; expiresIn?: number }>('/auth/login', { email: config.directEmail, password: config.directPassword });
  if (!r?.accessToken) throw new BackendError(502, 'LOGIN_FAILED', '자동 로그인 응답에 토큰이 없어요');
  const ttlMs = (Number(r.expiresIn) || 900) * 1000;
  cached = { token: r.accessToken, expiresAt: Date.now() + ttlMs };
  if (process.env.LOG_LEVEL !== 'silent') console.log(`[mcp] direct: logged in as ${config.directEmail} (token ${Math.round(ttlMs / 60000)}m)`);
  return r.accessToken;
}

/** A valid access token for the direct account (one login at a time). */
export async function directToken(force = false): Promise<string> {
  if (!force && cached && cached.expiresAt - REFRESH_MARGIN_MS > Date.now()) return cached.token;
  if (force) cached = null;
  pending ??= login().finally(() => {
    pending = null;
  });
  return pending;
}

export const resetDirectToken = () => {
  cached = null;
};
