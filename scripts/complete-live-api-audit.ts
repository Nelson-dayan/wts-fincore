try {
  process.loadEnvFile?.(".env");
} catch {}

import { chromium, type Page } from "playwright-core";
import mongoose from "mongoose";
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
  ContactModel,
} from "../src/lib/db/models";
import { seedTestData } from "./seed-test";

const BASE = "http://localhost:3000";
const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

interface RouteResult {
  route: string;
  method: string;
  status: number;
  ok: boolean;
  detail: string;
}

const results: RouteResult[] = [];
function record(route: string, method: string, status: number, ok: boolean, detail: string) {
  results.push({ route, method, status, ok, detail });
  const tag = ok ? "PASS" : "FAIL";
  console.log(`  ${tag} [${method} ${route}] -> ${status} (${detail})`);
}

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
  await page.waitForTimeout(600);
}

async function callInPage(
  page: Page,
  path: string,
  method = "GET",
  body?: unknown,
  extraHeaders?: Record<string, string>
): Promise<{ status: number; json: any }> {
  return page.evaluate(
    async ({ path, method, body, extraHeaders }) => {
      const headers: Record<string, string> = { ...(extraHeaders || {}) };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const res = await fetch(path, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      let json: any = null;
      try {
        json = await res.json();
      } catch {}
      return { status: res.status, json };
    },
    { path, method, body, extraHeaders }
  );
}

async function main() {
  await connectDB();
  const testEnv = await seedTestData();
  const companyAId = String(testEnv.testCompanyA._id);
  const companyBId = String(testEnv.testCompanyB._id);

  await UserModel.updateOne(
    { _id: testEnv.testAdmin._id },
    { $set: { companyIds: [testEnv.testCompanyA._id], primaryCompanyId: testEnv.testCompanyA._id, defaultCompanyId: testEnv.testCompanyA._id } }
  );
  await UserModel.updateOne(
    { _id: testEnv.testEmployee._id },
    { $set: { companyIds: [testEnv.testCompanyA._id], primaryCompanyId: testEnv.testCompanyA._id, defaultCompanyId: testEnv.testCompanyA._id } }
  );

  const suffix = Date.now();
  const createdIds = {
    companyIds: [] as string[],
    userIds: [] as string[],
    clientIds: [] as string[],
    projectIds: [] as string[],
    accountIds: [] as string[],
    contactIds: [] as string[],
    quotationIds: [] as string[],
    poIds: [] as string[],
    invoiceIds: [] as string[],
    paymentIds: [] as string[],
    expenseIds: [] as string[],
  };

  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });

  try {
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    await loginViaUI(adminPage, testEnv.testAdmin.email, "TestPass123!");

    const empCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const empPage = await empCtx.newPage();
    await loginViaUI(empPage, testEnv.testEmployee.email, "TestPass123!");

    const anonCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const anonPage = await anonCtx.newPage();
    await anonPage.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });

    const hA = { "x-company-id": companyAId };
    const hB = { "x-company-id": companyBId };

    // 1. Health & Public & Auth endpoints
    const health = await callInPage(anonPage, "/api/health");
    record("/api/health", "GET", health.status, health.status === 200 && !JSON.stringify(health.json).includes("mongodb+srv"), "Sanitized health response");

    const dlqGet = await callInPage(anonPage, "/api/ops/dlq-cron", "GET");
    record("/api/ops/dlq-cron", "GET", dlqGet.status, dlqGet.status === 405, "Method Not Allowed");
    const dlqBad = await callInPage(anonPage, "/api/ops/dlq-cron", "POST", {}, { Authorization: "Bearer wrong-secret-token-1234" });
    record("/api/ops/dlq-cron", "POST", dlqBad.status, dlqBad.status === 401 || dlqBad.status === 503, "Rejects missing/invalid CRON_SECRET");

    const fpBad = await callInPage(anonPage, "/api/auth/forgot-password", "POST", { email: "invalid-email" });
    record("/api/auth/forgot-password", "POST", fpBad.status, fpBad.status === 400, "Rejects invalid email");
    const rpBad = await callInPage(anonPage, "/api/auth/reset-password", "POST", { token: "nonexistent-token-123456", password: "NewPassword123!" });
    record("/api/auth/reset-password", "POST", rpBad.status, rpBad.status === 400 || rpBad.status === 404, "Rejects invalid reset token");

    const regBad = await callInPage(anonPage, "/api/register", "POST", { email: "bad" });
    record("/api/register", "POST", regBad.status, regBad.status >= 400 && regBad.status < 500, "Rejects invalid/unauthorized registration");

    const pubQt = await callInPage(anonPage, "/api/public/quotations/000000000000000000000000");
    record("/api/public/quotations/[id]", "GET", pubQt.status, pubQt.status === 400 || pubQt.status === 404, "Returns 400/404 for unknown quotation");

    // 2. Employee-safe & Profile endpoints
    const empAcc = await callInPage(empPage, "/api/employee/accounts/options");
    record("/api/employee/accounts/options", "GET", empAcc.status, empAcc.status === 200, "Employee-safe account options");
    const empBrand = await callInPage(empPage, "/api/employee/company-branding");
    record("/api/employee/company-branding", "GET", empBrand.status, empBrand.status === 200, "Employee-safe branding");
    const profGet = await callInPage(empPage, "/api/user/profile");
    record("/api/user/profile", "GET", profGet.status, profGet.status === 200, "Own profile read");
    const profPatch = await callInPage(empPage, "/api/user/profile", "PATCH", { name: testEnv.testEmployee.name });
    record("/api/user/profile", "PATCH", profPatch.status, profPatch.status === 200, "Own profile update");

    // 3. Admin-only company, tree, activity, treasury, orchestration endpoints (plus employee 403)
    for (const ep of [
      "/api/admin/activity",
      "/api/admin/companies",
      "/api/admin/companies/tree",
      "/api/admin/company",
      "/api/admin/company/options",
      "/api/admin/treasury/projection",
      "/api/admin/orchestration/manifest",
    ]) {
      const a = await callInPage(adminPage, ep, "GET", undefined, hA);
      const e = await callInPage(empPage, ep, "GET");
      record(ep, "GET", a.status, a.status === 200 && e.status === 403, `Admin=200, Employee=${e.status}`);
    }

    for (const ep of [
      "/api/admin/orchestration/recommendations",
      "/api/admin/orchestration/timeline",
    ]) {
      const a = await callInPage(adminPage, ep, "GET", undefined, hA);
      record(ep, "GET", a.status, a.status === 400, "Requires entityType & entityId (400)");
    }

    const compPatch = await callInPage(adminPage, "/api/admin/company", "PATCH", { name: testEnv.testCompanyA.name }, hA);
    record("/api/admin/company", "PATCH", compPatch.status, compPatch.status === 200, "Admin company settings update");

    const vcsEmp = await callInPage(empPage, "/api/admin/auth/verify-company-switch", "POST", { companyId: companyAId, password: "wrong" });
    record("/api/admin/auth/verify-company-switch", "POST", vcsEmp.status, vcsEmp.status === 403, "Employee blocked from company switch verify");

    const orchExec = await callInPage(adminPage, "/api/admin/orchestration/execute", "POST", {}, hA);
    record("/api/admin/orchestration/execute", "POST", orchExec.status, orchExec.status === 400 || orchExec.status === 403, "Rejects invalid orchestration execute payload");
    const orchSim = await callInPage(adminPage, "/api/admin/orchestration/simulate", "GET", undefined, hA);
    record("/api/admin/orchestration/simulate", "GET", orchSim.status, orchSim.status === 200 || orchSim.status === 400, "Orchestration simulate GET responds cleanly");

    // 4. Companies (POST requires super_admin -> regular admin gets 403)
    const compCreate = await callInPage(adminPage, "/api/admin/companies", "POST", {
      name: `TEST-API-Co-${suffix}`,
      code: `TAC${suffix}`,
      baseCurrency: "AED",
    });
    record("/api/admin/companies", "POST", compCreate.status, compCreate.status === 403, "Regular admin blocked from creating company (super_admin only)");
    const compSingle = await callInPage(adminPage, `/api/admin/companies/${companyAId}`, "GET");
    record("/api/admin/companies/[companyId]", "GET", compSingle.status, compSingle.status === 200, "Get Company A");

    // 5. Users CRUD
    const usersGet = await callInPage(adminPage, "/api/admin/users");
    record("/api/admin/users", "GET", usersGet.status, usersGet.status === 200, "List users");
    const userPost = await callInPage(adminPage, "/api/admin/users", "POST", {
      name: `TEST-API-User-${suffix}`,
      email: `test-api-user-${suffix}@example.test`,
      password: "TestUserPass123!",
      role: "employee",
      companyId: companyAId,
    });
    const dispUserId = userPost.json?.item?._id || userPost.json?.user?._id || userPost.json?.id;
    if (dispUserId) createdIds.userIds.push(dispUserId);
    record("/api/admin/users", "POST", userPost.status, userPost.status === 201 || userPost.status === 200, "Create disposable user");
    if (dispUserId) {
      const ug = await callInPage(adminPage, `/api/admin/users/${dispUserId}`);
      record("/api/admin/users/[userId]", "GET", ug.status, ug.status === 405, "GET returns 405 (PATCH/DELETE only)");
      const up = await callInPage(adminPage, `/api/admin/users/${dispUserId}`, "PATCH", { name: `TEST-API-User-Upd-${suffix}` });
      record("/api/admin/users/[userId]", "PATCH", up.status, up.status === 200, "Patch user");
      const ud = await callInPage(adminPage, `/api/admin/users/${dispUserId}`, "DELETE");
      record("/api/admin/users/[userId]", "DELETE", ud.status, ud.status === 200, "Delete user");
    }

    // 6. Accounts & Transfers
    const acc1Res = await callInPage(adminPage, "/api/admin/accounts", "POST", {
      name: `TEST-Acc1-${suffix}`,
      currency: "AED",
      type: "BANK",
      openingBalance: 2000,
      companyId: companyAId,
    }, hA);
    const acc2Res = await callInPage(adminPage, "/api/admin/accounts", "POST", {
      name: `TEST-Acc2-${suffix}`,
      currency: "AED",
      type: "BANK",
      openingBalance: 500,
      companyId: companyAId,
    }, hA);
    const acc1Id = acc1Res.json?.item?._id || acc1Res.json?.id;
    const acc2Id = acc2Res.json?.item?._id || acc2Res.json?.id;
    if (acc1Id) createdIds.accountIds.push(acc1Id);
    if (acc2Id) createdIds.accountIds.push(acc2Id);

    if (acc1Id) {
      const txGet = await callInPage(adminPage, `/api/admin/accounts/${acc1Id}/transactions`, "GET", undefined, hA);
      record("/api/admin/accounts/[accountId]/transactions", "GET", txGet.status, txGet.status === 200, "Account transactions");
      const txBad = await callInPage(adminPage, "/api/admin/accounts/bad-id/transactions", "GET", undefined, hA);
      record("/api/admin/accounts/[accountId]/transactions", "GET", txBad.status, txBad.status === 400, "Invalid accountId -> 400");
    }
    const trGet = await callInPage(adminPage, "/api/admin/transfers", "GET", undefined, hA);
    record("/api/admin/transfers", "GET", trGet.status, trGet.status === 405, "GET returns 405 (POST only)");
    if (acc1Id && acc2Id) {
      const trPost = await callInPage(adminPage, "/api/admin/transfers", "POST", {
        fromAccountId: acc1Id,
        toAccountId: acc2Id,
        fromAmount: 250,
        toAmount: 250,
        exchangeRate: 1,
        note: "TEST transfer",
      }, hA);
      record("/api/admin/transfers", "POST", trPost.status, trPost.status === 201 || trPost.status === 200, "Create account transfer");
    }

    // 7. Client, Contact, Project, Quotation, PO, Invoice, Payment, Expense CRUD + Cross-company checks
    const cliRes = await callInPage(adminPage, "/api/admin/clients", "POST", {
      name: "Test API Client",
      company: `TEST-API-Co-${suffix}`,
      email: `test-api-client-${suffix}@example.test`,
      phone: "+971501234567",
      address: "Dubai, UAE",
      companyId: companyAId,
    }, hA);
    const cliId = cliRes.json?.item?._id || cliRes.json?.id;
    record("/api/admin/clients", "POST", cliRes.status, Boolean(cliId), cliId ? "Create client" : `Create client failed: ${JSON.stringify(cliRes.json)}`);
    if (cliId) createdIds.clientIds.push(cliId);

    if (cliId) {
      const cg = await callInPage(adminPage, `/api/admin/clients/${cliId}`, "GET", undefined, hA);
      record("/api/admin/clients/[clientId]", "GET", cg.status, cg.status === 405, "GET returns 405 (PATCH/DELETE only)");
      const cp = await callInPage(adminPage, `/api/admin/clients/${cliId}`, "PATCH", { name: "Test API Client Updated" }, hA);
      record("/api/admin/clients/[clientId]", "PATCH", cp.status, cp.status === 200, "Patch client");
      const cDet = await callInPage(adminPage, `/api/admin/clients/${cliId}/details`, "GET", undefined, hA);
      record("/api/admin/clients/[clientId]/details", "GET", cDet.status, cDet.status === 200, "Client details");
      // Cross-company test: Company A admin must NOT access a Company B client
      const compBClient = await ClientModel.create({
        name: "Company B Secret Client",
        company: `CompB Co ${suffix}`,
        email: `compb-client-${suffix}@example.test`,
        phone: "+971509999999",
        address: "Abu Dhabi",
        companyId: testEnv.testCompanyB._id,
        createdBy: testEnv.testAdmin._id,
      });
      createdIds.clientIds.push(String(compBClient._id));
      const cDetCross = await callInPage(adminPage, `/api/admin/clients/${compBClient._id}/details`, "GET", undefined, hA);
      record("/api/admin/clients/[clientId]/details", "GET", cDetCross.status, cDetCross.status === 403 || cDetCross.status === 404, "Cross-company client details blocked (Company A admin -> Company B client)");
    }

    const conPost = await callInPage(adminPage, "/api/admin/contacts", "POST", {
      firstName: "Test",
      lastName: "Contact",
      email: `test-api-contact-${suffix}@example.test`,
      phone: "+971501234568",
      clientId: cliId,
    }, hA);
    const conId = conPost.json?.item?._id || conPost.json?.id;
    if (conId) createdIds.contactIds.push(conId);
    record("/api/admin/contacts", "POST", conPost.status, conPost.status === 201 || conPost.status === 200, "Create contact");
    if (conId) {
      const cg = await callInPage(adminPage, `/api/admin/contacts/${conId}`, "GET", undefined, hA);
      record("/api/admin/contacts/[contactId]", "GET", cg.status, cg.status === 200, "Get contact");
      const cp = await callInPage(adminPage, `/api/admin/contacts/${conId}`, "PUT", { phone: "+971500000001" }, hA);
      record("/api/admin/contacts/[contactId]", "PUT", cp.status, cp.status === 200, "Put contact");
      const cd = await callInPage(adminPage, `/api/admin/contacts/${conId}`, "DELETE", undefined, hA);
      record("/api/admin/contacts/[contactId]", "DELETE", cd.status, cd.status === 200, "Delete contact");
    }

    const prjRes = await callInPage(adminPage, "/api/admin/projects", "POST", {
      name: `TEST-API-Project-${suffix}`,
      clientId: cliId,
      companyId: companyAId,
      currency: "AED",
      budget: 50000,
    }, hA);
    const prjId = prjRes.json?.item?._id || prjRes.json?.id;
    if (prjId) createdIds.projectIds.push(prjId);
    if (prjId) {
      const pg = await callInPage(adminPage, `/api/admin/projects/${prjId}`, "GET", undefined, hA);
      record("/api/admin/projects/[projectId]", "GET", pg.status, pg.status === 200, "Get project");
      const pp = await callInPage(adminPage, `/api/admin/projects/${prjId}`, "PATCH", { name: `TEST-API-Project-Upd-${suffix}` }, hA);
      record("/api/admin/projects/[projectId]", "PATCH", pp.status, pp.status === 200, "Patch project");
      const pc = await callInPage(adminPage, `/api/admin/projects/${prjId}/contacts`, "GET", undefined, hA);
      record("/api/admin/projects/[projectId]/contacts", "GET", pc.status, pc.status === 200, "Project contacts");
    }

    const qtGet = await callInPage(adminPage, "/api/admin/quotations", "GET", undefined, hA);
    record("/api/admin/quotations", "GET", qtGet.status, qtGet.status === 200, "List quotations");
    const qtPost = await callInPage(adminPage, "/api/admin/quotations/from-builder", "POST", {
      projectId: prjId,
      status: "approved",
      taxRate: 0,
      taxEnabled: false,
      data: {
        companyName: "TEST Entity Alpha",
        companyAddress: "Dubai",
        clientName: "Test API Client Updated",
        contactName: "Test Contact",
        currency: "AED",
        date: "2026-12-26",
        validUntil: "2027-01-26",
        refNo: `QT-API-${suffix}`,
        items: [{ description: "Audit Item", qty: 1, unitPrice: 1000, total: 1000 }],
        subtotal: 1000,
        tax: 0,
        total: 1000,
      },
    }, hA);
    const qtId = qtPost.json?.data?.item?._id || qtPost.json?.data?.id || qtPost.json?.id || qtPost.json?.item?._id;
    record("/api/admin/quotations/from-builder", "POST", qtPost.status, Boolean(qtId), qtId ? "Create quotation" : `Failed: ${JSON.stringify(qtPost.json)}`);
    if (qtId) createdIds.quotationIds.push(qtId);
    if (qtId) {
      const qg = await callInPage(adminPage, `/api/admin/quotations/${qtId}`, "GET", undefined, hA);
      record("/api/admin/quotations/[quotationId]", "GET", qg.status, qg.status === 200, "Get quotation");
      const qp = await callInPage(adminPage, `/api/admin/quotations/${qtId}`, "PATCH", { status: "approved" }, hA);
      record("/api/admin/quotations/[quotationId]", "PATCH", qp.status, qp.status === 200, "Patch quotation");
    }

    const poRes = await callInPage(adminPage, "/api/admin/purchase-orders", "POST", {
      quotationId: qtId,
      type: "url",
      fileUrl: "https://example.com/sample-po.pdf",
      externalPoNumber: `PO-API-${suffix}`,
    }, hA);
    const poId = poRes.json?.id || poRes.json?.item?._id;
    record("/api/admin/purchase-orders", "POST", poRes.status, Boolean(poId), poId ? "Create PO" : `Failed: ${JSON.stringify(poRes.json)}`);
    if (poId) createdIds.poIds.push(poId);
    if (poId) {
      const pog = await callInPage(adminPage, `/api/admin/purchase-orders/${poId}`, "GET", undefined, hA);
      record("/api/admin/purchase-orders/[purchaseOrderId]", "GET", pog.status, pog.status === 200, "Get PO");
      const pop = await callInPage(adminPage, `/api/admin/purchase-orders/${poId}`, "PATCH", { externalPoNumber: `PO-API-UPD-${suffix}` }, hA);
      record("/api/admin/purchase-orders/[purchaseOrderId]", "PATCH", pop.status, pop.status === 200, "Patch PO");
    }

    const invRes = await callInPage(adminPage, "/api/admin/invoices", "POST", { poId, invoiceType: "aed" }, hA);
    const invId = invRes.json?.id || invRes.json?.item?._id;
    if (invId) createdIds.invoiceIds.push(invId);
    if (invId) {
      const ig = await callInPage(adminPage, `/api/admin/invoices/${invId}`, "GET", undefined, hA);
      record("/api/admin/invoices/[invoiceId]", "GET", ig.status, ig.status === 200, "Get invoice");

      // Verify DRAFT invoice rejects allocate-credit
      const unallocPay = await callInPage(adminPage, "/api/admin/payments", "POST", {
        projectId: prjId,
        accountId: acc1Id,
        amount: 500,
        currency: "AED",
        exchangeRateToBase: 22.6,
        method: "BANK_TRANSFER",
        paymentDate: "2026-12-26",
        referenceNumber: `UNALLOC-${suffix}`,
      }, hA);
      const unallocPayId = unallocPay.json?.paymentId || unallocPay.json?.id;
      if (unallocPayId) createdIds.paymentIds.push(unallocPayId);

      if (unallocPayId) {
        const draftAlloc = await callInPage(adminPage, "/api/admin/payments/allocate-credit", "POST", {
          paymentId: unallocPayId,
          invoiceId: invId,
          amount: 200,
        }, hA);
        record("/api/admin/payments/allocate-credit", "POST", draftAlloc.status, draftAlloc.status === 400, "Rejects DRAFT invoice credit allocation");

        const ip = await callInPage(adminPage, `/api/admin/invoices/${invId}`, "PATCH", { status: "SENT" }, hA);
        record("/api/admin/invoices/[invoiceId]", "PATCH", ip.status, ip.status === 200, "Finalize invoice SENT");

        const sentAlloc = await callInPage(adminPage, "/api/admin/payments/allocate-credit", "POST", {
          paymentId: unallocPayId,
          invoiceId: invId,
          amount: 200,
        }, hA);
        record("/api/admin/payments/allocate-credit", "POST", sentAlloc.status, sentAlloc.status === 200, "Allocates credit to finalized SENT invoice");

        const pg = await callInPage(adminPage, `/api/admin/payments/${unallocPayId}`, "GET", undefined, hA);
        record("/api/admin/payments/[paymentId]", "GET", pg.status, pg.status === 200, "Get payment");
        const pd = await callInPage(adminPage, `/api/admin/payments/${unallocPayId}`, "DELETE", undefined, hA);
        record("/api/admin/payments/[paymentId]", "DELETE", pd.status, pd.status === 200, "Void/delete payment");
      }
    }

    const expRes = await callInPage(adminPage, "/api/admin/expenses", "POST", {
      projectId: prjId,
      accountId: acc1Id,
      amount: 100,
      currency: "AED",
      exchangeRateToBase: 22.6,
      category: "OTHER",
      description: `TEST-EXP-${suffix}`,
      expenseDate: "2026-12-26",
    }, hA);
    const expId = expRes.json?.id || expRes.json?.item?._id;
    if (expId) createdIds.expenseIds.push(expId);
    if (expId) {
      const eg = await callInPage(adminPage, `/api/admin/expenses/${expId}`, "GET", undefined, hA);
      record("/api/admin/expenses/[expenseId]", "GET", eg.status, eg.status === 200, "Get expense");
      const ed = await callInPage(adminPage, `/api/admin/expenses/${expId}`, "DELETE", undefined, hA);
      record("/api/admin/expenses/[expenseId]", "DELETE", ed.status, ed.status === 200, "Delete expense");
    }

    // Delete disposable invoice, PO, quotation, project, client via DELETE routes
    if (invId) {
      const idel = await callInPage(adminPage, `/api/admin/invoices/${invId}`, "DELETE", undefined, hA);
      record("/api/admin/invoices/[invoiceId]", "DELETE", idel.status, idel.status === 200, "Delete invoice");
    }
    if (poId) {
      const pod = await callInPage(adminPage, `/api/admin/purchase-orders/${poId}`, "DELETE", undefined, hA);
      record("/api/admin/purchase-orders/[purchaseOrderId]", "DELETE", pod.status, pod.status === 200 || pod.status === 400, `Delete PO (${pod.status})`);
    }
    if (qtId) {
      const qtd = await callInPage(adminPage, `/api/admin/quotations/${qtId}`, "DELETE", undefined, hA);
      record("/api/admin/quotations/[quotationId]", "DELETE", qtd.status, qtd.status === 200 || qtd.status === 400, `Delete quotation (${qtd.status})`);
    }
    if (prjId) {
      const prd = await callInPage(adminPage, `/api/admin/projects/${prjId}`, "DELETE", undefined, hA);
      record("/api/admin/projects/[projectId]", "DELETE", prd.status, prd.status === 200 || prd.status === 400, `Delete project -> ${JSON.stringify(prd.json)}`);
    }
    if (cliId) {
      const cld = await callInPage(adminPage, `/api/admin/clients/${cliId}`, "DELETE", undefined, hA);
      record("/api/admin/clients/[clientId]", "DELETE", cld.status, cld.status === 200 || cld.status === 400, `Delete client -> ${JSON.stringify(cld.json)}`);
    }

    const csrfData = await callInPage(empPage, "/api/auth/csrf");
    const csrfToken = csrfData.json?.csrfToken || "";
    const logoutRes = await callInPage(empPage, "/api/auth/logout", "POST", {}, csrfToken ? { "x-csrf-token": csrfToken } : undefined);
    record("/api/auth/logout", "POST", logoutRes.status, logoutRes.status === 200, "Authenticated logout with CSRF token");

    await adminCtx.close();
    await empCtx.close();
    await anonCtx.close();

    const failed = results.filter((r) => !r.ok);
    const uniqueRoutes = new Set(results.map((r) => r.route));
    console.log(`\nLive API Audit Summary: ${results.length} checks across ${uniqueRoutes.size} routes | Passed: ${results.length - failed.length} | Failed: ${failed.length}`);
    if (failed.length > 0) process.exitCode = 1;
  } finally {
    await browser.close();
    if (createdIds.paymentIds.length) {
      await PaymentAllocationModel.deleteMany({ paymentId: { $in: createdIds.paymentIds } });
      await PaymentModel.deleteMany({ _id: { $in: createdIds.paymentIds } });
    }
    if (createdIds.invoiceIds.length) await InvoiceModel.deleteMany({ _id: { $in: createdIds.invoiceIds } });
    if (createdIds.poIds.length) await PurchaseOrderModel.deleteMany({ _id: { $in: createdIds.poIds } });
    if (createdIds.quotationIds.length) await QuotationModel.deleteMany({ _id: { $in: createdIds.quotationIds } });
    if (createdIds.expenseIds.length) await ExpenseModel.deleteMany({ _id: { $in: createdIds.expenseIds } });
    if (createdIds.contactIds.length) await ContactModel.deleteMany({ _id: { $in: createdIds.contactIds } });
    if (createdIds.projectIds.length) await ProjectModel.deleteMany({ _id: { $in: createdIds.projectIds } });
    if (createdIds.clientIds.length) await ClientModel.deleteMany({ _id: { $in: createdIds.clientIds } });
    if (createdIds.accountIds.length) await AccountModel.deleteMany({ _id: { $in: createdIds.accountIds } });
    if (createdIds.userIds.length) await UserModel.deleteMany({ _id: { $in: createdIds.userIds } });
    if (createdIds.companyIds.length) await CompanyModel.deleteMany({ _id: { $in: createdIds.companyIds } });
    await UserModel.deleteMany({ email: { $in: [testEnv.testAdmin.email, testEnv.testEmployee.email] } });
    await CompanyModel.deleteMany({ _id: { $in: [testEnv.testCompanyA._id, testEnv.testCompanyB._id] } });
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
