export type RateLimitBucket = { count: number; resetAt: number };

const memoryBuckets = new Map<string, RateLimitBucket>();

export function consumeRateLimit(
  key: string,
  max: number,
  windowMs: number,
  now = Date.now(),
  store: Map<string, RateLimitBucket> = memoryBuckets,
): { allowed: boolean; retryAfterMs: number } {
  const current = store.get(key);
  if (!current || current.resetAt <= now) {
    store.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterMs: windowMs };
  }
  if (current.count >= max) {
    return { allowed: false, retryAfterMs: Math.max(0, current.resetAt - now) };
  }
  current.count += 1;
  return { allowed: true, retryAfterMs: Math.max(0, current.resetAt - now) };
}

/** Test helper: clear in-memory buckets. */
export function clearMemoryRateLimits() {
  memoryBuckets.clear();
}
