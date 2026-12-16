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
    await connectDB();
    const body = await req.json();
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

    if (body.name !== undefined) updates.name = sanitizeText(String(body.name).trim());
    if (body.code !== undefined) updates.code = String(body.code).trim().toUpperCase();
    if (body.kind !== undefined) updates.kind = body.kind;
    if (body.address !== undefined) updates.address = sanitizeText(String(body.address));
    if (body.contactName !== undefined) updates.contactName = sanitizeText(String(body.contactName));
    if (body.email !== undefined) updates.email = String(body.email).toLowerCase();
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
    if (body.website !== undefined) updates.website = String(body.website);
    if (body.taxId !== undefined) updates.taxId = String(body.taxId);
    if (body.baseCurrency !== undefined) updates.baseCurrency = String(body.baseCurrency);
    if (body.isPrimary !== undefined) updates.isPrimary = Boolean(body.isPrimary);

    const currentBranding = current?.branding || {};
    const bodyBranding = body.branding || {};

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
