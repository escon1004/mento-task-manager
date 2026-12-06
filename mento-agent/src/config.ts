export type AgentMode = 'llm' | 'mock' | 'auto';

/** All addresses from env; never hard-code container names. */
export const config = {
  port: Number(process.env.PORT ?? 4100),
  mcpUrl: process.env.MCP_URL ?? 'http://localhost:4200/mcp',
  backendUrl: (process.env.BACKEND_URL ?? 'http://localhost:4000/api/v1').replace(/\/+$/, ''),
  /** Service token for GET /internal/llm-config (never used for user data). */
  internalToken: process.env.INTERNAL_TOKEN ?? '',
  /** llm: always call the model · mock: scenario templates · auto: llm when configured, else mock */
  mode: (process.env.AGENT_MODE ?? 'auto') as AgentMode,
  llmConfigTtlMs: Number(process.env.LLM_CONFIG_TTL_MS ?? 30000),
  llmTimeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 60000),
  maxTurns: Number(process.env.AGENT_MAX_TURNS ?? 8),
  /** Send stream_options.include_usage (some OpenAI-compatible servers reject it). */
  streamUsage: process.env.LLM_STREAM_USAGE !== 'false',
  toolResultMaxChars: Number(process.env.TOOL_RESULT_MAX_CHARS ?? 12000),
  actionTtlMs: Number(process.env.ACTION_TTL_MS ?? 15 * 60 * 1000),
};
