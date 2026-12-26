# WTS-FinCore — Production Operations Readiness Report

> **Overall Status:** **CONDITIONALLY READY FOR STAGING DEPLOYMENT** — All local security, RBAC, isolation, browser E2E, migration, and ops reliability checks passed. Production AWS infrastructure verification (CloudWatch, EventBridge Scheduler, Atlas Backup/PITR, WAF, and staging load testing) remains **BLOCKED / PENDING** until deployed and inspected with AWS/Atlas access.

---

## 1. Status Classification Summary

| Category | Item | Status | Severity | Evidence / Action Required |
|---|---|---|---|---|
| **Runtime & Build** | Next.js `16.5.3` + `tsc --noEmit` + `proxy.ts` + Suspense fixes | **VERIFIED LOCALLY** | — | `tsc --noEmit` (0 errors); 37/37 + 7/7 Chromium E2E pages passed |
| **Security & RBAC** | Input validation, CSRF, `CWE-862` admin APIs, `payment.service.ts` AED fix, session revocation | **VERIFIED LOCALLY** | — | 59/59 RBAC, 54/54 isolation, adversarial & RC suites passed |
| **Health & Alerting** | `/api/health` (`200`/`503`) + `sendOpsAlert` 5m deduplication | **VERIFIED LOCALLY** | — | `scripts/ops-reliability-test.ts` passed (`PASS [OPS-1..3]`) |
| **DLQ Processing** | `processDeadLetterQueue` atomic claim, exponential backoff, idempotency | **VERIFIED LOCALLY** | — | `scripts/ops-reliability-test.ts` passed |
| **Migrations** | `MigrationModel` + checksum enforcement + distributed lock | **VERIFIED LOCALLY** | — | `scripts/migrate.ts` idempotent (`Applied: 0, Skipped: 1`) |
| **DLQ Scheduler** | AWS EventBridge Scheduler → `POST /api/ops/dlq-cron` | **CODE IMPLEMENTED BUT NOT DEPLOYED / RECOMMENDED** | **P2** | Add `/api/ops/dlq-cron` (`CRON_SECRET`) and EventBridge rule (requires approval) |
| **`amplify.yml` Env Allowlist** | `OPS_ALERT_WEBHOOK_URL`, `SMTP_*`, `UPSTASH_REDIS_*`, `CRON_SECRET` not yet in `amplify.yml` | **RECOMMENDED** | **P1** | Update `amplify.yml` grep allowlist before enabling webhooks/SMTP/Redis/cron in Amplify |
| **Accessibility** | `@axe-core/playwright` scans across 8 pages | **VERIFIED LOCALLY** | **P2** | 1 critical (`/quotation/create`) + 1 serious per page reported; fix before final sign-off |
| **AWS Infra / Atlas Backups / WAF** | CloudFront, CloudWatch alarms, SNS, Atlas PITR & IP allowlist | **BLOCKED** | **P1** | No AWS CLI or Atlas Console access in workspace; verify in AWS & Atlas consoles |
| **Staging Load Test** | Controlled load test against production `next build` on Amplify | **NOT TESTED** | **P2** | Run `npm run test:load` against staging URL after deploy |

---

## 2. Deployment & Rollback Checklist

1. **Pre-Deploy (Requires Approval):**
   - Update `amplify.yml` to include `OPS_ALERT_WEBHOOK_URL`, `CRON_SECRET`, `SMTP_*`, `UPSTASH_REDIS_*` as needed.
   - Verify MongoDB Atlas automated snapshots & PITR are enabled.
   - Run `npm run migrate` against target DB (safe for rolling deploy; additive indexes & backfill only).
2. **Deploy & Smoke Check:**
   - Merge/push to Amplify branch → verify `GET https://<domain>/api/health` returns `200 { status: "ok", db: "up" }`.
   - Inspect live HTTP security headers (`CSP`, `COOP`, `CORP`, `COEP`, `HSTS`).
3. **Rollback:**
   - In AWS Amplify Console, redeploy the previous known-good build artifact.
   - Code rollback is safe with `v1` migration (existing schema fields remain backward-compatible).
