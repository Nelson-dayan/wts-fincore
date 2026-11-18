import { withAuth } from "next-auth/middleware";
import { NextResponse } from "next/server";

export const proxy = withAuth(
  function proxy(req) {
    const path = req.nextUrl.pathname;
    const token = req.nextauth.token;
    const role = token?.role as string | undefined;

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
