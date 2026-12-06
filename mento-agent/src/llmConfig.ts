import { config } from './config.js';
import { log } from './log.js';

export interface ChatConfig {
  baseUrl: string;
  apiKey: string | null;
  model: string;
  temperature: number;
  maxTokens: number;
}

let cache: { at: number; value: ChatConfig | null } | null = null;

/**
 * Current chat model settings from the backend (GET /internal/llm-config, service token),
 * cached ~30 s (an unconfigured answer only 2 s) so a save in 설정 > LLM applies without restarting.
 * Returns null when the backend has no model configured or the endpoint is unreachable.
 */
export async function getChatConfig(requestId: string): Promise<ChatConfig | null> {
  // "not configured" is re-checked after 2 s so a model saved in 설정 > LLM applies at once
  if (cache && Date.now() - cache.at < (cache.value ? config.llmConfigTtlMs : Math.min(2000, config.llmConfigTtlMs))) return cache.value;
  let value: ChatConfig | null = null;
  try {
    const res = await fetch(`${config.backendUrl}/internal/llm-config`, {
      headers: {
        Accept: 'application/json',
        'X-Internal-Token': config.internalToken,
        Authorization: `Bearer ${config.internalToken}`,
        'X-Request-Id': requestId,
      },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const body: any = await res.json();
      const chat = body?.chat ?? body;
      if (chat?.baseUrl && chat?.model)
        value = {
          baseUrl: String(chat.baseUrl).replace(/\/+$/, ''),
          apiKey: chat.apiKey ?? null,
          model: chat.model,
          temperature: chat.temperature ?? 0.2,
          maxTokens: chat.maxTokens ?? 4096,
        };
    } else log(requestId, `llm-config: backend answered ${res.status}`);
  } catch (e: any) {
    log(requestId, `llm-config: backend unreachable (${e?.message ?? e})`);
  }
  cache = { at: Date.now(), value };
  return value;
}

export const clearLlmConfigCache = () => {
  cache = null;
};
