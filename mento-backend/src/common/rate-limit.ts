/** Small in-memory sliding-window limiter (single-process demo). */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  private recent(key: string, now = Date.now()) {
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    this.hits.set(key, arr);
    return arr;
  }
  /** seconds until the key may try again, or 0 */
  blockedFor(key: string): number {
    const arr = this.recent(key);
    return arr.length >= this.max ? (this.windowMs - (Date.now() - arr[0])) / 1000 : 0;
  }
  hit(key: string) {
    this.recent(key).push(Date.now());
  }
  reset(key: string) {
    this.hits.delete(key);
  }
}
