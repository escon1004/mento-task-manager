// npm run demo        : migrate → seed (only if the DB is new/empty) → build if needed → start on PORT
// npm run demo:reset  : delete .data, migrate, seed (no start). Add --start to also start.
import { spawnSync, spawn } from 'node:child_process';
import { existsSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = new Set(process.argv.slice(2));
const envFile = process.env.ENV_FILE ?? (existsSync(resolve(root, '.env')) ? '.env' : '.env.demo');
// minimal .env parser (no extra dependency at this stage)
for (const line of readFileSync(resolve(root, envFile), 'utf8').split(/\r?\n/)) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1').replace(/\s+#.*$/, '');
}
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const run = (cmd, a) => {
  const r = spawnSync(cmd, a, { cwd: root, stdio: 'inherit', env: process.env, shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

const dataDir = resolve(root, '.data');
if (args.has('--reset')) {
  console.log('[demo] removing .data');
  rmSync(dataDir, { recursive: true, force: true });
}
mkdirSync(dataDir, { recursive: true });
const dbFile = resolve(root, 'prisma', (process.env.DATABASE_URL ?? 'file:../.data/mento.db').replace(/^file:/, ''));
const fresh = !existsSync(dbFile);

console.log(`[demo] env=${envFile} db=${dbFile}`);
{
  const m = spawnSync(npx, ['prisma', 'migrate', 'deploy'], { cwd: root, stdio: 'inherit', env: process.env, shell: process.platform === 'win32' });
  if (m.status !== 0) {
    if (fresh) process.exit(m.status ?? 1);
    // typically "database is locked": a backend is already running on this DB
    console.warn(`[demo] prisma migrate deploy failed - is a backend already running on ${dbFile}? Stop it (port ${process.env.PORT ?? 4000}) and rerun. Continuing with the current schema.`);
  }
}
// prisma generate rewrites the query-engine DLL, which fails with EPERM on Windows while any node process
// (a running backend, MCP, tests) has it loaded. Skip it when the generated client already matches the schema,
// and only warn if it fails but a generated client exists.
const genSchema = resolve(root, 'node_modules', '.prisma', 'client', 'schema.prisma');
const norm = (f) => readFileSync(f, 'utf8').replace(/\s+/g, ' ').trim(); // generate re-aligns whitespace
const upToDate = existsSync(genSchema) && norm(genSchema) === norm(resolve(root, 'prisma', 'schema.prisma'));
if (upToDate) console.log('[demo] prisma client is up to date; skipping generate');
else {
  const g = spawnSync(npx, ['prisma', 'generate'], { cwd: root, stdio: 'inherit', env: process.env, shell: process.platform === 'win32' });
  if (g.status !== 0) {
    if (!existsSync(genSchema)) process.exit(g.status ?? 1);
    console.warn('[demo] prisma generate failed (engine file in use by another node process?) - continuing with the existing client. Stop other backend processes and rerun if the schema changed.');
  }
}

let needSeed = fresh || args.has('--reset') || args.has('--seed');
if (!needSeed) {
  const { PrismaClient } = await import('@prisma/client');
  const p = new PrismaClient();
  needSeed = (await p.user.count()) === 0;
  await p.$disconnect();
}
if (needSeed) run(npx, ['tsx', 'prisma/seed.ts']);
else console.log('[demo] DB already has data; skipping seed (npm run demo:reset to start over)');

if (args.has('--no-start') && !args.has('--start')) process.exit(0);
if (!existsSync(resolve(root, 'dist/main.js')) || args.has('--build')) run(npx, ['nest', 'build']);
const child = spawn(process.execPath, ['dist/main.js'], { cwd: root, stdio: 'inherit', env: process.env });
const stop = () => child.kill('SIGINT');
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', (code) => process.exit(code ?? 0));
