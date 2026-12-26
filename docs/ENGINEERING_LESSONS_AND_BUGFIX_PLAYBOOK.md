# FinCore — Master Bugfix History & Engineering Playbook (Day 1 to Production Readiness)

This document records **every bug, security gap, runtime error, financial defect, and accessibility issue** discovered and fixed across the FinCore lifecycle—along with root causes, exact code fixes, and reusable rules for future Next.js + MongoDB projects.

---

## 1. Multi-Company Isolation, RBAC & IDOR Fixes (Initial Security Gate)

| ID | Bug / Vulnerability | Root Cause | Fix Applied |
|---|---|---|---|
| **V-01** | Direct Ledger IDOR (`GET /api/admin/invoices/[invoiceId]/ledger`) | Omitted `authorizeResource` and returned transactions without company/project scoping. | Added `authorizeResource({ permission: "invoices.view", companyId, projectId })`. |
| **V-02** | Invoice Template PO Bypass (`GET /api/admin/invoices/template`) | Loaded PO without authorization check and injected hardcoded primary company snapshot. | Enforced `authorizeResource` on PO retrieval and loaded owning company snapshot dynamically. |
| **V-03** | Quotation Export IDOR (`GET /api/admin/quotations/[quotationId]/export`) | Direct DOCX/PDF export lacked `authorizeResource` validation. | Enforced `authorizeResource({ permission: "quotations.view", ... })` before rendering. |
| **V-04** | Missing `companyId` on Builder Quotations (`POST /api/admin/quotations/from-builder`) | New quotations omitted `companyId`, causing null/cross-tenant leaks. | Stamped verified `activeCompanyId` aligned with parent project. |
| **V-05** | Cross-Company Credit Allocation (`POST /api/admin/payments/allocate-credit`) | Allowed allocating payment credit across invoices of different companies. | Enforced `authorizeResource("payments.create")` and `payment.companyId === invoice.companyId`. |
| **V-06** | Unchecked Transfer Accounts (`POST/PATCH /api/admin/transfers`) | Source/destination accounts lacked server-side authorization on create and maker-checker approval. | Enforced `authorizeResource` on both `fromAccount` and `toAccount`. |
| **V-07** | Hardcoded Treasury Scope (`GET /api/admin/treasury/projection`) | Fell back to `isPrimary` company instead of active company context. | Used `resolveAuthCompanyContext` for caller's active company. |
| **V-08..V-10** | Global Query Leakage (`profitability`, `contacts`, `notifications`) | Queries omitted `allowedCompanyIds` / employee project assignment filters. | Scoped all queries to `allowedCompanyIds` and employee assigned projects. |
| **V-11** | Corporate Tree Leak (`GET /api/admin/companies/tree`) | Returned full enterprise tree to single-company admins. | Added recursive subtree pruning for non-`super_admin` callers. |
| **V-12** | Registration Enumeration (`GET /api/register`) | Unauthenticated `GET` exposed registration capabilities. | Disabled `GET` with `405 Method Not Allowed`. |
| **V-13** | Unscoped Orchestration Routes (`/api/admin/orchestration/*`) | Accepted raw entity IDs without checking tenant/resource ownership. | Loaded target entity and enforced `authorizeResource`. |
| **V-14** | Unassigned User Takeover (`PATCH/DELETE /api/admin/users/[userId]`) | `targetCompanies.length > 0 && !hasSharedCompany` let standard admins edit users with 0 companies. | Removed `targetCompanies.length > 0` check so unassigned users are `super_admin`-only. |
| **V-15** | Public Draft Quotation Exposure (`GET/PATCH /api/public/quotations/[id]`) | External users could view/approve unreleased `draft` quotations. | Returned `404` on public `GET` and `400` on approval for `draft` quotations. |
| **Admin-Only Lockdowns** | Employee access to admin metadata (`company`, `companies`, `accounts`, `treasury/projection`, `contacts`, `verify-company-switch`, `orchestration/manifest`) | `"company.view"` was in `DEFAULT_ROLE_PERMISSIONS.employee` (`src/lib/auth/permissions.ts`) and routes allowed `"employee"`. | Locked all 9 routes to `requireRole(["admin"])`, removed `"company.view"` from employee defaults, and created minimal employee-safe routes (`/api/employee/accounts/options`, `/api/employee/company-branding`). |

---

## 2. VAPT & Adversarial Security Hardening

| Finding / Area | Bug / Weakness | Fix Applied |
|---|---|---|
| **Server-Side Input Validation** | Missing server-side checks for XSS, HTML tags, formula injection (`=`, `+`, `-`, `@`), invalid ObjectIds, enums, and unexpected fields. | Created `src/lib/security/input-validation.ts` and enforced across API routes (`companies`, `company`, `profile`, `clients`, `contacts`, `expenses`, `accounts`, `projects`, `invoices`, `allocate-credit`, `transfers`, `notifications`, `orchestration/execute`, `verify-company-switch`, `forgot-password`). |
| **Distributed Rate Limiting** | In-memory `Map` rate limiter failed across serverless instances. | Implemented MongoDB-backed distributed rate limiting (`src/lib/db/schemas/rate-limit.schema.ts`, `src/lib/rate-limit/distributed.ts`) with TTL index and applied globally in `src/proxy.ts`. |
| **CSRF & Same-Origin Enforcement** | State-changing requests without `Origin`/`Referer`/`Sec-Fetch-Site` could pass `isSameOriginRequest()`. | Hardened `isSameOriginRequest()` in `src/lib/security/csrf.ts` to fail closed, enforced CSRF token validation on mutations & `/api/auth/logout` in `src/proxy.ts`. |
| **Session Revocation & Inactive Users** | Previously issued JWT cookies needed live revocation checks after logout/password change/deactivation. | Added `RevokedTokenModel` checks in `requireSession()` and `src/proxy.ts`; inactive users are rejected with `UNAUTHORIZED`. |
| **Password Reset Race Condition** | Simultaneous requests with the same reset token could reuse a token. | Switched `src/app/api/auth/reset-password/route.ts` to atomic `findOneAndUpdate` token consumption. |
| **Security Headers & HTTPS** | Missing `COEP`, weak CSP directives, HTTP not redirected to HTTPS in prod. | Configured CSP, `COOP`, `CORP`, `COEP`, and `HSTS` in `next.config.ts`; added production `308` HTTP->HTTPS redirect in `src/proxy.ts`. |
| **Error Status Mapping (`403` vs `500`)** | Routes passing plain `{ message, code }` objects to `authErrorResponse()` returned `500` instead of `403` (including `GET /api/admin/clients/[clientId]/details`). | Updated `standardAuthError` in `src/lib/api/standard-response.ts` and route handlers to return `403` directly for unauthorized `authorizeResource` results. |
| **Next.js Security Advisory (`CWE-1104`)** | `next` `16.2.1` flagged by retire.js. | Upgraded `next` and `eslint-config-next` to `16.5.3`. |

---

## 3. Next.js 16.5.3 Runtime & Prerender Bugs

| Route / File | Runtime / Build Error | Root Cause | Fix Applied |
|---|---|---|---|
| `next.config.ts` | Warning: `cacheComponents` without `partialPrefetching`; custom `Cache-Control` on `/_next/static/:path*`; deprecated `experimental.instantNavigationDevToolsToggle`. | Next 16.5.3 config changes. | Set `partialPrefetching: true`, removed deprecated flag and custom static header override. |
| `/login` (`src/components/login/Login.tsx`) | `blocking-prerender-crypto` / `HANGING_PROMISE_REJECTION` during `getServerSession()`. | `getServerSession` called during prerender without `await connection()`. | Added `await connection()` before `getServerSession(authOptions)`. |
| `admin/layout.tsx` & `employee/layout.tsx` | `blocking-prerender-dynamic` ("uncached data during navigation"). | `await connection()` / auth check outside `<Suspense>`. | Wrapped portal layout content in `<Suspense>` boundaries. |
| 5 `searchParams` pages (`admin/invoices/new`, `employee/invoices`, `employee/payments`, `employee/purchase-orders`, `employee/quotations`) | `instant-shell-url-data` error (`searchParams` accessed outside `<Suspense>`). | Async `await searchParams` in top-level page component. | Moved `await searchParams` into a child async component wrapped in `<Suspense>`. |
| `src/app/(portals)/admin/settings/page.tsx` | `NEXT_REDIRECT` during instant validation. | Unconditional `redirect("/admin/settings/company")`. | Added `export const instant = false`. |
| `src/app/layout.tsx` | Console warning for `scroll-behavior: smooth` without `data-scroll-behavior`. | Missing Next.js attribute on `<html>`. | Added `data-scroll-behavior="smooth"` to `<html>`. |

---

## 4. Financial Lifecycle, Currency & Precision Bugs

| Bug | Root Cause | Fix Applied |
|---|---|---|
| **Draft & Cancelled Invoices Accepted Payments (P0/P1)** | `recordPayment`, `allocate`, and `allocate-credit` never checked `invoice.status` or `invoice.lifecycleStatus`; `allocation.engine.ts` explicitly allowed `DRAFT` invoices with `summary.totalAllocated > 0` to be paid. | Rejected `DRAFT` (`DRAFT_HIDDEN`, `DRAFT_VISIBLE`), `CANCELLED`, and `ARCHIVED` invoices in `payment.service.ts`, `allocation.engine.ts`, and `allocate-credit/route.ts` (plus company match guard). |
| **`Invoice.paymentStatus` Stayed `UNPAID` After Payments (P0/P1)** | `updateInvoiceFinancials()` in `src/lib/services/finance/allocation.engine.ts` used `InvoiceModel.updateOne()`, bypassing `invoiceSchema.pre("save")` and updating only `status`, leaving `paymentStatus`, `lifecycleStatus`, and `overpaidAmountBase` stale. | Updated `updateInvoiceFinancials()` to set `status`, `paymentStatus`, `lifecycleStatus`, `totalsCache.totalReceivedBase`, and `totalsCache.overpaidAmountBase` using `0.005` float tolerance; preserved `CANCELLED`, restored `OVERDUE`/`SENT` on void, and marked voided payments `REFUNDED` in `deletePayment()`. |
| **`ISSUED` Status Mapping Gap** | `PATCH /api/admin/invoices/[invoiceId]` checked `ISSUED` for permissions but did not map `ISSUED` -> `SENT` when assigning `inv.status`. | Mapped `s === "ISSUED"` to `inv.status = "SENT"`. |
| **USD Currency Precedence Bug (P1)** | `payment.service.ts` defaulted missing currency to `"AED"`, and `invoice.schema.ts` had `currency: { default: DEFAULT_CURRENCY }` (`"AED"`), causing legacy `invoiceType: "usd"` docs without a stored `currency` field to hydrate as `"AED"` on `findById()`. | Updated `payment.service.ts` (`invoice.currency \|\| (invoiceType === "usd" ? "USD" : "AED")`) and changed `invoice.schema.ts` `currency` default to a function returning `"USD"` when `this.invoiceType === "usd"`. |

---

## 5. Accessibility (WCAG 2.1 AA / Axe) Fixes

| Violation | Affected Component(s) | Fix Applied |
|---|---|---|
| **Critical: Missing Form Labels (`label`)** | `src/components/quotation/QuotationForm.tsx` | Added `htmlFor`/`id` bindings and `aria-label` on line-item `#`, `Name`, `Description`, `Qty`, and `Unit Price` inputs. |
| **Serious: Color Contrast (`color-contrast`)** | `portal-nav-link.tsx`, `admin/layout.tsx`, `employee/layout.tsx`, `QuotationForm.tsx`, `admin-overview-client.tsx`, `employee-overview-client.tsx` | Changed active nav link to `bg-primary text-primary-foreground`; replaced `text-emerald-500`/`text-emerald-600`/`text-blue-500` with `text-emerald-700 dark:text-emerald-400` and `text-blue-700 dark:text-blue-400`. |
| **Serious: `label-content-name-mismatch`** | `src/components/portals/notification-bell.tsx` | Moved numeric unread badge `<span>` outside `<button aria-label="Notifications">` as a sibling with `aria-hidden="true"` and `pointer-events-none`. |
| **Moderate: Landmarks & Headings** | `admin/layout.tsx`, `employee/layout.tsx`, `portal-mobile-drawer.tsx`, `auth-page-shell.tsx`, `Login.tsx`, `employee/payments/page.tsx` | Replaced content `<div>` with `<main>`, replaced duplicate mobile `<header>` with `<div>`, and added `<h1>` headings. |

---

## 6. Reliability, Operations, Caching & Performance Hardening

- **Dead-Letter Queue & Cron Endpoint:** Added `DeadLetterJobModel`, `processDeadLetterQueue` (atomic claim, exponential backoff, `EXHAUSTED` alert), and protected `POST /api/ops/dlq-cron` (`CRON_SECRET` via `crypto.timingSafeEqual`, `GET` -> `405`, MongoDB `ops_locks` overlap guard, `20s` timeout, `src/proxy.ts` cron machine-call exemption). Strip reset tokens from DLQ payloads so secrets are never persisted.
- **Health & Alerting:** Added sanitized `/api/health` and `sendOpsAlert` with 5-minute alert deduplication.
- **DB Pooling & Migrations:** Configured Mongoose singleton (`maxPoolSize: 20`, `minPoolSize: 2`, `serverSelectionTimeoutMS: 5000`, `autoIndex: false` in `src/lib/db/connect.ts`) and versioned migrations (`scripts/migrate.ts`).
- **Cache & Idempotency:** Scoped Redis/client cache keys by company/auth context (`src/lib/cache/redis-cache.ts`, `src/lib/api/client.ts`), enforced `Idempotency-Key` replay/mismatch (`409`), and capped pagination at `limit <= 50`.

---

## 7. Playbook Checklist for Future Projects

1. **Never use `updateOne()` when Mongoose `pre("save")` hooks maintain state invariants** — or update all coupled fields (`status`, `paymentStatus`, `lifecycleStatus`, caches) explicitly in one atomic `$set`.
2. **Never set a static schema `default` (like `"AED"`) on a field whose legacy fallback depends on another field (`invoiceType === "usd"`)** — Mongoose applies static defaults during `findById()` hydration!
3. **Never pass plain objects to `Error`-expecting error handlers** — return explicit `403`/`401` `NextResponse` or typed auth errors so denied checks never become `500`.
4. **Always pair `await connection()` / `await searchParams` / `getServerSession()` with `<Suspense>` in Next.js 16+ App Router** (`cacheComponents: true`).
5. **Enforce company isolation, `authorizeResource`, and `DRAFT`/`CANCELLED` guards at the service layer**, not just UI buttons or a single API route.
6. **Keep rate limiting, session revocation, and cron locks in shared storage (MongoDB/Redis)** — never in-memory `Map`s in serverless deployments.
7. **Bind every `<Label htmlFor>` to `<Input id>`, keep icon-button badges outside `<button>` text, and test with `@axe-core/playwright` + real live HTTP Playwright suites** against a dedicated test DB (never relying solely on `tsc` or `next build`).
