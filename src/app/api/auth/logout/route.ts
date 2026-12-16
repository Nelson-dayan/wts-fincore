import { NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { revokeSessionToken, revokeAllUserSessions } from "@/lib/auth/session-revocation";
import { isSameOriginRequest, verifyCsrfTokenFromRequest } from "@/lib/security/csrf";

export async function POST(req: Request) {
  try {
    if (!isSameOriginRequest(req)) {
      return NextResponse.json(
        { success: false, message: "Cross-origin logout request rejected" },
        { status: 403 }
      );
    }

    let bodyCsrfToken: string | null = null;
    try {
      const contentType = req.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const body = await req.clone().json();
        if (body && typeof body.csrfToken === "string") {
          bodyCsrfToken = body.csrfToken;
        }
      }
    } catch {
      // Ignore empty/non-JSON body
    }

    if (!verifyCsrfTokenFromRequest(req, bodyCsrfToken)) {
      return NextResponse.json(
        { success: false, message: "Invalid or missing CSRF token" },
        { status: 403 }
      );
    }

    const token = await getToken({
      req: req as any,
      secret: process.env.NEXTAUTH_SECRET,
    });

    const expiresAt = token?.exp
      ? new Date(Number(token.exp) * 1000)
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    if (token?.sid) {
      await revokeSessionToken(String(token.sid), expiresAt, token?.sub, "logout_api");
    }

    const jti = token?.jti
      ? String(token.jti)
      : token?.sub
      ? `sess-${token.sub}-${token.iat || 0}`
      : null;

    if (jti) {
      await revokeSessionToken(jti, expiresAt, token?.sub, "logout_api");
    }

    if (!token?.sid && token?.sub) {
      await revokeAllUserSessions(String(token.sub), "logout_legacy");
    }

    const response = NextResponse.json({
      success: true,
      message: "Session revoked successfully",
    });

    // Invalidate cookies across secure and standard environments
    const cookieNames = [
      "__Secure-next-auth.session-token",
      "next-auth.session-token",
      "__Secure-next-auth.callback-url",
      "next-auth.callback-url",
      "__Secure-next-auth.csrf-token",
      "next-auth.csrf-token",
    ];

    for (const name of cookieNames) {
      response.cookies.set(name, "", {
        path: "/",
        expires: new Date(0),
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
      });
    }

    return response;
  } catch (error) {
    console.error("[Logout API Error]:", error);
    return NextResponse.json(
      { success: false, message: "Failed to process logout" },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json(
    { success: false, message: "Method Not Allowed. Use POST." },
    {
      status: 405,
      headers: { Allow: "POST" },
    }
  );
}
