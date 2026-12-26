/**
 * Lightweight concurrent HTTP load test for WTS-FinCore.
 * Usage:
 *   LOAD_TEST_URL=http://localhost:3000/api/health CONCURRENCY=20 TOTAL_REQUESTS=200 npx tsx scripts/load-test.ts
 */

const TARGET_URL = process.env.LOAD_TEST_URL || "http://localhost:3000/api/health";
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY || 20));
const TOTAL_REQUESTS = Math.max(CONCURRENCY, Number(process.env.TOTAL_REQUESTS || 200));

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function runLoadTest() {
  console.log(`Starting load test: ${TOTAL_REQUESTS} requests @ concurrency ${CONCURRENCY}`);
  console.log(`Target: ${TARGET_URL}`);

  const latencies: number[] = [];
  const statusCounts = new Map<string, number>();
  let nextIndex = 0;
  const startedAt = performance.now();

  async function worker() {
    while (true) {
      const i = nextIndex++;
      if (i >= TOTAL_REQUESTS) break;
      const reqStart = performance.now();
      try {
        const res = await fetch(TARGET_URL, {
          cache: "no-store",
          signal: AbortSignal.timeout(10_000),
        });
        const key = String(res.status);
        statusCounts.set(key, (statusCounts.get(key) || 0) + 1);
      } catch (err) {
        const key = err instanceof Error ? err.name : "NETWORK_ERROR";
        statusCounts.set(key, (statusCounts.get(key) || 0) + 1);
      } finally {
        latencies.push(performance.now() - reqStart);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  const totalMs = performance.now() - startedAt;
  latencies.sort((a, b) => a - b);

  const rps = (TOTAL_REQUESTS / (totalMs / 1000)).toFixed(2);
  console.log("\n=== LOAD TEST RESULTS ===");
  console.log(`Total Duration : ${totalMs.toFixed(1)} ms`);
  console.log(`Throughput     : ${rps} req/s`);
  console.log(`Latency p50    : ${percentile(latencies, 50).toFixed(1)} ms`);
  console.log(`Latency p95    : ${percentile(latencies, 95).toFixed(1)} ms`);
  console.log(`Latency p99    : ${percentile(latencies, 99).toFixed(1)} ms`);
  console.log("Status Counts  :");
  for (const [k, v] of statusCounts.entries()) {
    console.log(`  ${k}: ${v}`);
  }
}

runLoadTest().catch((err) => {
  console.error("Load test failed:", err);
  process.exit(1);
});
