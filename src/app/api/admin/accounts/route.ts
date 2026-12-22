import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { connectDB } from "@/lib/db/connect";
import { AccountModel, CompanyModel } from "@/lib/db/models";
import { authErrorResponse } from "@/lib/api/route-auth";
import { resolveAuthCompanyContext } from "@/lib/auth/company-context";
import { sanitizeText } from "@/lib/security/sanitize";
import { enforceApiRateLimit } from "@/lib/rate-limit/api-rate-limit";
import { SAFE_TEXT_PATTERNS, validateSafeString } from "@/lib/security/input-validation";
import { SUPPORTED_CURRENCY_VALUES } from "@/lib/constants/finance";

export async function GET(req: Request) {
  try {
    const session = await requireRole(["admin", "employee"]);
    await connectDB();
    
    const url = new URL(req.url);
    const targetCompanyId = req.headers.get("x-company-id") || url.searchParams.get("companyId") || undefined;
    const requestedScopeMode = (req.headers.get("x-scope-mode") || url.searchParams.get("scopeMode")) as "single" | "group" || "single";

    const companyContext = await resolveAuthCompanyContext(session.user, targetCompanyId, requestedScopeMode);

    const items = await AccountModel.find({
      isActive: true,
      companyId: { $in: companyContext.allowedCompanyIds },
    })
      .sort({ isPrimary: -1, name: 1 })
      .lean();
    
    // Convert Mongoose Decimal128 to numbers
    const sanitizedItems = JSON.parse(JSON.stringify(items), (key, value) => {
      if (value && typeof value === 'object' && value.$numberDecimal) {
        return parseFloat(value.$numberDecimal);
      }
      return value;
    });

    return NextResponse.json({ items: sanitizedItems });
  } catch (error) {
    return authErrorResponse(error, "Failed to load accounts");
  }
}

export async function POST(req: Request) {
  try {
    const session = await requireRole(["admin"]);
    await connectDB();
    const body = await req.json();
    
    const targetCompanyId = body.companyId || req.headers.get("x-company-id") || undefined;
    const companyContext = await resolveAuthCompanyContext(session.user, targetCompanyId, "single");

    const effectiveCompanyId = body.companyId || companyContext.activeCompanyId;
    if (!companyContext.allowedCompanyIds.includes(String(effectiveCompanyId))) {
      return NextResponse.json(
        { message: "Target company is outside your authorized operating scope." },
        { status: 403 }
      );
    }
    
    // 1. Validate Account Name
    const nameRes = validateSafeString(body.name, {
      label: "Account name",
      required: true,
      minLength: 2,
      maxLength: 100,
      pattern: SAFE_TEXT_PATTERNS.businessName,
    });
    if (!nameRes.valid) {
      return NextResponse.json({ message: nameRes.error }, { status: 400 });
    }
    const name = sanitizeText(nameRes.value!);

    const providerRes = validateSafeString(body.provider, { label: "Provider", maxLength: 100 });
    if (!providerRes.valid) {
      return NextResponse.json({ message: providerRes.error }, { status: 400 });
    }
    const maskedRes = validateSafeString(body.accountNumberMasked, { label: "Account number", maxLength: 40 });
    if (!maskedRes.valid) {
      return NextResponse.json({ message: maskedRes.error }, { status: 400 });
    }

    // 2. Validate Type
    const validTypes = ["BANK", "GATEWAY", "CASH", "CRYPTO"];
    const type = String(body.type || "").trim().toUpperCase();
    if (!validTypes.includes(type)) {
      return NextResponse.json(
        { message: `Invalid account type. Must be one of: ${validTypes.join(", ")}.` },
        { status: 400 }
      );
    }

    // 3. Validate Currency
    const currency = String(body.currency || "").trim().toUpperCase();
    if (!SUPPORTED_CURRENCY_VALUES.includes(currency as any)) {
      return NextResponse.json(
        { message: `Invalid currency. Supported currencies: ${SUPPORTED_CURRENCY_VALUES.join(", ")}.` },
        { status: 400 }
      );
    }

    // 4. Validate Opening Balance (Finding #05 - Business Logic: Negative Opening Balance)
    const rawOpening = body.openingBalance !== undefined ? Number(body.openingBalance) : 0;
    if (typeof rawOpening !== "number" || isNaN(rawOpening) || !isFinite(rawOpening) || rawOpening < 0) {
      return NextResponse.json(
        { message: "Opening balance cannot be negative. Please enter a valid non-negative number (0 or greater)." },
        { status: 400 }
      );
    }

    // Parity enforcement: currentBalance on creation must strictly equal openingBalance
    if (body.currentBalance !== undefined) {
      const rawCurrent = Number(body.currentBalance);
      if (typeof rawCurrent !== "number" || isNaN(rawCurrent) || !isFinite(rawCurrent) || rawCurrent < 0) {
        return NextResponse.json(
          { message: "Current balance cannot be negative." },
          { status: 400 }
        );
      }
      if (Math.abs(rawCurrent - rawOpening) > 0.0001) {
        return NextResponse.json(
          { message: "Initial current balance must equal opening balance upon account creation." },
          { status: 400 }
        );
      }
    }

    const openingBalance = Math.round(rawOpening * 100) / 100;
    const currentBalance = openingBalance;

    if (body.isPrimary) {
      await AccountModel.updateMany(
        { companyId: effectiveCompanyId, isPrimary: true },
        { isPrimary: false }
      );
    }
    
    const item = await AccountModel.create({
      name,
      currency,
      type,
      provider: sanitizeText(providerRes.value || ""),
      accountNumberMasked: sanitizeText(maskedRes.value || ""),
      openingBalance,
      currentBalance,
      isPrimary: Boolean(body.isPrimary),
      companyId: effectiveCompanyId,
      createdBy: session.user.id,
    });
    return NextResponse.json({ item }, { status: 201 });
  } catch (error) {
    return authErrorResponse(error, "Failed to create account");
  }
}
