import { NextResponse } from "next/server";
import { Types } from "mongoose";
import { connectDB } from "@/lib/db/connect";
import { UserModel, CompanyModel } from "@/lib/db/models";
import { requireSession } from "@/lib/auth/require-role";
import { apiSuccess, apiError, standardAuthError } from "@/lib/api/standard-response";
import { logActivity } from "@/lib/services/activity/log-activity.service";
import { hashPassword, verifyPassword, validatePasswordComplexity } from "@/lib/auth/password";
import { normalizePhoneInput } from "@/lib/register/validate";
import { validatePhoneNumber } from "@/lib/security/phone-validation";
import { getUserAccessInfo } from "@/lib/auth/user-company-access";
import { revokeAllUserSessions } from "@/lib/auth/session-revocation";
import { enforceApiRateLimit } from "@/lib/rate-limit/api-rate-limit";
import { validateServerImageSrc } from "@/lib/security/image-upload-validation";
import {
  SAFE_TEXT_PATTERNS,
  findUnexpectedFields,
  validateObjectIdField,
  validateSafeString,
} from "@/lib/security/input-validation";

export async function GET() {
  try {
    const session = await requireSession();
    await connectDB();

    const user = await UserModel.findById(session.user.id)
      .select("_id name email role phone phoneNumber signatureUrl defaultCompanyId companyMemberships isActive createdAt updatedAt")
      .lean();

    if (!user) {
      return apiError("User not found", 404);
    }

    const accessInfo = await getUserAccessInfo(session.user.id, user.role);

    // Fetch details for companies the user has access to
    const companies = await CompanyModel.find({
      _id: { $in: accessInfo.allowedCompanyIds.map((id) => new Types.ObjectId(id)) },
      isActive: true,
      deletedAt: null,
    })
      .select("_id name code baseCurrency isPrimary kind")
      .lean();

    return apiSuccess({
      user: {
        id: user._id.toString(),
        name: user.name || "",
        email: user.email,
        role: user.role,
        phone: user.phone || user.phoneNumber || "",
        signatureUrl: user.signatureUrl || "",
        defaultCompanyId: user.defaultCompanyId ? user.defaultCompanyId.toString() : null,
        companyMemberships: user.companyMemberships || [],
        isActive: user.isActive,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
      companies: companies.map((c) => ({
        _id: c._id.toString(),
        name: c.name,
        code: c.code,
        baseCurrency: c.baseCurrency,
        isPrimary: Boolean(c.isPrimary),
        kind: c.kind,
      })),
      isSuperAdmin: accessInfo.isSuperAdmin,
    });
  } catch (error) {
    return standardAuthError(error, "Failed to load user profile");
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await requireSession();
    const rlRes = enforceApiRateLimit(req, "user-profile-patch", session.user.id, 30, 60 * 1000);
    if (rlRes) return rlRes;
    await connectDB();

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return apiError("Invalid JSON payload", 400);
    }
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return apiError("Request body must be a JSON object", 400);
    }

    const unexpected = findUnexpectedFields(rawBody as Record<string, unknown>, [
      "name",
      "phone",
      "signatureUrl",
      "defaultCompanyId",
      "currentPassword",
      "newPassword",
    ]);
    if (unexpected.length > 0) {
      return apiError(`Unsupported fields: ${unexpected.join(", ")}`, 400);
    }

    const body = rawBody as {
      name?: unknown;
      phone?: unknown;
      signatureUrl?: unknown;
      defaultCompanyId?: unknown;
      currentPassword?: unknown;
      newPassword?: unknown;
    };

    const user = await UserModel.findById(session.user.id).select("+password");
    if (!user) {
      return apiError("User not found", 404);
    }

    const changedFields: string[] = [];

    // 1. Name update
    if (body.name !== undefined) {
      const nameCheck = validateSafeString(body.name, {
        label: "Name",
        required: true,
        minLength: 2,
        maxLength: 100,
        pattern: SAFE_TEXT_PATTERNS.personName,
        patternMessage: "Name may only contain letters, spaces, dots, apostrophes, and hyphens.",
      });
      if (!nameCheck.valid) {
        return apiError(nameCheck.error || "Invalid name", 400);
      }
      const trimmed = nameCheck.value!;
      if (user.name !== trimmed) {
        user.name = trimmed;
        changedFields.push("name");
      }
    }

    // 2. Phone update
    if (body.phone !== undefined) {
      const rawPhone = String(body.phone).trim();
      if (rawPhone !== "") {
        const phoneCheck = validatePhoneNumber(rawPhone, { required: false });
        if (!phoneCheck.valid) {
          return apiError(phoneCheck.error || "Invalid phone number format", 400);
        }
        const normalized = phoneCheck.normalized!;
        if (user.phone !== normalized) {
          user.phone = normalized;
          user.phoneNumber = normalized;
          changedFields.push("phone");
        }
      } else if (user.phone || user.phoneNumber) {
        user.phone = "";
        user.phoneNumber = "";
        changedFields.push("phone");
      }
    }

    // 3. Signature update
    if (body.signatureUrl !== undefined) {
      if (body.signatureUrl !== null && typeof body.signatureUrl !== "string") {
        return apiError("Signature must be a valid image string", 400);
      }
      const sig = typeof body.signatureUrl === "string" ? body.signatureUrl.trim() : "";
      if (sig !== "") {
        const sigCheck = validateServerImageSrc(sig);
        if (!sigCheck.valid) {
          return apiError(sigCheck.error || "Invalid signature image", 400);
        }
      }
      if (user.signatureUrl !== sig) {
        user.signatureUrl = sig;
        changedFields.push("signatureUrl");
      }
    }

    // 4. Default company update
    if (body.defaultCompanyId !== undefined) {
      const companyIdCheck = validateObjectIdField(body.defaultCompanyId, {
        label: "Default company",
        required: false,
      });
      if (!companyIdCheck.valid) {
        return apiError(companyIdCheck.error || "Invalid default company ID", 400);
      }
      if (companyIdCheck.value) {
        const targetCompanyId = new Types.ObjectId(companyIdCheck.value);
        const accessInfo = await getUserAccessInfo(session.user.id, user.role);
        if (
          !accessInfo.isSuperAdmin &&
          !accessInfo.allowedCompanyIds.includes(companyIdCheck.value)
        ) {
          return apiError("You do not have access to the selected company", 403);
        }
        user.defaultCompanyId = targetCompanyId;
        changedFields.push("defaultCompanyId");
      } else {
        user.defaultCompanyId = null;
        changedFields.push("defaultCompanyId");
      }
    }

    // 5. Password update
    let passwordChanged = false;
    if (body.newPassword !== undefined && String(body.newPassword).trim() !== "") {
      if (typeof body.newPassword !== "string" || typeof body.currentPassword !== "string" || !body.currentPassword) {
        return apiError("Please provide your current password to set a new password", 400);
      }
      const newPass = body.newPassword.trim();
      const valid = await verifyPassword(body.currentPassword, user.password);
      if (!valid) {
        return apiError("Current password is incorrect", 400);
      }
      const passCheck = validatePasswordComplexity(newPass, user.email);
      if (!passCheck.valid) {
        return apiError(passCheck.error || "New password does not meet complexity requirements", 400);
      }
      user.password = await hashPassword(newPass);
      user.resetPasswordToken = null;
      user.resetPasswordExpires = null;
      user.passwordChangedAt = new Date();
      passwordChanged = true;
      changedFields.push("password");
    }

    if (changedFields.length > 0) {
      await user.save();

      if (passwordChanged) {
        await revokeAllUserSessions(user._id.toString(), "password_change");
      }

      await logActivity({
        userId: session.user.id,
        action: "updated_user",
        entityType: "user",
        entityId: user._id.toString(),
        message: passwordChanged
          ? `User ${user.email} updated password and profile`
          : `User ${user.email} updated profile (${changedFields.join(", ")})`,
        metadata: { changedFields },
      });
    }

    const updatedUser = {
      id: user._id.toString(),
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone || user.phoneNumber || "",
      signatureUrl: user.signatureUrl || "",
      defaultCompanyId: user.defaultCompanyId ? user.defaultCompanyId.toString() : null,
      companyMemberships: user.companyMemberships || [],
      isActive: user.isActive,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };

    return apiSuccess({
      user: updatedUser,
      message: passwordChanged
        ? "Profile and password updated successfully"
        : "Profile updated successfully",
    });
  } catch (error) {
    return standardAuthError(error, "Failed to update profile");
  }
}
