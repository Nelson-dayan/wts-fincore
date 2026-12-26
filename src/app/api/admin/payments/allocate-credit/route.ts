import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { requireRole } from "@/lib/auth/require-role";
import { connectDB } from "@/lib/db/connect";
import { PaymentModel, PaymentAllocationModel, InvoiceModel } from "@/lib/db/models";
import { allocate } from "@/lib/services/finance/allocation.engine";
import { decimalToNumber } from "@/lib/services/business/money";
import { convertToBase } from "@/lib/services/finance/exchange.engine";
import { authorizeResource } from "@/lib/auth/authorization";
import { enforceApiRateLimit } from "@/lib/rate-limit/api-rate-limit";
import { validateNumberField, validateObjectIdField } from "@/lib/security/input-validation";

export async function POST(req: Request) {
  try {
    await connectDB();

    const body = await req.json();
    const paymentIdRes = validateObjectIdField(body?.paymentId, { label: "Payment ID", required: true });
    if (!paymentIdRes.valid) return NextResponse.json({ message: paymentIdRes.error }, { status: 400 });
    const invoiceIdRes = validateObjectIdField(body?.invoiceId, { label: "Invoice ID", required: true });
    if (!invoiceIdRes.valid) return NextResponse.json({ message: invoiceIdRes.error }, { status: 400 });
    const amountRes = validateNumberField(body?.amount, { label: "Amount", required: true, min: 0.01 });
    if (!amountRes.valid) return NextResponse.json({ message: amountRes.error }, { status: 400 });

    const paymentId = paymentIdRes.value!;
    const invoiceId = invoiceIdRes.value!;
    const amount = amountRes.value!;

    // 1. Fetch Payment & Invoice
    const payment = await PaymentModel.findOne({ _id: paymentId, isDeleted: { $ne: true } });
    if (!payment) {
      return NextResponse.json({ message: "Payment not found" }, { status: 404 });
    }

    const invoice = await InvoiceModel.findOne({ _id: invoiceId, isDeleted: { $ne: true } });
    if (!invoice) {
      return NextResponse.json({ message: "Invoice not found" }, { status: 404 });
    }
    if (
      invoice.status === "DRAFT" ||
      invoice.lifecycleStatus === "DRAFT_HIDDEN" ||
      invoice.lifecycleStatus === "DRAFT_VISIBLE"
    ) {
      return NextResponse.json(
        { message: `Cannot allocate payment to a DRAFT invoice (${invoice.invoiceNumber}). Finalize or send the invoice first.` },
        { status: 400 }
      );
    }
    if (
      invoice.status === "CANCELLED" ||
      invoice.lifecycleStatus === "CANCELLED" ||
      invoice.lifecycleStatus === "ARCHIVED"
    ) {
      return NextResponse.json(
        { message: `Cannot allocate payment to a ${invoice.status} invoice (${invoice.invoiceNumber}).` },
        { status: 400 }
      );
    }

    const paymentCompanyId = payment.companyId ? String(payment.companyId) : undefined;
    const invoiceCompanyId = (invoice as any).companyId ? String((invoice as any).companyId) : undefined;
    if (paymentCompanyId && invoiceCompanyId && paymentCompanyId !== invoiceCompanyId) {
      return NextResponse.json({ message: "Cannot allocate payment across different companies" }, { status: 400 });
    }

    const auth = await authorizeResource({
      permission: "payments.create",
      companyId: invoiceCompanyId || paymentCompanyId,
      projectId: invoice.projectId ? String(invoice.projectId) : undefined,
    });

    if (!auth.authorized) {
      return NextResponse.json({ message: auth.reason || "Forbidden", code: auth.code }, { status: 403 });
    }

    const session = auth.session;
    const rlRes = enforceApiRateLimit(req, "admin-allocate-credit", session.user.id, 40, 60 * 1000);
    if (rlRes) return rlRes;

    // 2. Verify that this client matches
    if (String(payment.clientId) !== String(invoice.clientSnapshot?.id || (invoice as any).clientId)) {
      return NextResponse.json({ message: "Client mismatch between payment and invoice" }, { status: 400 });
    }

    // 3. Compute available credit on this payment
    const allocations = await PaymentAllocationModel.find({ paymentId });
    const totalAllocatedBase = allocations.reduce((sum, a) => sum + decimalToNumber(a.allocatedAmountBase), 0);
    const paymentAmountBase = decimalToNumber(payment.amountBase);
    const availableCreditBase = Math.max(0, paymentAmountBase - totalAllocatedBase);

    // 4. Calculate requested allocation base (INR)
    // Rate to convert Invoice Currency to Base INR
    // If invoice doesn't specify, we use exchangeRateToBase or static rate
    const invCurrency = String(invoice.currency || (invoice as any).invoiceType || "AED").toUpperCase();
    const invoiceRateToBase = decimalToNumber((invoice as any).totalsCache?.totalIntendedBase) / decimalToNumber((invoice.totals as any)?.total || 1) || 1.0;
    
    const requestedAllocationBase = convertToBase(amount, invoiceRateToBase);

    // Safety check with a 0.05 currency rounding tolerance
    if (requestedAllocationBase - availableCreditBase > 0.05) {
      return NextResponse.json({
        message: `Insufficient credit on this payment. Available: ₹${availableCreditBase.toFixed(2)}, Requested: ₹${requestedAllocationBase.toFixed(2)}`
      }, { status: 400 });
    }

    // 5. Establish conversion rate from payment currency to invoice currency
    const payCurrency = String(payment.currency).toUpperCase();
    const rateUsed = decimalToNumber(payment.exchangeRateToBase) > 0 
      ? (invoiceRateToBase / decimalToNumber(payment.exchangeRateToBase)) 
      : 1.0;

    // 6. Execute atomic allocation transaction
    const dbSession = await mongoose.startSession();
    dbSession.startTransaction();
    try {
      await allocate(
        paymentId,
        invoiceId,
        amount,
        rateUsed,
        invoiceRateToBase,
        session.user.id,
        dbSession
      );
      await dbSession.commitTransaction();
    } catch (txError) {
      await dbSession.abortTransaction();
      throw txError;
    } finally {
      await dbSession.endSession();
    }

    return NextResponse.json({
      success: true,
      message: "Credit allocated successfully"
    });
  } catch (error) {
    console.error("CREDIT ALLOCATION ERROR:", error);
    return NextResponse.json({ message: "Failed to allocate credit" }, { status: 500 });
  }
}
