import { connectDB } from "@/lib/db/connect";
import { RevokedSessionModel } from "@/lib/db/models/revoked-session.model";
import { UserModel } from "@/lib/db/models";
import { Types } from "mongoose";

// Fast in-process cache of revoked JTIs to prevent excessive DB lookups
const inMemoryRevokedJtis = new Map<string, number>(); // jti -> expiresAt timestamp
// Short bounded cache for active/valid JTIs to avoid DB bottleneck on 100% of requests
const inMemoryActiveJtis = new Map<string, number>(); // jti -> validUntil timestamp
// User-level session revocation timestamp cache (e.g. on password change/reset)
const inMemoryUserRevocations = new Map<string, number>(); // userId -> revokedBefore timestamp

const MAX_CACHE_SIZE = 50_000;
const ACTIVE_CACHE_TTL_MS = 20_000; // 20 seconds TTL for active tokens

function pruneCache(now: number) {
  if (inMemoryRevokedJtis.size > MAX_CACHE_SIZE) {
    for (const [jti, exp] of inMemoryRevokedJtis.entries()) {
      if (now > exp) {
        inMemoryRevokedJtis.delete(jti);
      }
    }
  }
  if (inMemoryActiveJtis.size > MAX_CACHE_SIZE) {
    for (const [jti, exp] of inMemoryActiveJtis.entries()) {
      if (now > exp) {
        inMemoryActiveJtis.delete(jti);
      }
    }
    if (inMemoryActiveJtis.size > MAX_CACHE_SIZE) {
      const excess = inMemoryActiveJtis.size - MAX_CACHE_SIZE;
      let evicted = 0;
      for (const key of inMemoryActiveJtis.keys()) {
        inMemoryActiveJtis.delete(key);
        evicted++;
        if (evicted >= excess) break;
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

  // 1. Invalidate active cache and store in revoked cache
  inMemoryActiveJtis.delete(jti);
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
 * Revoke all active sessions for a user (e.g. on password reset or password change).
 */
export async function revokeAllUserSessions(
  userId: string,
  reason = "password_changed"
): Promise<void> {
  if (!userId) return;

  const now = Date.now();
  inMemoryUserRevocations.set(userId, now);

  try {
    await connectDB();
    if (Types.ObjectId.isValid(userId)) {
      await UserModel.updateOne(
        { _id: new Types.ObjectId(userId) },
        { $set: { passwordChangedAt: new Date(now) } }
      );
    }
    // Also record a wildcard revocation entry in RevokedSessionModel
    const wildcardJti = `user-all-${userId}-${now}`;
    await RevokedSessionModel.create({
      jti: wildcardJti,
      userId: Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : undefined,
      revokedAt: new Date(now),
      expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000),
      reason,
    });
  } catch (err) {
    console.error("[SessionRevocation] Error revoking user sessions:", err);
  }
}

/**
 * Check if all sessions for a user were invalidated before this token was issued.
 */
export async function isUserSessionRevoked(userId: string, tokenIat?: number): Promise<boolean> {
  if (!userId || !tokenIat) return false;
  const tokenIssueMs = tokenIat * 1000;

  const userRevokedAt = inMemoryUserRevocations.get(userId);
  if (userRevokedAt !== undefined && tokenIssueMs < userRevokedAt) {
    return true;
  }

  try {
    await connectDB();
    if (Types.ObjectId.isValid(userId)) {
      const user = await UserModel.findById(userId).select("passwordChangedAt").lean();
      if (user && (user as any).passwordChangedAt) {
        const passChangeMs = new Date((user as any).passwordChangedAt).getTime();
        inMemoryUserRevocations.set(userId, passChangeMs);
        if (tokenIssueMs < passChangeMs) {
          return true;
        }
      }
    }
  } catch (err) {
    console.error("[SessionRevocation] Error checking user session revocation:", err);
  }

  return false;
}

/**
 * Check if a session token's JTI has been revoked.
 * Checks in-memory cache first (both revoked and active-negative cache), then MongoDB.
 */
export async function isSessionRevoked(jti: string): Promise<boolean> {
  if (!jti) return false;

  const now = Date.now();
  pruneCache(now);

  // 1. Fast path: in-memory revoked cache check
  const cachedExp = inMemoryRevokedJtis.get(jti);
  if (cachedExp !== undefined) {
    if (now <= cachedExp) {
      return true;
    }
    inMemoryRevokedJtis.delete(jti);
  }

  // 2. Fast path: in-memory active (unrevoked) cache check
  const activeUntil = inMemoryActiveJtis.get(jti);
  if (activeUntil !== undefined) {
    if (now <= activeUntil) {
      return false;
    }
    inMemoryActiveJtis.delete(jti);
  }

  // 3. Authoritative check: MongoDB query
  try {
    await connectDB();
    const revoked = await RevokedSessionModel.exists({
      jti,
      expiresAt: { $gt: new Date() },
    });

    if (revoked) {
      inMemoryActiveJtis.delete(jti);
      inMemoryRevokedJtis.set(jti, now + 15 * 60 * 1000);
      return true;
    } else {
      // Negative cache: remember this token is active for 20s to avoid hammering DB on every request
      inMemoryActiveJtis.set(jti, now + ACTIVE_CACHE_TTL_MS);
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
  inMemoryActiveJtis.clear();
  inMemoryUserRevocations.clear();
}

