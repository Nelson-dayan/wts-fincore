import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth/options";
import { rateLimit } from "@/lib/rate-limit/memory";
import { getClientIpFromRequest } from "@/lib/security/client-ip";

const handler = NextAuth(authOptions);

function withNoStoreHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
  headers.set("Pragma", "no-cache");
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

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
              "Cache-Control": "no-store, no-cache, must-revalidate, private",
            },
          }
        );
      }
    }
  } catch {
    // If URL parsing fails, proceed to standard handler
  }

  const res = await handler(req, context);
  return withNoStoreHeaders(res);
}

export async function GET(req: Request, context: any) {
  try {
    const url = new URL(req.url);
    if (url.pathname.toLowerCase().endsWith("/csrf")) {
      const ip = getClientIpFromRequest(req);
      const rl = rateLimit(`auth-csrf-ip:${ip}`, 30, 60 * 1000);
      if (!rl.ok) {
        return NextResponse.json(
          { error: "Too many CSRF token requests. Please try again later." },
          {
            status: 429,
            headers: {
              "Retry-After": String(Math.ceil(rl.retryAfterMs / 1000)),
              "Cache-Control": "no-store, no-cache, must-revalidate, private",
            },
          }
        );
      }
    }
  } catch {
    // Proceed to standard handler
  }

  const res = await handler(req, context);
  return withNoStoreHeaders(res);
}
