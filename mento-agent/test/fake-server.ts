/** Standalone fake OpenAI-compatible server for manual / backend E2E: npx tsx test/fake-server.ts [port] */
import { startFake } from './fakeLlm.js';
const port = Number(process.argv[2] ?? 4296);
await startFake(port);
console.log(`[fake-llm] OpenAI-compatible fake on http://localhost:${port}/v1 (model fake-model)`);
