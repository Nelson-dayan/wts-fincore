import assert from "node:assert/strict";
import path from "path";
import fs from "fs";

// Load .env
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
import { revokeSessionToken, isSessionRevoked, __clearRevocationCache } from "../src/lib/auth/session-revocation";
import { rateLimit } from "../src/lib/rate-limit/memory";
import { validatePhoneNumber } from "../src/lib/security/phone-validation";
import { AccountModel } from "../src/lib/db/models";
import { Types } from "mongoose";

async function runConcurrencyStressTests() {
  console.log("⚡ ===========================================================");
  console.log("⚡ RUNNING PRODUCTION CONCURRENCY & SECURITY STRESS TEST SUITE");
  console.log("⚡ ===========================================================\n");

  await connectDB();
  let passedCount = 0;

  function test(name: string, fn: () => void | Promise<void>) {
    return Promise.resolve()
      .then(() => fn())
      .then(() => {
        console.log(`  ✅ PASS: ${name}`);
        passedCount++;
      })
      .catch((err) => {
        console.error(`  ❌ FAIL: ${name}`);
        console.error("     ", err?.message || err);
        throw err;
      });
  }

  // =========================================================================
  // TEST 1: High-Concurrency Session Invalidation Stress (100 Concurrent Operations)
  // =========================================================================
  console.log("--- 1. High-Concurrency Session Revocation & Verification Stress ---");
  await test("100 concurrent session revocation requests succeed atomically with zero race conditions", async () => {
    __clearRevocationCache();
    const jtiPrefix = "stress-jti-" + Date.now();
    const tokenCount = 100;
    const tokens = Array.from({ length: tokenCount }, (_, i) => `${jtiPrefix}-${i}`);

    const startTime = performance.now();

    // 100 concurrent revokes
    await Promise.all(
      tokens.map((jti) =>
        revokeSessionToken(jti, new Date(Date.now() + 60000), undefined, "stress_test")
      )
    );

    // 100 concurrent verification checks
    const checkResults = await Promise.all(tokens.map((jti) => isSessionRevoked(jti)));

    const duration = performance.now() - startTime;
    console.log(`     [Metric] 100 concurrent revokes & checks completed in ${duration.toFixed(2)}ms (${(duration / 200).toFixed(2)}ms avg/op)`);

    assert.equal(checkResults.every((r) => r === true), true);
  });

  // =========================================================================
  // TEST 2: High-Concurrency In-Memory Rate Limiting Stress (500 Rapid Hits)
  // =========================================================================
  console.log("\n--- 2. High-Concurrency Rate Limiter Flood Stress ---");
  await test("500 rapid concurrent hits strictly enforce rate limits across multiple keys", async () => {
    const clients = ["client-alpha", "client-beta", "client-gamma", "client-delta", "client-epsilon"];
    const limitPerClient = 20;
    const windowMs = 60000;
    const requestsPerClient = 100; // 5 clients * 100 = 500 total requests

    const clientPassCounts: Record<string, number> = {};
    const clientBlockedCounts: Record<string, number> = {};

    for (const c of clients) {
      clientPassCounts[c] = 0;
      clientBlockedCounts[c] = 0;
    }

    const allRequests = [];
    for (const client of clients) {
      for (let i = 0; i < requestsPerClient; i++) {
        allRequests.push(async () => {
          const res = rateLimit(`stress:${client}`, limitPerClient, windowMs);
          if (res.ok) {
            clientPassCounts[client]++;
          } else {
            clientBlockedCounts[client]++;
          }
        });
      }
    }

    // Shuffle and fire 500 concurrent operations
    const shuffled = allRequests.sort(() => Math.random() - 0.5);
    await Promise.all(shuffled.map((fn) => fn()));

    for (const client of clients) {
      assert.equal(
        clientPassCounts[client],
        limitPerClient,
        `Client ${client} should have exactly ${limitPerClient} allowed requests`
      );
      assert.equal(
        clientBlockedCounts[client],
        requestsPerClient - limitPerClient,
        `Client ${client} should have exactly ${requestsPerClient - limitPerClient} blocked requests`
      );
    }
  });

  // =========================================================================
  // TEST 3: High-Throughput Phone Input Validation Fuzzing (1,000 Payloads)
  // =========================================================================
  console.log("\n--- 3. Phone Input Validation Fuzzing Stress (1,000 Iterations) ---");
  await test("1,000 fuzzed payloads (XSS, SQLi, polyglots, alpha) are 100% neutralized", () => {
    const maliciousFuzzTokens = [
      "<script>alert(1)</script>",
      "javascript:alert(1)",
      "<svg onload=alert(1)>",
      "<img src=x onerror=alert(1)>",
      "' OR 1=1 --",
      "admin@fincore.com",
      "undefined",
      "null",
      "NaN",
      "Phone: +1-800-CALL-NOW",
      "050-ABCD-123",
      "'+alert(1)+'",
      "<iframe src=evil.com>",
    ];

    const validPhones = [
      "+971 50 123 4567",
      "+1 (555) 019-2831",
      "0501234567",
      "+44 20 7946 0958",
      "04-345-6789",
    ];

    const start = performance.now();

    // 1000 iterations
    for (let i = 0; i < 1000; i++) {
      const isMalicious = i % 2 === 0;
      if (isMalicious) {
        const payload = maliciousFuzzTokens[i % maliciousFuzzTokens.length];
        const res = validatePhoneNumber(payload);
        assert.equal(res.valid, false, `Malicious payload must be rejected: ${payload}`);
      } else {
        const payload = validPhones[i % validPhones.length];
        const res = validatePhoneNumber(payload);
        assert.equal(res.valid, true, `Valid phone must be accepted: ${payload}`);
      }
    }

    const duration = performance.now() - start;
    console.log(`     [Metric] 1,000 phone validation fuzzing iterations processed in ${duration.toFixed(2)}ms (${(duration / 1000).toFixed(3)}ms/check)`);
  });

  // =========================================================================
  // TEST 4: Database Concurrent Balance Invariant & Negative Rejection
  // =========================================================================
  console.log("\n--- 4. Database Opening Balance Invariant & Negative Value Stress ---");
  await test("Database schema rejects all negative balance writes under concurrent attempts", async () => {
    const dummyCompanyId = new Types.ObjectId();
    const dummyUserId = new Types.ObjectId();

    const negativeAttempts = [-1000, -0.01, -500, -99999, -1];

    const results = await Promise.allSettled(
      negativeAttempts.map((negBal, idx) =>
        AccountModel.create({
          name: `Stress Account Negative ${idx} - ${Date.now()}`,
          currency: "AED",
          type: "BANK",
          openingBalance: negBal,
          currentBalance: negBal,
          companyId: dummyCompanyId,
          createdBy: dummyUserId,
        })
      )
    );

    // Assert ALL negative creation attempts were rejected
    for (let i = 0; i < results.length; i++) {
      assert.equal(results[i].status, "rejected", `Negative balance ${negativeAttempts[i]} must be rejected by ODM`);
    }

    // Now test valid creation succeeds cleanly
    const validAcc = await AccountModel.create({
      name: `Stress Account Valid - ${Date.now()}`,
      currency: "AED",
      type: "BANK",
      openingBalance: 1500,
      currentBalance: 1500,
      companyId: dummyCompanyId,
      createdBy: dummyUserId,
    });

    assert.equal(Number(validAcc.openingBalance), 1500);

    // Cleanup
    await AccountModel.deleteOne({ _id: validAcc._id });
  });

  console.log(`\n🎉 ALL ${passedCount} CONCURRENCY & STRESS TESTS PASSED WITH 100% SUCCESS!\n`);
  process.exit(0);
}

runConcurrencyStressTests().catch((err) => {
  console.error("Stress Test Suite Failed:", err);
  process.exit(1);
});

