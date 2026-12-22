import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { authErrorResponse } from "@/lib/api/route-auth";
import { connectDB } from "@/lib/db/connect";
import { CompanyModel, UserModel } from "@/lib/db/models";
import { logActivity } from "@/lib/services/activity/log-activity.service";
import { sanitizeText } from "@/lib/security/sanitize";
import { validatePhoneNumber } from "@/lib/security/phone-validation";
import { getUserAccessInfo } from "@/lib/auth/user-company-access";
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

export async function GET() {
  try {
    const session = await requireRole(["admin", "employee"]);
    await connectDB();

    const userAccess = await getUserAccessInfo(session.user.id, session.user.role);

    const query: Record<string, any> = { deletedAt: null };
    if (!userAccess.isSuperAdmin) {
      query._id = { $in: userAccess.assignedCompanyIds };
    }

    const companies = await CompanyModel.find(query)
      .populate("parentCompanyId", "name code kind")
      .sort({ updatedAt: -1 })
      .lean();

    return NextResponse.json({ items: companies });
  } catch (error) {
    return authErrorResponse(error, "Failed to fetch companies");
  }
}

export async function POST(req: Request) {
  try {
    const session = await requireRole(["admin"]);
    const rlRes = enforceApiRateLimit(req, "admin-companies-post", session.user.id, 30, 60 * 1000);
    if (rlRes) return rlRes;
    await connectDB();

    const userAccess = await getUserAccessInfo(session.user.id, session.user.role);
    let body: Record<string, any>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }

    const nameRes = validateSafeString(body.name, {
      label: "Company name",
      required: true,
      minLength: 2,
      maxLength: 150,
      pattern: SAFE_TEXT_PATTERNS.businessName,
      patternMessage: "Company name contains unsupported characters.",
    });
    if (!nameRes.valid) {
      return NextResponse.json({ error: nameRes.error, message: nameRes.error }, { status: 400 });
    }
    const name = sanitizeText(nameRes.value!);

    const codeRes = validateCodeField(body.code, {
      label: "Company code",
      required: false,
      minLength: 2,
      maxLength: 20,
    });
    if (!codeRes.valid) {
      return NextResponse.json({ error: codeRes.error, message: codeRes.error }, { status: 400 });
    }
    let code = codeRes.value || "";

    const kindRes = validateEnumField(
      body.kind,
      ["holding", "operating", "branch", "division"] as const,
      { label: "Entity kind", defaultValue: "operating", lowercase: true }
    );
    if (!kindRes.valid) {
      return NextResponse.json({ error: kindRes.error, message: kindRes.error }, { status: 400 });
    }
    const kind = kindRes.value!;

    const parentRes = validateObjectIdField(body.parentCompanyId, {
      label: "Parent company ID",
      required: false,
    });
    if (!parentRes.valid) {
      return NextResponse.json({ error: parentRes.error, message: parentRes.error }, { status: 400 });
    }
    const parentCompanyId = parentRes.value ?? null;

    if (!userAccess.isSuperAdmin) {
      if (body.isPrimary === true) {
        return NextResponse.json({ error: "Only Super Admin can designate a primary company." }, { status: 403 });
      }
      if (!parentCompanyId || !userAccess.assignedCompanyIds.includes(parentCompanyId)) {
        return NextResponse.json(
          { error: "Standard Admins can only create branch or division entities under their assigned parent company." },
          { status: 403 }
        );
      }
      if (kind === "holding") {
        return NextResponse.json({ error: "Only Super Admin can create holding company entities." }, { status: 403 });
      }
    }

    // Auto-generate code if missing
    if (!code) {
      code = name
        .replace(/[^A-Za-z0-9]/g, "")
        .substring(0, 4)
        .toUpperCase();
      if (!code) code = "COMP";
    }

    // Check duplicate code
    const existingCode = await CompanyModel.findOne({ code, deletedAt: null }).lean();
    if (existingCode) {
      code = `${code}${Math.floor(10 + Math.random() * 90)}`;
    }

    let validatedPhone = "";
    if (body.phone !== undefined && body.phone !== null && String(body.phone).trim() !== "") {
      const phoneRes = validatePhoneNumber(body.phone, { required: false });
      if (!phoneRes.valid) {
        return NextResponse.json({ message: phoneRes.error || "Invalid phone number." }, { status: 400 });
      }
      validatedPhone = phoneRes.normalized || "";
    }

    const addressRes = validateSafeString(body.address, { label: "Address", maxLength: 500 });
    if (!addressRes.valid) {
      return NextResponse.json({ error: addressRes.error, message: addressRes.error }, { status: 400 });
    }
    const contactNameRes = validateSafeString(body.contactName, {
      label: "Contact name",
      maxLength: 100,
      pattern: SAFE_TEXT_PATTERNS.personName,
      patternMessage: "Contact name may only contain letters, spaces, dots, apostrophes, and hyphens.",
    });
    if (!contactNameRes.valid) {
      return NextResponse.json({ error: contactNameRes.error, message: contactNameRes.error }, { status: 400 });
    }
    const emailRes = validateEmailField(body.email, { label: "Company email", required: false });
    if (!emailRes.valid) {
      return NextResponse.json({ error: emailRes.error, message: emailRes.error }, { status: 400 });
    }
    const websiteRes = validateUrlField(body.website, { label: "Website", required: false });
    if (!websiteRes.valid) {
      return NextResponse.json({ error: websiteRes.error, message: websiteRes.error }, { status: 400 });
    }
    const taxIdRes = validateSafeString(body.taxId, {
      label: "Tax ID",
      maxLength: 50,
      pattern: SAFE_TEXT_PATTERNS.taxId,
      patternMessage: "Tax ID may only contain letters, numbers, spaces, hyphens, and slashes.",
    });
    if (!taxIdRes.valid) {
      return NextResponse.json({ error: taxIdRes.error, message: taxIdRes.error }, { status: 400 });
    }
    const currencyRes = validateCurrencyField(body.baseCurrency, {
      label: "Base currency",
      defaultCurrency: "AED",
    });
    if (!currencyRes.valid) {
      return NextResponse.json({ error: currencyRes.error, message: currencyRes.error }, { status: 400 });
    }
    const footerRes = validateSafeString(body.branding?.invoiceFooter, {
      label: "Invoice footer",
      maxLength: 1000,
    });
    if (!footerRes.valid) {
      return NextResponse.json({ error: footerRes.error, message: footerRes.error }, { status: 400 });
    }
    const bankRes = validateSafeString(body.branding?.bankDetailsText, {
      label: "Bank details",
      maxLength: 1000,
    });
    if (!bankRes.valid) {
      return NextResponse.json({ error: bankRes.error, message: bankRes.error }, { status: 400 });
    }
    const logoUrl = String(body.branding?.logoUrl || body.logoText || "").trim();
    const signatureUrl = String(body.branding?.signatureUrl || body.signatureText || "").trim();
    const companySealUrl = String(body.branding?.companySealUrl || "").trim();
    for (const [label, img] of [
      ["Company logo", logoUrl],
      ["Authorized signature", signatureUrl],
      ["Company seal", companySealUrl],
    ] as const) {
      if (img) {
        const imgCheck = validateServerImageSrc(img);
        if (!imgCheck.valid) {
          return NextResponse.json({ error: `${label}: ${imgCheck.error}`, message: `${label}: ${imgCheck.error}` }, { status: 400 });
        }
      }
    }

    const invoicePrefixRes = validateCodeField(body.branding?.invoicePrefix || `${code}-INV`, {
      label: "Invoice prefix",
      maxLength: 20,
    });
    const quotationPrefixRes = validateCodeField(body.branding?.quotationPrefix || `${code}-QT`, {
      label: "Quotation prefix",
      maxLength: 20,
    });
    const poPrefixRes = validateCodeField(body.branding?.poPrefix || `${code}-PO`, {
      label: "PO prefix",
      maxLength: 20,
    });
    for (const prefixCheck of [invoicePrefixRes, quotationPrefixRes, poPrefixRes]) {
      if (!prefixCheck.valid) {
        return NextResponse.json({ error: prefixCheck.error, message: prefixCheck.error }, { status: 400 });
      }
    }

    const company = await CompanyModel.create({
      name,
      code,
      kind,
      parentCompanyId,
      address: sanitizeText(addressRes.value || ""),
      contactName: sanitizeText(contactNameRes.value || ""),
      email: emailRes.value || "",
      phone: validatedPhone,
      website: websiteRes.value || "",
      taxId: taxIdRes.value || "",
      baseCurrency: currencyRes.value!,
      supportedCurrencies: Array.isArray(body.supportedCurrencies)
        ? body.supportedCurrencies
            .map((c: unknown) => validateCurrencyField(c, { required: true }))
            .filter((r): r is { valid: true; value: string } => r.valid && Boolean(r.value))
            .map((r) => r.value)
        : [currencyRes.value!],
      branding: {
        logoUrl,
        logoText: logoUrl,
        signatureUrl,
        signatureText: signatureUrl,
        companySealUrl,
        invoicePrefix: invoicePrefixRes.value!,
        quotationPrefix: quotationPrefixRes.value!,
        poPrefix: poPrefixRes.value!,
        invoiceFooter: sanitizeText(footerRes.value || ""),
        bankDetailsText: sanitizeText(bankRes.value || ""),
      },
      logoText: logoUrl,
      signatureText: signatureUrl,
      isActive: true,
      isPrimary: body.isPrimary === true,
    });

    // If marked primary, unset other primary flags
    if (body.isPrimary === true) {
      await CompanyModel.updateMany({ _id: { $ne: company._id } }, { $set: { isPrimary: false } });
    }

    if (!userAccess.isSuperAdmin) {
      await UserModel.findByIdAndUpdate(session.user.id, {
        $addToSet: { companyIds: company._id },
      });
    }

    await logActivity({
      userId: session.user.id,
      action: "created_company",
      entityType: "company",
      entityId: String(company._id),
      message: `Created company ${name} (${code})`,
    });

    return NextResponse.json({ item: company });
  } catch (error) {
    return authErrorResponse(error, "Failed to create company");
  }
}
