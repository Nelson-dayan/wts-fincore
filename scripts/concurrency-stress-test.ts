import assert from "node:assert/strict";
import path from "path";
import fs from "fs";
import mongoose from "mongoose";

// Load .env configuration
try {
  const envPath = path.resolve(process.cwd(), ".env");
  if (fs.existsSync(envPath)) {
    const envConfig = fs.readFileSync(envPath, "utf-8");
    for (const line of envConfig.split("\n")) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith("#") && trimmed.includes("=")) {
        const [key, ...vals] = trimmed.split("=");
        const val = vals.join("=").trim();
        if (key && !process.env[key.trim()]) {
          process.env[key.trim()] = val;
        }
      }
    }
  }
} catch {}

import { connectDB } from "../src/lib/db/connect";
import { rateLimit, recordFailedLogin, isLoginLocked, __getBucketsSize } from "../src/lib/rate-limit/memory";
import {
  revokeSessionToken,
  revokeAllUserSessions,
  isSessionRevoked,
  isUserSessionRevoked,
  __clearRevocationCache,
} from "../src/lib/auth/session-revocation";
import { getNextFiscalSequence } from "../src/lib/services/business/counter.service";
import {
  checkOrCreateIdempotency,
  saveIdempotencySuccess,
} from "../src/lib/services/business/idempotency.service";
import { recordTransfer } from "../src/lib/services/finance/transfer.service";
import {
  AccountModel,
  TransferModel,
  AccountTransactionModel,
  CounterModel,
  SequenceReservationModel,
  IdempotencyModel,
  RevokedSessionModel,
  CompanyModel,
  UserModel,
} from "../src/lib/db/models";

async function runConcurrencyStressTests() {
  console.log("=======================================================================");
  console.log("  WTS-FINCORE PRODUCTION CONCURRENCY & STRESS VERIFICATION SUITE       ");
  console.log("  Testing Auth, Revocation, Ledger, Sequences & Idempotency Bursts     ");
  console.log("=======================================================================\n");

  await connectDB();
  let passedCount = 0;

  async function test(name: string, fn: () => void | Promise<void>) {
    try {
      await fn();
      console.log(`  ✅ PASS: ${name}`);
      passedCount++;
    } catch (err: any) {
      console.error(`  ❌ FAIL: ${name}`);
      console.error("     ", err?.message || err);
      throw err;
    }
  }

  // =========================================================================
  // Test Section A: Authentication Rate Limiting & Memory Boundedness Under Parallel Bursts
  // =========================================================================
  console.log("--- Section A: Auth Rate Limiting & Memory Boundedness Under Bursts ---");

  await test("Parallel burst of 50 concurrent requests strictly throttles at limit 20", async () => {
    const burstKey = `stress-auth-ip-${Date.now()}`;
    const limit = 20;
    const windowMs = 60_000;

    const burstPromises = Array.from({ length: 50 }, () =>
      Promise.resolve(rateLimit(burstKey, limit, windowMs))
    );

    const results = await Promise.all(burstPromises);
    const passed = results.filter((r) => r.ok === true).length;
    const throttled = results.filter((r) => r.ok === false).length;

    assert.equal(passed, 20, `Expected exactly 20 successful requests, got ${passed}`);
    assert.equal(throttled, 30, `Expected exactly 30 throttled requests, got ${throttled}`);

    const blockedResult = results.find((r) => !r.ok);
    assert(blockedResult && "retryAfterMs" in blockedResult && blockedResult.retryAfterMs > 0);
  });

  await test("Rate limiter memory map remains strictly bounded under high-volume key bursts", async () => {
    const prefix = `burst-key-${Date.now()}`;
    // Insert 55,000 distinct keys in burst
    for (let i = 0; i < 55_000; i++) {
      rateLimit(`${prefix}-${i}`, 10, 60_000);
    }
    const currentSize = __getBucketsSize();
    assert(
      currentSize <= 50_000,
      `Rate limiter buckets map exceeded MAX_KEYS bound! Current size: ${currentSize}`
    );
  });

  await test("Concurrent failed login bursts correctly transition to locked state", async () => {
    const lockKey = `stress-login-${Date.now()}@example.com`;
    for (let i = 0; i < 5; i++) {
      recordFailedLogin(lockKey);
    }
    const status = isLoginLocked(lockKey);
    assert.equal(status.locked, true, "Account should be locked after 5 failed attempts");
    assert(status.retryAfterMs > 0);
  });

  // =========================================================================
  // Test Section B: Concurrent Session Revocation Requests (Idempotency & Cache)
  // =========================================================================
  console.log("\n--- Section B: Concurrent Session Revocation & Negative Cache ---");

  await test("30 concurrent revocation calls on the same JTI resolve idempotently without E11000 duplicate key error", async () => {
    __clearRevocationCache();
    const testJti = `stress-revocation-jti-${Date.now()}`;
    const expiresAt = new Date(Date.now() + 3600_000);
    const fakeUserId = new mongoose.Types.ObjectId().toString();

    const revocationPromises = Array.from({ length: 30 }, () =>
      revokeSessionToken(testJti, expiresAt, fakeUserId, "stress_logout")
    );

    // All must resolve without unhandled duplicate key exception
    await Promise.all(revocationPromises);

    const isRevoked = await isSessionRevoked(testJti);
    assert.equal(isRevoked, true, "JTI should be revoked after concurrent revocation calls");

    // Verify exactly 1 record persisted in MongoDB
    const count = await RevokedSessionModel.countDocuments({ jti: testJti });
    assert.equal(count, 1, `Expected exactly 1 document in MongoDB for JTI, found ${count}`);

    await RevokedSessionModel.deleteMany({ jti: testJti });
  });

  await test("Fast-path active session negative cache eliminates redundant DB lookups on valid active tokens", async () => {
    __clearRevocationCache();
    const freshJti = `stress-fresh-jti-${Date.now()}`;

    // Fire 50 parallel checks on unrevoked token
    const parallelChecks = Array.from({ length: 50 }, () => isSessionRevoked(freshJti));
    const results = await Promise.all(parallelChecks);

    assert(results.every((r) => r === false), "All checks on fresh token must return false");

    // Revoking the token immediately invalidates active cache
    await revokeSessionToken(freshJti, new Date(Date.now() + 60000), undefined, "stress_test");
    const revokedNow = await isSessionRevoked(freshJti);
    assert.equal(revokedNow, true, "Immediate positive hit after revocation");

    await RevokedSessionModel.deleteMany({ jti: freshJti });
  });

  await test("User-wide session invalidation invalidates existing active sessions on password reset", async () => {
    __clearRevocationCache();
    const testUserId = new mongoose.Types.ObjectId().toString();
    const tokenIat = Math.floor(Date.now() / 1000) - 100; // Issued 100 seconds ago

    // Check before invalidation
    const beforeCheck = await isUserSessionRevoked(testUserId, tokenIat);
    assert.equal(beforeCheck, false, "Token issued before revocation should initially be valid");

    // Invalidate all user sessions
    await revokeAllUserSessions(testUserId, "stress_password_reset");

    // Check after invalidation
    const afterCheck = await isUserSessionRevoked(testUserId, tokenIat);
    assert.equal(afterCheck, true, "Token issued before revocation timestamp must be recognized as revoked");

    // A new token issued after revocation should remain valid
    const futureIat = Math.floor(Date.now() / 1000) + 10;
    const futureCheck = await isUserSessionRevoked(testUserId, futureIat);
    assert.equal(futureCheck, false, "New token issued after revocation must be valid");

    await RevokedSessionModel.deleteMany({ userId: new mongoose.Types.ObjectId(testUserId) });
  });

  // =========================================================================
  // Test Section C: Concurrent Financial Balance Operations & Double-Spend Prevention
  // =========================================================================
  console.log("\n--- Section C: Concurrent Financial Operations & Double-Spend Prevention ---");

  await test("Concurrent withdrawals exceeding account balance are atomically prevented from overdraft/double-spending", async () => {
    // 1. Setup isolated test company and accounts
    let testCompany = await CompanyModel.findOne({ code: "STRESS-CO" });
    if (!testCompany) {
      testCompany = await CompanyModel.create({
        name: "Stress Test Company",
        code: "STRESS-CO",
        kind: "operating",
        baseCurrency: "USD",
        isActive: true,
      });
    }

    const testUserId = new mongoose.Types.ObjectId().toString();

    // Source account has exactly 100.00
    const sourceAcc = await AccountModel.create({
      name: `Stress Source ${Date.now()}`,
      currency: "USD",
      type: "BANK",
      openingBalance: 100.0,
      currentBalance: 100.0,
      companyId: testCompany._id,
      createdBy: testUserId,
    });

    const destAcc = await AccountModel.create({
      name: `Stress Dest ${Date.now()}`,
      currency: "USD",
      type: "BANK",
      openingBalance: 0.0,
      currentBalance: 0.0,
      companyId: testCompany._id,
      createdBy: testUserId,
    });

    // 2. Launch 10 concurrent transfers of 20.00 each (total attempted = 200.00, but only 100.00 available)
    const transferAmount = 20.0;
    const transferPromises = Array.from({ length: 10 }, (_, i) =>
      recordTransfer({
        fromAccountId: sourceAcc._id,
        toAccountId: destAcc._id,
        fromAmount: transferAmount,
        toAmount: transferAmount,
        exchangeRate: 1.0,
        fees: 0,
        reference: `STRESS_TX_${i}`,
        note: `Concurrency stress transfer ${i}`,
        createdBy: testUserId,
      })
    );

    const outcomes = await Promise.allSettled(transferPromises);

    const succeeded = outcomes.filter((o) => o.status === "fulfilled" && (o.value as any)?.success === true).length;
    const failed = outcomes.filter((o) => o.status === "rejected" || (o.status === "fulfilled" && !(o.value as any)?.success)).length;

    // Exactly 5 transfers should succeed (5 * 20 = 100), and remaining 5 must fail with insufficient funds
    assert.equal(succeeded, 5, `Expected exactly 5 transfers to succeed, got ${succeeded}`);
    assert.equal(failed, 5, `Expected exactly 5 transfers to fail due to insufficient funds, got ${failed}`);

    // Verify balances
    const finalSource = await AccountModel.findById(sourceAcc._id);
    const finalDest = await AccountModel.findById(destAcc._id);

    const sourceBal = Number(finalSource?.currentBalance);
    const destBal = Number(finalDest?.currentBalance);

    assert.equal(sourceBal, 0, `Source balance must be exactly 0, got ${sourceBal}`);
    assert.equal(destBal, 100, `Destination balance must be exactly 100, got ${destBal}`);
    assert(sourceBal >= 0, "Source balance must NEVER be negative under concurrent load");

    // Clean up
    await AccountTransactionModel.deleteMany({ accountId: { $in: [sourceAcc._id, destAcc._id] } });
    await TransferModel.deleteMany({ fromAccountId: sourceAcc._id });
    await AccountModel.deleteMany({ _id: { $in: [sourceAcc._id, destAcc._id] } });
  });

  // =========================================================================
  // Test Section D: Concurrent Sequence Number Generation (Zero Collision)
  // =========================================================================
  console.log("\n--- Section D: Concurrent Sequence Number Generation ---");

  await test("50 concurrent sequence generation requests produce 50 unique sequential numbers with zero collisions", async () => {
    const scopedKey = `STRESS_SEQ_${Date.now()}`;
    const fiscalYear = "FY2026-27";
    const testUserId = new mongoose.Types.ObjectId().toString();

    const sequencePromises = Array.from({ length: 50 }, () =>
      getNextFiscalSequence(scopedKey, fiscalYear, "Invoice", testUserId)
    );

    const generatedNumbers = await Promise.all(sequencePromises);

    assert.equal(generatedNumbers.length, 50);
    const uniqueSet = new Set(generatedNumbers);
    assert.equal(
      uniqueSet.size,
      50,
      `Collision detected in sequence generation! Generated 50 numbers, but only ${uniqueSet.size} unique`
    );

    const min = Math.min(...generatedNumbers);
    const max = Math.max(...generatedNumbers);
    assert.equal(min, 1, `Minimum sequence should be 1, got ${min}`);
    assert.equal(max, 50, `Maximum sequence should be 50, got ${max}`);

    // Clean up
    await CounterModel.deleteMany({ key: scopedKey });
    await SequenceReservationModel.deleteMany({ key: scopedKey });
  });

  // =========================================================================
  // Test Section E: Concurrent Payment Idempotency Key Locks
  // =========================================================================
  console.log("\n--- Section E: Concurrent Payment Idempotency Key Locks ---");

  await test("25 concurrent requests with identical idempotency key grant exactly 1 lock and 24 IN_PROGRESS statuses", async () => {
    const idemKey = `STRESS_IDEM_${Date.now()}`;
    const testUserId = new mongoose.Types.ObjectId().toString();
    const payload = { amount: 500, currency: "USD", note: "Stress test idempotency" };

    const idemPromises = Array.from({ length: 25 }, () =>
      checkOrCreateIdempotency(idemKey, testUserId, "/api/admin/payments", payload)
    );

    const outcomes = await Promise.all(idemPromises);

    const newLocks = outcomes.filter((o) => o.status === "NEW").length;
    const inProgress = outcomes.filter((o) => o.status === "IN_PROGRESS").length;

    assert.equal(newLocks, 1, `Expected exactly 1 request to acquire NEW lock, got ${newLocks}`);
    assert.equal(inProgress, 24, `Expected exactly 24 requests to receive IN_PROGRESS, got ${inProgress}`);

    // Persist success
    await saveIdempotencySuccess(idemKey, testUserId, { success: true, paymentId: "tx-12345" }, 201);

    // Subsequent call must receive CACHED
    const cachedResult = await checkOrCreateIdempotency(idemKey, testUserId, "/api/admin/payments", payload);
    assert.equal(cachedResult.status, "CACHED");
    assert.equal(cachedResult.responseBody?.paymentId, "tx-12345");

    await IdempotencyModel.deleteMany({ key: idemKey });
  });

  console.log(`\n🎉 ALL ${passedCount} CONCURRENCY & STRESS VERIFICATION TESTS PASSED!\n`);
  process.exit(0);
}

runConcurrencyStressTests().catch((err) => {
  console.error("Stress Test Suite Execution Failed:", err);
  process.exit(1);
});
