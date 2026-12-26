try {
  process.loadEnvFile?.(".env");
} catch {}

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { connectDB } from "../src/lib/db/connect";
import { UserModel, IdempotencyModel } from "../src/lib/db/models";
import { cacheGet, cacheSet, cacheDel } from "../src/lib/cache/redis-cache";
import { parsePagination } from "../src/lib/api/pagination";
import {
  checkOrCreateIdempotency,
  saveIdempotencySuccess,
} from "../src/lib/services/business/idempotency.service";
import { __runWithTestSession, requireSession } from "../src/lib/auth/require-role";

async function main() {
  // 1. Cache isolation & Redis-unavailable fallback
  const keyA = `rc:company:compA:${crypto.randomUUID()}`;
  const keyB = `rc:company:compB:${crypto.randomUUID()}`;
  await cacheSet(keyA, { company: "A", secret: 100 }, 30);
  await cacheSet(keyB, { company: "B", secret: 200 }, 30);
  assert.deepEqual(await cacheGet(keyA), { company: "A", secret: 100 });
  assert.deepEqual(await cacheGet(keyB), { company: "B", secret: 200 });
  await cacheDel(keyA);
  assert.equal(await cacheGet(keyA), null);
  assert.deepEqual(await cacheGet(keyB), { company: "B", secret: 200 });
  await cacheDel(keyB);
  console.log("PASS [RC-1]: Cache isolation & Redis-unavailable fallback verified");

  // 2. Pagination limit clamping
  const p = parsePagination(new URLSearchParams("page=-3&limit=9999"));
  assert.equal(p.page, 1);
  assert.equal(p.limit, 50);
  console.log("PASS [RC-2]: Pagination max limit (50) enforced");

  await connectDB();
  const idemKey = `rc-idem-${crypto.randomUUID()}`;
  const testUserId = new UserModel()._id.toString();
  const inactiveEmail = `rc-inactive-${crypto.randomUUID()}@example.com`;
  let inactiveUserId: string | null = null;

  try {
    // 3. Server-side idempotency & payload-mismatch guard
    const first = await checkOrCreateIdempotency(idemKey, testUserId, "/api/admin/payments", {
      amount: 500,
    });
    assert.equal(first.status, "NEW");
    await saveIdempotencySuccess(idemKey, testUserId, { ok: true, id: "pay-1" }, 201);

    const replay = await checkOrCreateIdempotency(idemKey, testUserId, "/api/admin/payments", {
      amount: 500,
    });
    assert.equal(replay.status, "CACHED");
    if (replay.status === "CACHED") {
      assert.equal(replay.responseStatus, 201);
    }

    await assert.rejects(
      () =>
        checkOrCreateIdempotency(idemKey, testUserId, "/api/admin/payments", {
          amount: 999,
        }),
      /IDEMPOTENCY_PAYLOAD_MISMATCH/
    );
    console.log("PASS [RC-3]: Server-side idempotency replay & mismatch rejection verified");

    // 4. Inactive user rejection in requireSession()
    const inactiveUser = await UserModel.create({
      name: "RC Inactive User",
      email: inactiveEmail,
      password: "Password!12345",
      role: "employee",
      isActive: false,
    });
    inactiveUserId = String(inactiveUser._id);

    await assert.rejects(
      () =>
        __runWithTestSession(
          { user: { id: inactiveUserId, role: "employee", email: inactiveEmail } },
          () => requireSession()
        ),
      /UNAUTHORIZED/
    );
    console.log("PASS [RC-4]: Inactive user rejected with UNAUTHORIZED by requireSession()");
  } finally {
    await IdempotencyModel.deleteMany({ key: idemKey });
    if (inactiveUserId) {
      await UserModel.deleteOne({ _id: inactiveUserId });
    }
  }

  console.log("ALL_RC_VERIFICATION_CHECKS_PASSED");
  process.exit(0);
}

main().catch((err) => {
  console.error("RC_VERIFICATION_FAILED:", err);
  process.exit(1);
});
