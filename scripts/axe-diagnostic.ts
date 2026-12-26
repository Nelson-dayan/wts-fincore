try {
  process.loadEnvFile?.(".env");
} catch {}

import { chromium, type Page } from "playwright-core";
import AxeBuilder from "@axe-core/playwright";
import { connectDB } from "../src/lib/db/connect";
import { UserModel, CompanyModel } from "../src/lib/db/models";
import { seedTestData } from "./seed-test";
import mongoose from "mongoose";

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
  await page.waitForTimeout(800);
}

async function scan(page: Page, url: string) {
  await page.goto(`${BASE}${url}`, { waitUntil: "networkidle", timeout: 25_000 });
  await page.waitForTimeout(700);
  const res = await new AxeBuilder({ page }).analyze();
  console.log(`\n=== AXE ${url} (${res.violations.length} violations) ===`);
  for (const v of res.violations) {
    console.log(`  [${v.impact}] ${v.id} (${v.tags.filter((t) => t.startsWith("wcag")).join(",")}) - ${v.help}`);
    for (const n of v.nodes.slice(0, 3)) {
      console.log(`    target: ${JSON.stringify(n.target)} | html: ${n.html.slice(0, 140).replace(/\s+/g, " ")}`);
    }
  }
}

async function main() {
  await connectDB();
  const testEnv = await seedTestData();
  await UserModel.updateOne(
    { _id: testEnv.testAdmin._id },
    { $set: { companyIds: [testEnv.testCompanyA._id], primaryCompanyId: testEnv.testCompanyA._id, defaultCompanyId: testEnv.testCompanyA._id } }
  );
  await UserModel.updateOne(
    { _id: testEnv.testEmployee._id },
    { $set: { companyIds: [testEnv.testCompanyA._id], primaryCompanyId: testEnv.testCompanyA._id, defaultCompanyId: testEnv.testCompanyA._id } }
  );

  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  try {
    const anonCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const anonPage = await anonCtx.newPage();
    await scan(anonPage, "/login");
    await anonCtx.close();

    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    await loginViaUI(adminPage, testEnv.testAdmin.email, "TestPass123!");
    for (const u of ["/admin", "/admin/invoices", "/admin/payments", "/quotation/create"]) {
      await scan(adminPage, u);
    }
    await adminCtx.close();

    const empCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const empPage = await empCtx.newPage();
    await loginViaUI(empPage, testEnv.testEmployee.email, "TestPass123!");
    for (const u of ["/employee", "/employee/invoices", "/employee/payments"]) {
      await scan(empPage, u);
    }
    await empCtx.close();
  } finally {
    await browser.close();
    await UserModel.deleteMany({ email: { $in: [testEnv.testAdmin.email, testEnv.testEmployee.email] } });
    await CompanyModel.deleteMany({ _id: { $in: [testEnv.testCompanyA._id, testEnv.testCompanyB._id] } });
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
