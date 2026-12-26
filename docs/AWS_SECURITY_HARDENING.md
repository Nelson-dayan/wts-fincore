# WTS-FinCore — AWS Security Hardening Audit

> **Scope:** Audits application security controls (**VERIFIED LOCALLY**) and AWS infrastructure controls (**BLOCKED** where AWS Console/CLI access is unavailable).

---

## 1. Security Controls Matrix

| Control Area | Current Implementation | Status | Notes / Action |
|---|---|---|---|
| **Authentication & Session Revocation** | NextAuth v4 JWT (`sid` + `jti`) + `RevokedSessionModel` + `passwordChangedAt` + `isActive` DB check | **VERIFIED LOCALLY** | Revoked tokens & inactive users rejected (`adversarial-security-test.ts`, `rc-verification-test.ts`) |
| **CSRF & Origin Enforcement** | `src/proxy.ts` + `src/lib/security/csrf.ts` (fail closed when Origin/Referer/Sec-Fetch-Site/CSRF missing) + `apiFetch` `X-CSRF-Token` | **VERIFIED LOCALLY** | Cross-origin, null-origin, headerless, and cross-session tokens rejected (`403`) |
| **RBAC & Multi-Company Isolation** | `requireRole`, `authorizeResource`, `resolveAuthCompanyContext` | **VERIFIED LOCALLY** | 59/59 RBAC + 54/54 multi-company isolation tests passed; Employee `403` on all 9 admin-only routes |
| **Distributed Rate Limiting** | MongoDB atomic TTL (`RateLimitModel`) + optional Upstash Redis REST (`src/lib/rate-limit/distributed.ts`) | **VERIFIED LOCALLY** | Protects all `/api/*` routes in `proxy.ts` (`180/min` read, `90/min` mutation) + stricter auth limits |
| **Security Headers & HTTPS** | `next.config.ts` (`CSP`, `COOP`, `CORP`, `COEP: credentialless`, `HSTS`, `X-Frame-Options: DENY`, `nosniff`) + `proxy.ts` `308` HTTPS redirect | **VERIFIED LOCALLY** | Live CloudFront/Amplify header verification **PENDING DEPLOYMENT** |
| **Secret Hygiene** | No `NEXT_PUBLIC_*` secrets; `amplify.yml` copies allowlisted env vars into `.env.production` | **VERIFIED LOCALLY** | **RECOMMENDED:** Migrate `MONGO_URI`, `NEXTAUTH_SECRET`, `SMTP_PASS`, `CRON_SECRET` to AWS Secrets Manager |
| **Document & Upload Storage** | Stored in MongoDB as validated Base64 data URLs / SSRF-checked URLs (`po-upload.ts`, `image-upload-validation.ts`); **no public S3 bucket** | **VERIFIED LOCALLY** | Magic-byte, MIME, size (2 MB image / 9 MB PO), and filename traversal checks enforced |
| **AWS WAF / Atlas IP Allowlist / IAM** | Managed in AWS & MongoDB Atlas | **BLOCKED** | Verify AWS WAF rate-based rules, Atlas IP allowlist (not `0.0.0.0/0`), and least-privilege DB user |
