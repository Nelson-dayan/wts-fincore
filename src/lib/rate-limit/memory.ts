/**
 * In-process rate limiter. Fits a single Node instance; swap for Redis in production.
 */

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

const MAX_KEYS = 50_000;

function prune(now: number) {
  if (buckets.size <= MAX_KEYS) return;
  // Pass 1: Prune expired entries
  for (const [k, b] of buckets) {
    if (now > b.resetAt) buckets.delete(k);
  }
  // Pass 2: If size still exceeds MAX_KEYS (e.g. burst requests within window), evict oldest entries
  if (buckets.size > MAX_KEYS) {
    const excess = buckets.size - MAX_KEYS;
    let evicted = 0;
    for (const k of buckets.keys()) {
      buckets.delete(k);
      evicted++;
      if (evicted >= excess) break;
    }
  }
}

export function rateLimit(
  key: string,
  limit: number,
  windowMs: number
): { ok: true } | { ok: false; retryAfterMs: number } {
  const now = Date.now();
  prune(now);

  const cur = buckets.get(key);
  if (!cur || now > cur.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true };
  }
  if (cur.count >= limit) {
    return { ok: false, retryAfterMs: Math.max(0, cur.resetAt - now) };
  }
  cur.count += 1;
  return { ok: true };
}

/** Registration: 10 attempts / hour / IP */
export const REGISTER_LIMIT = 10;
export const REGISTER_WINDOW_MS = 60 * 60 * 1000;

/** Password Reset: 5 attempts / 15 minutes / IP; 3 attempts / 15 minutes / Email */
export const FORGOT_PASSWORD_IP_LIMIT = 5;
export const FORGOT_PASSWORD_EMAIL_LIMIT = 3;
export const FORGOT_PASSWORD_WINDOW_MS = 15 * 60 * 1000;

/** Login Lockout: 5 failed attempts per 15 minutes per account */
export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

export function recordFailedLogin(
  key: string,
  limit = LOGIN_MAX_FAILED_ATTEMPTS,
  windowMs = LOGIN_LOCKOUT_WINDOW_MS
): { ok: boolean; remaining: number; retryAfterMs: number } {
  const now = Date.now();
  prune(now);
  const cur = buckets.get(key);
  if (!cur || now > cur.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, remaining: limit - 1, retryAfterMs: 0 };
  }
  cur.count += 1;
  if (cur.count >= limit) {
    return { ok: false, remaining: 0, retryAfterMs: Math.max(0, cur.resetAt - now) };
  }
  return { ok: true, remaining: limit - cur.count, retryAfterMs: 0 };
}

export function isLoginLocked(
  key: string,
  limit = LOGIN_MAX_FAILED_ATTEMPTS
): { locked: boolean; retryAfterMs: number } {
  const now = Date.now();
  const cur = buckets.get(key);
  if (cur && now <= cur.resetAt && cur.count >= limit) {
    return { locked: true, retryAfterMs: Math.max(0, cur.resetAt - now) };
  }
  return { locked: false, retryAfterMs: 0 };
}

export function clearFailedLogin(key: string): void {
  buckets.delete(key);
}

export function clearRateLimit(key: string): void {
  buckets.delete(key);
}

export function __getBucketsSize(): number {
  return buckets.size;
}

export function __clearAllBuckets(): void {
  buckets.clear();
}

