# WTS-FinCore — AWS Production Architecture

> **Verification Scope:** Based on direct inspection of `amplify.yml`, `next.config.ts`, `package.json`, `src/lib/db/connect.ts`, `src/proxy.ts`, and `.env` key structure. Live AWS Console / AWS CLI inspection (`aws` CLI not installed) is **BLOCKED** and marked accordingly.

---

## 1. Discovered Runtime & Infrastructure

| Layer | Technology / Service | Verification Status | Evidence |
|---|---|---|---|
| **Frontend & SSR Hosting** | AWS Amplify Hosting (Next.js `16.5.3` Turbopack, `.next` artifacts) | **VERIFIED LOCALLY** (via `amplify.yml` & `Amplifyapp_PoC.pdf` URL `*.amplifyapp.com`) | `amplify.yml` |
| **CDN / Edge** | Amazon CloudFront (managed by AWS Amplify) | **RECOMMENDED / INFERRED** (live CloudFront config not inspected) | **BLOCKED** (no AWS CLI) |
| **Auth & Session** | NextAuth v4 (`strategy: "jwt"`) + MongoDB `RevokedSessionModel` | **VERIFIED LOCALLY** | `src/lib/auth/options.ts`, `src/proxy.ts` |
| **Database** | MongoDB Atlas (`mongodb+srv://cluster0.kgycqj2.mongodb.net`) | **VERIFIED LOCALLY** | `.env` (`MONGO_URI`), `src/lib/db/connect.ts` |
| **File & Document Storage** | MongoDB documents (validated Base64 data URLs / remote URLs; **no S3 SDK** in `package.json`) | **VERIFIED LOCALLY** | `package.json`, `src/lib/api/po-upload.ts`, `src/lib/security/image-upload-validation.ts` |
| **Email Dispatch** | `nodemailer` (SMTP via `SMTP_HOST`/`SMTP_USER`/`SMTP_PASS`, dev console fallback) | **CODE IMPLEMENTED BUT NOT DEPLOYED** | `src/lib/email/send-email.ts` |
| **Rate Limiting** | MongoDB atomic TTL (`RateLimitModel`) + optional Upstash Redis REST | **VERIFIED LOCALLY** | `src/lib/rate-limit/distributed.ts` |
| **WAF / Route 53 / ACM / CloudWatch** | AWS-managed or external | **BLOCKED** | No AWS CLI / Console access |

---

## 2. Actual Request Flow Diagram

```mermaid
flowchart LR
  Browser["Browser (Admin / Employee / Public)"] -->|"HTTPS (HSTS + TLS)"| Edge["Amplify Managed CloudFront CDN"]
  Edge -->|"Static /_next/static/*"| Static["Amplify Static Assets"]
  Edge -->|"SSR & /api/*"| Proxy["Next.js Proxy (src/proxy.ts): HTTPS 308, Distributed Rate Limit, CSRF"]
  Proxy -->|"App Router Pages & API Routes"| Runtime["Next.js 16.5.3 SSR Runtime (Amplify Compute)"]
  Runtime -->|"Mongoose Pool (maxPoolSize: 20)"| Atlas["MongoDB Atlas (mongodb+srv)"]
  Runtime -->|"Optional REST"| Redis["Upstash Redis (if configured)"]
  Runtime -->|"SMTP"| SMTP["External SMTP Provider"]
  Runtime -->|"Webhook Alert"| Ops["OPS_ALERT_WEBHOOK_URL (if configured)"]
```

---

## 3. Serverless & Connection Lifecycle Audit

- **Connection Reuse (`src/lib/db/connect.ts`):** Uses `globalThis.__mongoose` singleton cache (`maxPoolSize: 20`, `minPoolSize: 2`, `serverSelectionTimeoutMS: 5000`, `socketTimeoutMS: 45000`, `autoIndex: false`). Reused across warm Amplify compute invocations.
- **Graceful Shutdown Limitation:** `SIGTERM`/`SIGINT` handlers in `connect.ts` close Mongoose on long-lived Node servers, **but are not guaranteed to fire in AWS Amplify serverless/Lambda containers**. Keeping `maxPoolSize` bounded (recommended `10–20` per instance depending on Atlas tier connection limit) prevents connection exhaustion during scale-out.
- **Critical `amplify.yml` Env Gap (Finding):** `amplify.yml` only copies `MONGO_URI|MONGODB_URI|NEXTAUTH_URL|NEXTAUTH_SECRET|GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|REGISTER_SECRET` into `.env.production`. New operational env vars (`OPS_ALERT_WEBHOOK_URL`, `SMTP_*`, `UPSTASH_REDIS_*`, `CRON_SECRET`) **must be added to `amplify.yml` (with approval)** or Amplify's runtime env injection before they take effect in production.
