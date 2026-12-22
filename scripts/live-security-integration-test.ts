try {
  process.loadEnvFile?.(".env");
} catch {
  // Ignore if .env is not present
}
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { connectDB } from "../src/lib/db/connect";
import { RateLimitModel } from "../src/lib/db/models/rate-limit.model";
import { RevokedSessionModel } from "../src/lib/db/models/revoked-session.model";
import { rateLimitDistributed } from "../src/lib/rate-limit/distributed";
import {
  revokeSessionToken,
  isSessionRevoked,
  revokeAllUserSessions,
  isUserSessionRevoked,
} from "../src/lib/auth/session-revocation";
import { authOptions } from "../src/lib/auth/options";

async function main() {
  await connectDB();

  const testRlKey = `test:distributed-rl:${crypto.randomUUID()}`;
  const testSid = `test-sid-${crypto.randomUUID()}`;
  const testJti = `test-jti-${crypto.randomUUID()}`;
  const testUserId = `test-user-${crypto.randomUUID()}`;

  try {
    // 1. Live MongoDB Distributed Rate Limiting
    const r1 = await rateLimitDistributed(testRlKey, 2, 30_000);
    assert.equal(r1.ok, true);
    assert.equal(r1.store, "mongodb");

    const r2 = await rateLimitDistributed(testRlKey, 2, 30_000);
    assert.equal(r2.ok, true);
    assert.equal(r2.store, "mongodb");

    const r3 = await rateLimitDistributed(testRlKey, 2, 30_000);
    assert.equal(r3.ok, false);
    assert.equal(r3.store, "mongodb");
    if (!r3.ok) {
      assert.ok(r3.retryAfterMs > 0);
    }
    console.log("PASS: Live MongoDB distributed rate limiting enforced");

    // 2. Live MongoDB Session Token Revocation (NGL-07)
    assert.equal(await isSessionRevoked(testSid), false);
    await revokeSessionToken(testSid, new Date(Date.now() + 60_000), undefined, "live_test");
    await revokeSessionToken(testJti, new Date(Date.now() + 60_000), undefined, "live_test");
    assert.equal(await isSessionRevoked(testSid), true);
    assert.equal(await isSessionRevoked(testJti), true);

    // Verify NextAuth jwt & session callbacks reject revoked sid/jti
    const jwtCallback = authOptions.callbacks!.jwt!;
    const sessionCallback = authOptions.callbacks!.session!;
    const revokedToken = await jwtCallback({
      token: { sub: "507f1f77bcf86cd799439011", role: "admin", sid: testSid, jti: testJti },
      trigger: "update",
    } as any);
    assert.equal((revokedToken as any).isRevoked, true);
    assert.equal(revokedToken.role, undefined);
    assert.equal(revokedToken.sub, undefined);

    const revokedSession = await sessionCallback({
      session: { user: { id: "507f1f77bcf86cd799439011", role: "admin" } as any, expires: "" },
      token: revokedToken,
    } as any);
    assert.equal((revokedSession.user as any)?.id, "");
    assert.equal((revokedSession.user as any)?.role, "");
    console.log("PASS: Live MongoDB session token revocation & JWT/session invalidation");

    // 3. Live User-Wide Revocation (Password Change / Reset)
    const issuedBefore = Math.floor(Date.now() / 1000) - 60;
    await revokeAllUserSessions(testUserId, "live_password_change_test");
    assert.equal(await isUserSessionRevoked(testUserId, issuedBefore), true);

    const issuedAfter = Math.floor(Date.now() / 1000) + 60;
    assert.equal(await isUserSessionRevoked(testUserId, issuedAfter), false);
    console.log("PASS: Live user-wide session revocation (password change/reset)");
  } finally {
    await RateLimitModel.deleteMany({ key: testRlKey });
    await RevokedSessionModel.deleteMany({ jti: { $in: [testSid, testJti] } });
  }

  console.log("ALL_LIVE_SECURITY_INTEGRATION_TESTS_PASSED");
  process.exit(0);
}

main().catch((err) => {
  console.error("LIVE_SECURITY_INTEGRATION_TEST_FAILED:", err);
  process.exit(1);
});
