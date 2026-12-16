import { NextResponse } from "next/server";
import { Types } from "mongoose";
import { connectDB } from "@/lib/db/connect";
import { UserModel } from "@/lib/db/models";
import { requireRole } from "@/lib/auth/require-role";
import { authErrorResponse } from "@/lib/api/route-auth";
import { parsePagination, parseSearch, escapeRegex } from "@/lib/api/pagination";
import { registerUser } from "@/lib/register/service";
import { publicRegisterMessage } from "@/lib/register/http-map";
import { logActivity } from "@/lib/services/activity/log-activity.service";
import { getUserAccessInfo } from "@/lib/auth/user-company-access";
import { rateLimit } from "@/lib/rate-limit/memory";
import { enforceApiRateLimit } from "@/lib/rate-limit/api-rate-limit";
import { getClientIpFromRequest } from "@/lib/security/client-ip";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const { page, limit, skip } = parsePagination(url.searchParams);
    const q = parseSearch(url.searchParams);
    const session = await requireRole(["admin"]);
    const rlRes = enforceApiRateLimit(req, "admin-users-get", session.user.id, 60, 60 * 1000);
    if (rlRes) return rlRes;
    await connectDB();

    const callerAccess = await getUserAccessInfo(session.user.id, session.user.role);

    const filter: Record<string, any> = {};

    // Standard admins can only see users belonging to their assigned companies (or themselves)
    if (!callerAccess.isSuperAdmin) {
      filter.$or = [
        { companyIds: { $in: callerAccess.assignedCompanyIds } },
        { primaryCompanyId: { $in: callerAccess.assignedCompanyIds } },
        { _id: session.user.id },
      ];
    }

    if (q) {
      const searchCond = {
        $or: [
          { name: { $regex: escapeRegex(q), $options: "i" } },
          { email: { $regex: escapeRegex(q), $options: "i" } },
        ],
      };
      if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, searchCond];
        delete filter.$or;
      } else {
        filter.$or = searchCond.$or;
      }
    }

    const [usersRaw, total] = await Promise.all([
      UserModel.find(filter)
      .select("name email role isActive phone phoneNumber companyIds groupIds groupViewAccess primaryCompanyId defaultCompanyId companyMemberships signatureUrl createdAt updatedAt")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
      UserModel.countDocuments(filter),
    ]);
    const users = usersRaw.map((user) => {
      const assignedFromMemberships = ((user as any).companyMemberships || []).map((m: any) => String(m.companyId));
      const directCompanyIds = (user.companyIds || []).map(String);
      const unifiedCompanyIds = Array.from(new Set([...directCompanyIds, ...assignedFromMemberships]));
      const primaryCompanyId = user.primaryCompanyId
        ? String(user.primaryCompanyId)
        : ((user as any).defaultCompanyId ? String((user as any).defaultCompanyId) : (unifiedCompanyIds[0] || ""));

      return {
        ...user,
        role: user.role ?? "employee",
        companyIds: unifiedCompanyIds,
        groupIds: (user.groupIds || []).map(String),
        groupViewAccess: Boolean(user.groupViewAccess),
        primaryCompanyId,
        defaultCompanyId: primaryCompanyId || null,
        phone:
          String(
            (user as { phone?: string }).phone ??
              (user as { phoneNumber?: string }).phoneNumber ??
              ""
          ) || "",
      };
    });
    return NextResponse.json({
      users,
      items: users,
      page,
      limit,
      total,
      hasMore: skip + users.length < total,
    });
  } catch (error) {
    return authErrorResponse(error, "Failed to load users");
  }
}

export async function POST(req: Request) {
  try {
    const session = await requireRole(["admin"]);
    const rlRes = enforceApiRateLimit(req, "admin-users-get", session.user.id, 60, 60 * 1000);
    if (rlRes) return rlRes;

    // Finding #02: Rate Limiting on User Account Creation
    const clientIp = getClientIpFromRequest(req);
    const rl = rateLimit(`admin-user-create:${session.user.id}:${clientIp}`, 15, 60 * 1000);
    if (!rl.ok) {
      return NextResponse.json(
        { message: "Too many account creation requests. Please try again later." },
        {
          status: 429,
          headers: {
            "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)),
          },
        }
      );
    }

    const isSuperAdmin = session.user.role === "super_admin";
    const callerAccess = await getUserAccessInfo(session.user.id, session.user.role);

    const body = (await req.json()) as {
      name?: string;
      email?: string;
      password?: string;
      phoneNumber?: string;
      role?: "admin" | "employee" | "super_admin";
      companyIds?: string[];
      groupIds?: string[];
      groupViewAccess?: boolean;
      primaryCompanyId?: string;
    };

    // Role Escalation & Hierarchy Guards:
    // 1. Only Super Admin can create another Super Admin
    if (body.role === "super_admin" && !isSuperAdmin) {
      return NextResponse.json(
        { message: "Only a Super Admin can create another Super Admin." },
        { status: 403 }
      );
    }

    // 2. Only Super Admin can create an Admin. Standard Admins can only onboard Employees within assigned companies.
    if (body.role === "admin" && !isSuperAdmin) {
      return NextResponse.json(
        { message: "Only a Super Admin can create Admin accounts. Standard Admins can only onboard Employees within assigned companies." },
        { status: 403 }
      );
    }

    // 3. Company assignment bounds for standard Admins
    if (!isSuperAdmin) {
      body.role = "employee";

      if (body.groupViewAccess) {
        return NextResponse.json(
          { message: "Only a Super Admin can grant group view access." },
          { status: 403 }
        );
      }

      if (Array.isArray(body.companyIds) && body.companyIds.length > 0) {
        const unauthorizedCompany = body.companyIds.find(
          (cId) => !callerAccess.assignedCompanyIds.includes(cId)
        );
        if (unauthorizedCompany) {
          return NextResponse.json(
            { message: "You can only assign users to companies within your authorized company scope." },
            { status: 403 }
          );
        }
      } else {
        body.companyIds = callerAccess.defaultCompanyId
          ? [callerAccess.defaultCompanyId]
          : [...callerAccess.assignedCompanyIds];
      }

      if (body.primaryCompanyId && !callerAccess.assignedCompanyIds.includes(body.primaryCompanyId)) {
        return NextResponse.json(
          { message: "Primary company must be one of your authorized companies." },
          { status: 403 }
        );
      }
    }

    // Validate that the primary/default company is one of the assigned companies
    if (Array.isArray(body.companyIds) && body.companyIds.length > 0) {
      if (body.primaryCompanyId && !body.companyIds.includes(body.primaryCompanyId)) {
        return NextResponse.json(
          { message: "Primary company must be one of the assigned companies." },
          { status: 400 }
        );
      }
      if (!body.primaryCompanyId) {
        body.primaryCompanyId = body.companyIds[0];
      }
    }

    // Reuse registration validator+service to keep one source of truth.
    const result = await registerUser(body, {
      headerRegisterSecret: process.env.REGISTER_SECRET ?? null,
    });

    if (!result.ok) {
      return NextResponse.json(
        { message: publicRegisterMessage(result.code, result.message) },
        { status: result.status }
      );
    }

    await connectDB();

    const targetRole = (body.role && ["admin", "employee", "super_admin"].includes(body.role))
      ? body.role
      : "employee";

    const updateFields: Record<string, unknown> = {
      role: targetRole,
    };

    if (Array.isArray(body.companyIds)) {
      const validCompanyIds = body.companyIds.filter((id) => Types.ObjectId.isValid(id));
      updateFields.companyIds = validCompanyIds.map((cId) => new Types.ObjectId(cId));

      const primaryCompIdStr = body.primaryCompanyId && Types.ObjectId.isValid(body.primaryCompanyId)
        ? String(body.primaryCompanyId)
        : (validCompanyIds[0] ? String(validCompanyIds[0]) : null);

      const membershipRole = targetRole === "admin"
        ? "company_admin"
        : (targetRole === "super_admin" ? "group_admin" : "employee");

      updateFields.companyMemberships = validCompanyIds.map((cId) => ({
        companyId: new Types.ObjectId(cId),
        role: membershipRole,
        permissions: [],
        isDefault: primaryCompIdStr ? String(cId) === primaryCompIdStr : false,
        joinedAt: new Date(),
      }));

      updateFields.primaryCompanyId = primaryCompIdStr ? new Types.ObjectId(primaryCompIdStr) : null;
      updateFields.defaultCompanyId = primaryCompIdStr ? new Types.ObjectId(primaryCompIdStr) : null;
    }

    if (Array.isArray(body.groupIds)) {
      updateFields.groupIds = body.groupIds.filter((id) => Types.ObjectId.isValid(id)).map((gId) => new Types.ObjectId(gId));
    }
    if (typeof body.groupViewAccess === "boolean") {
      updateFields.groupViewAccess = isSuperAdmin ? body.groupViewAccess : false;
    }

    let created = await UserModel.findOneAndUpdate(
      { email: String(body.email ?? "").toLowerCase() },
      { $set: updateFields },
      { returnDocument: "after" }
    )
      .select("_id name email role isActive phone companyIds groupIds groupViewAccess primaryCompanyId defaultCompanyId companyMemberships createdAt")
      .lean();

    if (created?._id) {
      await logActivity({
        userId: session.user.id,
        action: "created_user",
        entityType: "user",
        entityId: String(created._id),
        message: `Created user ${created.email} with role ${created.role}`,
      });
    }

    return NextResponse.json({ item: created }, { status: 201 });
  } catch (error) {
    return authErrorResponse(error, "Failed to create user");
  }
}
