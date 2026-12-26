# WTS-FinCore — AWS Load and Reliability Report

> **Important Distinction:** The load test below was executed against the **local Next.js dev server (`http://localhost:3000`)** connected to MongoDB Atlas, **NOT** against an AWS staging or production environment. Development-server measurements must not be used as production capacity claims.

---

## 1. Local Baseline Load Test (`scripts/load-test.ts`)

- **Target:** `http://localhost:3000/api/health`
- **Parameters:** `TOTAL_REQUESTS = 100`, `CONCURRENCY = 15`
- **Observed Results (VERIFIED LOCALLY):**
  - **Total Duration:** `5918.4 ms`
  - **Throughput:** `16.90 req/s`
  - **Latency p50:** `826.3 ms`
  - **Latency p95:** `1274.6 ms`
  - **Latency p99:** `1776.7 ms`
  - **HTTP Statuses:** `200: 100` (`0` errors, `0` timeouts)

---

## 2. Observed Bottlenecks & Scaling Recommendations

1. **Per-Request MongoDB Operations:** In `src/proxy.ts`, every `/api/*` request calls `enforceApiRateLimitDistributed` (up to 2 MongoDB queries when Upstash Redis is not configured), and `/api/health` performs a `db.admin().ping()` + 2 `countDocuments` calls.
   - **Recommendation:** Configure `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` in staging/production so distributed rate limiting offloads from MongoDB Atlas to Redis (`1-5ms`).
2. **Staging Load Test Plan (VERIFIED IN STAGING: PENDING):**
   - Run `LOAD_TEST_URL=https://<staging-amplify-url>/api/health CONCURRENCY=25 TOTAL_REQUESTS=500 npm run test:load` against the compiled production build on Amplify staging.
   - Record CloudWatch Lambda/Compute duration, MongoDB Atlas connection count (`maxPoolSize: 20` per instance), and `p95`/`p99` under burst traffic.
