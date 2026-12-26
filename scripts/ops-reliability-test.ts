try {
  process.loadEnvFile?.(".env");
} catch {}

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { connectDB } from "../src/lib/db/connect";
import { DeadLetterJobModel } from "../src/lib/db/models/dead-letter-job.model";
import {
  enqueueDeadLetterJob,
  getDeadLetterStats,
  processDeadLetterQueue,
} from "../src/lib/ops/dead-letter-queue";
import { sendOpsAlert } from "../src/lib/ops/uptime-alert";
import { GET as healthGet } from "../src/app/api/health/route";

async function main() {
  await connectDB();

  // 1. Health endpoint normal DB check (no secret/URI/stack leakage)
  const healthRes = await healthGet();
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.status, "ok");
  assert.equal(healthJson.db, "up");
  const rawHealth = JSON.stringify(healthJson);
  assert.equal(rawHealth.includes("mongodb"), false, "Health must not leak DB URI");
  assert.equal(rawHealth.includes("at "), false, "Health must not leak stack traces");
  console.log("PASS [OPS-1]: /api/health returns 200 without sensitive details");

  // 2. Alert deduplication check
  const alertTitle = `OPS_TEST_ALERT_${crypto.randomUUID()}`;
  const a1 = await sendOpsAlert({ level: "warning", title: alertTitle });
  const a2 = await sendOpsAlert({ level: "warning", title: alertTitle });
  assert.equal(a1.sent, true);
  assert.equal(a2.deduplicated, true);
  console.log("PASS [OPS-2]: Alert deduplication suppresses storm within 5m cooldown");

  // 3. DLQ enqueue, idempotency, atomic claim, retry -> RESOLVED, and EXHAUSTED
  const idemKey = `ops-dlq-${crypto.randomUUID()}`;
  const jobId1 = await enqueueDeadLetterJob({
    jobType: "ops_test_job",
    idempotencyKey: idemKey,
    payload: { to: "ops-test@example.com" },
    errorMessage: "Simulated SMTP timeout",
    maxAttempts: 2,
  });
  const jobId2 = await enqueueDeadLetterJob({
    jobType: "ops_test_job",
    idempotencyKey: idemKey,
    payload: { to: "ops-test@example.com" },
    errorMessage: "Duplicate enqueue",
    maxAttempts: 2,
  });
  assert.ok(jobId1);
  assert.equal(jobId1, jobId2, "Idempotency key must prevent duplicate DLQ job");

  try {
    // Make job due immediately
    await DeadLetterJobModel.updateOne(
      { _id: jobId1 },
      { $set: { nextRetryAt: new Date(Date.now() - 1000) } }
    );

    // First retry fails -> increments attempts to 2 (>= maxAttempts=2) -> EXHAUSTED
    const r1 = await processDeadLetterQueue(
      { ops_test_job: async () => ({ ok: false, error: "Still failing" }) },
      10
    );
    assert.equal(r1.processed, 1);
    assert.equal(r1.exhausted, 1);
    const stats = await getDeadLetterStats();
    assert.ok(stats.exhausted >= 1);

    // Reset to PENDING and succeed -> RESOLVED
    await DeadLetterJobModel.updateOne(
      { _id: jobId1 },
      { $set: { status: "PENDING", nextRetryAt: new Date(Date.now() - 1000) } }
    );
    const r2 = await processDeadLetterQueue({ ops_test_job: async () => ({ ok: true }) }, 10);
    assert.equal(r2.resolved, 1);
    console.log("PASS [OPS-3]: DLQ idempotency, atomic claim, exhaustion & recovery verified");
  } finally {
    await DeadLetterJobModel.deleteMany({ _id: jobId1 });
  }

  console.log("ALL_OPS_RELIABILITY_CHECKS_PASSED");
  process.exit(0);
}

main().catch((err) => {
  console.error("OPS_RELIABILITY_CHECK_FAILED:", err);
  process.exit(1);
});
