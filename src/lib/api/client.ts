import { ApiResponse } from "@/lib/types/api.types";

function generateClientUUID(): string {
  if (typeof window !== "undefined" && window.crypto?.randomUUID) {
    return window.crypto.randomUUID();
  }
  // Math.random fallback for non-crypto secure contexts
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

let cachedCsrfToken: string | null = null;

async function getCsrfToken(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  if (cachedCsrfToken) return cachedCsrfToken;
  try {
    const res = await fetch("/api/auth/csrf", { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as { csrfToken?: string };
    if (data?.csrfToken) {
      cachedCsrfToken = data.csrfToken;
      return cachedCsrfToken;
    }
  } catch {
    // Ignore CSRF prefetch errors; same-origin checks remain active
  }
  return null;
}

const inFlightGets = new Map<string, Promise<unknown>>();
const responseCache = new Map<string, { data: unknown; expiresAt: number }>();

export interface ApiFetchOptions extends RequestInit {
  /** Optional browser memory cache TTL in ms for idempotent GET requests. */
  cacheTtlMs?: number;
  /** Set false to disable in-flight GET deduplication. */
  dedupe?: boolean;
}

export function invalidateApiCache(urlPrefix?: string): void {
  if (!urlPrefix) {
    responseCache.clear();
    return;
  }
  for (const key of responseCache.keys()) {
    if (key.includes(urlPrefix)) {
      responseCache.delete(key);
    }
  }
}

export async function apiFetchAll<T extends readonly Promise<unknown>[]>(
  requests: T
): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
  return Promise.all(requests) as Promise<{ [K in keyof T]: Awaited<T[K]> }>;
}

export async function apiFetch<T>(
  input: RequestInfo | URL,
  init?: ApiFetchOptions
): Promise<T> {
  const method = init?.method?.toUpperCase() ?? "GET";
  const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const reqHeaders = new Headers(init?.headers);
  const companyScope =
    reqHeaders.get("x-company-id") ||
    (typeof window !== "undefined" ? localStorage.getItem("activeCompanyId") || "" : "");
  const scopeMode =
    reqHeaders.get("x-scope-mode") ||
    (typeof window !== "undefined" ? localStorage.getItem("scopeMode") || "single" : "single");
  const urlKey = `${method}:${rawUrl}:c=${companyScope}:s=${scopeMode}`;
  const cacheTtlMs = init?.cacheTtlMs ?? 0;
  const dedupe = init?.dedupe ?? true;

  const updatedInit: RequestInit = {
    cache: "no-store",
    ...init,
  };

  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    invalidateApiCache();
    const headers = new Headers(updatedInit.headers);
    if (!headers.has("Idempotency-Key")) {
      headers.set("Idempotency-Key", generateClientUUID());
    }
    if (!headers.has("X-CSRF-Token")) {
      const csrf = await getCsrfToken();
      if (csrf) {
        headers.set("X-CSRF-Token", csrf);
      }
    }
    updatedInit.headers = headers;
  }

  if (method === "GET") {
    if (cacheTtlMs > 0) {
      const cached = responseCache.get(urlKey);
      if (cached && Date.now() < cached.expiresAt) {
        return cached.data as T;
      }
    }
    if (dedupe) {
      const existing = inFlightGets.get(urlKey);
      if (existing) {
        return existing as Promise<T>;
      }
    }
  }

  const execute = async (): Promise<T> => {
    const response = await fetch(input, updatedInit);

    if (!response.ok && response.headers.get("content-type")?.includes("application/json") === false) {
      throw new Error(`HTTP error ${response.status}`);
    }

    const json = await response.json();

    // If the response follows the { success: boolean, data: T, error: ... } pattern
    if (json && typeof json === "object" && "success" in json) {
      if (!json.success) {
        throw new Error(json.error?.message || json.message || "Request failed");
      }
      if (method === "GET" && cacheTtlMs > 0) {
        responseCache.set(urlKey, { data: json.data, expiresAt: Date.now() + cacheTtlMs });
      }
      return json.data as T;
    }

    // Otherwise, if it's a successful raw response, return it as T
    if (response.ok) {
      if (method === "GET" && cacheTtlMs > 0) {
        responseCache.set(urlKey, { data: json, expiresAt: Date.now() + cacheTtlMs });
      }
      return json as T;
    }

    throw new Error(json.message || json.error?.message || "Request failed");
  };

  if (method === "GET" && dedupe) {
    const promise = execute().finally(() => {
      inFlightGets.delete(urlKey);
    });
    inFlightGets.set(urlKey, promise);
    return promise;
  }

  return execute();
}
