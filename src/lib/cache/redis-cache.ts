/**
 * Distributed Redis cache helper (Upstash Redis REST) with bounded in-memory fallback.
 * Automatically uses UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN when configured.
 */

const memoryCache = new Map<string, { value: string; expiresAt: number }>();
const MAX_MEMORY_ENTRIES = 2000;

function pruneMemoryCache() {
  if (memoryCache.size < MAX_MEMORY_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of memoryCache.entries()) {
    if (now > v.expiresAt) memoryCache.delete(k);
  }
  if (memoryCache.size >= MAX_MEMORY_ENTRIES) {
    const first = memoryCache.keys().next().value;
    if (first !== undefined) memoryCache.delete(first);
  }
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (url && token) {
    try {
      const res = await fetch(`${url}/get/${encodeURIComponent(key)}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        const data = (await res.json()) as { result?: string | null };
        if (typeof data.result === "string") {
          return JSON.parse(data.result) as T;
        }
        return null;
      }
    } catch {
      // Fall back to memory cache on transient Redis error
    }
  }

  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  return JSON.parse(entry.value) as T;
}

export async function cacheSet<T>(key: string, value: T, ttlSeconds = 60): Promise<void> {
  const serialized = JSON.stringify(value);
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (url && token) {
    try {
      await fetch(`${url}/set/${encodeURIComponent(key)}?EX=${Math.max(1, Math.floor(ttlSeconds))}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: serialized,
        cache: "no-store",
        signal: AbortSignal.timeout(1500),
      });
      return;
    } catch {
      // Fall back to memory cache
    }
  }

  pruneMemoryCache();
  memoryCache.set(key, {
    value: serialized,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
}

export async function cacheDel(key: string): Promise<void> {
  memoryCache.delete(key);
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (url && token) {
    try {
      await fetch(`${url}/del/${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(1500),
      });
    } catch {
      // Ignore
    }
  }
}
