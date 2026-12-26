import { withAuth } from "next-auth/middleware";
import { NextResponse } from "next/server";
import { isSameOriginRequest, verifyCsrfTokenFromRequest } from "@/lib/security/csrf";
import { enforceApiRateLimitDistributed } from "@/lib/rate-limit/distributed";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export const proxy = withAuth(
  async function proxy(req) {
    const path = req.nextUrl.pathname;
    const token = req.nextauth.token;
    const role = token?.role as string | undefined;

    // Force HTTPS in production when behind a reverse proxy (excluding localhost)
    if (process.env.NODE_ENV === "production") {
      const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
      const host = req.headers.get("host")?.toLowerCase() || "";
      if (proto === "http" && !host.startsWith("localhost") && !host.startsWith("127.0.0.1")) {
        const httpsUrl = new URL(req.url);
        httpsUrl.protocol = "https:";
        return NextResponse.redirect(httpsUrl, 308);
      }
    }

    // Finding #03: Defend against Basic Auth leakage & ensure application never processes Basic Auth
    const requestHeaders = new Headers(req.headers);
    let modified = false;

    const authHeader = requestHeaders.get("authorization");
    if (authHeader) {
      const cleanAuth = authHeader.trim().toLowerCase();
      if (cleanAuth.startsWith("basic ") || cleanAuth === "basic") {
        requestHeaders.delete("authorization");
        modified = true;
      }
    }

    const proxyAuthHeader = requestHeaders.get("proxy-authorization");
    if (proxyAuthHeader) {
      requestHeaders.delete("proxy-authorization");
      modified = true;
    }

    // NGL-06: Distributed global baseline rate limit across all API routes
    if (path.startsWith("/api/")) {
      const isMutation = STATE_CHANGING_METHODS.has(req.method.toUpperCase());
      const rlRes = await enforceApiRateLimitDistributed(
        req,
        isMutation ? "global-api-mutation" : "global-api-read",
        token?.sub ? String(token.sub) : null,
        isMutation ? 90 : 180,
        60 * 1000
      );
      if (rlRes) return rlRes;
    }

    // NGL-01 / NGL-08: Enforce same-origin & CSRF checks on state-changing API requests
    // Exempt machine-to-machine CRON endpoint authenticated via CRON_SECRET header
    const isCronMachineCall =
      path === "/api/ops/dlq-cron" &&
      (req.headers.has("authorization") || req.headers.has("x-cron-secret"));

    if (path.startsWith("/api/") && STATE_CHANGING_METHODS.has(req.method.toUpperCase()) && !isCronMachineCall) {
      if (!isSameOriginRequest(req)) {
        return NextResponse.json(
          { message: "Cross-origin state-changing request rejected" },
          { status: 403 }
        );
      }
      if (req.headers.has("x-csrf-token") && !verifyCsrfTokenFromRequest(req)) {
        return NextResponse.json(
          { message: "Invalid CSRF token" },
          { status: 403 }
        );
      }
    }

    // Portal Protection: Restrict admin routes to admin and super_admin roles
    if (path.startsWith("/admin")) {
      if (token && (token as any).isRevoked) {
        return NextResponse.redirect(new URL("/login", req.url));
      }
      if (role !== "admin" && role !== "super_admin") {
        return NextResponse.redirect(new URL("/employee", req.url));
      }
    }

    if (path.startsWith("/employee")) {
      if (token && (token as any).isRevoked) {
        return NextResponse.redirect(new URL("/login", req.url));
      }
      // Strict Dashboard Isolation: Admins cannot access employee dashboard
      if (role === "admin" || role === "super_admin") {
        return NextResponse.redirect(new URL("/admin", req.url));
      }
    }

    if (modified) {
      return NextResponse.next({
        request: {
          headers: requestHeaders,
        },
      });
    }

    return NextResponse.next();
  },
  {
    callbacks: {
      authorized({ req, token }) {
        const path = req.nextUrl.pathname;
        if (path.startsWith("/admin") || path.startsWith("/employee")) {
          if (!token || (token as any).isRevoked) {
            return false;
          }
          return true;
        }
        return true;
      },
    },
    pages: {
      signIn: "/login",
    },
    secret: process.env.NEXTAUTH_SECRET,
  }
);

export default proxy;

export const config = {
  matcher: ["/admin/:path*", "/employee/:path*", "/api/:path*", "/login"],
};
