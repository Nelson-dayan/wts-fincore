import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { connectDB } from "@/lib/db/connect";
import { UserModel } from "@/lib/db/models";
import { verifyPassword } from "@/lib/auth/password";
import { canUserAccessCompany } from "@/lib/auth/user-company-access";
import { apiSuccess, apiError } from "@/lib/api/response";
import { authErrorResponse } from "@/lib/api/route-auth";
import { enforceApiRateLimit } from "@/lib/rate-limit/api-rate-limit";
import { validateObjectIdField } from "@/lib/security/input-validation";

export async function POST(req: Request) {
  try {
    const session = await requireRole(["admin"]);
    const rlRes = enforceApiRateLimit(req, "verify-company-switch", session.user.id, 10, 60 * 1000);
    if (rlRes) return rlRes;
    await connectDB();

    const body = (await req.json()) as { targetCompanyId?: unknown; password?: unknown };
    const companyRes = validateObjectIdField(body.targetCompanyId, {
      label: "Target company ID",
      required: true,
    });
    if (!companyRes.valid) {
      return apiError(companyRes.error || "Invalid targetCompanyId", 400);
    }
    const targetCompanyId = companyRes.value!;
    const password = typeof body.password === "string" ? body.password : "";

    if (!password) {
      return apiError("Password confirmation is required", 400);
    }

    const user = await UserModel.findById(session.user.id).select("+password role");
    if (!user) {
      return apiError("User not found", 404);
    }

    // Step 1: Verify Password
    const isPasswordValid = await verifyPassword(password, user.password);
    if (!isPasswordValid) {
      return apiError("Authentication failed. Invalid credentials or unauthorized context.", 401);
    }

    // Step 2: Verify Company/Group Access (Password verification NEVER grants unassigned access)
    const hasCompanyAccess = await canUserAccessCompany(
      session.user.id,
      targetCompanyId,
      user.role
    );

    if (!hasCompanyAccess) {
      return apiError("Authentication failed. Invalid credentials or unauthorized context.", 403);
    }

    return apiSuccess({
      ok: true,
      targetCompanyId,
      message: "Company context switch verified successfully.",
    });
  } catch (error) {
    return authErrorResponse(error, "Company context verification failed");
  }
}
