import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import * as dotenv from 'dotenv';

// .env wins; without it the demo settings are used so `npm start` works out of the box.
const root = resolve(__dirname, '..');
const envFile = process.env.ENV_FILE ?? (existsSync(resolve(root, '.env')) ? '.env' : '.env.demo');
dotenv.config({ path: resolve(root, envFile), quiet: true } as dotenv.DotenvConfigOptions);

const str = (k: string, d = '') => process.env[k] ?? d;
const num = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && process.env[k] !== '' ? v : d;
};
const list = (k: string, d = '') =>
  str(k, d)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export const config = {
  envFile,
  port: num('PORT', 4000),
  jwtSecret: str('JWT_SECRET', 'dev-only-secret'),
  accessTtl: num('JWT_ACCESS_TTL', 900),
  refreshTtlDays: num('REFRESH_TTL_DAYS', 30),
  cookieSecure: str('COOKIE_SECURE') === 'true',
  demoToday: str('DEMO_TODAY') || null,
  tz: str('APP_TZ', 'Asia/Seoul'),
  corsOrigins: list('CORS_ORIGIN', 'http://localhost:5173,http://localhost:5174,http://localhost:5175'),
  frontendDist: resolve(root, str('FRONTEND_DIST', '../mento-frontend/dist')),
  agentUrl: str('AGENT_URL', 'http://localhost:4100').replace(/\/+$/, ''),
  agentMode: (str('AGENT_MODE', 'llm') === 'mock' ? 'mock' : 'llm') as 'mock' | 'llm',
  agentTokenTtl: num('AGENT_TOKEN_TTL', 300),
  backendPublicUrl: str('BACKEND_PUBLIC_URL', 'http://localhost:4000/api/v1'),
  internalToken: str('INTERNAL_TOKEN'),
  llmSecretKey: str('LLM_SECRET_KEY'),
  llmAllowedHosts: list('LLM_ALLOWED_HOSTS', 'localhost,127.0.0.1').map((h) => h.toLowerCase()),
  overloadThreshold: num('OVERLOAD_THRESHOLD', 6),
  heavyThreshold: num('SCHEDULE_HEAVY_THRESHOLD', 4),
  logLevel: str('LOG_LEVEL', 'info'),
  logPretty: str('LOG_PRETTY') === 'true',
  root,
};
