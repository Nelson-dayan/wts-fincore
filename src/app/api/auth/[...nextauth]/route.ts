import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth/options";
import { rateLimit } from "@/lib/rate-limit/memory";
import { getClientIpFromRequest } from "@/lib/security/client-ip";

const handler = NextAuth(authOptions);

export async function POST(req: Request, context: any) {
  try {
    const url = new URL(req.url);
    if (url.pathname.toLowerCase().includes("/callback/credentials")) {
      const ip = getClientIpFromRequest(req);
      const rl = rateLimit(`auth-callback-ip:${ip}`, 20, 60 * 1000);
      if (!rl.ok) {
        return NextResponse.json(
          { error: "Too many authentication attempts. Please try again later." },
          {
            status: 429,
            headers: {
              "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)),
            },
          }
        );
      }
    }
  } catch {
    // If URL parsing fails, proceed to standard handler
  }

  return handler(req, context);
}

export async function GET(req: Request, context: any) {
  return handler(req, context);
}
