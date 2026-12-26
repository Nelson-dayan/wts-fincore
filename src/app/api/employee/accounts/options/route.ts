import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { connectDB } from "@/lib/db/connect";
import { AccountModel } from "@/lib/db/models";
import { authErrorResponse } from "@/lib/api/route-auth";
import { resolveAuthCompanyContext } from "@/lib/auth/company-context";

/**
 * Minimal, non-sensitive receiving account options for payment recording UI.
 * Never exposes balances, masked account numbers, or provider credentials.
 */
export async function GET(req: Request) {
  try {
    const session = await requireRole(["admin", "employee"]);
    await connectDB();

    const url = new URL(req.url);
    const targetCompanyId =
      req.headers.get("x-company-id") || url.searchParams.get("companyId") || undefined;
    const requestedScopeMode =
      ((req.headers.get("x-scope-mode") || url.searchParams.get("scopeMode")) as
        | "single"
        | "group") || "single";

    const companyContext = await resolveAuthCompanyContext(
      session.user,
      targetCompanyId,
      requestedScopeMode
    );

    const items = await AccountModel.find({
      isActive: true,
      companyId: { $in: companyContext.allowedCompanyIds },
    })
      .select("_id name currency type isPrimary")
      .sort({ isPrimary: -1, name: 1 })
      .lean();

    return NextResponse.json({ items });
  } catch (error) {
    return authErrorResponse(error, "Failed to load account options");
  }
}
