import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db/connect";
import { ContactModel } from "@/lib/db/models";
import { authorizeResource } from "@/lib/auth/authorization";
import { authErrorResponse } from "@/lib/api/route-auth";
import { deleteContact, getContactById, updateContact } from "@/lib/services/business/contact.service";
import { validatePhoneNumber } from "@/lib/security/phone-validation";
import { sanitizeText } from "@/lib/security/sanitize";
import { enforceApiRateLimit } from "@/lib/rate-limit/api-rate-limit";
import {
  SAFE_TEXT_PATTERNS,
  validateEmailField,
  validateEnumField,
  validateObjectIdField,
  validateSafeString,
} from "@/lib/security/input-validation";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ contactId: string }> }
) {
  try {
    await connectDB();
    const { contactId } = await params;

    const contact = await ContactModel.findById(contactId).select("companyId").lean();
    if (!contact) {
      return NextResponse.json({ message: "Contact not found" }, { status: 404 });
    }

    const auth = await authorizeResource({
      permission: "clients.view",
      companyId: contact.companyId ? String(contact.companyId) : undefined,
    });
    if (!auth.authorized) {
      return authErrorResponse({ message: auth.reason, code: auth.code }, "Access denied");
    }

    const item = await getContactById(contactId);
    if (!item) {
      return NextResponse.json({ message: "Contact not found" }, { status: 404 });
    }
    return NextResponse.json({ item });
  } catch (error) {
    return authErrorResponse(error, "Failed to get contact");
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ contactId: string }> }
) {
  try {
    await connectDB();
    const { contactId } = await params;

    const contact = await ContactModel.findById(contactId).select("companyId").lean();
    if (!contact) {
      return NextResponse.json({ message: "Contact not found" }, { status: 404 });
    }

    const auth = await authorizeResource({
      permission: "clients.edit",
      companyId: contact.companyId ? String(contact.companyId) : undefined,
    });
    if (!auth.authorized) {
      return authErrorResponse({ message: auth.reason, code: auth.code }, "Access denied");
    }

    const rlRes = enforceApiRateLimit(req, "admin-contacts-put", auth.session.user.id, 40, 60 * 1000);
    if (rlRes) return rlRes;

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ message: "Invalid JSON payload" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "Request body must be a JSON object" }, { status: 400 });
    }

    let clientId: string | null | undefined = undefined;
    if (body.clientId !== undefined) {
      const r = validateObjectIdField(body.clientId, { label: "Client ID", required: false });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      clientId = r.value ?? null;
    }

    let firstName: string | undefined = undefined;
    if (body.firstName !== undefined) {
      const r = validateSafeString(body.firstName, {
        label: "First name",
        required: true,
        minLength: 1,
        maxLength: 80,
        pattern: SAFE_TEXT_PATTERNS.personName,
      });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      firstName = sanitizeText(r.value!);
    }

    let lastName: string | undefined = undefined;
    if (body.lastName !== undefined) {
      const r = validateSafeString(body.lastName, {
        label: "Last name",
        maxLength: 80,
        pattern: SAFE_TEXT_PATTERNS.personName,
      });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      lastName = sanitizeText(r.value || "");
    }

    let email: string | undefined = undefined;
    if (body.email !== undefined) {
      const r = validateEmailField(body.email, { label: "Email", required: false });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      email = r.value || "";
    }

    let jobTitle: string | undefined = undefined;
    if (body.jobTitle !== undefined) {
      const r = validateSafeString(body.jobTitle, { label: "Job title", maxLength: 100 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      jobTitle = sanitizeText(r.value || "");
    }

    let department: string | undefined = undefined;
    if (body.department !== undefined) {
      const r = validateSafeString(body.department, { label: "Department", maxLength: 100 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      department = sanitizeText(r.value || "");
    }

    let notes: string | undefined = undefined;
    if (body.notes !== undefined) {
      const r = validateSafeString(body.notes, { label: "Notes", maxLength: 1000 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      notes = sanitizeText(r.value || "");
    }

    let status: "ACTIVE" | "INACTIVE" | undefined = undefined;
    if (body.status !== undefined) {
      const r = validateEnumField(body.status, ["ACTIVE", "INACTIVE"] as const, { label: "Status" });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      status = r.value;
    }

    let phone: string | undefined = undefined;
    if (body.phone !== undefined) {
      if (body.phone !== null && String(body.phone).trim() !== "") {
        const phoneRes = validatePhoneNumber(body.phone, { required: false });
        if (!phoneRes.valid) {
          return NextResponse.json({ message: phoneRes.error || "Invalid phone number." }, { status: 400 });
        }
        phone = phoneRes.normalized || "";
      } else {
        phone = "";
      }
    }

    let alternatePhone: string | undefined = undefined;
    if (body.alternatePhone !== undefined) {
      if (body.alternatePhone !== null && String(body.alternatePhone).trim() !== "") {
        const altRes = validatePhoneNumber(body.alternatePhone, { required: false });
        if (!altRes.valid) {
          return NextResponse.json({ message: altRes.error || "Invalid alternate phone number." }, { status: 400 });
        }
        alternatePhone = altRes.normalized || "";
      } else {
        alternatePhone = "";
      }
    }

    const updated = await updateContact(contactId, {
      clientId,
      firstName,
      lastName,
      email,
      phone,
      alternatePhone,
      jobTitle,
      department,
      notes,
      status,
    });

    if (!updated) {
      return NextResponse.json({ message: "Contact not found" }, { status: 404 });
    }

    return NextResponse.json({ item: updated });
  } catch (error) {
    return authErrorResponse(error, "Failed to update contact");
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ contactId: string }> }
) {
  try {
    await connectDB();
    const { contactId } = await params;

    const contact = await ContactModel.findById(contactId).select("companyId").lean();
    if (!contact) {
      return NextResponse.json({ message: "Contact not found" }, { status: 404 });
    }

    const auth = await authorizeResource({
      permission: "clients.edit",
      companyId: contact.companyId ? String(contact.companyId) : undefined,
    });
    if (!auth.authorized) {
      return authErrorResponse({ message: auth.reason, code: auth.code }, "Access denied");
    }

    const success = await deleteContact(contactId);
    if (!success) {
      return NextResponse.json({ message: "Contact not found or already deleted" }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    return authErrorResponse(error, "Failed to delete contact");
  }
}
