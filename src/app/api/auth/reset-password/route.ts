import { NextResponse } from "next/server";
import crypto from "crypto";
import { connectDB } from "@/lib/db/connect";
import { UserModel } from "@/lib/db/models";
import { hashPassword, validatePasswordComplexity } from "@/lib/auth/password";
import { rateLimit } from "@/lib/rate-limit/memory";
import { getClientIpFromRequest } from "@/lib/security/client-ip";
import { revokeAllUserSessions } from "@/lib/auth/session-revocation";

export async function POST(req: Request) {
  try {
    const ip = getClientIpFromRequest(req);
    const ipLimit = rateLimit(`reset-pass-ip:${ip}`, 10, 15 * 60 * 1000);
    if (!ipLimit.ok) {
      return NextResponse.json(
        { message: "Too many password reset attempts. Please try again later." },
        {
          status: 429,
          headers: {
            "Retry-After": String(Math.ceil(ipLimit.retryAfterMs / 1000)),
          },
        }
      );
    }

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { message: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const email = String(body?.email || "").trim().toLowerCase();
    const token = String(body?.token || "").trim();
    const password = String(body?.password || "").trim();

    if (email) {
      const emailLimit = rateLimit(`reset-pass-email:${email}`, 5, 15 * 60 * 1000);
      if (!emailLimit.ok) {
        return NextResponse.json(
          { message: "Too many password reset attempts for this account. Please try again later." },
          {
            status: 429,
            headers: {
              "Retry-After": String(Math.ceil(emailLimit.retryAfterMs / 1000)),
            },
          }
        );
      }
    }

    if (!email || !token || !password) {
      return NextResponse.json(
        { message: "Missing required fields." },
        { status: 400 }
      );
    }

    const passCheck = validatePasswordComplexity(password, email);
    if (!passCheck.ok || !passCheck.valid) {
      return NextResponse.json(
        {
          message:
            passCheck.message ||
            passCheck.error ||
            "Password does not meet complexity requirements.",
        },
        { status: 400 }
      );
    }

    await connectDB();

    // Compute SHA-256 hash of incoming raw token to compare against hashed DB token
    const hashedToken = crypto.createHash("sha256").update(token).digest("hex");
    const hashed = await hashPassword(password);

    // Atomically consume the reset token in a single MongoDB operation to prevent
    // concurrent race-condition reuse of the same password reset token.
    const user = await UserModel.findOneAndUpdate(
      {
        email,
        resetPasswordToken: { $in: [hashedToken, token] },
        resetPasswordExpires: { $gt: new Date() },
      },
      {
        $set: {
          password: hashed,
          resetPasswordToken: null,
          resetPasswordExpires: null,
          failedLoginAttempts: 0,
          lockoutUntil: null,
          passwordChangedAt: new Date(),
        },
      },
      { returnDocument: "after" }
    ).select("_id");

    if (!user) {
      return NextResponse.json(
        {
          message:
            "Invalid or expired password reset link. Please request a new one.",
        },
        { status: 400 }
      );
    }

    // Invalidate any active sessions across devices
    await revokeAllUserSessions(user._id.toString(), "password_reset");

    return NextResponse.json({
      ok: true,
      message:
        "Password reset successful! You can now log in with your new password.",
    });
  } catch (error: any) {
    return NextResponse.json(
      { message: error?.message || "Failed to reset password" },
      { status: 500 }
    );
  }
}
