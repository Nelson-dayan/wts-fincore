import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { connectDB } from "@/lib/db/connect";
import { CompanyModel, QuotationModel } from "@/lib/db/models";
import { authErrorResponse } from "@/lib/api/route-auth";
import { logActivity } from "@/lib/services/activity/log-activity.service";
import { isImageSrc } from "@/lib/utils/is-image-src";
import { CompanyHierarchyService } from "@/lib/services/business/company-hierarchy.service";
import { sanitizeText } from "@/lib/security/sanitize";
import { validatePhoneNumber } from "@/lib/security/phone-validation";
import { validateServerImageSrc } from "@/lib/security/image-upload-validation";
import { enforceApiRateLimit } from "@/lib/rate-limit/api-rate-limit";
import {
  SAFE_TEXT_PATTERNS,
  validateCodeField,
  validateCurrencyField,
  validateEmailField,
  validateEnumField,
  validateSafeString,
  validateUrlField,
} from "@/lib/security/input-validation";

import { resolveAuthCompanyContext } from "@/lib/auth/company-context";

export async function GET(req: Request) {
  try {
    const session = await requireRole(["admin", "employee"]);
    await connectDB();

    const url = new URL(req.url);
    const targetCompanyId = req.headers.get("x-company-id") || url.searchParams.get("companyId");
    const scopeMode = (req.headers.get("x-scope-mode") || url.searchParams.get("scopeMode")) as "single" | "group" || "single";

    const companyContext = await resolveAuthCompanyContext(session.user, targetCompanyId, scopeMode);
    const resolvedCompanyId = companyContext.activeCompanyId;

    const item = await CompanyModel.findById(resolvedCompanyId).lean();
    const quotationCount = resolvedCompanyId
      ? await QuotationModel.countDocuments({ companyId: resolvedCompanyId, deletedAt: null })
      : 0;
    const nextQuotationSeq = quotationCount + 1;

    return NextResponse.json({ item, context: companyContext, quotationCount, nextQuotationSeq });
  } catch (error) {
    return authErrorResponse(error, "Failed to load company settings");
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await requireRole(["admin"]);
    const rlRes = enforceApiRateLimit(req, "admin-company-patch", session.user.id, 30, 60 * 1000);
    if (rlRes) return rlRes;
    await connectDB();
    let body: Record<string, any>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ message: "Invalid JSON payload" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "Request body must be a JSON object" }, { status: 400 });
    }
    const url = new URL(req.url);

    const targetCompanyId = body._id || body.companyId || req.headers.get("x-company-id") || url.searchParams.get("companyId");
    const companyContext = await resolveAuthCompanyContext(session.user, targetCompanyId, "single");
    const companyId = companyContext.activeCompanyId;

    if (!companyContext.allowedCompanyIds.includes(companyId)) {
      return NextResponse.json({ message: "Unauthorized company selection" }, { status: 403 });
    }

    const current = await CompanyModel.findById(companyId).lean();

    if (!current) {
      return NextResponse.json({ message: "Company entity not found" }, { status: 404 });
    }

    const updates: Record<string, any> = {};

    if (body.name !== undefined) {
      const r = validateSafeString(body.name, {
        label: "Company name",
        required: true,
        minLength: 2,
        maxLength: 150,
        pattern: SAFE_TEXT_PATTERNS.businessName,
      });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      updates.name = sanitizeText(r.value!);
    }
    if (body.code !== undefined) {
      const r = validateCodeField(body.code, { label: "Company code", required: true, minLength: 2, maxLength: 20 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      updates.code = r.value!;
    }
    if (body.kind !== undefined) {
      const r = validateEnumField(body.kind, ["holding", "operating", "branch", "division"] as const, {
        label: "Entity kind",
        required: true,
        lowercase: true,
      });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      updates.kind = r.value!;
    }
    if (body.address !== undefined) {
      const r = validateSafeString(body.address, { label: "Address", maxLength: 500 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      updates.address = sanitizeText(r.value || "");
    }
    if (body.contactName !== undefined) {
      const r = validateSafeString(body.contactName, {
        label: "Contact name",
        maxLength: 100,
        pattern: SAFE_TEXT_PATTERNS.personName,
      });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      updates.contactName = sanitizeText(r.value || "");
    }
    if (body.email !== undefined) {
      const r = validateEmailField(body.email, { label: "Company email", required: false });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      updates.email = r.value || "";
    }
    if (body.phone !== undefined) {
      if (body.phone !== null && String(body.phone).trim() !== "") {
        const phoneRes = validatePhoneNumber(body.phone, { required: false });
        if (!phoneRes.valid) {
          return NextResponse.json({ message: phoneRes.error || "Invalid phone number." }, { status: 400 });
        }
        updates.phone = phoneRes.normalized || "";
      } else {
        updates.phone = "";
      }
    }
    if (body.website !== undefined) {
      const r = validateUrlField(body.website, { label: "Website", required: false });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      updates.website = r.value || "";
    }
    if (body.taxId !== undefined) {
      const r = validateSafeString(body.taxId, {
        label: "Tax ID",
        maxLength: 50,
        pattern: SAFE_TEXT_PATTERNS.taxId,
      });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      updates.taxId = r.value || "";
    }
    if (body.baseCurrency !== undefined) {
      const r = validateCurrencyField(body.baseCurrency, { label: "Base currency", required: true });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      updates.baseCurrency = r.value!;
    }
    if (body.isPrimary !== undefined) updates.isPrimary = Boolean(body.isPrimary);

    const currentBranding = current?.branding || {};
    const bodyBranding = body.branding || {};

    for (const [val, label] of [
      [bodyBranding.invoiceFooter ?? body.invoiceFooter, "Invoice footer"],
      [bodyBranding.bankDetailsText ?? body.bankDetailsText, "Bank details"],
    ] as const) {
      if (val !== undefined) {
        const r = validateSafeString(val, { label, maxLength: 1000 });
        if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      }
    }
    for (const [val, label] of [
      [bodyBranding.invoicePrefix ?? body.invoicePrefix, "Invoice prefix"],
      [bodyBranding.quotationPrefix ?? body.quotationPrefix, "Quotation prefix"],
      [bodyBranding.poPrefix ?? body.poPrefix, "PO prefix"],
    ] as const) {
      if (val !== undefined) {
        const r = validateCodeField(val, { label, maxLength: 20 });
        if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      }
    }

    // Resolve Logo Image
    const rawLogoCandidates = [
      bodyBranding.logoUrl,
      bodyBranding.logoText,
      body.logoUrl,
      body.logoText,
    ];
    const logoImg = rawLogoCandidates.find((c) => typeof c === "string" && isImageSrc(c));

    // Resolve Signature Image
    const rawSigCandidates = [
      bodyBranding.signatureUrl,
      bodyBranding.signatureText,
      body.signatureUrl,
      body.signatureText,
    ];
    const sigImg = rawSigCandidates.find((c) => typeof c === "string" && isImageSrc(c));

    const finalLogo = logoImg ?? bodyBranding.logoUrl ?? body.logoUrl ?? (isImageSrc(current?.logoText) ? current?.logoText : currentBranding.logoUrl) ?? "";
    const finalSig = sigImg ?? bodyBranding.signatureUrl ?? body.signatureUrl ?? (isImageSrc(current?.signatureText) ? current?.signatureText : currentBranding.signatureUrl) ?? "";
    const finalSeal = bodyBranding.companySealUrl ?? body.companySealUrl ?? currentBranding.companySealUrl ?? "";

    for (const [field, val] of [
      ["Company logo", finalLogo],
      ["Authorized signature", finalSig],
      ["Company stamp/seal", finalSeal],
    ] as const) {
      const check = validateServerImageSrc(val);
      if (!check.valid) {
        return NextResponse.json(
          { message: `${field}: ${check.error || "Invalid image."}` },
          { status: 400 }
        );
      }
    }

    updates.logoText = finalLogo;
    updates.signatureText = finalSig;

    updates.branding = {
      ...currentBranding,
      ...bodyBranding,
      logoUrl: finalLogo,
      logoText: finalLogo,
      signatureUrl: finalSig,
      signatureText: finalSig,
      companySealUrl: finalSeal,
      invoicePrefix: bodyBranding.invoicePrefix ?? body.invoicePrefix ?? currentBranding.invoicePrefix ?? `${updates.code || current?.code || "INV"}-INV`,
      quotationPrefix: bodyBranding.quotationPrefix ?? body.quotationPrefix ?? currentBranding.quotationPrefix ?? `${updates.code || current?.code || "QT"}-QT`,
      poPrefix: bodyBranding.poPrefix ?? body.poPrefix ?? currentBranding.poPrefix ?? `${updates.code || current?.code || "PO"}-PO`,
      invoiceFooter: sanitizeText(bodyBranding.invoiceFooter ?? body.invoiceFooter ?? currentBranding.invoiceFooter ?? ""),
      bankDetailsText: sanitizeText(bodyBranding.bankDetailsText ?? body.bankDetailsText ?? currentBranding.bankDetailsText ?? ""),
    };

    const updated = await CompanyModel.findByIdAndUpdate(
      companyId,
      { $set: updates },
      { returnDocument: "after", runValidators: true }
    ).lean();

    await logActivity({
      userId: session.user.id,
      action: "updated_company_settings",
      entityType: "company",
      entityId: String(companyId),
      message: `Updated company settings for ${updated?.name || updates.name || "company"}`,
    });

    return NextResponse.json({ item: updated });
  } catch (error) {
    return authErrorResponse(error, "Failed to update company settings");
  }
}
