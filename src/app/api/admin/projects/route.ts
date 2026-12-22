import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { connectDB } from "@/lib/db/connect";
import { 
  ClientModel, 
  ProjectModel, 
  UserModel, 
  PaymentModel, 
  ExpenseModel, 
  InvoiceModel,
  CompanyModel
} from "@/lib/db/models";
import { authErrorResponse } from "@/lib/api/route-auth";
import { parsePagination, parseSearch, escapeRegex } from "@/lib/api/pagination";
import { logActivity } from "@/lib/services/activity/log-activity.service";
import { decimalToNumber } from "@/lib/services/business/money";
import { resolveAuthCompanyContext } from "@/lib/auth/company-context";
import { sanitizeText } from "@/lib/security/sanitize";
import { enforceApiRateLimit } from "@/lib/rate-limit/api-rate-limit";
import {
  SAFE_TEXT_PATTERNS,
  validateCurrencyField,
  validateEnumField,
  validateNumberField,
  validateObjectIdField,
  validateSafeString,
} from "@/lib/security/input-validation";

export async function GET(req: Request) {
  try {
    const session = await requireRole(["admin", "employee"]);
    const rlRes = enforceApiRateLimit(req, "admin-projects-get", session.user.id, 60, 60 * 1000);
    if (rlRes) return rlRes;
    await connectDB();
    const url = new URL(req.url);
    const { page, limit, skip } = parsePagination(url.searchParams);
    const q = parseSearch(url.searchParams);
    const clientId = String(url.searchParams.get("clientId") ?? "").trim();
    const targetCompanyId = req.headers.get("x-company-id") || url.searchParams.get("companyId");
    const scopeMode = (req.headers.get("x-scope-mode") || url.searchParams.get("scopeMode")) as "single" | "group" || "single";

    const companyContext = await resolveAuthCompanyContext(session.user, targetCompanyId, scopeMode);
    const allowedCompanyIds = companyContext.allowedCompanyIds;

    const primaryCompany = await CompanyModel.findOne({ isPrimary: true, isActive: true, deletedAt: null }).select("_id").lean();
    const isPrimaryActive = primaryCompany && allowedCompanyIds.includes(String(primaryCompany._id));

    const filter: Record<string, unknown> = {};
    if (isPrimaryActive) {
      filter.$or = [
        { companyId: { $in: allowedCompanyIds } },
        { companyId: { $exists: false } },
        { companyId: null },
      ];
    } else {
      filter.companyId = { $in: allowedCompanyIds };
    }

    if (q) filter.name = { $regex: escapeRegex(q), $options: "i" };
    if (clientId) filter.clientId = clientId;
    if (session.user.role === "employee") {
      filter.assignedTo = session.user.id;
    }

    const [itemsRaw, total] = await Promise.all([
      ProjectModel.find(filter)
        .select("name status priority budget currency category clientReference startDate targetEndDate actualEndDate createdAt clientId")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      ProjectModel.countDocuments(filter),
    ]);

    // Financial Enrichment (Parallel)
    const projectIds = itemsRaw.map(p => p._id);
    const [invoices, expenses] = await Promise.all([
      InvoiceModel.find({ projectId: { $in: projectIds } }).select("_id projectId").lean(),
      ExpenseModel.find({ projectId: { $in: projectIds }, isDeleted: { $ne: true } }).select("projectId amountBase").lean()
    ]);

    const invoiceToProject: Record<string, string> = {};
    invoices.forEach(inv => invoiceToProject[String(inv._id)] = String(inv.projectId));

    const payments = await PaymentModel.find({ 
      invoiceId: { $in: invoices.map(i => i._id) },
      status: "COMPLETED" 
    }).select("invoiceId receivedAmountBase feesBase").lean();

    const revenueByProject: Record<string, number> = {};
    const costByProject: Record<string, number> = {};

    payments.forEach(p => {
      const pid = invoiceToProject[String(p.invoiceId)];
      if (pid) {
        revenueByProject[pid] = (revenueByProject[pid] || 0) + decimalToNumber(p.receivedAmountBase);
        costByProject[pid] = (costByProject[pid] || 0) + decimalToNumber(p.feesBase);
      }
    });

    expenses.forEach(ex => {
      const pid = String(ex.projectId);
      costByProject[pid] = (costByProject[pid] || 0) + decimalToNumber((ex as any).amountBase || (ex as any).amount);
    });

    const items = itemsRaw.map((item) => {
      const pid = String(item._id);
      const revenue = revenueByProject[pid] || 0;
      const cost = costByProject[pid] || 0;
      const profit = revenue - cost;
      
      return {
        ...item,
        budget: typeof item.budget === "object" && item.budget !== null
            ? Number.parseFloat(String(item.budget))
            : item.budget,
        revenue,
        cost,
        profit,
        profitMargin: revenue > 0 ? (profit / revenue) * 100 : 0
      };
    });

    return NextResponse.json({ items, page, limit, total, hasMore: skip + items.length < total });
  } catch (error) {
    return authErrorResponse(error, "Failed to load projects");
  }
}

export async function POST(req: Request) {
  try {
    const session = await requireRole(["admin"]);
    const rlRes = enforceApiRateLimit(req, "admin-projects-post", session.user.id, 40, 60 * 1000);
    if (rlRes) return rlRes;
    await connectDB();
    const body = (await req.json()) as any;
    const nameRes = validateSafeString(body.name, {
      label: "Project name",
      required: true,
      minLength: 2,
      maxLength: 150,
      pattern: SAFE_TEXT_PATTERNS.businessName,
    });
    if (!nameRes.valid) return NextResponse.json({ message: nameRes.error }, { status: 400 });
    const clientIdRes = validateObjectIdField(body.clientId, { label: "Client ID", required: true });
    if (!clientIdRes.valid) return NextResponse.json({ message: clientIdRes.error }, { status: 400 });
    const descRes = validateSafeString(body.description, { label: "Description", maxLength: 2000 });
    if (!descRes.valid) return NextResponse.json({ message: descRes.error }, { status: 400 });
    const catRes = validateSafeString(body.category, { label: "Category", maxLength: 80 });
    if (!catRes.valid) return NextResponse.json({ message: catRes.error }, { status: 400 });
    const refRes = validateSafeString(body.clientReference, { label: "Client reference", maxLength: 100 });
    if (!refRes.valid) return NextResponse.json({ message: refRes.error }, { status: 400 });
    const notesRes = validateSafeString(body.notes, { label: "Notes", maxLength: 2000 });
    if (!notesRes.valid) return NextResponse.json({ message: notesRes.error }, { status: 400 });
    const currencyRes = validateCurrencyField(body.currency, { label: "Currency", defaultCurrency: "AED" });
    if (!currencyRes.valid) return NextResponse.json({ message: currencyRes.error }, { status: 400 });
    const budgetRes = validateNumberField(body.budget, { label: "Budget", required: false, min: 0 });
    if (!budgetRes.valid) return NextResponse.json({ message: budgetRes.error }, { status: 400 });
    const statusRes = validateEnumField(
      body.status,
      ["active", "completed", "on_hold", "cancelled", "archived"] as const,
      { label: "Status", defaultValue: "active" }
    );
    if (!statusRes.valid) return NextResponse.json({ message: statusRes.error }, { status: 400 });
    const priorityRes = validateEnumField(
      body.priority,
      ["low", "medium", "high", "urgent"] as const,
      { label: "Priority", defaultValue: "medium" }
    );
    if (!priorityRes.valid) return NextResponse.json({ message: priorityRes.error }, { status: 400 });

    const name = sanitizeText(nameRes.value!);
    const clientId = clientIdRes.value!;

    const clientExists = await ClientModel.exists({ _id: clientId });
    if (!clientExists) {
      return NextResponse.json({ message: "Client not found" }, { status: 404 });
    }
    
    const assignedUserIds: string[] = Array.isArray(body.assignedTo) && body.assignedTo.length > 0
      ? body.assignedTo
      : [session.user.id];

    const defaultPermissions = {
      quotations: { view: true, create: true, edit: true, delete: false },
      purchaseOrders: { view: true, create: true, edit: true, delete: false },
      invoices: { view: true, create: true, edit: true, delete: false },
      expenses: { view: true, create: true, edit: true, delete: false },
      projectDetails: { view: true, edit: true },
    };

    const assignedMembers = Array.isArray(body.assignedMembers) && body.assignedMembers.length > 0
      ? body.assignedMembers
      : assignedUserIds.map((uid) => ({
          userId: uid,
          rolePreset: "editor",
          permissions: defaultPermissions,
        }));

    const url = new URL(req.url);
    const targetCompanyId = body.companyId || req.headers.get("x-company-id") || url.searchParams.get("companyId");
    const companyContext = await resolveAuthCompanyContext(session.user, targetCompanyId, "single");

    const effectiveCompanyId = body.companyId || companyContext.activeCompanyId;
    if (!companyContext.allowedCompanyIds.includes(String(effectiveCompanyId))) {
      return NextResponse.json(
        { message: "Target company is outside your authorized operating scope." },
        { status: 403 }
      );
    }

    const created = await ProjectModel.create({
      name,
      companyId: effectiveCompanyId,
      description: sanitizeText(descRes.value || ""),
      clientId,
      assignedTo: assignedUserIds,
      assignedMembers,
      status: statusRes.value!,
      priority: priorityRes.value!,
      budget: budgetRes.value,
      currency: currencyRes.value!,
      category: sanitizeText(catRes.value || "Fixed Price"),
      clientReference: sanitizeText(refRes.value || ""),
      notes: sanitizeText(notesRes.value || ""),
      startDate: body.startDate ? new Date(body.startDate) : undefined,
      targetEndDate: body.targetEndDate ? new Date(body.targetEndDate) : undefined,
      actualEndDate: body.actualEndDate ? new Date(body.actualEndDate) : undefined,
    });

    await logActivity({
      userId: session.user.id,
      action: "created_project",
      entityType: "project",
      entityId: String(created._id),
      message: `Created project ${created.name}`,
      projectId: String(created._id),
    });

    return NextResponse.json({ item: created }, { status: 201 });
  } catch (error) {
    return authErrorResponse(error, "Failed to create project");
  }
}
