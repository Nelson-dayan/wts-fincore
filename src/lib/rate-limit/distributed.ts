import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db/connect";
import { RateLimitModel } from "@/lib/db/models/rate-limit.model";
import { getClientIpFromRequest } from "@/lib/security/client-ip";
import { rateLimit as memoryRateLimit } from "./memory";

export type DistributedRateLimitResult =
  | { ok: true; store: "redis" | "mongodb" | "memory" }
  | { ok: false; retryAfterMs: number; store: "redis" | "mongodb" | "memory" };

async function checkUpstashRedis(
  key: string,
  limit: number,
  windowMs: number
): Promise<DistributedRateLimitResult | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;

  try {
    const windowSec = Math.max(1, Math.ceil(windowMs / 1000));
    const res = await fetch(`${url}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        ["INCR", key],
        ["EXPIRE", key, windowSec, "NX"],
        ["PTTL", key],
      ]),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Array<{ result?: number }>;
    const count = Number(data?.[0]?.result ?? 1);
    const pttl = Number(data?.[2]?.result ?? windowMs);
    if (count > limit) {
      return {
        ok: false,
        retryAfterMs: pttl > 0 ? pttl : windowMs,
        store: "redis",
      };
    }
    return { ok: true, store: "redis" };
  } catch {
    return null;
  }
}

/**
 * Distributed rate limiter:
 * 1. Uses Upstash Redis REST if UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN are set.
 * 2. Otherwise uses MongoDB atomic findOneAndUpdate with TTL auto-expiry.
 * 3. Falls back to in-process memory limiter only if DB is unavailable.
 */
export async function rateLimitDistributed(
  key: string,
  limit: number,
  windowMs: number
): Promise<DistributedRateLimitResult> {
  const redisRes = await checkUpstashRedis(key, limit, windowMs);
  if (redisRes) return redisRes;

  try {
    await connectDB();
    const now = new Date();
    const nextResetAt = new Date(now.getTime() + windowMs);

    // Reset expired bucket atomically if present, or increment active bucket
    const existing = await RateLimitModel.findOne({ key }).lean();
    if (!existing || new Date(existing.resetAt).getTime() <= now.getTime()) {
      const resetDoc = await RateLimitModel.findOneAndUpdate(
        {
          key,
          $or: [{ resetAt: { $lte: now } }, { resetAt: { $exists: false } }],
        },
        { $set: { count: 1, resetAt: nextResetAt } },
        { upsert: true, returnDocument: "after" }
      ).lean();

      if (resetDoc && resetDoc.count > limit) {
        return {
          ok: false,
          retryAfterMs: Math.max(0, new Date(resetDoc.resetAt).getTime() - Date.now()),
          store: "mongodb",
        };
      }
      return { ok: true, store: "mongodb" };
    }

    const updated = await RateLimitModel.findOneAndUpdate(
      { key, resetAt: { $gt: now } },
      { $inc: { count: 1 } },
      { returnDocument: "after" }
    ).lean();

    if (!updated) {
      // Concurrent expiry race: start fresh window
      await RateLimitModel.findOneAndUpdate(
        { key },
        { $set: { count: 1, resetAt: nextResetAt } },
        { upsert: true }
      );
      return { ok: true, store: "mongodb" };
    }

    if (updated.count > limit) {
      return {
        ok: false,
        retryAfterMs: Math.max(0, new Date(updated.resetAt).getTime() - Date.now()),
        store: "mongodb",
      };
    }

    return { ok: true, store: "mongodb" };
  } catch {
    const mem = memoryRateLimit(key, limit, windowMs);
    return mem.ok
      ? { ok: true, store: "memory" }
      : { ok: false, retryAfterMs: mem.retryAfterMs, store: "memory" };
  }
}

export async function enforceApiRateLimitDistributed(
  req: Request,
  bucketName: string,
  userId?: string | null,
  limit = 60,
  windowMs = 60 * 1000
): Promise<NextResponse | null> {
  const ip = getClientIpFromRequest(req);
  const key = userId ? `api:${bucketName}:${userId}:${ip}` : `api:${bucketName}:${ip}`;
  const rl = await rateLimitDistributed(key, limit, windowMs);
  if (!rl.ok) {
    const retryAfterSec = Math.max(1, Math.ceil(rl.retryAfterMs / 1000));
    return NextResponse.json(
      { message: "Too many requests. Please slow down and try again shortly." },
      {
        status: 429,
        headers: {
          "Retry-After": String(retryAfterSec),
          "X-RateLimit-Limit": String(limit),
          "X-RateLimit-Remaining": "0",
          "X-RateLimit-Store": rl.store,
        },
      }
    );
  }
  return null;
}
