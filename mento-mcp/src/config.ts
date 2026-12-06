/** All addresses come from env; never hard-code container names. */
export const config = {
  port: Number(process.env.PORT ?? 4200),
  backendUrl: (process.env.BACKEND_URL ?? 'http://localhost:4000/api/v1').replace(/\/+$/, ''),
  mockBackend: process.env.MOCK_BACKEND === '1' || process.env.MOCK_BACKEND === 'true',
  demoToday: process.env.DEMO_TODAY || null,
  backendTimeoutMs: Number(process.env.BACKEND_TIMEOUT_MS ?? 10000),
  proposalTtlMs: Number(process.env.PROPOSAL_TTL_MS ?? 15 * 60 * 1000),
  defaultLimit: 20,
  maxLimit: 100,
  timezone: process.env.TZ_WORKSPACE ?? 'Asia/Seoul',
  /** Frontend base URL, used only for link hints in apply results. */
  frontendUrl: (process.env.FRONTEND_URL ?? 'http://localhost:5174').replace(/\/+$/, ''),
  /** POST /mcp/direct for external MCP clients (Claude Code / Desktop), loopback only. */
  directEnabled: process.env.MCP_DIRECT_ENABLED === '1' || process.env.MCP_DIRECT_ENABLED === 'true',
  /** Account /mcp/direct logs in with when the client sends no Authorization header (local .env only). */
  directEmail: process.env.MCP_DIRECT_EMAIL ?? null,
  directPassword: process.env.MCP_DIRECT_PASSWORD ?? null,
  /** Optional default project for /mcp/direct (clients usually cannot send X-Mento-Project). */
  directProjectId: process.env.MCP_DIRECT_PROJECT || null,
};
