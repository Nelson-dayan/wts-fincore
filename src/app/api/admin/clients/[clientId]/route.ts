import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db/connect";
import { ClientModel, ProjectModel } from "@/lib/db/models";
import { authErrorResponse } from "@/lib/api/route-auth";
import { logActivity } from "@/lib/services/activity/log-activity.service";
import { sanitizeText } from "@/lib/security/sanitize";
import { validatePhoneNumber } from "@/lib/security/phone-validation";
import { validateServerImageSrc } from "@/lib/security/image-upload-validation";
import { authorizeResource } from "@/lib/auth/authorization";
import {
  SAFE_TEXT_PATTERNS,
  validateCurrencyField,
  validateEmailField,
  validateSafeString,
  validateUrlField,
} from "@/lib/security/input-validation";

interface RouteCtx {
  params: Promise<{ clientId: string }>;
}

export async function PATCH(req: Request, ctx: RouteCtx) {
  try {
    await connectDB();
    const { clientId } = await ctx.params;

    const existingClient = await ClientModel.findOne({ _id: clientId, deletedAt: null }).select("companyId").lean();
    if (!existingClient) {
      return NextResponse.json({ message: "Client not found" }, { status: 404 });
    }

    const auth = await authorizeResource({
      permission: "clients.edit",
      companyId: existingClient.companyId ? String(existingClient.companyId) : undefined,
      clientId,
    });
    if (!auth.authorized) {
      return authErrorResponse({ message: auth.reason, code: auth.code }, "Access denied");
    }
    const session = auth.context;
    const body = (await req.json()) as {
      name?: string;
      company?: string;
      website?: string;
      address?: string;
      email?: string;
      phone?: string;
      clientLogoText?: string;
      clientSignatureText?: string;
      taxId?: string;
      currency?: string;
      paymentTerms?: string;
      notes?: string;
      billingAddress?: string;
      shippingAddress?: string;
      country?: string;
      state?: string;
      city?: string;
      zipCode?: string;
    };

    const $set: Record<string, unknown> = {};
    if (body.name !== undefined) {
      const r = validateSafeString(body.name, { label: "Name", required: true, minLength: 2, maxLength: 100, pattern: SAFE_TEXT_PATTERNS.personName });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.name = sanitizeText(r.value!);
    }
    if (body.company !== undefined) {
      const r = validateSafeString(body.company, { label: "Company", required: true, minLength: 2, maxLength: 150, pattern: SAFE_TEXT_PATTERNS.businessName });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.company = sanitizeText(r.value!);
    }
    if (body.website !== undefined) {
      const r = validateUrlField(body.website, { label: "Website", required: false });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.website = r.value || "";
    }
    if (body.address !== undefined) {
      const r = validateSafeString(body.address, { label: "Address", required: true, minLength: 2, maxLength: 500 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.address = sanitizeText(r.value!);
    }
    if (body.email !== undefined) {
      const r = validateEmailField(body.email, { label: "Email", required: true });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.email = r.value!;
    }
    if (body.phone !== undefined) {
      const rawPhone = String(body.phone).trim();
      if (rawPhone !== "") {
        const phoneCheck = validatePhoneNumber(rawPhone, { required: false });
        if (!phoneCheck.valid) {
          return NextResponse.json({ message: phoneCheck.error || "Invalid phone number format." }, { status: 400 });
        }
        $set.phone = phoneCheck.normalized;
      } else {
        $set.phone = "";
      }
    }
    if (body.clientLogoText !== undefined) {
      const t = sanitizeText(body.clientLogoText).trim();
      if (t.startsWith("data:") || t.includes("://") || t.startsWith("/")) {
        const imgCheck = validateServerImageSrc(t);
        if (!imgCheck.valid) {
          return NextResponse.json(
            { message: `Client logo: ${imgCheck.error || "Invalid image."}` },
            { status: 400 }
          );
        }
      }
      $set.clientLogoText = t;
      $set.clientLogoUrl = t;
    }
    if (body.clientSignatureText !== undefined) {
      const s = sanitizeText(body.clientSignatureText).trim();
      if (s.startsWith("data:") || s.includes("://") || s.startsWith("/")) {
        const imgCheck = validateServerImageSrc(s);
        if (!imgCheck.valid) {
          return NextResponse.json(
            { message: `Client signature: ${imgCheck.error || "Invalid image."}` },
            { status: 400 }
          );
        }
      }
      $set.clientSignatureText = s;
    }
    if (body.taxId !== undefined) {
      const r = validateSafeString(body.taxId, { label: "Tax ID", maxLength: 50, pattern: SAFE_TEXT_PATTERNS.taxId });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.taxId = r.value || "";
    }
    if (body.currency !== undefined) {
      const r = validateCurrencyField(body.currency, { label: "Currency", required: false });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      if (r.value) $set.currency = r.value;
    }
    if (body.paymentTerms !== undefined) {
      const r = validateSafeString(body.paymentTerms, { label: "Payment terms", maxLength: 200 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.paymentTerms = sanitizeText(r.value || "");
    }
    if (body.notes !== undefined) {
      const r = validateSafeString(body.notes, { label: "Notes", maxLength: 2000 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.notes = sanitizeText(r.value || "");
    }
    if (body.billingAddress !== undefined) {
      const r = validateSafeString(body.billingAddress, { label: "Billing address", maxLength: 500 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.billingAddress = sanitizeText(r.value || "");
    }
    if (body.shippingAddress !== undefined) {
      const r = validateSafeString(body.shippingAddress, { label: "Shipping address", maxLength: 500 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.shippingAddress = sanitizeText(r.value || "");
    }
    if (body.country !== undefined) {
      const r = validateSafeString(body.country, { label: "Country", maxLength: 100 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.country = sanitizeText(r.value || "");
    }
    if (body.state !== undefined) {
      const r = validateSafeString(body.state, { label: "State", maxLength: 100 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.state = sanitizeText(r.value || "");
    }
    if (body.city !== undefined) {
      const r = validateSafeString(body.city, { label: "City", maxLength: 100 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.city = sanitizeText(r.value || "");
    }
    if (body.zipCode !== undefined) {
      const r = validateSafeString(body.zipCode, { label: "ZIP code", maxLength: 20 });
      if (!r.valid) return NextResponse.json({ message: r.error }, { status: 400 });
      $set.zipCode = sanitizeText(r.value || "");
    }

    const updated = await ClientModel.findByIdAndUpdate(
      clientId,
      { $set },
      { returnDocument: "after" }
    ).lean();

    if (!updated) {
      return NextResponse.json({ message: "Client not found" }, { status: 404 });
    }

    await logActivity({
      userId: session.userId,
      action: "updated_client",
      entityType: "client",
      entityId: String(updated._id),
      message: `Updated client ${updated.name}`,
    });

    return NextResponse.json({ item: updated });
  } catch (error) {
    return authErrorResponse(error, "Failed to update client");
  }
}

export async function DELETE(_req: Request, ctx: RouteCtx) {
  try {
    await connectDB();
    const { clientId } = await ctx.params;

    const existingClient = await ClientModel.findOne({ _id: clientId, deletedAt: null }).select("companyId").lean();
    if (!existingClient) {
      return NextResponse.json({ message: "Client not found" }, { status: 404 });
    }

    const auth = await authorizeResource({
      permission: "clients.delete",
      companyId: existingClient.companyId ? String(existingClient.companyId) : undefined,
      clientId,
    });
    if (!auth.authorized) {
      return authErrorResponse({ message: auth.reason, code: auth.code }, "Access denied");
    }
    const session = auth.context;

    const linkedProjectCount = await ProjectModel.countDocuments({ clientId });
    if (linkedProjectCount > 0) {
      return NextResponse.json(
        {
          message:
            "Client cannot be deleted because it has linked projects. Remove projects first.",
        },
        { status: 400 }
      );
    }
    const deleted = await ClientModel.findByIdAndUpdate(
      clientId,
      {
        $set: {
          deletedAt: new Date(),
          deletedBy: session.userId,
          status: "INACTIVE",
        },
      },
      { returnDocument: "after" }
    ).lean();
    if (!deleted) {
      return NextResponse.json({ message: "Client not found" }, { status: 404 });
    }

    await logActivity({
      userId: session.userId,
      action: "deleted_client",
      entityType: "client",
      entityId: String(deleted._id),
      message: `Soft-deleted client ${deleted.name}`,
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    return authErrorResponse(error, "Failed to delete client");
  }
}
