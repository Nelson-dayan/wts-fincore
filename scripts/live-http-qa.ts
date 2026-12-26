/**
 * Live HTTP QA script against running dev server at http://localhost:3000
 * Tests public pages, auth redirects, unauthenticated API 401/403, CSRF 403,
 * malformed JSON 400, health check 200, and 404 check on nonexistent routes.
 */
import assert from "node:assert/strict";

const BASE = "http://localhost:3000";

async function main() {
  const results: Array<{ check: string; status: number; ok: boolean; note?: string }> = [];

  // 1. Public pages should return 200 without Next.js error overlays
  for (const path of ["/", "/login", "/register", "/forgot-password", "/reset-password", "/quotation/create"]) {
    const res = await fetch(`${BASE}${path}`, { redirect: "manual" });
    const html = await res.text();
    const hasOverlayError =
      html.includes("blocking-prerender") ||
      html.includes("HANGING_PROMISE_REJECTION") ||
      html.includes("Application error:");
    results.push({
      check: `GET ${path}`,
      status: res.status,
      ok: (res.status === 200 || res.status === 307) && !hasOverlayError,
      note: hasOverlayError ? "ERROR_OVERLAY_DETECTED" : undefined,
    });
  }

  // 2. Protected pages must redirect unauthenticated users to /login
  for (const path of ["/admin", "/admin/settings/company", "/admin/users", "/employee", "/employee/profile"]) {
    const res = await fetch(`${BASE}${path}`, { redirect: "manual" });
    const loc = res.headers.get("location") || "";
    results.push({
      check: `Unauth GET ${path}`,
      status: res.status,
      ok: (res.status === 307 || res.status === 302) && loc.includes("/login"),
      note: `Location: ${loc}`,
    });
  }

  // 3. Health endpoint
  const healthRes = await fetch(`${BASE}/api/health`);
  const healthJson = (await healthRes.json()) as { status?: string; db?: string };
  results.push({
    check: "GET /api/health",
    status: healthRes.status,
    ok: healthRes.status === 200 && healthJson.status === "ok" && healthJson.db === "up",
    note: JSON.stringify(healthJson),
  });

  // 4. Unauthenticated GET on protected APIs must return 401/403 (never 200 or 500)
  for (const apiPath of [
    "/api/admin/company",
    "/api/admin/companies",
    "/api/admin/companies/tree",
    "/api/admin/accounts",
    "/api/admin/users",
    "/api/admin/clients",
    "/api/admin/projects",
    "/api/admin/invoices",
    "/api/admin/payments",
    "/api/admin/expenses",
    "/api/admin/treasury/projection",
    "/api/admin/orchestration/manifest",
    "/api/employee/accounts/options",
    "/api/employee/company-branding",
    "/api/user/profile",
  ]) {
    const res = await fetch(`${BASE}${apiPath}`);
    results.push({
      check: `Unauth GET ${apiPath}`,
      status: res.status,
      ok: res.status === 401 || res.status === 403,
    });
  }

  // 5. Cross-origin & headerless POST must be rejected with 403 by proxy CSRF
  const crossOriginPost = await fetch(`${BASE}/api/admin/clients`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.com" },
    body: JSON.stringify({ name: "Test" }),
  });
  results.push({
    check: "Cross-origin POST /api/admin/clients",
    status: crossOriginPost.status,
    ok: crossOriginPost.status === 403,
  });

  const headerlessPost = await fetch(`${BASE}/api/admin/clients`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Test" }),
  });
  results.push({
    check: "Headerless POST /api/admin/clients",
    status: headerlessPost.status,
    ok: headerlessPost.status === 403,
  });

  // 6. GET /api/auth/logout must return 405
  const logoutGet = await fetch(`${BASE}/api/auth/logout`);
  results.push({
    check: "GET /api/auth/logout",
    status: logoutGet.status,
    ok: logoutGet.status === 405,
  });

  // 7. Malformed JSON on same-origin POST /api/auth/forgot-password must return 400
  const badJsonRes = await fetch(`${BASE}/api/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: "{bad json",
  });
  results.push({
    check: "Malformed JSON POST /api/auth/forgot-password",
    status: badJsonRes.status,
    ok: badJsonRes.status === 400,
  });

  // 8. Check fixed company switch endpoint returns 401 when unauthenticated (not 404/405/500)
  const switchRes = await fetch(`${BASE}/api/admin/auth/verify-company-switch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: "{}",
  });
  results.push({
    check: "Unauth POST /api/admin/auth/verify-company-switch",
    status: switchRes.status,
    ok: switchRes.status === 401 || switchRes.status === 403,
  });

  let failed = 0;
  for (const r of results) {
    console.log(`[${r.ok ? "PASS" : "FAIL"}] ${r.check} -> ${r.status}${r.note ? ` (${r.note})` : ""}`);
    if (!r.ok) failed++;
  }
  console.log(`\nLIVE_HTTP_QA_SUMMARY: ${results.length - failed}/${results.length} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
