import crypto from "crypto";

function getCookieValue(cookieHeader: string | null, names: string[]): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const name of names) {
    for (const part of parts) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      if (k === name) {
        try {
          return decodeURIComponent(part.slice(idx + 1).trim());
        } catch {
          return part.slice(idx + 1).trim();
        }
      }
    }
  }
  return null;
}

/**
 * Verify that a request originates from the same origin (defense against CSRF).
 */
export function isSameOriginRequest(req: Request): boolean {
  const secFetchSite = req.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    return false;
  }

  const host =
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    req.headers.get("host")?.trim();

  const origin = req.headers.get("origin")?.trim();
  if (origin) {
    if (origin === "null") return false;
    try {
      const originUrl = new URL(origin);
      if (!host) return false;
      return originUrl.host.toLowerCase() === host.toLowerCase();
    } catch {
      return false;
    }
  }

  const referer = req.headers.get("referer")?.trim();
  if (referer) {
    try {
      const refUrl = new URL(referer);
      if (!host) return false;
      return refUrl.host.toLowerCase() === host.toLowerCase();
    } catch {
      return false;
    }
  }

  // If neither Origin nor Referer is present, allow only when browser explicitly
  // attests same-origin via Sec-Fetch-Site OR a valid CSRF token is provided.
  if (secFetchSite === "same-origin") {
    return true;
  }

  return verifyCsrfTokenFromRequest(req);
}

/**
 * Verify the X-CSRF-Token header (or supplied token) against the NextAuth CSRF cookie.
 */
export function verifyCsrfTokenFromRequest(req: Request, suppliedToken?: string | null): boolean {
  const headerToken = (suppliedToken ?? req.headers.get("x-csrf-token") ?? "").trim();
  if (!headerToken) return false;

  const rawCookie = getCookieValue(req.headers.get("cookie"), [
    "__Host-next-auth.csrf-token",
    "next-auth.csrf-token",
  ]);
  if (!rawCookie) return false;

  const cookieToken = rawCookie.split("|")[0]?.trim() ?? "";
  if (!cookieToken || cookieToken.length !== headerToken.length) {
    return false;
  }

  try {
    return crypto.timingSafeEqual(
      Buffer.from(cookieToken, "utf8"),
      Buffer.from(headerToken, "utf8")
    );
  } catch {
    return false;
  }
}

