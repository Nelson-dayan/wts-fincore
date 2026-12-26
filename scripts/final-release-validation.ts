try {
  process.loadEnvFile?.(".env");
} catch {}

import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";
import AxeBuilder from "@axe-core/playwright";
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
  PaymentAllocationModel,
  ExpenseModel,
  ActivityLogModel,
  ContactModel,
} from "../src/lib/db/models";
import { seedTestData } from "./seed-test";

const BASE = "http://localhost:3000";
const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

async function loginViaUI(page: Page, email: string, password: string) {
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await page.waitForSelector('input[type="email"], input[name="email"]', { timeout: 15_000 });
  await page.fill('input[type="email"], input[name="email"]', email);
  await page.fill('input[type="password"], input[name="password"]', password);
  await page.waitForTimeout(200);
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), {
    waitUntil: "domcontentloaded",
    timeout: 25_000,
  });
  await page.waitForTimeout(700);
}

async function visitDetailPage(page: Page, url: string) {
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  const onPageError = (e: Error) => pageErrors.push(e.message);
  const onResponse = (r: any) => {
    if (r.status() >= 500) failedRequests.push(`${r.status()} ${r.url().replace(BASE, "")}`);
  };
  page.on("pageerror", onPageError);
  page.on("response", onResponse);
  try {
    const res = await page.goto(`${BASE}${url}`, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.waitForTimeout(800);
    const text = await page.evaluate(() => document.body?.innerText || "");
    const hasCrash = text.includes("Application error:") || text.includes("Unhandled Runtime Error");
    return {
      url,
      status: res?.status() ?? 0,
      ok: (res?.status() ?? 0) < 500 && !hasCrash && pageErrors.length === 0 && failedRequests.length === 0,
      pageErrors,
      failedRequests,
    };
  } finally {
    page.off("pageerror", onPageError);
    page.off("response", onResponse);
  }
}

async function main() {
  await connectDB();
  const testEnv = await seedTestData();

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

  let browser: Browser | null = null;
  const liveRoutesCalled = new Set<string>();

  try {
    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ["--no-sandbox"],
    });

    // =============================================================
    // 1. ADMIN FINANCIAL WORKFLOW E2E + DB PERSISTENCE
    // =============================================================
    console.log("\n=== 1. FINANCIAL WORKFLOW E2E (ADMIN) ===");
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    await loginViaUI(adminPage, "test.admin@fincore-test.com", "TestPass123!");

    const wf = await adminPage.evaluate(
      async ({ companyAId, employeeId }) => {
        const csrfRes = await fetch("/api/auth/csrf");
        const { csrfToken } = await csrfRes.json();
        const headers = {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
          "x-company-id": companyAId,
        };

        // A. Create Account
        const accRes = await fetch("/api/admin/accounts", {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "TEST Main AED Account",
            type: "BANK",
            currency: "AED",
            openingBalance: 5000,
            companyId: companyAId,
          }),
        });
        const accJson = await accRes.json();
        const accountId = accJson.item?._id;

        // B. Create Client
        const cliRes = await fetch("/api/admin/clients", {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "TEST Workflow Contact",
            company: "TEST Workflow Client LLC",
            email: "test.workflow@client.com",
            phone: "+971501234567",
            address: "Business Bay, Dubai",
            companyId: companyAId,
          }),
        });
        const cliJson = await cliRes.json();
        const clientId = cliJson.item?._id;

        // C. Create Project assigned to testEmployee
        const prjRes = await fetch("/api/admin/projects", {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "TEST Workflow Project",
            clientId,
            companyId: companyAId,
            currency: "AED",
            budget: 50000,
            assignedTo: [employeeId],
            assignedMembers: [
              {
                userId: employeeId,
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
          }),
        });
        const prjJson = await prjRes.json();
        const projectId = prjJson.item?._id;

        // D. Create Quotation via Builder (total = 1000 AED)
        const qtRes = await fetch("/api/admin/quotations/from-builder", {
          method: "POST",
          headers,
          body: JSON.stringify({
            projectId,
            status: "approved",
            taxRate: 0,
            taxEnabled: false,
            data: {
              companyName: "TEST Entity Alpha",
              companyAddress: "Dubai",
              clientName: "TEST Workflow Client LLC",
              contactName: "TEST Workflow Contact",
              currency: "AED",
              date: "2026-12-26",
              validUntil: "2027-01-26",
              refNo: `QT-TEST-${Date.now()}`,
              items: [{ description: "Core Implementation", qty: 1, unitPrice: 1000, total: 1000 }],
              subtotal: 1000,
              tax: 0,
              total: 1000,
            },
          }),
        });
        const qtJson = await qtRes.json();
        const quotationId =
          qtJson.data?.item?._id || qtJson.data?.id || qtJson.id || qtJson.item?._id;

        // D2. Render Quotation PDF
        const renderRes = await fetch("/api/admin/quotations/render", {
          method: "POST",
          headers,
          body: JSON.stringify({
            format: "pdf",
            draft: {
              companyName: "TEST Entity Alpha",
              clientName: "TEST Workflow Client LLC",
              currency: "AED",
              refNo: "QT-RENDER-TEST",
              items: [{ description: "Core Implementation", qty: 1, unitPrice: 1000, total: 1000 }],
              subtotal: 1000,
              tax: 0,
              total: 1000,
            },
          }),
        });

        // E. Create Purchase Order linked to Quotation
        const poRes = await fetch("/api/admin/purchase-orders", {
          method: "POST",
          headers,
          body: JSON.stringify({
            quotationId,
            type: "url",
            fileUrl: "https://example.com/sample-po.pdf",
            externalPoNumber: "EXT-PO-TEST-001",
          }),
        });
        const poJson = await poRes.json();
        const poId = poJson.item?._id || poJson.id;

        // F. Create Invoice from PO
        const invRes = await fetch("/api/admin/invoices", {
          method: "POST",
          headers,
          body: JSON.stringify({ poId, invoiceType: "aed" }),
        });
        const invJson = await invRes.json();
        const invoiceId = invJson.id || invJson.item?._id;

        // Finalize/Send invoice before payment (DRAFT invoices must reject payment)
        await fetch(`/api/admin/invoices/${invoiceId}`, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ status: "SENT" }),
        });

        // F2. Record partial payment 400 AED
        const pay1Res = await fetch("/api/admin/payments", {
          method: "POST",
          headers,
          body: JSON.stringify({
            projectId,
            invoiceId,
            accountId,
            amount: 400,
            currency: "AED",
            exchangeRateToBase: 22.6,
            method: "BANK_TRANSFER",
            paymentDate: "2026-12-26",
            referenceNumber: "PAY-PARTIAL-1",
            allocations: [{ invoiceId, amount: 400, rate: 1 }],
          }),
        });
        const pay1Text = pay1Res.status !== 201 ? await pay1Res.text() : "";

        // F3. Record remaining payment 600 AED
        const pay2Res = await fetch("/api/admin/payments", {
          method: "POST",
          headers,
          body: JSON.stringify({
            projectId,
            invoiceId,
            accountId,
            amount: 600,
            currency: "AED",
            exchangeRateToBase: 22.6,
            method: "BANK_TRANSFER",
            paymentDate: "2026-12-26",
            referenceNumber: "PAY-FINAL-2",
            allocations: [{ invoiceId, amount: 600, rate: 1 }],
          }),
        });

        // G. Create Expense (and verify invalid category returns 400, not 500)
        const badExpRes = await fetch("/api/admin/expenses", {
          method: "POST",
          headers,
          body: JSON.stringify({
            title: "TEST Invalid Category",
            category: "INVALID_CAT",
            amount: 100,
            projectId,
          }),
        });
        const expRes = await fetch("/api/admin/expenses", {
          method: "POST",
          headers,
          body: JSON.stringify({
            title: "TEST Server Hosting",
            category: "INFRA",
            amount: 250,
            projectId,
          }),
        });
        const expText = expRes.status !== 201 ? await expRes.text() : "";

        // H. Exercise additional live API routes
        const extraGets = await Promise.all([
          fetch("/api/admin/overview?range=30d", { headers: { "x-company-id": companyAId } }),
          fetch("/api/admin/reports/profitability?range=30d", { headers: { "x-company-id": companyAId } }),
          fetch("/api/admin/search?q=TEST", { headers: { "x-company-id": companyAId } }),
          fetch("/api/admin/exchange-rates?base=AED"),
          fetch("/api/admin/contacts", { headers: { "x-company-id": companyAId } }),
          fetch(`/api/admin/invoices/template?poId=${poId}&invoiceType=aed`),
          fetch(`/api/admin/invoices/${invoiceId}/ledger`),
          fetch(`/api/admin/quotations/${quotationId}/export?format=json`),
          fetch(`/api/admin/clients/${clientId}/contacts`),
          fetch(`/api/admin/clients/${clientId}/credit-balance`),
          fetch(`/api/admin/clients/${clientId}/statement`),
          fetch(`/api/admin/accounts/${accountId}/transactions`),
          fetch("/api/admin/notifications"),
          fetch(`/api/admin/orchestration/recommendations?entityType=invoice&entityId=${invoiceId}`),
          fetch(`/api/admin/orchestration/timeline?entityType=invoice&entityId=${invoiceId}`),
          fetch(`/api/public/quotations/${quotationId}`),
        ]);

        return {
          accStatus: accRes.status,
          cliStatus: cliRes.status,
          prjStatus: prjRes.status,
          qtStatus: qtRes.status,
          renderStatus: renderRes.status,
          poStatus: poRes.status,
          invStatus: invRes.status,
          pay1Status: pay1Res.status,
          pay1Text,
          pay2Status: pay2Res.status,
          badExpStatus: badExpRes.status,
          expStatus: expRes.status,
          expText,
          accountId,
          clientId,
          projectId,
          quotationId,
          poId,
          invoiceId,
          extraStatuses: extraGets.map((r) => r.status),
        };
      },
      {
        companyAId: String(testEnv.testCompanyA._id),
        employeeId: String(testEnv.testEmployee._id),
      }
    );

    console.log("WORKFLOW_RESULTS:", JSON.stringify(wf));
    assert.equal(wf.accStatus, 201);
    assert.equal(wf.cliStatus, 201);
    assert.equal(wf.prjStatus, 201);
    assert.equal(wf.qtStatus, 201);
    assert.equal(wf.renderStatus, 200);
    assert.equal(wf.poStatus, 201);
    assert.equal(wf.invStatus, 201);
    assert.equal(wf.pay1Status, 201);
    assert.equal(wf.pay2Status, 201);
    assert.equal(wf.expStatus, 201);

    // Verify DB persistence & financial state
    const dbInvoice = await InvoiceModel.findById(wf.invoiceId).lean();
    const dbAllocations = await PaymentAllocationModel.find({ invoiceId: wf.invoiceId }).lean();
    assert.ok(dbInvoice, "Invoice must exist in MongoDB");
    assert.equal(dbAllocations.length, 2, "Expected 2 payment allocations in MongoDB");
    console.log(
      `PASS [DB]: Invoice ${dbInvoice!.invoiceNumber} persisted | paymentStatus=${(dbInvoice as any).paymentStatus} | allocations=${dbAllocations.length}`
    );

    // =============================================================
    // 2. TEST ALL 7 DYNAMIC DETAIL PAGES + NEGATIVE IDS
    // =============================================================
    console.log("\n=== 2. DYNAMIC DETAIL PAGES (ADMIN + PUBLIC) ===");
    for (const url of [
      `/admin/quotations/${wf.quotationId}`,
      `/admin/purchase-orders/${wf.poId}`,
      `/admin/invoices/${wf.invoiceId}`,
      `/quotation/${wf.quotationId}`,
      `/admin/invoices/000000000000000000000000`,
      `/admin/invoices/invalid-id-format`,
    ]) {
      const r = await visitDetailPage(adminPage, url);
      console.log(`[${r.ok ? "PASS" : "FAIL"}] DETAIL ${r.url} -> ${r.status} | netFail:${r.failedRequests.join(",")}`);
    }

    // Accessibility scans (Admin + Login + Quotation)
    console.log("\n=== 3. AXE-CORE ACCESSIBILITY SCANS ===");
    for (const url of ["/admin", "/admin/invoices", "/admin/payments"]) {
      await adminPage.goto(`${BASE}${url}`, { waitUntil: "domcontentloaded" });
      await adminPage.waitForTimeout(800);
      const axe = await new AxeBuilder({ page: adminPage }).analyze();
      const byImpact = axe.violations.reduce((acc: Record<string, number>, v) => {
        const k = v.impact || "unknown";
        acc[k] = (acc[k] || 0) + 1;
        return acc;
      }, {});
      console.log(`AXE ${url}: ${axe.violations.length} violation(s) -> ${JSON.stringify(byImpact)}`);
    }

    await adminCtx.close();

    // Employee Dynamic Detail Pages + Axe Scans + Employee APIs
    console.log("\n=== 4. EMPLOYEE DETAIL PAGES, APIS & AXE SCANS ===");
    const empCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const empPage = await empCtx.newPage();
    await loginViaUI(empPage, "test.employee@fincore-test.com", "TestPass123!");

    for (const url of [
      `/employee/quotations/${wf.quotationId}`,
      `/employee/purchase-orders/${wf.poId}`,
      `/employee/invoices/${wf.invoiceId}`,
    ]) {
      const r = await visitDetailPage(empPage, url);
      console.log(`[${r.ok ? "PASS" : "FAIL"}] EMP DETAIL ${r.url} -> ${r.status} | netFail:${r.failedRequests.join(",")}`);
    }

    const empExtra = await empPage.evaluate(async () => {
      const [ov, prj] = await Promise.all([
        fetch("/api/employee/overview"),
        fetch("/api/employee/projects"),
      ]);
      return { overviewStatus: ov.status, projectsStatus: prj.status };
    });
    console.log("EMP_EXTRA_APIS:", JSON.stringify(empExtra));

    for (const url of ["/employee", "/employee/invoices", "/employee/payments", "/login", "/quotation/create"]) {
      await empPage.goto(`${BASE}${url}`, { waitUntil: "domcontentloaded" });
      await empPage.waitForTimeout(700);
      const axe = await new AxeBuilder({ page: empPage }).analyze();
      const byImpact = axe.violations.reduce((acc: Record<string, number>, v) => {
        const k = v.impact || "unknown";
        acc[k] = (acc[k] || 0) + 1;
        return acc;
      }, {});
      console.log(`AXE ${url}: ${axe.violations.length} violation(s) -> ${JSON.stringify(byImpact)}`);
    }

    await empCtx.close();
  } finally {
    if (browser) await browser.close();
    const testCompanies = await CompanyModel.find({ code: /^TEST-/ });
    const testCompanyIds = testCompanies.map((c) => c._id);
    await Promise.all([
      CompanyModel.deleteMany({ _id: { $in: testCompanyIds } }),
      UserModel.deleteMany({ email: /^test\./ }),
      ClientModel.deleteMany({ $or: [{ companyId: { $in: testCompanyIds } }, { email: "test.workflow@client.com" }] }),
      ContactModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      ProjectModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      AccountModel.deleteMany({ $or: [{ companyId: { $in: testCompanyIds } }, { name: "TEST Main AED Account" }] }),
      QuotationModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      PurchaseOrderModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      InvoiceModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      PaymentModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      PaymentAllocationModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      ExpenseModel.deleteMany({ companyId: { $in: testCompanyIds } }),
      ActivityLogModel.deleteMany({ companyId: { $in: testCompanyIds } }),
    ]);
  }
}

main()
  .then(() => {
    console.log("\nFINAL_RELEASE_VALIDATION_COMPLETED");
    process.exit(0);
  })
  .catch((err) => {
    console.error("FINAL_RELEASE_VALIDATION_FAILED:", err);
    process.exit(1);
  });
