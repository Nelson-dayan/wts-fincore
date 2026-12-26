# WTS-FinCore — AWS DLQ Scheduler Design

> **Status:** `processDeadLetterQueue` is **VERIFIED LOCALLY** (`scripts/ops-reliability-test.ts`). Automated AWS scheduling is **CODE IMPLEMENTED BUT NOT DEPLOYED / BLOCKED** pending approval to add the cron route and configure AWS EventBridge Scheduler.

---

## 1. Existing DLQ Implementation Verified

- **Model:** `DeadLetterJobModel` (`src/lib/db/schemas/dead-letter-job.schema.ts`) with `jobType`, sparse unique `idempotencyKey`, `payload`, `errorMessage`, `attempts`, `maxAttempts` (default `5`), `status` (`PENDING | RETRYING | RESOLVED | EXHAUSTED`), `nextRetryAt`, `resolvedAt`.
- **Atomic Claim & Backoff:** `processDeadLetterQueue(handlers, batchLimit)` in `src/lib/ops/dead-letter-queue.ts` atomically claims due jobs (`PENDING` → `RETRYING` via `findOneAndUpdate`), applies exponential backoff (`min(1h, 60s * 2^attempts)`), marks `RESOLVED` on success, and marks `EXHAUSTED` + triggers critical `sendOpsAlert` when `attempts >= maxAttempts`.
- **Secret Hygiene:** `sendPasswordResetEmail` never stores raw reset tokens in DLQ payloads (only `to` and `userName`).

---

## 2. Approach Evaluation

| Criterion | Option A: Dedicated AWS Lambda | Option B: EventBridge → Protected HTTPS Endpoint (`/api/ops/dlq-cron`) |
|---|---|---|
| **Code Sharing** | Requires bundling Next.js/Mongoose models separately | Directly invokes `processDeadLetterQueue` inside existing Next.js app (**Recommended** for Amplify) |
| **Network / VPC** | Requires separate MongoDB Atlas allowlist & env sync | Uses existing Amplify runtime MongoDB connection |
| **Security** | IAM role invocation | Requires `CRON_SECRET` (`crypto.timingSafeEqual`) + `POST` only + WAF/IP restrictions |

**Recommendation:** **Option B** (EventBridge Scheduler → API Destination → `POST https://<domain>/api/ops/dlq-cron`) because FinCore is deployed on AWS Amplify Hosting with no separate Lambda/VPC infrastructure.

---

## 3. Protected Endpoint Specification (Not Yet Created/Deployed)

- **Route:** `POST /api/ops/dlq-cron` (`GET` returns `405`).
- **Authentication:** `Authorization: Bearer <CRON_SECRET>`, validated with `crypto.timingSafeEqual` against `process.env.CRON_SECRET` (fail closed `503` if unset, `401` if invalid; never log secret).
- **Bounded Batch & Timeout:** `processDeadLetterQueue(handlers, 10)` with a `20_000ms` abort/time budget.
- **Overlap & Idempotency:** Atomic `PENDING` → `RETRYING` claim prevents overlapping workers from processing the same job twice.
- **Response:** `{ ok: true, processed, resolved, exhausted }` (no payloads or PII).

---

## 4. Deployment Prerequisites, IAM & Rollback

1. **Prerequisites:** Set `CRON_SECRET` (32+ random bytes) in AWS Secrets Manager / Amplify Env Vars and allow it in `amplify.yml` (requires approval).
2. **IAM (Least Privilege):** EventBridge Scheduler execution role requires only `events:InvokeApiDestination` on the specific API Destination ARN and `secretsmanager:GetSecretValue` on the `CRON_SECRET` secret ARN.
3. **Failure Behavior:** Failed jobs reschedule with exponential backoff; after 5 attempts they move to `EXHAUSTED` and emit a critical alert.
4. **Rollback:** Disable the EventBridge Scheduler rule in AWS Console/CLI (`State: DISABLED`); pending DLQ jobs remain safely persisted in MongoDB.
