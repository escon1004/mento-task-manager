// Writes docs/openapi.json without starting the HTTP server (requires `npm run build` first).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
if (!existsSync(resolve(root, 'dist/main.js'))) {
  console.error('build first: npm run build');
  process.exit(1);
}
const r = spawnSync(process.execPath, ['dist/main.js', '--export-openapi'], { cwd: root, stdio: 'inherit', env: { ...process.env, LOG_PRETTY: 'false' } });
if (r.status === 0) console.log('wrote docs/openapi.json');
process.exit(r.status ?? 1);
