# WTS-FinCore — AWS Observability and Alerting

> **Status:** `/api/health` and `sendOpsAlert` are **VERIFIED LOCALLY** (`scripts/ops-reliability-test.ts`). CloudWatch dashboards, log metric filters, and SNS/CloudWatch alarms are **RECOMMENDED / BLOCKED** (no AWS CLI/account access).

---

## 1. Health & Readiness Endpoints

- **Implemented (`src/app/api/health/route.ts`):** Dependency-aware readiness check (`GET /api/health`) that pings MongoDB (`db.admin().ping()`), reads DLQ counts (`pending`, `exhausted`), and returns `200` (`{ status: "ok", db: "up", dlq, latencyMs, timestamp }`) or `503` (`{ status: "degraded", db: "down" }`).
- **Verified Safe Output:** Does not expose MongoDB URIs, stack traces, customer data, or secrets (`scripts/ops-reliability-test.ts` `PASS [OPS-1]`).
- **Recommendation:** Use `/api/health` for external uptime monitors (Route 53 Health Checks / BetterStack / UptimeRobot), and optionally add a DB-free `/api/live` liveness endpoint if Amplify/ALB probes should not fail during transient Atlas failovers.

---

## 2. Structured JSON Logging Standard

All operational logs (`[OPS_ALERT]`, API errors, auth events) should emit single-line JSON for CloudWatch Logs Insights:

- **Include:** `ts`, `service` (`"wts-fincore"`), `level`, `requestId`, `route`, `method`, `status`, `durationMs`, `companyId` (non-sensitive ID), `userId`, `errorCode`, `releaseVersion`.
- **Strictly Exclude:** Passwords, JWTs, session cookies, CSRF tokens, password-reset tokens, `CRON_SECRET`, SMTP credentials, bank account numbers, and full financial payloads.

---

## 3. CloudWatch Metrics & Recommended Alarms

| Metric / Filter | Source | Recommended Alarm Threshold | Severity |
|---|---|---|---|
| **HTTP 5xx Rate** | Amplify / CloudFront / App Logs | `> 1%` of requests over 5 minutes | Critical |
| **HTTP 4xx Spike** | Amplify / App Logs | `> 15%` over 5 minutes (possible attack/broken UI) | Warning |
| **API Latency p95 / p99** | CloudWatch Logs / Synthetics | `p95 > 1500ms` or `p99 > 3000ms` over 5 min | Warning |
| **MongoDB Connectivity Failure** | `[OPS_ALERT]` (`"Health check failed"`) | `>= 1` occurrence in 1 minute | Critical |
| **DLQ Exhausted Jobs** | `[OPS_ALERT]` (`"Dead-letter job exhausted"`) | `>= 1` occurrence | Critical |
| **Auth / Rate-Limit Spike** | `429` / failed login log filter | `> 50` `429`s or `> 30` failed logins in 5 min | Warning |

---

## 4. Alert Delivery & Storm Prevention

- **Implemented (`src/lib/ops/uptime-alert.ts`):** `sendOpsAlert` enforces a **5-minute per-`level:title` cooldown** (`PASS [OPS-2]`) and a `3000ms` webhook timeout (`AbortSignal.timeout(3000)`).
- **Recommended Notification Channels:** Route CloudWatch Alarms → **Amazon SNS** topic (email + Slack/PagerDuty webhook), and set `OPS_ALERT_WEBHOOK_URL` in Amplify (plus `amplify.yml` allowlist) for real-time application-level alerts.
