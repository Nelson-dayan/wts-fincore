import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/lib/db/connect";
import { QuotationModel, ActivityLogModel, PurchaseOrderModel, CompanyModel } from "@/lib/db/models";
import { sanitizeText } from "@/lib/security/sanitize";
import { rateLimit } from "@/lib/rate-limit/memory";
import { getClientIpFromRequest } from "@/lib/security/client-ip";
import { generatePONumber } from "@/lib/services/business/purchase-order.service";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ip = getClientIpFromRequest(req);
    const rl = rateLimit(`public-quote-get:${ip}`, 60, 60 * 1000);
    if (!rl.ok) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429, headers: { "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)) } }
      );
    }

    const { id } = await params;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid quotation ID" }, { status: 400 });
    }

    await connectDB();
    const quotation = await QuotationModel.findById(id)
      .populate("companyId", "name code logoUrl taxId baseCurrency branding")
      .populate("projectId", "name code status")
      .lean();

    if (!quotation) {
      return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    }

    if (quotation.status === "draft") {
      return NextResponse.json({ error: "Quotation is not yet published" }, { status: 404 });
    }

    return NextResponse.json({ quotation });
  } catch (error: any) {
    console.error("Public Quotation GET error:", error);
    return NextResponse.json({ error: "Failed to fetch quotation" }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ip = getClientIpFromRequest(req);
    const rl = rateLimit(`public-quote-patch:${ip}`, 15, 60 * 1000);
    if (!rl.ok) {
      return NextResponse.json(
        { error: "Too many attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)) } }
      );
    }

    const { id } = await params;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid quotation ID" }, { status: 400 });
    }

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    const status = String(body?.status || "").trim();
    if (!["approved", "rejected"].includes(status)) {
      return NextResponse.json(
        { error: "Invalid status. Must be 'approved' or 'rejected'." },
        { status: 400 }
      );
    }

    await connectDB();
    const existing = await QuotationModel.findById(id);
    if (!existing) {
      return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    }

    if (existing.status === "draft") {
      return NextResponse.json(
        { error: "Quotation is not yet open for client response." },
        { status: 400 }
      );
    }

    if (existing.status !== "sent") {
      return NextResponse.json({
        success: true,
        message: `Quotation is already ${existing.status}.`,
        quotation: existing,
      });
    }

    // Sanitize and bound client input to prevent Stored XSS and payload flooding
    const rawNote = typeof body.clientNote === "string" ? body.clientNote.slice(0, 2000) : "";
    const rawContact = typeof body.clientContactName === "string" ? body.clientContactName.slice(0, 100) : "";
    const cleanNote = sanitizeText(rawNote).trim();
    const cleanContact = sanitizeText(rawContact).trim();

    const nextInternalNotes = cleanNote
      ? `${existing.internalNotes ? existing.internalNotes + "\n" : ""}Client Note (${cleanContact || "Client"}): ${cleanNote}`
      : existing.internalNotes;

    // Atomic update prevents race conditions under concurrent client response clicks
    const quotation = await QuotationModel.findOneAndUpdate(
      { _id: id, status: "sent" },
      { $set: { status, internalNotes: nextInternalNotes } },
      { returnDocument: "after" }
    );

    if (!quotation) {
      const latest = await QuotationModel.findById(id).lean();
      return NextResponse.json({
        success: true,
        message: `Quotation is already ${latest?.status || "processed"}.`,
        quotation: latest,
      });
    }

    // Log Activity with sanitized content
    await ActivityLogModel.create({
      companyId: quotation.companyId,
      action: status === "approved" ? "QUOTATION_APPROVED_BY_CLIENT" : "QUOTATION_REJECTED_BY_CLIENT",
      entityType: "Quotation",
      entityId: quotation._id.toString(),
      details: `Quotation ${quotation.quotationNumber} was ${status} by client ${cleanContact || "Client"}.`,
    });

    // Auto-generate client Purchase Order draft with standard unique sequence number if approved
    if (status === "approved") {
      const existingPO = await PurchaseOrderModel.findOne({ quotationId: quotation._id });
      if (!existingPO) {
        const company = await CompanyModel.findById(quotation.companyId).select("code").lean();
        const { poNumber } = await generatePONumber(
          String(quotation.createdBy),
          (company as any)?.code || "SDT",
          String(quotation.companyId)
        );

        await PurchaseOrderModel.create({
          poNumber,
          companyId: quotation.companyId,
          projectId: quotation.projectId,
          quotationId: quotation._id,
          type: "client",
          currency: quotation.currency || "AED",
          totalAmount: quotation.totals?.total ? String(quotation.totals.total) : "0",
          totalAmountBase: quotation.totals?.total ? String(quotation.totals.total) : "0",
          status: "active",
          createdBy: quotation.createdBy,
        });
      }
    }

    return NextResponse.json({
      success: true,
      message: `Quotation successfully ${status}.`,
      quotation,
    });
  } catch (error: any) {
    console.error("Public Quotation PATCH error:", error);
    return NextResponse.json({ error: "Failed to update quotation" }, { status: 500 });
  }
}
