# FinCore — AWS Production Verification Checklist & Staging DB Recovery Drill

**Status Legend:**
- `VERIFIED LOCALLY` — Exercised and observed against local code / local runtime / test DB.
- `NOT TESTED / BLOCKED IN AWS` — `aws` CLI is not installed/authenticated in this environment (`AWS_CLI_UNAVAILABLE`), so live AWS & MongoDB Atlas production resources cannot be inspected from this workstation.

---

## Part 1: Manual AWS & MongoDB Atlas Production Verification Checklist (Phase 6)

> **Security rule:** Never paste AWS Account IDs, MongoDB connection URIs (`MONGO_URI` / `MONGODB_URI`), `NEXTAUTH_SECRET`, `CRON_SECRET`, or API keys into tickets or logs.

| # | Area | Verification Step (Console / AWS CLI) | Acceptance Criteria | Current Status |
|---|---|---|---|---|
| 1 | **AWS Amplify App & Branch** | Open AWS Amplify Console → Select FinCore App → Branches (`main` / `staging`) | Confirm connected GitHub repo, active branch, and auto-build settings match `amplify.yml` | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 2 | **Production Deployment Version** | Check latest Amplify deployment job on `main` | Commit SHA matches approved release candidate; build & deploy phases green | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 3 | **Amplify Hosting Runtime Logs** | Amplify Console → Hosting → Monitoring / Compute logs (CloudWatch log group `/aws/amplify/*`) | SSR / API route invocations log structured JSON without unhandled 500s or secret leakage | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 4 | **CloudWatch Metrics** | CloudWatch → Metrics (`AWS/Amplify` or custom namespace) | Track `5xxError`, `4xxError`, `Requests`, and `Latency` p50/p95/p99 | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 5 | **CloudWatch Alarms** | CloudWatch → Alarms | Alarms configured for HTTP 5xx spike (>1% or >5/min), `/api/health` failure, and p95 latency > 2000ms | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 6 | **SNS Alert Delivery** | SNS → Topics → Subscriptions | Operations email/Slack/PagerDuty subscription is `Confirmed`; test notification delivered | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 7 | **IAM Service Role Permissions** | IAM → Roles → Amplify SSR / Compute Role | Least-privilege permissions only; no `AdministratorAccess` or wildcard `*` on sensitive S3/Secrets | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 8 | **Secrets Manager / Parameter Store / Env Vars** | Amplify Console → Environment Variables (and SSM/Secrets Manager if used) | `MONGO_URI`, `NEXTAUTH_SECRET`, `CRON_SECRET` (>= 32 chars), `OPS_ALERT_WEBHOOK_URL`, `UPSTASH_REDIS_*` set for prod only; not exposed in `NEXT_PUBLIC_*` | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 9 | **CloudFront & HTTPS** | Amplify Domain Management / CloudFront Distribution | Custom domain uses valid ACM TLS 1.2+ cert; HTTP redirects to HTTPS (`301`/`308`); HSTS, CSP, COOP, CORP, COEP headers present on live responses | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 10 | **MongoDB Atlas Cluster Topology** | MongoDB Atlas Console → Clusters | Dedicated tier (`M10+` recommended for replica set transactions & PITR); Network Access restricted (no `0.0.0.0/0` in prod unless VPC/peering/allowlist documented) | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 11 | **Atlas Backup Configuration** | Atlas → Backup → Continuous Cloud Backup | Cloud Backup enabled on production cluster; snapshot schedule active | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 12 | **Point-in-Time Recovery (PITR)** | Atlas → Backup → Continuous Cloud Backup Settings | PITR (oplog tailing) enabled so restore to any 1-minute timestamp is available | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 13 | **Backup Retention** | Atlas → Backup Policy | Daily snapshots >= 7 days, weekly >= 4 weeks, monthly >= 12 months (or per compliance policy) | `BLOCKED (AWS_CLI_UNAVAILABLE)` |
| 14 | **Restore Procedure** | Atlas → Backup → Restore to **Staging** cluster | Tested restore to staging cluster succeeds within target RTO; never restore directly over live prod without maintenance window | `BLOCKED (AWS_CLI_UNAVAILABLE)` |

---

## Part 2: Staging-Only Database Recovery Drill (Phase 7)

> **CRITICAL:** Execute ONLY against an isolated **staging** MongoDB Atlas cluster or local disposable database. **NEVER restore over production data.**

### Preconditions
1. Production Atlas Continuous Cloud Backup snapshot or PITR timestamp identified.
2. Isolated **staging** target cluster provisioned (`fincore-staging-dr`).
3. Staging `.env` points `MONGO_URI` exclusively to `fincore-staging-dr`.

### Drill Execution Steps
1. **Verify Backup Availability:**
   - In MongoDB Atlas → Production Cluster → Backup → Snapshots, select the latest completed snapshot (or choose a PITR timestamp `T_restore` within the last 24h).
   - Record `T_start` (UTC) when clicking **Restore** → Destination: **Staging Cluster (`fincore-staging-dr`)**.
2. **Restore Snapshot / PITR:**
   - Wait for Atlas restore job to complete; record `T_complete` (UTC).
   - **Measured RTO:** `T_complete - T_start`.
   - **Actual Recoverable Data Point (RPO):** Snapshot timestamp or `T_restore`.
3. **Application Reconnection & Migration Compatibility:**
   - Point staging FinCore runtime to `fincore-staging-dr`.
   - Run `GET /api/health` → confirm HTTP `200` with `database: "connected"`.
   - Run `npx tsx scripts/migrate.ts --status` (dry/status check) → verify migration history collection matches code version without re-applying destructive steps.
4. **Critical Indexes Verification:**
   - Verify unique & compound indexes exist on `users` (`email`), `invoices` (`invoiceNumber`, `{ companyId, invoiceNumber }`), `paymentallocations` (`{ paymentId, invoiceId }`), `ratelimits` (TTL `expiresAt`), `revokedtokens` (TTL `expiresAt`), `deadletterjobs` (`{ status, nextRetryAt }`).
5. **Financial Record Consistency Check:**
   - Sample finalized invoices and verify `Invoice.status`, `Invoice.paymentStatus`, `Invoice.lifecycleStatus`, `totalsCache.totalReceivedBase`, and sum of `PaymentAllocation.allocatedAmountBase` match.
   - Verify no `DRAFT` or `CANCELLED` invoices have active allocations.
6. **Company Isolation & Auth/Session Verification:**
   - Log in as a staging test user for Company A; verify Company B records return `403`/`404`.
   - Verify password reset tokens remain single-use and revoked tokens in `revokedtokens` still block access.

### Staging DR Drill Result Log (To Be Filled During Staging Execution)
| Metric / Check | Result | Notes |
|---|---|---|
| Snapshot / PITR Timestamp (`RPO`) | `PENDING STAGING EXECUTION` | Record exact UTC timestamp |
| Restore Duration (`RTO`) | `PENDING STAGING EXECUTION` | Record minutes elapsed |
| `/api/health` After Reconnect | `PENDING STAGING EXECUTION` | Target: HTTP `200` |
| Migration Compatibility | `PENDING STAGING EXECUTION` | `scripts/migrate.ts` |
| Financial Reconciliation | `PENDING STAGING EXECUTION` | Allocations vs `totalsCache` |
| Company Isolation & Auth | `PENDING STAGING EXECUTION` | Cross-company `403` + session check |
| Critical Indexes Present | `PENDING STAGING EXECUTION` | All unique & TTL indexes verified |
