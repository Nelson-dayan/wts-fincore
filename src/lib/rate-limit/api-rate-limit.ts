import { NextResponse } from "next/server";
import { rateLimit } from "./memory";
import { getClientIpFromRequest } from "@/lib/security/client-ip";

/**
 * Enforce per-IP and optional per-user rate limit for API endpoints.
 * Returns a 429 NextResponse with Retry-After if exceeded, or null if allowed.
 */
export function enforceApiRateLimit(
  req: Request,
  bucketName: string,
  userId?: string | null,
  limit = 60,
  windowMs = 60 * 1000
): NextResponse | null {
  const ip = getClientIpFromRequest(req);
  const key = userId ? `api:${bucketName}:${userId}:${ip}` : `api:${bucketName}:${ip}`;
  const rl = rateLimit(key, limit, windowMs);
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
        },
      }
    );
  }
  return null;
}

