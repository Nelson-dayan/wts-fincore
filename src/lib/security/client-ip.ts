const IPV4_PATTERN = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
const IPV6_PATTERN = /^(?:[a-fA-F0-9]{1,4}:){7}[a-fA-F0-9]{1,4}$|^::1$|^::$/;

export function isValidIp(ip: string): boolean {
  if (!ip || typeof ip !== "string") return false;
  const clean = ip.trim();
  if (clean.length > 45 || clean.length < 3) return false;
  return clean === "localhost" || clean === "127.0.0.1" || clean === "::1" || IPV4_PATTERN.test(clean) || IPV6_PATTERN.test(clean);
}

/** Best-effort client IP for rate limiting (trust boundary: set by your edge/proxy). */
export function getClientIpFromHeaders(h: Headers): string {
  // 1. Prefer x-real-ip if present and valid (reverse proxy edge overwrites this header, preventing client spoofing)
  const realIp = h.get("x-real-ip")?.trim();
  if (realIp && isValidIp(realIp)) {
    return realIp;
  }

  // 2. Cloudflare Connecting IP header
  const cfIp = h.get("cf-connecting-ip")?.trim();
  if (cfIp && isValidIp(cfIp)) {
    return cfIp;
  }

  // 3. Fallback to X-Forwarded-For: sanitize and extract first valid IP
  const forwarded = h.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((s) => s.trim());
    for (const part of parts) {
      if (isValidIp(part)) {
        return part;
      }
    }
  }

  return "unknown";
}

export function getClientIpFromRequest(req: Request): string {
  return getClientIpFromHeaders(req.headers);
}
