import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { authErrorResponse } from "@/lib/api/route-auth";
import { connectDB } from "@/lib/db/connect";
import { CompanyModel } from "@/lib/db/models";
import { logActivity } from "@/lib/services/activity/log-activity.service";
import { isImageSrc } from "@/lib/utils/is-image-src";
import { authorizeResource } from "@/lib/auth/authorization";
import { sanitizeText } from "@/lib/security/sanitize";
import { validatePhoneNumber } from "@/lib/security/phone-validation";
import { enforceApiRateLimit } from "@/lib/rate-limit/api-rate-limit";
import { validateServerImageSrc } from "@/lib/security/image-upload-validation";
import {
  SAFE_TEXT_PATTERNS,
  validateCodeField,
  validateCurrencyField,
  validateEmailField,
  validateEnumField,
  validateObjectIdField,
  validateSafeString,
  validateUrlField,
} from "@/lib/security/input-validation";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ companyId: string }> }
) {
  try {
    await connectDB();
    const { companyId } = await params;

    const auth = await authorizeResource({
      permission: "company.view",
      companyId,
    });
    if (!auth.authorized) {
      return authErrorResponse({ message: auth.reason, code: auth.code }, "Access denied");
    }

    const company = await CompanyModel.findOne({ _id: companyId, deletedAt: null })
      .populate("parentCompanyId", "name code kind")
      .lean();

    if (!company) {
      return NextResponse.json({ error: "Company not found" }, { status: 404 });
    }

    return NextResponse.json({ item: company });
  } catch (error) {
    return authErrorResponse(error, "Failed to fetch company");
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ companyId: string }> }
) {
  try {
    await connectDB();
    const { companyId } = await params;

    const auth = await authorizeResource({
      permission: "company.edit",
      companyId,
    });
    if (!auth.authorized) {
      return authErrorResponse({ message: auth.reason, code: auth.code }, "Access denied");
    }
    const session = auth.context;
    const rlRes = enforceApiRateLimit(req, "admin-companies-patch", session.userId, 30, 60 * 1000);
    if (rlRes) return rlRes;

    let body: Record<string, any>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }

    const current = await CompanyModel.findOne({ _id: companyId, deletedAt: null });
    if (!current) {
      return NextResponse.json({ error: "Company not found" }, { status: 404 });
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
      if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
      updates.name = sanitizeText(r.value!);
    }
    if (body.code !== undefined) {
      const r = validateCodeField(body.code, { label: "Company code", required: true, minLength: 2, maxLength: 20 });
      if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
      updates.code = r.value!;
    }
    if (body.kind !== undefined) {
      const r = validateEnumField(body.kind, ["holding", "operating", "branch", "division"] as const, {
        label: "Entity kind",
        required: true,
        lowercase: true,
      });
      if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
      updates.kind = r.value!;
    }
    if (body.parentCompanyId !== undefined) {
      const r = validateObjectIdField(body.parentCompanyId, { label: "Parent company ID", required: false });
      if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
      updates.parentCompanyId = r.value ?? null;
    }
    if (body.address !== undefined) {
      const r = validateSafeString(body.address, { label: "Address", maxLength: 500 });
      if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
      updates.address = sanitizeText(r.value || "");
    }
    if (body.contactName !== undefined) {
      const r = validateSafeString(body.contactName, {
        label: "Contact name",
        maxLength: 100,
        pattern: SAFE_TEXT_PATTERNS.personName,
      });
      if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
      updates.contactName = sanitizeText(r.value || "");
    }
    if (body.email !== undefined) {
      const r = validateEmailField(body.email, { label: "Company email", required: false });
      if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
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
      if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
      updates.website = r.value || "";
    }
    if (body.taxId !== undefined) {
      const r = validateSafeString(body.taxId, {
        label: "Tax ID",
        maxLength: 50,
        pattern: SAFE_TEXT_PATTERNS.taxId,
      });
      if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
      updates.taxId = r.value || "";
    }
    if (body.baseCurrency !== undefined) {
      const r = validateCurrencyField(body.baseCurrency, { label: "Base currency", required: true });
      if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
      updates.baseCurrency = r.value!;
    }
    if (body.supportedCurrencies !== undefined) {
      if (!Array.isArray(body.supportedCurrencies)) {
        return NextResponse.json({ error: "supportedCurrencies must be an array" }, { status: 400 });
      }
      const parsedCurrencies: string[] = [];
      for (const cur of body.supportedCurrencies) {
        const r = validateCurrencyField(cur, { label: "Supported currency", required: true });
        if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
        parsedCurrencies.push(r.value!);
      }
      updates.supportedCurrencies = parsedCurrencies;
    }
    if (body.isActive !== undefined) updates.isActive = Boolean(body.isActive);
    if (body.isPrimary !== undefined) updates.isPrimary = Boolean(body.isPrimary);

    if (body.branding && typeof body.branding === "object") {
      if (body.branding.invoiceFooter !== undefined) {
        const r = validateSafeString(body.branding.invoiceFooter, { label: "Invoice footer", maxLength: 1000 });
        if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
      }
      if (body.branding.bankDetailsText !== undefined) {
        const r = validateSafeString(body.branding.bankDetailsText, { label: "Bank details", maxLength: 1000 });
        if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
      }
      for (const [k, label] of [
        ["invoicePrefix", "Invoice prefix"],
        ["quotationPrefix", "Quotation prefix"],
        ["poPrefix", "PO prefix"],
      ] as const) {
        if (body.branding[k] !== undefined) {
          const r = validateCodeField(body.branding[k], { label, maxLength: 20 });
          if (!r.valid) return NextResponse.json({ error: r.error, message: r.error }, { status: 400 });
        }
      }
      for (const [k, label] of [
        ["logoUrl", "Company logo"],
        ["signatureUrl", "Authorized signature"],
        ["companySealUrl", "Company seal"],
      ] as const) {
        if (typeof body.branding[k] === "string" && body.branding[k].trim()) {
          const imgCheck = validateServerImageSrc(body.branding[k].trim());
          if (!imgCheck.valid) {
            return NextResponse.json({ error: `${label}: ${imgCheck.error}`, message: `${label}: ${imgCheck.error}` }, { status: 400 });
          }
        }
      }
    }

    if (body.branding) {
      updates.branding = {
        ...(current.branding || {}),
        ...body.branding,
        // Sanitize free-text branding fields after spread to override any injected values
        invoiceFooter: sanitizeText(String(body.branding.invoiceFooter ?? current.branding?.invoiceFooter ?? "")),
        bankDetailsText: sanitizeText(String(body.branding.bankDetailsText ?? current.branding?.bankDetailsText ?? "")),
      };

      // Resolve logo image: prioritize valid image sources
      const rawLogoCandidates = [
        body.branding.logoUrl,
        body.branding.logoText,
        body.logoText,
      ];
      const logoImg = rawLogoCandidates.find((c) => typeof c === "string" && isImageSrc(c));

      if (logoImg) {
        updates.branding.logoUrl = logoImg;
        updates.branding.logoText = logoImg;
        updates.logoText = logoImg;
      } else if (body.branding.logoUrl !== undefined) {
        updates.branding.logoUrl = String(body.branding.logoUrl);
        if (isImageSrc(current.logoText) && !isImageSrc(body.branding.logoUrl)) {
          // Keep base64 image in logoText if body doesn't supply a new image
          updates.branding.logoUrl = current.logoText;
        }
      }

      // Resolve signature image: prioritize valid image sources
      const rawSigCandidates = [
        body.branding.signatureUrl,
        body.branding.signatureText,
        body.signatureText,
      ];
      const sigImg = rawSigCandidates.find((c) => typeof c === "string" && isImageSrc(c));

      if (sigImg) {
        updates.branding.signatureUrl = sigImg;
        updates.branding.signatureText = sigImg;
        updates.signatureText = sigImg;
      } else if (body.branding.signatureUrl !== undefined) {
        updates.branding.signatureUrl = String(body.branding.signatureUrl);
        if (isImageSrc(current.signatureText) && !isImageSrc(body.branding.signatureUrl)) {
          updates.branding.signatureUrl = current.signatureText;
        }
      }
    }
    if (body.logoText !== undefined && isImageSrc(body.logoText)) updates.logoText = String(body.logoText);
    if (body.signatureText !== undefined && isImageSrc(body.signatureText)) updates.signatureText = String(body.signatureText);

    const updated = await CompanyModel.findByIdAndUpdate(
      companyId,
      { $set: updates },
      { returnDocument: "after" }
    ).lean();

    if (body.isPrimary === true) {
      await CompanyModel.updateMany({ _id: { $ne: companyId } }, { $set: { isPrimary: false } });
    }

    await logActivity({
      userId: session.userId,
      action: "updated_company",
      entityType: "company",
      entityId: companyId,
      message: `Updated company details for ${updated?.name || companyId}`,
    });

    return NextResponse.json({ item: updated });
  } catch (error) {
    return authErrorResponse(error, "Failed to update company");
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ companyId: string }> }
) {
  try {
    await connectDB();
    const { companyId } = await params;

    const auth = await authorizeResource({
      permission: "company.delete",
      companyId,
    });
    if (!auth.authorized) {
      return authErrorResponse({ message: auth.reason, code: auth.code }, "Access denied");
    }
    const session = auth.context;

    const company = await CompanyModel.findById(companyId);
    if (!company) {
      return NextResponse.json({ error: "Company not found" }, { status: 404 });
    }

    // Perform soft delete
    company.isActive = false;
    company.deletedAt = new Date();
    company.deletedBy = session.userId as any;
    await company.save();

    await logActivity({
      userId: session.userId,
      action: "deleted_company",
      entityType: "company",
      entityId: companyId,
      message: `Soft deleted company ${company.name}`,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return authErrorResponse(error, "Failed to delete company");
  }
}
