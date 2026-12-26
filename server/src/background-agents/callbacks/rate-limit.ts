export type SlidingRateLimiter = {
  check(
    key: string,
    maxPerMinute: number,
  ): { allowed: true } | { allowed: false; retryAfterSec: number };
  reset(): void;
};

export function createSlidingRateLimiter(
  nowMs: () => number = () => Date.now(),
): SlidingRateLimiter {
  const buckets = new Map<string, number[]>();
  const windowMs = 60_000;
  const maxBucketsBeforeSweep = 512;
  let lastSweepAt = nowMs();

  function sweepExpired(current: number, cutoff: number): void {
    lastSweepAt = current;
    for (const [bucketKey, timestamps] of buckets) {
      const latest = timestamps[timestamps.length - 1];
      if (latest === undefined || latest <= cutoff) {
        buckets.delete(bucketKey);
      }
    }
  }

  return {
    check(key, maxPerMinute) {
      const limit = Math.max(1, maxPerMinute);
      const current = nowMs();
      const cutoff = current - windowMs;
      if (
        current - lastSweepAt >= windowMs ||
        buckets.size >= maxBucketsBeforeSweep
      ) {
        sweepExpired(current, cutoff);
      }
      const fresh = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
      if (fresh.length >= limit) {
        const oldest = fresh[0] ?? current;
        const retryAfterSec = Math.max(
          1,
          Math.ceil((oldest + windowMs - current) / 1000),
        );
        buckets.set(key, fresh);
        return { allowed: false, retryAfterSec };
      }
      fresh.push(current);
      buckets.set(key, fresh);
      return { allowed: true };
    },
    reset() {
      buckets.clear();
      lastSweepAt = nowMs();
    },
  };
}
