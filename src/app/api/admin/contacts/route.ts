import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { authErrorResponse } from "@/lib/api/route-auth";
import { parseSearch } from "@/lib/api/pagination";
import { createContact, listContacts } from "@/lib/services/business/contact.service";
import { sanitizeText } from "@/lib/security/sanitize";
import { validatePhoneNumber } from "@/lib/security/phone-validation";
import { resolveAuthCompanyContext } from "@/lib/auth/company-context";
import { enforceApiRateLimit } from "@/lib/rate-limit/api-rate-limit";
import {
  SAFE_TEXT_PATTERNS,
  validateEmailField,
  validateEnumField,
  validateObjectIdField,
  validateSafeString,
} from "@/lib/security/input-validation";

export async function GET(req: Request) {
  try {
    const session = await requireRole(["admin", "employee"]);
    const url = new URL(req.url);
    const targetCompanyId = req.headers.get("x-company-id") || url.searchParams.get("companyId") || undefined;
    const scopeMode = (req.headers.get("x-scope-mode") || url.searchParams.get("scopeMode")) as "single" | "group" || "single";
    const companyContext = await resolveAuthCompanyContext(session.user, targetCompanyId, scopeMode);

    const clientId = url.searchParams.get("clientId") || undefined;
    const q = parseSearch(url.searchParams) || undefined;
    const status = (url.searchParams.get("status") as "ACTIVE" | "INACTIVE") || undefined;

    const items = await listContacts({
      companyIds: companyContext.allowedCompanyIds,
      clientId,
      q,
      status,
    });
    return NextResponse.json({ items });
  } catch (error) {
    return authErrorResponse(error, "Failed to list contacts");
  }
}

export async function POST(req: Request) {
  try {
    const session = await requireRole(["admin", "employee"]);
    const rlRes = enforceApiRateLimit(req, "admin-contacts-post", session.user.id, 40, 60 * 1000);
    if (rlRes) return rlRes;
    const body = await req.json();

    const firstRes = validateSafeString(body.firstName, {
      label: "First name",
      required: true,
      minLength: 1,
      maxLength: 80,
      pattern: SAFE_TEXT_PATTERNS.personName,
    });
    if (!firstRes.valid) return NextResponse.json({ message: firstRes.error }, { status: 400 });
    const lastRes = validateSafeString(body.lastName, {
      label: "Last name",
      required: true,
      minLength: 1,
      maxLength: 80,
      pattern: SAFE_TEXT_PATTERNS.personName,
    });
    if (!lastRes.valid) return NextResponse.json({ message: lastRes.error }, { status: 400 });
    const emailRes = validateEmailField(body.email, { label: "Email", required: false });
    if (!emailRes.valid) return NextResponse.json({ message: emailRes.error }, { status: 400 });
    const jobRes = validateSafeString(body.jobTitle, { label: "Job title", maxLength: 100 });
    if (!jobRes.valid) return NextResponse.json({ message: jobRes.error }, { status: 400 });
    const deptRes = validateSafeString(body.department, { label: "Department", maxLength: 100 });
    if (!deptRes.valid) return NextResponse.json({ message: deptRes.error }, { status: 400 });
    const notesRes = validateSafeString(body.notes, { label: "Notes", maxLength: 1000 });
    if (!notesRes.valid) return NextResponse.json({ message: notesRes.error }, { status: 400 });
    const clientIdRes = validateObjectIdField(body.clientId, { label: "Client ID", required: false });
    if (!clientIdRes.valid) return NextResponse.json({ message: clientIdRes.error }, { status: 400 });
    const statusRes = validateEnumField(body.status, ["ACTIVE", "INACTIVE"] as const, {
      label: "Status",
      defaultValue: "ACTIVE",
    });
    if (!statusRes.valid) return NextResponse.json({ message: statusRes.error }, { status: 400 });

    const firstName = sanitizeText(firstRes.value!);
    const lastName = sanitizeText(lastRes.value!);

    if (body.phone !== undefined && body.phone !== null && String(body.phone).trim() !== "") {
      const phoneRes = validatePhoneNumber(body.phone, { required: false });
      if (!phoneRes.valid) {
        return NextResponse.json({ message: phoneRes.error || "Invalid phone number." }, { status: 400 });
      }
    }

    if (body.alternatePhone !== undefined && body.alternatePhone !== null && String(body.alternatePhone).trim() !== "") {
      const altRes = validatePhoneNumber(body.alternatePhone, { required: false });
      if (!altRes.valid) {
        return NextResponse.json({ message: altRes.error || "Invalid alternate phone number." }, { status: 400 });
      }
    }

    const targetCompanyId = body.companyId || req.headers.get("x-company-id");
    const companyContext = await resolveAuthCompanyContext(session.user, targetCompanyId, "single");
    const effectiveCompanyId = companyContext.activeCompanyId;

    if (!companyContext.allowedCompanyIds.includes(effectiveCompanyId)) {
      return NextResponse.json({ message: "Unauthorized company selection" }, { status: 403 });
    }

    const contact = await createContact({
      companyId: effectiveCompanyId,
      clientId: clientIdRes.value ?? null,
      firstName,
      lastName,
      email: emailRes.value || "",
      phone: body.phone ? String(body.phone).trim() : "",
      alternatePhone: body.alternatePhone ? String(body.alternatePhone).trim() : "",
      jobTitle: sanitizeText(jobRes.value || ""),
      department: sanitizeText(deptRes.value || ""),
      notes: sanitizeText(notesRes.value || ""),
      status: statusRes.value!,
      createdBy: session.user.id,
    });

    return NextResponse.json({ item: contact }, { status: 201 });
  } catch (error) {
    return authErrorResponse(error, "Failed to create contact");
  }
}
