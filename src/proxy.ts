import { withAuth } from "next-auth/middleware";
import { NextResponse } from "next/server";

export const proxy = withAuth(
  function proxy(req) {
    const path = req.nextUrl.pathname;
    const role = req.nextauth.token?.role as string | undefined;

    if (path.startsWith("/admin") && role !== "admin" && role !== "super_admin") {
      return NextResponse.redirect(new URL("/employee", req.url));
    }

    // Finding #03: Defend against Basic Auth leakage & ensure application never processes Basic Auth
    const requestHeaders = new Headers(req.headers);
    const authHeader = requestHeaders.get("authorization");
    if (authHeader && authHeader.toLowerCase().startsWith("basic ")) {
      requestHeaders.delete("authorization");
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
          return !!token;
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
  matcher: ["/admin/:path*", "/employee/:path*"],
};
