import { NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { revokeSessionToken } from "@/lib/auth/session-revocation";

export async function POST(req: Request) {
  try {
    const token = await getToken({
      req: req as any,
      secret: process.env.NEXTAUTH_SECRET,
    });

    const jti = token?.jti
      ? String(token.jti)
      : token?.sub
      ? `sess-${token.sub}-${token.iat || 0}`
      : null;

    if (jti) {
      const expiresAt = token?.exp
        ? new Date(Number(token.exp) * 1000)
        : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      await revokeSessionToken(jti, expiresAt, token?.sub, "logout_api");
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

export async function GET(req: Request) {
  return POST(req);
}

