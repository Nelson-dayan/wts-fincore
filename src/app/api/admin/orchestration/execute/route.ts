import { requireRole } from "@/lib/auth/require-role";
import { connectDB } from "@/lib/db/connect";
import { executeTransition } from "@/lib/services/orchestration";
import { apiSuccess, apiError } from "@/lib/api/response";
import { QuotationModel, PurchaseOrderModel, InvoiceModel, ProjectModel } from "@/lib/db/models";
import { authorizeResource } from "@/lib/auth/authorization";
import type { ResourceAction } from "@/lib/auth/permissions";
import { findUnexpectedFields, validateObjectIdField, validateSafeString } from "@/lib/security/input-validation";

const POLICY_PERMISSION_MAP: Record<string, { model: any; permission: ResourceAction; resourceType: string }> = {
  "POL-QTN-001": { model: QuotationModel, permission: "quotations.approve", resourceType: "quotation" },
  "POL-QTN-002": { model: QuotationModel, permission: "quotations.send", resourceType: "quotation" },
  "POL-QTN-003": { model: QuotationModel, permission: "quotations.reject", resourceType: "quotation" },
  "POL-PO-001": { model: PurchaseOrderModel, permission: "purchaseOrders.approve", resourceType: "purchase_order" },
  "POL-PO-002": { model: PurchaseOrderModel, permission: "purchaseOrders.edit", resourceType: "purchase_order" },
  "POL-INV-001": { model: InvoiceModel, permission: "invoices.send", resourceType: "invoice" },
  "POL-INV-002": { model: InvoiceModel, permission: "invoices.markPaid", resourceType: "invoice" },
  "POL-INV-003": { model: InvoiceModel, permission: "invoices.void", resourceType: "invoice" },
  "POL-PRJ-001": { model: ProjectModel, permission: "projects.edit", resourceType: "project" },
  "POL-PRJ-002": { model: ProjectModel, permission: "projects.edit", resourceType: "project" },
  "POL-PRJ-003": { model: ProjectModel, permission: "projects.edit", resourceType: "project" },
};

export async function POST(req: Request) {
  try {
    await connectDB();

    const rawBody = (await req.json()) as Record<string, unknown>;
    const unexpected = findUnexpectedFields(rawBody, ["policyId", "entityId", "triggerEvent", "customData"]);
    if (unexpected.length > 0) {
      return apiError(`Unsupported fields: ${unexpected.join(", ")}`, 400);
    }

    const policyRes = validateSafeString(rawBody.policyId, { label: "policyId", required: true, maxLength: 40 });
    if (!policyRes.valid) return apiError(policyRes.error || "Invalid policyId", 400);
    const entityRes = validateObjectIdField(rawBody.entityId, { label: "entityId", required: true });
    if (!entityRes.valid) return apiError(entityRes.error || "Invalid entityId", 400);
    const triggerRes = validateSafeString(rawBody.triggerEvent, { label: "triggerEvent", required: true, maxLength: 80 });
    if (!triggerRes.valid) return apiError(triggerRes.error || "Invalid triggerEvent", 400);

    const policyId = policyRes.value!;
    const entityId = entityRes.value!;
    const triggerEvent = triggerRes.value!;
    const customData = rawBody.customData;

    const config = POLICY_PERMISSION_MAP[policyId];
    if (!config) {
      return apiError(`Unknown policyId: ${policyId}`, 400);
    }

    const doc = await config.model.findById(entityId).select("companyId projectId").lean();
    if (!doc) {
      return apiError("Target entity document not found", 404);
    }

    const targetCompanyId = doc.companyId ? String(doc.companyId) : undefined;
    const targetProjectId = doc.projectId ? String(doc.projectId) : (config.resourceType === "project" ? String(doc._id) : undefined);

    const auth = await authorizeResource({
      permission: config.permission,
      companyId: targetCompanyId,
      projectId: targetProjectId,
    });

    if (!auth.authorized) {
      return apiError(auth.reason || "Unauthorized to execute transition", 403, auth.code);
    }

    const session = auth.session;

    const route = "/api/admin/orchestration/execute";
    
    const result = await executeTransition({
      policyId,
      entityId,
      approvedBy: session.user.id,
      triggerEvent,
      route,
      customData
    });

    if (!result.success) {
      return apiError(
        result.message || "Transition validation failed.",
        400,
        { blockers: result.blockers }
      );
    }

    return apiSuccess({
      transitionId: result.transitionId,
      message: "Transition executed successfully."
    });
  } catch (error: any) {
    console.error("TRANSITION EXECUTION ERROR:", error);
    return apiError(error.message || "Failed to execute orchestration transition", 500);
  }
}
