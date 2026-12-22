import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db/connect";
import { 
  InvoiceModel, 
  QuotationModel, 
  PurchaseOrderModel, 
  ExpenseModel, 
  ProjectModel, 
  ClientModel,
  UserNotificationReadModel,
  CustomNotificationModel
} from "@/lib/db/models";
import { requireRole } from "@/lib/auth/require-role";
import { decimalToNumber } from "@/lib/services/business/money";
import { getUserAccessInfo } from "@/lib/auth/user-company-access";
import { getEmployeeAssignedProjectIdStrings } from "@/lib/auth/employee-resource-access";
import { sanitizeText } from "@/lib/security/sanitize";
import { enforceApiRateLimit } from "@/lib/rate-limit/api-rate-limit";
import { validateEnumField, validateSafeString, validateUrlField } from "@/lib/security/input-validation";

export interface NotificationItem {
  id: string;
  type: "OVERDUE_INVOICE" | "PENDING_QUOTATION" | "OPEN_PO" | "HIGH_EXPENSE" | "LOW_MARGIN_PROJECT" | "NEW_CLIENT" | "ANNOUNCEMENT";
  title: string;
  description: string;
  severity: "high" | "medium" | "info";
  timestamp: string;
  actionUrl: string;
  read: boolean;
  createdByName?: string;
}

export async function GET() {
  try {
    const session = await requireRole(["admin", "employee"]);
    await connectDB();

    const userId = session.user.id;
    const userRole = (session.user.role as "super_admin" | "admin" | "employee") || "employee";
    const now = new Date();

    const accessInfo = await getUserAccessInfo(userId, userRole);
    const isSuperAdmin = accessInfo.isSuperAdmin;
    const allowedCompanyIds = accessInfo.allowedCompanyIds;

    const companyFilter = isSuperAdmin
      ? {}
      : { companyId: { $in: allowedCompanyIds } };

    let employeeProjectFilter: Record<string, unknown> = {};
    let employeeProjectIds: string[] = [];
    if (userRole === "employee") {
      employeeProjectIds = await getEmployeeAssignedProjectIdStrings(userId);
      employeeProjectFilter = { projectId: { $in: employeeProjectIds } };
    }

    // Fetch user-specific read & dismissed records
    const userStateRecords = await UserNotificationReadModel.find({ userId }).lean();
    const readSet = new Set<string>();
    const dismissedSet = new Set<string>();

    userStateRecords.forEach((r) => {
      if (r.readAt) readSet.add(r.notificationId);
      if (r.dismissed) dismissedSet.add(r.notificationId);
    });

    const rawNotifications: NotificationItem[] = [];

    // 1. Custom Broadcast / Announcement Notifications
    const customAnnouncements = await CustomNotificationModel.find({
      target: { $in: ["all", userRole] },
      ...(isSuperAdmin ? {} : { $or: [{ companyId: { $in: allowedCompanyIds } }, { companyId: null }, { companyId: { $exists: false } }] }),
    })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean();

    customAnnouncements.forEach((c) => {
      const notifId = `custom-${c._id}`;
      rawNotifications.push({
        id: notifId,
        type: "ANNOUNCEMENT",
        title: c.title,
        description: c.description,
        severity: c.severity || "info",
        timestamp: c.createdAt ? new Date(c.createdAt).toISOString() : new Date().toISOString(),
        actionUrl: c.actionUrl || "#",
        read: readSet.has(notifId),
        createdByName: c.createdByName || "Admin",
      });
    });

    // 2. Overdue Invoices (High Priority - Need Attention)
    const overdueInvoices = await InvoiceModel.find({
      ...companyFilter,
      ...employeeProjectFilter,
      status: { $in: ["SENT", "PARTIAL", "OVERDUE"] },
      dueDate: { $lt: now },
      isDeleted: false,
    })
      .select("invoiceNumber dueDate totalBase status")
      .sort({ dueDate: 1 })
      .limit(5)
      .lean();

    overdueInvoices.forEach((inv) => {
      const daysOverdue = Math.ceil((now.getTime() - new Date(inv.dueDate).getTime()) / (1000 * 3600 * 24));
      const notifId = `inv-${inv._id}`;
      rawNotifications.push({
        id: notifId,
        type: "OVERDUE_INVOICE",
        title: `Overdue Invoice #${inv.invoiceNumber}`,
        description: `Overdue by ${daysOverdue} day${daysOverdue > 1 ? "s" : ""}. Total: ₹${decimalToNumber(inv.totalBase).toLocaleString()}.`,
        severity: "high",
        timestamp: inv.dueDate ? new Date(inv.dueDate).toISOString() : new Date().toISOString(),
        actionUrl: `/admin/invoices/${inv._id}`,
        read: readSet.has(notifId),
      });
    });

    // 3. Pending Quotations needing client follow-up
    const pendingQuotations = await QuotationModel.find({
      ...companyFilter,
      ...employeeProjectFilter,
      status: { $in: ["SENT", "DRAFT"] },
      isDeleted: false,
    })
      .select("quotationNumber totalBase createdAt status")
      .sort({ createdAt: -1 })
      .limit(4)
      .lean();

    pendingQuotations.forEach((q) => {
      const notifId = `q-${q._id}`;
      rawNotifications.push({
        id: notifId,
        type: "PENDING_QUOTATION",
        title: `Quotation #${q.quotationNumber} pending action`,
        description: `Status is ${q.status}. Total: ₹${decimalToNumber(q.totalBase).toLocaleString()}.`,
        severity: "medium",
        timestamp: q.createdAt ? new Date(q.createdAt).toISOString() : new Date().toISOString(),
        actionUrl: `/admin/quotations/${q._id}`,
        read: readSet.has(notifId),
      });
    });

    // 4. Open POs awaiting fulfillment
    const openPOs = await PurchaseOrderModel.find({
      ...companyFilter,
      ...employeeProjectFilter,
      status: { $in: ["SENT", "ISSUED"] },
      isDeleted: false,
    })
      .select("poNumber totalBase createdAt status")
      .sort({ createdAt: -1 })
      .limit(3)
      .lean();

    openPOs.forEach((po) => {
      const notifId = `po-${po._id}`;
      rawNotifications.push({
        id: notifId,
        type: "OPEN_PO",
        title: `Purchase Order #${po.poNumber} issued`,
        description: `Awaiting delivery/vendor fulfillment. Amount: ₹${decimalToNumber(po.totalBase).toLocaleString()}.`,
        severity: "info",
        timestamp: po.createdAt ? new Date(po.createdAt).toISOString() : new Date().toISOString(),
        actionUrl: `/admin/purchase-orders/${po._id}`,
        read: readSet.has(notifId),
      });
    });

    // 5. Active Projects Monitoring
    const activeProjects = await ProjectModel.find({
      ...companyFilter,
      ...(userRole === "employee" ? { _id: { $in: employeeProjectIds } } : {}),
      status: "active",
    })
      .select("name budget createdAt")
      .sort({ createdAt: -1 })
      .limit(3)
      .lean();

    activeProjects.forEach((proj) => {
      const notifId = `proj-${proj._id}`;
      const budgetNum = decimalToNumber(proj.budget);
      rawNotifications.push({
        id: notifId,
        type: "LOW_MARGIN_PROJECT",
        title: `Active Project: ${proj.name}`,
        description: `Project active with budget ₹${budgetNum ? budgetNum.toLocaleString() : "TBD"}. Review cost allocations.`,
        severity: "medium",
        timestamp: proj.createdAt ? new Date(proj.createdAt).toISOString() : new Date().toISOString(),
        actionUrl: `/admin/projects/${proj._id}`,
        read: readSet.has(notifId),
      });
    });

    // 6. High Value Expenses logged in last 7 days
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const highExpenses = await ExpenseModel.find({
      ...companyFilter,
      ...employeeProjectFilter,
      createdAt: { $gte: weekAgo },
      isDeleted: false,
    })
      .select("title category amountBase createdAt")
      .sort({ createdAt: -1 })
      .limit(3)
      .lean();

    highExpenses.forEach((ex) => {
      const amt = decimalToNumber((ex as any).amountBase || (ex as any).amount);
      const notifId = `ex-${ex._id}`;
      if (amt >= 5000) {
        rawNotifications.push({
          id: notifId,
          type: "HIGH_EXPENSE",
          title: `High Expense: ${ex.title}`,
          description: `Category: ${ex.category}. Amount: ₹${amt.toLocaleString()}.`,
          severity: "info",
          timestamp: ex.createdAt ? new Date(ex.createdAt).toISOString() : new Date().toISOString(),
          actionUrl: `/admin/expenses`,
          read: readSet.has(notifId),
        });
      }
    });

    // 7. Recent Clients Onboarded
    const recentClients = await ClientModel.find({
      ...companyFilter,
      createdAt: { $gte: weekAgo },
    })
      .select("name companyName createdAt")
      .sort({ createdAt: -1 })
      .limit(2)
      .lean();

    recentClients.forEach((client) => {
      const notifId = `client-${client._id}`;
      rawNotifications.push({
        id: notifId,
        type: "NEW_CLIENT",
        title: `New Client Onboarded: ${client.name}`,
        description: `${client.companyName ? `Company: ${client.companyName}. ` : ""}Ready for project setup.`,
        severity: "info",
        timestamp: client.createdAt ? new Date(client.createdAt).toISOString() : new Date().toISOString(),
        actionUrl: `/admin/clients/${client._id}`,
        read: readSet.has(notifId),
      });
    });

    // Filter out notifications dismissed by THIS specific user
    const notifications = rawNotifications.filter((n) => !dismissedSet.has(n.id));

    // Sort unread & high-severity first, then by timestamp
    notifications.sort((a, b) => {
      if (a.read !== b.read) return a.read ? 1 : -1;
      return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
    });

    const unreadCount = notifications.filter((n) => !n.read).length;

    return NextResponse.json({
      items: notifications,
      unreadCount,
      userRole,
    });
  } catch (error) {
    return NextResponse.json({ items: [], unreadCount: 0 });
  }
}

export async function POST(req: Request) {
  try {
    const session = await requireRole(["admin", "employee"]);
    const rlRes = enforceApiRateLimit(req, "admin-notifications-post", session.user.id, 60, 60 * 1000);
    if (rlRes) return rlRes;
    await connectDB();

    const userId = session.user.id;
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ message: "Invalid JSON payload" }, { status: 400 });
    }
    const { action, notificationId, markAll, notificationIds, title, description, severity, target, actionUrl } = body as Record<string, any>;

    // 1. Create Broadcast / Custom Notification (Admins Only)
    if (action === "create") {
      if (session.user.role !== "admin" && session.user.role !== "super_admin") {
        return NextResponse.json({ message: "Only admins can broadcast notifications" }, { status: 403 });
      }
      const titleRes = validateSafeString(title, { label: "Title", required: true, minLength: 2, maxLength: 160 });
      if (!titleRes.valid) return NextResponse.json({ message: titleRes.error }, { status: 400 });
      const descRes = validateSafeString(description, { label: "Description", required: true, minLength: 2, maxLength: 1000 });
      if (!descRes.valid) return NextResponse.json({ message: descRes.error }, { status: 400 });
      const sevRes = validateEnumField(severity, ["high", "medium", "info"] as const, { label: "Severity", defaultValue: "info" });
      if (!sevRes.valid) return NextResponse.json({ message: sevRes.error }, { status: 400 });
      const targetRes = validateEnumField(target, ["all", "admin", "employee"] as const, { label: "Target", defaultValue: "all" });
      if (!targetRes.valid) return NextResponse.json({ message: targetRes.error }, { status: 400 });
      const urlRes = validateUrlField(actionUrl, { label: "Action URL", required: false, allowRelative: true });
      if (!urlRes.valid) return NextResponse.json({ message: urlRes.error }, { status: 400 });

      const created = await CustomNotificationModel.create({
        title: sanitizeText(titleRes.value!),
        description: sanitizeText(descRes.value!),
        severity: sevRes.value,
        target: targetRes.value,
        actionUrl: urlRes.value || "",
        createdBy: userId,
        createdByName: session.user.name || "Admin",
      });
      return NextResponse.json({ success: true, item: created }, { status: 201 });
    }

    // 2. Dismiss Notification for THIS User (Per-User Delete)
    if (action === "dismiss" && notificationId) {
      await UserNotificationReadModel.updateOne(
        { userId, notificationId },
        { $set: { userId, notificationId, readAt: new Date(), dismissed: true } },
        { upsert: true }
      );
      return NextResponse.json({ success: true, action: "dismissed" });
    }

    // 3. Mark All Read for THIS User
    if ((action === "markAllRead" || markAll) && Array.isArray(notificationIds)) {
      const docs = notificationIds.map((id: string) => ({
        updateOne: {
          filter: { userId, notificationId: id },
          update: { $set: { userId, notificationId: id, readAt: new Date() } },
          upsert: true,
        },
      }));
      if (docs.length > 0) {
        await UserNotificationReadModel.bulkWrite(docs);
      }
      return NextResponse.json({ success: true });
    }

    // 4. Mark Single Notification Read for THIS User
    if (notificationId) {
      await UserNotificationReadModel.updateOne(
        { userId, notificationId },
        { $set: { userId, notificationId, readAt: new Date(), dismissed: false } },
        { upsert: true }
      );
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ message: "Invalid request payload" }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ message: "Failed to process notification action" }, { status: 500 });
  }
}
