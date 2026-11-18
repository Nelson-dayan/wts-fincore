import { connectDB } from "@/lib/db/connect";
import { RevokedSessionModel } from "@/lib/db/models/revoked-session.model";
import { Types } from "mongoose";

// Fast in-process cache of revoked JTIs to prevent excessive DB lookups
const inMemoryRevokedJtis = new Map<string, number>(); // jti -> expiresAt timestamp

const MAX_CACHE_SIZE = 50_000;

function pruneCache(now: number) {
  if (inMemoryRevokedJtis.size > MAX_CACHE_SIZE) {
    for (const [jti, exp] of inMemoryRevokedJtis.entries()) {
      if (now > exp) {
        inMemoryRevokedJtis.delete(jti);
      }
    }
  }
}

/**
 * Revoke a session token by its unique JWT ID (JTI).
 * Persists to MongoDB with TTL index and registers in memory cache.
 */
export async function revokeSessionToken(
  jti: string,
  expiresAt?: Date,
  userId?: string,
  reason = "logout"
): Promise<void> {
  if (!jti) return;

  const expDate = expiresAt || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // default 30 days
  const expTimestamp = expDate.getTime();

  // 1. Immediately store in memory cache
  inMemoryRevokedJtis.set(jti, expTimestamp);

  // 2. Persist to MongoDB
  try {
    await connectDB();
    await RevokedSessionModel.findOneAndUpdate(
      { jti },
      {
        $setOnInsert: {
          jti,
          userId: userId && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : undefined,
          revokedAt: new Date(),
          expiresAt: expDate,
          reason,
        },
      },
      { upsert: true, returnDocument: "after" }
    );
  } catch (err) {
    console.error("[SessionRevocation] Error persisting revoked session:", err);
  }
}

/**
 * Check if a session token's JTI has been revoked.
 * Checks in-memory cache first, then MongoDB.
 */
export async function isSessionRevoked(jti: string): Promise<boolean> {
  if (!jti) return false;

  const now = Date.now();
  pruneCache(now);

  // 1. Fast path: in-memory cache check
  const cachedExp = inMemoryRevokedJtis.get(jti);
  if (cachedExp !== undefined) {
    if (now <= cachedExp) {
      return true;
    }
    inMemoryRevokedJtis.delete(jti);
  }

  // 2. Authoritative check: MongoDB query
  try {
    await connectDB();
    const revoked = await RevokedSessionModel.exists({
      jti,
      expiresAt: { $gt: new Date() },
    });

    if (revoked) {
      // Warm in-memory cache
      inMemoryRevokedJtis.set(jti, now + 15 * 60 * 1000);
      return true;
    }
  } catch (err) {
    console.error("[SessionRevocation] Error checking revoked session in DB:", err);
  }

  return false;
}

/**
 * Clear in-memory cache (primarily for test suite isolation).
 */
export function __clearRevocationCache(): void {
  inMemoryRevokedJtis.clear();
}

