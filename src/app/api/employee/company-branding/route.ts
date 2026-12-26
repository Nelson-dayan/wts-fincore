import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { connectDB } from "@/lib/db/connect";
import { CompanyModel, QuotationModel } from "@/lib/db/models";
import { authErrorResponse } from "@/lib/api/route-auth";
import { resolveAuthCompanyContext } from "@/lib/auth/company-context";

/**
 * Minimal, non-sensitive company display defaults for quotation creation.
 * Never exposes taxId, bankDetailsText, signatureUrl, or admin settings.
 */
export async function GET(req: Request) {
  try {
    const session = await requireRole(["admin", "employee"]);
    await connectDB();

    const url = new URL(req.url);
    const targetCompanyId =
      req.headers.get("x-company-id") || url.searchParams.get("companyId");
    const scopeMode =
      ((req.headers.get("x-scope-mode") || url.searchParams.get("scopeMode")) as
        | "single"
        | "group") || "single";

    const companyContext = await resolveAuthCompanyContext(
      session.user,
      targetCompanyId,
      scopeMode
    );
    const resolvedCompanyId = companyContext.activeCompanyId;

    const item = resolvedCompanyId
      ? await CompanyModel.findById(resolvedCompanyId)
          .select(
            "_id name code address email phone baseCurrency branding.logoUrl branding.quotationPrefix branding.invoiceFooter"
          )
          .lean()
      : null;

    const quotationCount = resolvedCompanyId
      ? await QuotationModel.countDocuments({
          companyId: resolvedCompanyId,
          deletedAt: null,
        })
      : 0;

    return NextResponse.json({
      item,
      nextQuotationSeq: quotationCount + 1,
    });
  } catch (error) {
    return authErrorResponse(error, "Failed to load quotation branding defaults");
  }
}
