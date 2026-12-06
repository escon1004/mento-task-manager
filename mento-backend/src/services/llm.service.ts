import { Injectable } from '@nestjs/common';
import type { LlmConfig } from '@prisma/client';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { config } from '../config';
import { ts } from '../common/dates';
import { PrismaService } from './prisma.service';

// ---------------------------------------------------------------- AES-256-GCM for API keys
const key = () => createHash('sha256').update(config.llmSecretKey || 'mento-dev-llm-secret').digest();

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

export function decrypt(blob: string | null): string | null {
  if (!blob) return null;
  const [v, iv, tag, data] = blob.split(':');
  if (v !== 'v1') return null;
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

// ---------------------------------------------------------------- SSRF guard
function isPrivateV4(ip: string) {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  );
}
function isPrivateIp(ip: string) {
  if (isIP(ip) === 4) return isPrivateV4(ip);
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPrivateV4(v6.slice(7));
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80');
}

export class UpstreamError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Block link-local/metadata and private ranges unless the host is in LLM_ALLOWED_HOSTS. */
export async function assertSafeUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UpstreamError('INVALID_URL', '주소 형식이 올바르지 않아요');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UpstreamError('INVALID_URL', 'http:// 또는 https:// 주소만 쓸 수 있어요');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (config.llmAllowedHosts.includes(host)) return url;
  const addrs = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!addrs.length) throw new UpstreamError('NETWORK', '서버 주소를 찾을 수 없어요');
  if (addrs.some(isPrivateIp)) throw new UpstreamError('BLOCKED_HOST', '내부망 주소로는 연결할 수 없어요 (LLM_ALLOWED_HOSTS에 추가하면 허용돼요)');
  return url;
}

async function call(baseUrl: string, path: string, apiKey: string | null, init: { method: 'GET' | 'POST'; body?: unknown }) {
  await assertSafeUrl(baseUrl);
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
      method: init.method,
      redirect: 'manual',
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    const name = (e as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') throw new UpstreamError('TIMEOUT', '15초 안에 응답이 없어요');
    throw new UpstreamError('NETWORK', '서버에 연결할 수 없어요');
  }
  const latencyMs = Date.now() - started;
  const text = await res.text();
  if (res.status === 401 || res.status === 403) throw new UpstreamError('UPSTREAM_401', 'API 키가 올바르지 않아요');
  if (res.status === 404) throw new UpstreamError('UPSTREAM_404', '주소 또는 모델을 찾을 수 없어요');
  if (res.status >= 300) throw Object.assign(new UpstreamError(`UPSTREAM_${res.status}`, `모델 서버가 오류를 돌려줬어요 (${res.status})`), { body: text });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new UpstreamError('INVALID_RESPONSE', 'OpenAI 호환 응답이 아니에요');
  }
  return { json: json as Record<string, unknown>, latencyMs };
}

/** POST {baseUrl}/embeddings with a batch of inputs → vectors in input order. */
export async function embedTexts(baseUrl: string, apiKey: string | null, model: string, texts: string[]): Promise<number[][]> {
  if (!texts.length) return [];
  const r = await call(baseUrl, '/embeddings', apiKey, { method: 'POST', body: { model, input: texts } });
  const data = r.json.data as { embedding?: number[]; index?: number }[] | undefined;
  if (!Array.isArray(data) || data.length !== texts.length || data.some((d) => !Array.isArray(d.embedding))) {
    throw new UpstreamError('INVALID_RESPONSE', '임베딩 응답 형식이 아니에요');
  }
  return [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((d) => d.embedding!);
}

export interface ResolvedLlm {
  chat: { provider: string; baseUrl: string | null; apiKey: string | null; model: string | null; temperature: number; maxTokens: number };
  embedding: { sameAsChat: boolean; baseUrl: string | null; apiKey: string | null; model: string | null; dimension: number | null };
  configured: boolean;
  updatedAt: string | null;
}

@Injectable()
export class LlmService {
  constructor(private readonly prisma: PrismaService) {}

  get(workspaceId: string) {
    return this.prisma.llmConfig.findUnique({ where: { workspaceId } });
  }

  /** Decrypted config (internal use only; never returned to browsers). */
  resolve(c: LlmConfig | null): ResolvedLlm {
    const chatKey = decrypt(c?.chatApiKeyEnc ?? null);
    const same = c?.embSameAsChat ?? true;
    return {
      chat: {
        provider: c?.chatProvider ?? 'custom',
        baseUrl: c?.chatBaseUrl ?? null,
        apiKey: chatKey,
        model: c?.chatModel ?? null,
        temperature: c?.chatTemperature ?? 0.2,
        maxTokens: c?.chatMaxTokens ?? 4096,
      },
      embedding: {
        sameAsChat: same,
        baseUrl: same ? (c?.chatBaseUrl ?? null) : (c?.embBaseUrl ?? null),
        apiKey: same ? chatKey : decrypt(c?.embApiKeyEnc ?? null),
        model: c?.embModel ?? null,
        dimension: c?.embDimension ?? null,
      },
      configured: !!(c?.chatBaseUrl && c?.chatModel),
      updatedAt: ts(c?.updatedAt),
    };
  }

  async testChat(baseUrl: string, apiKey: string | null, model: string) {
    const messages = [{ role: 'user', content: 'ping' }];
    const tools = [{ type: 'function', function: { name: 'ping', description: 'connectivity test', parameters: { type: 'object', properties: {} } } }];
    try {
      const r = await call(baseUrl, '/chat/completions', apiKey, { method: 'POST', body: { model, messages, tools, max_tokens: 16 } });
      if (!Array.isArray(r.json.choices)) throw new UpstreamError('INVALID_RESPONSE', 'OpenAI 호환 응답이 아니에요');
      return { latencyMs: r.latencyMs, toolCalling: true };
    } catch (e) {
      // some servers reject `tools`: retry plain to tell "no tool calling" from "not reachable"
      if (e instanceof UpstreamError && e.code === 'UPSTREAM_400') {
        const r = await call(baseUrl, '/chat/completions', apiKey, { method: 'POST', body: { model, messages, max_tokens: 16 } });
        if (!Array.isArray(r.json.choices)) throw new UpstreamError('INVALID_RESPONSE', 'OpenAI 호환 응답이 아니에요');
        return { latencyMs: r.latencyMs, toolCalling: false };
      }
      throw e;
    }
  }

  async testEmbedding(baseUrl: string, apiKey: string | null, model: string) {
    const r = await call(baseUrl, '/embeddings', apiKey, { method: 'POST', body: { model, input: 'Mento 연결 테스트' } });
    const vec = (r.json.data as { embedding?: number[] }[] | undefined)?.[0]?.embedding;
    if (!Array.isArray(vec)) throw new UpstreamError('INVALID_RESPONSE', '임베딩 응답 형식이 아니에요');
    return { latencyMs: r.latencyMs, dimension: vec.length };
  }

  async models(baseUrl: string, apiKey: string | null) {
    const r = await call(baseUrl, '/models', apiKey, { method: 'GET' });
    const data = r.json.data as { id?: string }[] | undefined;
    if (!Array.isArray(data)) throw new UpstreamError('INVALID_RESPONSE', '모델 목록 형식이 아니에요');
    return data.map((m) => m.id).filter((x): x is string => !!x).sort();
  }
}
