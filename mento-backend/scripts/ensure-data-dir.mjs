import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
mkdirSync(fileURLToPath(new URL('../.data', import.meta.url)), { recursive: true });
