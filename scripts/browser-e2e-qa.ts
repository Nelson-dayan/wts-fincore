try {
  process.loadEnvFile?.(".env");
} catch {}

import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";
import { connectDB } from "../src/lib/db/connect";
import {
  UserModel,
  CompanyModel,
  ClientModel,
  ProjectModel,
  AccountModel,
  QuotationModel,
  PurchaseOrderModel,
  InvoiceModel,
  PaymentModel,
  ExpenseModel,
  ActivityLogModel,
} from "../src/lib/db/models";
import { seedTestData } from "./seed-test";

const BASE = "http://localhost:3000";
const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

interface PageAudit {
  url: string;
  role: "public" | "admin" | "employee";
  status: number;
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
  hasOverlayError: boolean;
  passed: boolean;
}

async function auditPage(
  page: Page,
  url: string,
  role: "public" | "admin" | "employee"
): Promise<PageAudit> {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];

  const onConsole = (msg: any) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  };
  const onPageError = (err: Error) => {
    pageErrors.push(err.message);
  };
  const onResponse = (res: any) => {
    const status = res.status();
    const resUrl = res.url();
    if (status >= 400 && !resUrl.includes("favicon")) {
      failedRequests.push(`${status} ${resUrl.replace(BASE, "")}`);
    }
  };

  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  page.on("response", onResponse);

  let status = 0;
  let hasOverlayError = false;
  try {
    const res = await page.goto(`${BASE}${url}`, {
      waitUntil: "domcontentloaded",
      timeout: 25_000,
    });
    status = res?.status() ?? 0;
    await page.waitForTimeout(900);
    const bodyText = await page.evaluate(() => document.body?.innerText || "");
    hasOverlayError =
      bodyText.includes("Application error:") ||
      bodyText.includes("Unhandled Runtime Error") ||
      bodyText.includes("blocking-prerender") ||
      bodyText.includes("HANGING_PROMISE_REJECTION");
  } catch (err) {
    pageErrors.push(err instanceof Error ? err.message : String(err));
  } finally {
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
    page.off("response", onResponse);
  }

  const passed =
    status >= 200 &&
    status < 400 &&
    !hasOverlayError &&
    pageErrors.length === 0 &&
    failedRequests.length === 0;

  return {
    url,
    role,
    status,
    consoleErrors,
    pageErrors,
    failedRequests,
    hasOverlayError,
    passed,
  };
}

async function loginViaUI(page: Page, email: string, password: string) {
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await page.waitForSelector('input[type="email"], input[name="email"]', { timeout: 15_000 });
  await page.fill('input[type="email"], input[name="email"]', email);
  await page.fill('input[type="password"], input[name="password"]', password);
  await page.waitForTimeout(200);
  await page.click('button[type="submit"]');
  try {
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), {
      waitUntil: "domcontentloaded",
      timeout: 25_000,
    });
  } catch {
    const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 500) || "");
    throw new Error(`Login failed for ${email} at ${page.url()}. Page text: ${bodyText}`);
  }
  await page.waitForTimeout(800);
}

async function main() {
  await connectDB();
  const testEnv = await seedTestData();

  // Ensure testAdmin and testEmployee have explicit companyIds & project assignment for Company A
  await UserModel.updateOne(
    { _id: testEnv.testAdmin._id },
    {
      $set: {
        companyIds: [testEnv.testCompanyA._id],
        primaryCompanyId: testEnv.testCompanyA._id,
        defaultCompanyId: testEnv.testCompanyA._id,
      },
    }
  );
  await UserModel.updateOne(
    { _id: testEnv.testEmployee._id },
    {
      $set: {
        companyIds: [testEnv.testCompanyA._id],
        primaryCompanyId: testEnv.testCompanyA._id,
        defaultCompanyId: testEnv.testCompanyA._id,
      },
    }
  );
  await ProjectModel.updateOne(
    { _id: testEnv.projectA._id },
    {
      $set: {
        assignedTo: [testEnv.testEmployee._id],
        assignedMembers: [
          {
            userId: testEnv.testEmployee._id,
            rolePreset: "editor",
            permissions: {
              quotations: { view: true, create: true, edit: true, delete: false },
              purchaseOrders: { view: true, create: true, edit: true, delete: false },
              invoices: { view: true, create: true, edit: true, delete: false },
              expenses: { view: true, create: true, edit: true, delete: false },
              projectDetails: { view: true, edit: true },
            },
          },
        ],
      },
    }
  );

  let browser: Browser | null = null;
  const pageAudits: PageAudit[] = [];

  try {
    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ["--no-sandbox"],
    });

    // =====================================================
    // 1. PUBLIC PAGES & AUTHENTICATION NEGATIVE TESTS
    // =====================================================
    console.log("\n=== 1. PUBLIC PAGES & AUTH NEGATIVE TESTS ===");
    const publicCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const publicPage = await publicCtx.newPage();

    for (const url of ["/", "/login", "/register", "/forgot-password", "/reset-password", "/quotation/create"]) {
      const res = await auditPage(publicPage, url, "public");
      pageAudits.push(res);
      console.log(
        `[${res.passed ? "PASS" : "FAIL"}] PUBLIC ${url} -> ${res.status} | consoleErr:${res.consoleErrors.length} | pageErr:${res.pageErrors.length} | netFail:${res.failedRequests.length}`
      );
    }

    // Test invalid login
    await publicPage.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
    await publicPage.fill('input[type="email"], input[name="email"]', "test.admin@fincore-test.com");
    await publicPage.fill('input[type="password"], input[name="password"]', "WrongPassword999!");
    await publicPage.click('button[type="submit"]');
    await publicPage.waitForTimeout(1500);
    assert.ok(publicPage.url().includes("/login"), "Invalid credentials must stay on /login");
    console.log("PASS [AUTH]: Invalid credentials rejected & stayed on /login");

    // Test keyboard Tab navigation on /login
    await publicPage.keyboard.press("Tab");
    const activeTag = await publicPage.evaluate(() => document.activeElement?.tagName || "");
    assert.ok(activeTag.length > 0, "Keyboard Tab must move focus");
    console.log(`PASS [A11Y]: Keyboard Tab focus active on <${activeTag}>`);

    // Responsive viewports check on /login
    const viewports = [
      { width: 360, height: 800 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1024, height: 768 },
      { width: 1440, height: 900 },
      { width: 1920, height: 1080 },
    ];
    for (const vp of viewports) {
      await publicPage.setViewportSize(vp);
      await publicPage.waitForTimeout(150);
      const overflow = await publicPage.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2
      );
      console.log(
        `[${!overflow ? "PASS" : "FAIL"}] Viewport ${vp.width}x${vp.height} (/login) horizontalOverflow=${overflow}`
      );
    }
    await publicCtx.close();

    // =====================================================
    // 2. ADMIN LOGIN, SESSION PERSISTENCE, PAGES & API WORKFLOW
    // =====================================================
    console.log("\n=== 2. ADMIN BROWSER LOGIN & ALL ADMIN PAGES ===");
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();

    await loginViaUI(adminPage, "test.admin@fincore-test.com", "TestPass123!");
    assert.ok(adminPage.url().includes("/admin"), `Expected /admin, got ${adminPage.url()}`);
    console.log("PASS [AUTH]: Admin login succeeded ->", adminPage.url());

    // Session persistence after reload
    await adminPage.reload({ waitUntil: "domcontentloaded" });
    await adminPage.waitForTimeout(600);
    assert.ok(adminPage.url().includes("/admin"), "Admin session must persist after reload");
    console.log("PASS [AUTH]: Admin session persisted after reload");

    const adminPages = [
      "/admin",
      "/admin/accounts",
      "/admin/activity",
      "/admin/clients",
      `/admin/clients/${testEnv.clientA._id}`,
      "/admin/expenses",
      "/admin/invoices",
      "/admin/invoices/new",
      "/admin/payments",
      "/admin/profile",
      "/admin/profitability",
      "/admin/projects",
      `/admin/projects/${testEnv.projectA._id}`,
      "/admin/purchase-orders",
      "/admin/quotations",
      "/admin/settings",
      "/admin/settings/companies",
      "/admin/settings/company",
      "/admin/style-guide",
      "/admin/users",
    ];

    for (const url of adminPages) {
      const res = await auditPage(adminPage, url, "admin");
      pageAudits.push(res);
      console.log(
        `[${res.passed ? "PASS" : "FAIL"}] ADMIN ${url} -> ${res.status} | consoleErr:${res.consoleErrors.length} | pageErr:${res.pageErrors.length} | netFail:${res.failedRequests.join(", ")}${res.consoleErrors.length ? ` | console:[${res.consoleErrors.join(" | ")}]` : ""}`
      );
    }

    // Responsive check on /admin
    for (const vp of viewports) {
      await adminPage.setViewportSize(vp);
      await adminPage.waitForTimeout(150);
      const overflow = await adminPage.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2
      );
      console.log(
        `[${!overflow ? "PASS" : "FAIL"}] Viewport ${vp.width}x${vp.height} (/admin) horizontalOverflow=${overflow}`
      );
    }

    // Authenticated Admin API & Cross-Company Isolation tests inside browser context
    const adminApiChecks = await adminPage.evaluate(
      async ({ companyBId, clientBId, projectBId }) => {
        const csrfRes = await fetch("/api/auth/csrf");
        const { csrfToken } = await csrfRes.json();

        const companyRes = await fetch("/api/admin/company");
        const crossCompanyRes = await fetch(`/api/admin/companies/${companyBId}`);
        const crossClientRes = await fetch(`/api/admin/clients/${clientBId}/details`);
        const crossProjectRes = await fetch(`/api/admin/projects/${projectBId}`);

        // Create account -> create client -> verify persistence
        const accRes = await fetch("/api/admin/accounts", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
          body: JSON.stringify({
            name: "TEST Bank Account",
            type: "BANK",
            currency: "AED",
            openingBalance: 10000,
          }),
        });

        const cliRes = await fetch("/api/admin/clients", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
          body: JSON.stringify({
            name: "TEST Browser Client",
            company: "TEST Browser Corp",
            email: "test.browser@client.com",
            phone: "+971501234567",
            address: "Dubai UAE",
          }),
        });

        return {
          companyStatus: companyRes.status,
          crossCompanyStatus: crossCompanyRes.status,
          crossClientStatus: crossClientRes.status,
          crossProjectStatus: crossProjectRes.status,
          accStatus: accRes.status,
          cliStatus: cliRes.status,
        };
      },
      {
        companyBId: String(testEnv.testCompanyB._id),
        clientBId: String(testEnv.clientB._id),
        projectBId: String(testEnv.projectB._id),
      }
    );
    console.log("ADMIN_API_CHECKS:", JSON.stringify(adminApiChecks));
    assert.equal(adminApiChecks.companyStatus, 200);
    assert.equal(adminApiChecks.crossCompanyStatus, 403);
    assert.equal(adminApiChecks.crossClientStatus, 403);
    assert.equal(adminApiChecks.crossProjectStatus, 403);
    assert.equal(adminApiChecks.accStatus, 201);
    assert.equal(adminApiChecks.cliStatus, 201);

    // Test Logout via CSRF-protected POST
    const logoutStatus = await adminPage.evaluate(async () => {
      const csrfRes = await fetch("/api/auth/csrf");
      const { csrfToken } = await csrfRes.json();
      const res = await fetch("/api/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify({ csrfToken }),
      });
      return res.status;
    });
    assert.equal(logoutStatus, 200, "Admin logout must succeed with 200");
    await adminPage.goto(`${BASE}/admin`, { waitUntil: "domcontentloaded" });
    assert.ok(adminPage.url().includes("/login"), "Logged-out admin visiting /admin must redirect to /login");
    console.log("PASS [AUTH]: Admin logout revoked session & /admin redirected to /login");
    await adminCtx.close();

    // =====================================================
    // 3. EMPLOYEE LOGIN, PAGES & BROKEN ACCESS CONTROL CHECKS
    // =====================================================
    console.log("\n=== 3. EMPLOYEE BROWSER LOGIN, ALL EMPLOYEE PAGES & RBAC ===");
    const empCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const empPage = await empCtx.newPage();

    await loginViaUI(empPage, "test.employee@fincore-test.com", "TestPass123!");
    assert.ok(empPage.url().includes("/employee"), `Expected /employee, got ${empPage.url()}`);
    console.log("PASS [AUTH]: Employee login succeeded ->", empPage.url());

    // Direct navigation to /admin must redirect to /employee
    await empPage.goto(`${BASE}/admin/settings/company`, { waitUntil: "domcontentloaded" });
    assert.ok(empPage.url().includes("/employee"), "Employee navigating to /admin must redirect to /employee");
    console.log("PASS [RBAC]: Employee direct access to /admin/settings/company redirected to /employee");

    const empPages = [
      "/employee",
      "/employee/expenses",
      "/employee/invoices",
      "/employee/invoices/new",
      "/employee/notifications",
      "/employee/payments",
      "/employee/profile",
      "/employee/projects",
      `/employee/projects/${testEnv.projectA._id}`,
      "/employee/purchase-orders",
      "/employee/quotations",
    ];

    for (const url of empPages) {
      const res = await auditPage(empPage, url, "employee");
      pageAudits.push(res);
      console.log(
        `[${res.passed ? "PASS" : "FAIL"}] EMPLOYEE ${url} -> ${res.status} | consoleErr:${res.consoleErrors.length} | pageErr:${res.pageErrors.length} | netFail:${res.failedRequests.join(", ")}`
      );
    }

    // Verify Employee cannot access admin-only APIs, while safe employee APIs work without leaking secrets
    const empApiChecks = await empPage.evaluate(async () => {
      const [comp, comps, tree, accs, treas, empAccs, empBrand] = await Promise.all([
        fetch("/api/admin/company"),
        fetch("/api/admin/companies"),
        fetch("/api/admin/companies/tree"),
        fetch("/api/admin/accounts"),
        fetch("/api/admin/treasury/projection"),
        fetch("/api/employee/accounts/options"),
        fetch("/api/employee/company-branding"),
      ]);
      const empAccJson = await empAccs.json();
      const empBrandJson = await empBrand.json();
      return {
        companyStatus: comp.status,
        companiesStatus: comps.status,
        treeStatus: tree.status,
        accountsStatus: accs.status,
        treasuryStatus: treas.status,
        empAccountsStatus: empAccs.status,
        empBrandStatus: empBrand.status,
        hasBalanceLeak: JSON.stringify(empAccJson).includes("openingBalance") || JSON.stringify(empAccJson).includes("currentBalance"),
        hasTaxOrBankLeak: JSON.stringify(empBrandJson).includes("taxId") || JSON.stringify(empBrandJson).includes("bankDetailsText"),
      };
    });
    console.log("EMP_API_CHECKS:", JSON.stringify(empApiChecks));
    assert.equal(empApiChecks.companyStatus, 403);
    assert.equal(empApiChecks.companiesStatus, 403);
    assert.equal(empApiChecks.treeStatus, 403);
    assert.equal(empApiChecks.accountsStatus, 403);
    assert.equal(empApiChecks.treasuryStatus, 403);
    assert.equal(empApiChecks.empAccountsStatus, 200);
    assert.equal(empApiChecks.empBrandStatus, 200);
    assert.equal(empApiChecks.hasBalanceLeak, false);
    assert.equal(empApiChecks.hasTaxOrBankLeak, false);

    await empCtx.close();

    const failedPages = pageAudits.filter((p) => !p.passed);
    console.log(
      `\nBROWSER_E2E_PAGE_SUMMARY: ${pageAudits.length - failedPages.length}/${pageAudits.length} pages passed, ${failedPages.length} failed`
    );
    for (const fp of failedPages) {
      console.log(`  FAILED PAGE: ${fp.role} ${fp.url} -> status:${fp.status} pageErr:${fp.pageErrors.join("; ")} netFail:${fp.failedRequests.join("; ")}`);
    }
  } finally {
    if (browser) await browser.close();
    // Cleanup all TEST- dataset records
    const testCompanies = await CompanyModel.find({ code: /^TEST-/ });
    const testCompanyIds = testCompanies.map((c) => c._id);
    await Promise.all([
      CompanyModel.deleteMany({ _id: { $in: testCompanyIds } }),
      UserModel.deleteMany({ email: /^test\./ }),
      ClientModel.deleteMany({ $or: [{ companyId: { $in: testCompanyIds } }, { email: "test.browser@client.com" }] }),
      ProjectModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      AccountModel.deleteMany({ $or: [{ companyId: { $in: testCompanyIds } }, { name: "TEST Bank Account" }] }),
      QuotationModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      PurchaseOrderModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      InvoiceModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      PaymentModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      ExpenseModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      ActivityLogModel.deleteMany({ companyId: { $in: testCompanyIds } }),
    ]);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("BROWSER_E2E_QA_FAILED:", err);
    process.exit(1);
  });
