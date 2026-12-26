import fs from "node:fs";
import path from "node:path";
import mongoose from "mongoose";

for (const envFile of [".env.local", ".env"]) {
  const full = path.join(process.cwd(), envFile);
  if (fs.existsSync(full)) {
    for (const line of fs.readFileSync(full, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
      }
    }
  }
}
import { connectDB } from "@/lib/db/connect";
import {
  AccountModel,
  ClientModel,
  CompanyModel,
  InvoiceModel,
  PaymentAllocationModel,
  PaymentModel,
  ProjectModel,
  UserModel,
} from "@/lib/db/models";
import { recordPayment, deletePayment } from "@/lib/services/business/payment.service";
import { convertCurrency, normalizeToBase, floatEquals } from "@/lib/services/finance/forex.engine";

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string, detail?: string) {
  if (cond) {
    console.log(`  PASS: ${name}`);
    passed++;
  } else {
    console.error(`  FAIL: ${name}${detail ? ` -> ${detail}` : ""}`);
    failed++;
  }
}

async function run() {
  await connectDB();
  const suffix = Date.now();

  let companyId: mongoose.Types.ObjectId | null = null;
  let userId: mongoose.Types.ObjectId | null = null;
  let clientId: mongoose.Types.ObjectId | null = null;
  let projectId: mongoose.Types.ObjectId | null = null;
  let accountAedId: mongoose.Types.ObjectId | null = null;
  let accountUsdId: mongoose.Types.ObjectId | null = null;
  let accountInrId: mongoose.Types.ObjectId | null = null;
  const createdInvoiceIds: mongoose.Types.ObjectId[] = [];
  const createdPaymentIds: mongoose.Types.ObjectId[] = [];

  try {
    const company = await CompanyModel.create({
      name: `FinLifecycle Co ${suffix}`,
      code: `FLC${suffix}`,
      baseCurrency: "AED",
      isActive: true,
    });
    companyId = company._id;

    const user = await UserModel.create({
      name: `FinLifecycle User ${suffix}`,
      email: `fin-lifecycle-${suffix}@example.test`,
      password: "not-a-real-hash-placeholder",
      role: "admin",
      isActive: true,
      companyId,
    });
    userId = user._id;

    const client = await ClientModel.create({
      name: `FinLifecycle Client ${suffix}`,
      email: `fin-client-${suffix}@example.test`,
      companyId,
      createdBy: userId,
    });
    clientId = client._id;

    const project = await ProjectModel.create({
      name: `FinLifecycle Project ${suffix}`,
      clientId,
      companyId,
      createdBy: userId,
    });
    projectId = project._id;

    const [accAed, accUsd, accInr] = await AccountModel.create([
      { name: `AED Treasury ${suffix}`, currency: "AED", companyId, balance: 0, type: "BANK", createdBy: userId },
      { name: `USD Treasury ${suffix}`, currency: "USD", companyId, balance: 0, type: "BANK", createdBy: userId },
      { name: `INR Treasury ${suffix}`, currency: "INR", companyId, balance: 0, type: "BANK", createdBy: userId },
    ]);
    accountAedId = accAed._id;
    accountUsdId = accUsd._id;
    accountInrId = accInr._id;

    const makeInvoice = async (opts: {
      status?: string;
      lifecycleStatus?: string;
      currency?: string;
      invoiceType?: "aed" | "usd";
      total?: number;
      dueDate?: Date;
      hidden?: boolean;
    }) => {
      const invNo = `INV-TEST-${suffix}-${createdInvoiceIds.length + 1}`;
      const inv = await InvoiceModel.create({
        invoiceNumber: invNo,
        companyId,
        invoiceType: opts.invoiceType ?? "aed",
        ...(opts.currency ? { currency: opts.currency } : {}),
        projectId,
        createdBy: userId,
        documentInfo: { date: new Date(), subject: "Test", title: "Invoice" },
        clientSnapshot: { id: clientId, name: "Client", email: "c@example.test" },
        companySnapshot: { name: "Company" },
        pages: [{ pageNumber: 1, items: [{ number: 1, name: "Service", quantity: 1, price: opts.total ?? 1000 }] }],
        totals: { subtotal: opts.total ?? 1000, tax: 0, total: opts.total ?? 1000 },
        totalAmountBase: opts.total ?? 1000,
        totalsCache: {
          totalReceivedBase: 0,
          totalFeesBase: 0,
          totalIntendedBase: opts.total ?? 1000,
          overpaidAmountBase: 0,
        },
        status: opts.status ?? "DRAFT",
        lifecycleStatus: opts.lifecycleStatus ?? (opts.hidden ? "DRAFT_HIDDEN" : "DRAFT_VISIBLE"),
        paymentStatus: "UNPAID",
        dueDate: opts.dueDate ?? new Date(Date.now() + 86400_000 * 7),
        extras: { _hiddenUntilSaved: Boolean(opts.hidden) },
      });
      createdInvoiceIds.push(inv._id);
      return inv;
    };

    console.log("\n=== PHASE 1: FINANCIAL LIFECYCLE TESTS ===");

    // 1. Draft invoice must reject payments
    const draftInv = await makeInvoice({ status: "DRAFT", total: 1000 });
    let draftRejected = false;
    try {
      await recordPayment({
        projectId: projectId!,
        clientId: clientId!,
        companyId: companyId!,
        accountId: accountAedId!,
        amount: 400,
        currency: "AED",
        exchangeRateToBase: 22.6,
        method: "BANK_TRANSFER",
        createdBy: userId!,
        allocations: [{ invoiceId: draftInv._id, amount: 400, rate: 1 }],
      });
    } catch (e: unknown) {
      draftRejected = e instanceof Error && e.message.includes("DRAFT");
    }
    assert(draftRejected, "DRAFT invoice rejects payment recording");
    const draftAllocs = await PaymentAllocationModel.countDocuments({ invoiceId: draftInv._id });
    assert(draftAllocs === 0, "DRAFT invoice has 0 allocations after rejection");

    // 2. Cancelled invoice must reject payments
    const cancelledInv = await makeInvoice({ status: "CANCELLED", lifecycleStatus: "CANCELLED", total: 1000 });
    let cancelledRejected = false;
    try {
      await recordPayment({
        projectId: projectId!,
        clientId: clientId!,
        companyId: companyId!,
        accountId: accountAedId!,
        amount: 400,
        currency: "AED",
        exchangeRateToBase: 22.6,
        method: "BANK_TRANSFER",
        createdBy: userId!,
        allocations: [{ invoiceId: cancelledInv._id, amount: 400, rate: 1 }],
      });
    } catch (e: unknown) {
      cancelledRejected = e instanceof Error && e.message.includes("CANCELLED");
    }
    assert(cancelledRejected, "CANCELLED invoice rejects payment recording");

    // 3. Finalized (SENT) invoice -> partial payment 400 AED -> PARTIAL
    const sentInv = await makeInvoice({ status: "SENT", lifecycleStatus: "FINALIZED", total: 1000 });
    const p1 = await recordPayment({
      projectId: projectId!,
      clientId: clientId!,
      companyId: companyId!,
      accountId: accountAedId!,
      amount: 400,
      currency: "AED",
      exchangeRateToBase: 22.6,
      method: "BANK_TRANSFER",
      referenceNumber: `REF1-${suffix}`,
      createdBy: userId!,
      allocations: [{ invoiceId: sentInv._id, amount: 400, rate: 1 }],
    });
    createdPaymentIds.push(new mongoose.Types.ObjectId(p1.paymentId));
    const invAfterP1 = await InvoiceModel.findById(sentInv._id).lean();
    assert(
      invAfterP1?.status === "PARTIAL" && invAfterP1?.paymentStatus === "PARTIAL" && invAfterP1?.lifecycleStatus === "FINALIZED",
      "400/1000 AED partial payment syncs status=PARTIAL, paymentStatus=PARTIAL, lifecycleStatus=FINALIZED",
      `got status=${invAfterP1?.status}, paymentStatus=${invAfterP1?.paymentStatus}, lifecycle=${invAfterP1?.lifecycleStatus}`
    );

    // 4. Remaining payment 600 AED -> PAID
    const p2 = await recordPayment({
      projectId: projectId!,
      clientId: clientId!,
      companyId: companyId!,
      accountId: accountAedId!,
      amount: 600,
      currency: "AED",
      exchangeRateToBase: 22.6,
      method: "BANK_TRANSFER",
      referenceNumber: `REF2-${suffix}`,
      createdBy: userId!,
      allocations: [{ invoiceId: sentInv._id, amount: 600, rate: 1 }],
    });
    createdPaymentIds.push(new mongoose.Types.ObjectId(p2.paymentId));
    const invAfterP2 = await InvoiceModel.findById(sentInv._id).lean();
    const totalReceivedBase = Number(invAfterP2?.totalsCache?.totalReceivedBase?.toString() ?? 0);
    assert(
      invAfterP2?.status === "PAID" && invAfterP2?.paymentStatus === "PAID" && Math.abs(totalReceivedBase - 22600) < 0.1,
      "600/1000 AED final payment syncs status=PAID, paymentStatus=PAID, totalReceivedBase=22600",
      `got status=${invAfterP2?.status}, paymentStatus=${invAfterP2?.paymentStatus}, receivedBase=${totalReceivedBase}`
    );

    // 5. Reversal of P2 -> reverts to PARTIAL; reversal of P1 -> reverts to SENT/UNPAID
    await deletePayment(p2.paymentId, String(userId));
    const invAfterVoidP2 = await InvoiceModel.findById(sentInv._id).lean();
    assert(
      invAfterVoidP2?.status === "PARTIAL" && invAfterVoidP2?.paymentStatus === "PARTIAL",
      "Voiding 600 AED payment reverts invoice to PARTIAL / PARTIAL"
    );

    await deletePayment(p1.paymentId, String(userId));
    const invAfterVoidP1 = await InvoiceModel.findById(sentInv._id).lean();
    const p1Doc = await PaymentModel.findById(p1.paymentId).lean();
    assert(
      invAfterVoidP1?.status === "SENT" && invAfterVoidP1?.paymentStatus === "UNPAID" && p1Doc?.status === "REFUNDED",
      "Voiding remaining 400 AED payment reverts invoice to SENT / UNPAID and marks Payment=REFUNDED"
    );

    // 6. Overdue invoice reversal -> OVERDUE / UNPAID
    const overdueInv = await makeInvoice({
      status: "OVERDUE",
      lifecycleStatus: "FINALIZED",
      total: 500,
      dueDate: new Date(Date.now() - 86400_000 * 5),
    });
    const pOver = await recordPayment({
      projectId: projectId!,
      clientId: clientId!,
      companyId: companyId!,
      accountId: accountAedId!,
      amount: 500,
      currency: "AED",
      exchangeRateToBase: 22.6,
      method: "CASH",
      createdBy: userId!,
      allocations: [{ invoiceId: overdueInv._id, amount: 500, rate: 1 }],
    });
    createdPaymentIds.push(new mongoose.Types.ObjectId(pOver.paymentId));
    await deletePayment(pOver.paymentId, String(userId));
    const invAfterOverdueVoid = await InvoiceModel.findById(overdueInv._id).lean();
    assert(
      invAfterOverdueVoid?.status === "OVERDUE" && invAfterOverdueVoid?.paymentStatus === "UNPAID",
      "Voiding payment on past-due invoice restores OVERDUE / UNPAID"
    );

    // 7. Overpayment tracking
    const overpayInv = await makeInvoice({ status: "SENT", lifecycleStatus: "FINALIZED", total: 1000 });
    const pOverpay = await recordPayment({
      projectId: projectId!,
      clientId: clientId!,
      companyId: companyId!,
      accountId: accountAedId!,
      amount: 1200,
      currency: "AED",
      exchangeRateToBase: 22.6,
      method: "BANK_TRANSFER",
      createdBy: userId!,
      allocations: [{ invoiceId: overpayInv._id, amount: 1200, rate: 1 }],
    });
    createdPaymentIds.push(new mongoose.Types.ObjectId(pOverpay.paymentId));
    const invOverpaid = await InvoiceModel.findById(overpayInv._id).lean();
    const overpaidBase = Number(invOverpaid?.totalsCache?.overpaidAmountBase?.toString() ?? 0);
    assert(
      invOverpaid?.status === "PAID" && invOverpaid?.paymentStatus === "PAID" && overpaidBase > 4000,
      "Overpayment records PAID and populates overpaidAmountBase"
    );

    // 8. Overallocation guard
    let overallocRejected = false;
    try {
      await recordPayment({
        projectId: projectId!,
        clientId: clientId!,
        companyId: companyId!,
        accountId: accountAedId!,
        amount: 500,
        currency: "AED",
        exchangeRateToBase: 22.6,
        method: "BANK_TRANSFER",
        createdBy: userId!,
        allocations: [{ invoiceId: overpayInv._id, amount: 600, rate: 1 }],
      });
    } catch (e: unknown) {
      overallocRejected = e instanceof Error && e.message.includes("Overallocation");
    }
    assert(overallocRejected, "Overallocation (> netBase) is rejected");

    console.log("\n=== PHASE 2: CURRENCY REGRESSION TESTS ===");

    // 1. AED, USD, INR direct normalization
    const aedNorm = normalizeToBase({ amount: 100, currency: "AED" });
    const usdNorm = normalizeToBase({ amount: 100, currency: "USD" });
    const inrNorm = normalizeToBase({ amount: 100, currency: "INR" });
    assert(aedNorm.amount > 2000 && usdNorm.amount > 8000 && floatEquals(inrNorm.amount, 100), "AED/USD/INR base normalization works");

    // 2. Missing currency fallback respects invoiceType ("usd" -> USD, "aed" -> AED)
    const missingCurUsdInv = await makeInvoice({ status: "SENT", lifecycleStatus: "FINALIZED", invoiceType: "usd", total: 100 });
    await InvoiceModel.updateOne({ _id: missingCurUsdInv._id }, { $unset: { currency: 1 } });
    const pUsdFallback = await recordPayment({
      projectId: projectId!,
      clientId: clientId!,
      companyId: companyId!,
      accountId: accountUsdId!,
      amount: 100,
      currency: "USD",
      exchangeRateToBase: 83.0,
      method: "WISE",
      createdBy: userId!,
      allocations: [{ invoiceId: missingCurUsdInv._id, amount: 100, rate: 1 }],
    });
    createdPaymentIds.push(new mongoose.Types.ObjectId(pUsdFallback.paymentId));
    const usdFallbackAlloc = await PaymentAllocationModel.findOne({ paymentId: pUsdFallback.paymentId }).lean();
    assert(
      usdFallbackAlloc?.allocatedCurrency === "USD" &&
        Math.abs(Number(usdFallbackAlloc?.allocatedAmountBase?.toString() ?? 0) - 8300) < 0.1,
      "Missing currency with invoiceType='usd' resolves to USD (8300 INR), NOT AED"
    );

    // 3. Missing exchange rate throws
    let missingRateRejected = false;
    try {
      convertCurrency({ amount: 100, fromCurrency: "XYZ", toCurrency: "INR" });
    } catch (e: unknown) {
      missingRateRejected = e instanceof Error && e.message.includes("Missing exchange rate");
    }
    assert(missingRateRejected, "Missing exchange rate mapping throws explicit error");

    // 4. Mixed-currency allocation (USD payment -> AED invoice) + historical snapshot
    const aedInvForMixed = await makeInvoice({ status: "SENT", lifecycleStatus: "FINALIZED", currency: "AED", invoiceType: "aed", total: 367 });
    const pMixed = await recordPayment({
      projectId: projectId!,
      clientId: clientId!,
      companyId: companyId!,
      accountId: accountUsdId!,
      amount: 100,
      currency: "USD",
      exchangeRateToBase: 83.0, // historical snapshot rate
      method: "STRIPE",
      createdBy: userId!,
      allocations: [{ invoiceId: aedInvForMixed._id, amount: 367, rate: 3.67 }],
    });
    createdPaymentIds.push(new mongoose.Types.ObjectId(pMixed.paymentId));
    const mixedAlloc = await PaymentAllocationModel.findOne({ paymentId: pMixed.paymentId }).lean();
    const mixedInv = await InvoiceModel.findById(aedInvForMixed._id).lean();
    assert(
      mixedInv?.status === "PAID" &&
        mixedInv?.paymentStatus === "PAID" &&
        mixedAlloc?.allocatedCurrency === "AED" &&
        Math.abs(Number(mixedAlloc?.allocatedAmountBase?.toString() ?? 0) - 8300) < 0.1,
      "Mixed-currency USD->AED allocation reconciles base INR (8300) and marks invoice PAID"
    );

    // 5. INR invoice paid in INR
    const inrInv = await makeInvoice({ status: "SENT", lifecycleStatus: "FINALIZED", currency: "INR", invoiceType: "aed", total: 5000 });
    const pInr = await recordPayment({
      projectId: projectId!,
      clientId: clientId!,
      companyId: companyId!,
      accountId: accountInrId!,
      amount: 5000,
      currency: "INR",
      exchangeRateToBase: 1,
      method: "UPI",
      createdBy: userId!,
      allocations: [{ invoiceId: inrInv._id, amount: 5000, rate: 1 }],
    });
    createdPaymentIds.push(new mongoose.Types.ObjectId(pInr.paymentId));
    const inrInvAfter = await InvoiceModel.findById(inrInv._id).lean();
    assert(
      inrInvAfter?.status === "PAID" &&
        inrInvAfter?.paymentStatus === "PAID" &&
        Math.abs(Number(inrInvAfter?.totalsCache?.totalReceivedBase?.toString() ?? 0) - 5000) < 0.1,
      "INR invoice paid via UPI reconciles 1:1 to 5000 INR and marks PAID"
    );

    console.log(`\nSummary: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    if (createdPaymentIds.length > 0) {
      await PaymentAllocationModel.deleteMany({ paymentId: { $in: createdPaymentIds } });
      await PaymentModel.deleteMany({ _id: { $in: createdPaymentIds } });
    }
    if (createdInvoiceIds.length > 0) {
      await PaymentAllocationModel.deleteMany({ invoiceId: { $in: createdInvoiceIds } });
      await InvoiceModel.deleteMany({ _id: { $in: createdInvoiceIds } });
    }
    if (accountAedId || accountUsdId || accountInrId) {
      await AccountModel.deleteMany({ _id: { $in: [accountAedId, accountUsdId, accountInrId].filter(Boolean) } });
    }
    if (projectId) await ProjectModel.deleteOne({ _id: projectId });
    if (clientId) await ClientModel.deleteOne({ _id: clientId });
    if (userId) await UserModel.deleteOne({ _id: userId });
    if (companyId) await CompanyModel.deleteOne({ _id: companyId });
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
