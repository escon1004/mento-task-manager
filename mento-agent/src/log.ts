export function log(requestId: string, msg: string) {
  if (process.env.LOG_LEVEL === 'silent') return;
  console.log(`[agent] req=${requestId} ${msg}`);
}
