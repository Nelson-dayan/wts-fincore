try {
  process.loadEnvFile?.(".env");
} catch {
  // Ignore if .env is not present
}

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { connectDB } from "../src/lib/db/connect";
import { UserModel } from "../src/lib/db/models";
import { RevokedSessionModel } from "../src/lib/db/models/revoked-session.model";
import { isSameOriginRequest, verifyCsrfTokenFromRequest } from "../src/lib/security/csrf";
import {
  validateSafeString,
  validateEmailField,
  validateUrlField,
  findUnexpectedFields,
} from "../src/lib/security/input-validation";
import {
  validateUploadFilename,
  validateImageMagicBytes,
  validateServerImageSrc,
  MAX_IMAGE_DATA_URL_LENGTH,
} from "../src/lib/security/image-upload-validation";
import { validatePoDataUrlString, MAX_PO_DATA_URL_LENGTH } from "../src/lib/api/po-upload";
import { authOptions } from "../src/lib/auth/options";
import {
  revokeSessionToken,
  isSessionRevoked,
  revokeAllUserSessions,
  isUserSessionRevoked,
} from "../src/lib/auth/session-revocation";
import { GET as logoutGet, POST as logoutPost } from "../src/app/api/auth/logout/route";
import { POST as forgotPasswordPost } from "../src/app/api/auth/forgot-password/route";
import { POST as resetPasswordPost } from "../src/app/api/auth/reset-password/route";
import nextConfig from "../next.config";

async function run() {
  console.log("=== 1. CSRF BYPASS & CROSS-ORIGIN TESTS ===");
  assert.equal(
    isSameOriginRequest(
      new Request("https://app.example.com/api/admin/clients", {
        method: "POST",
        headers: { host: "app.example.com", origin: "https://evil.com" },
      })
    ),
    false,
    "Cross-origin Origin must be rejected"
  );
  assert.equal(
    isSameOriginRequest(
      new Request("https://app.example.com/api/admin/clients", {
        method: "POST",
        headers: { host: "app.example.com", origin: "null" },
      })
    ),
    false,
    "Null Origin must be rejected"
  );
  assert.equal(
    isSameOriginRequest(
      new Request("https://app.example.com/api/admin/clients", {
        method: "POST",
        headers: { host: "app.example.com", "sec-fetch-site": "cross-site" },
      })
    ),
    false,
    "Sec-Fetch-Site: cross-site must be rejected"
  );
  assert.equal(
    isSameOriginRequest(
      new Request("https://app.example.com/api/admin/clients", {
        method: "POST",
        headers: { host: "app.example.com" },
      })
    ),
    false,
    "Headerless state-changing request without CSRF token must be rejected"
  );
  assert.equal(
    verifyCsrfTokenFromRequest(
      new Request("https://app.example.com/api/admin/clients", {
        method: "POST",
        headers: {
          host: "app.example.com",
          origin: "https://app.example.com",
          cookie: "__Host-next-auth.csrf-token=sessionA-token%7Chash",
          "x-csrf-token": "sessionB-token",
        },
      })
    ),
    false,
    "Cross-session CSRF token must be rejected"
  );

  const logoutGetRes = await logoutGet();
  assert.equal(logoutGetRes.status, 405, "GET /api/auth/logout must return 405");

  const logoutNoCsrfRes = await logoutPost(
    new Request("https://app.example.com/api/auth/logout", {
      method: "POST",
      headers: { host: "app.example.com", origin: "https://app.example.com" },
    })
  );
  assert.equal(logoutNoCsrfRes.status, 403, "POST /api/auth/logout without CSRF must return 403");
  console.log("PASS [1]: All CSRF bypass attempts rejected");

  console.log("=== 2. SERVER-SIDE INPUT VALIDATION NEGATIVE TESTS ===");
  for (const payload of [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "=CMD|'/C calc'!A0",
    "@SUM(1+1)",
    "+cmd|calc",
    "-cmd|calc",
    "abc\x00def",
  ]) {
    assert.equal(
      validateSafeString(payload, { label: "Field" }).valid,
      false,
      `Unsafe payload should be rejected: ${payload}`
    );
  }
  assert.equal(validateUrlField("javascript:alert(1)").valid, false);
  assert.equal(validateEmailField("not-an-email").valid, false);
  assert.deepEqual(findUnexpectedFields({ name: "Test", isAdmin: true, permissions: [] }, ["name"]), [
    "isAdmin",
    "permissions",
  ]);
  const badForgotRes = await forgotPasswordPost(
    new Request("https://app.example.com/api/auth/forgot-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "<script>@evil.com" }),
    })
  );
  assert.equal(badForgotRes.status, 400, "Invalid email on forgot-password must return 400");
  console.log("PASS [2]: Server-side input validation rejected all adversarial payloads");

  console.log("=== 3. MALICIOUS FILE UPLOAD & MIME SPOOFING TESTS ===");
  assert.equal(validateUploadFilename("../../etc/passwd.png").valid, false);
  assert.equal(validateUploadFilename("evil.png\x00.php").valid, false);
  assert.equal(validateUploadFilename("shell.php.png").valid, false);
  assert.equal(
    validateImageMagicBytes(new TextEncoder().encode("<script>alert(1)</script>"), "image/png").valid,
    false
  );
  // Valid PNG magic bytes spoofed as image/jpeg
  assert.equal(
    validateImageMagicBytes(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
      "image/jpeg"
    ).valid,
    false
  );
  assert.equal(validateServerImageSrc("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=").valid, false);
  const oversizedImg = `data:image/png;base64,${"A".repeat(MAX_IMAGE_DATA_URL_LENGTH + 10)}`;
  assert.equal(validateServerImageSrc(oversizedImg).valid, false);
  const oversizedPo = `data:application/pdf;base64,${"A".repeat(MAX_PO_DATA_URL_LENGTH + 10)}`;
  assert.equal(validatePoDataUrlString(oversizedPo).ok, false);
  console.log("PASS [3]: Malicious uploads, MIME spoofing, traversal & oversized files rejected");

  console.log("=== 4. LIVE MONGODB SESSION REVOCATION & RACE-CONDITION RESET TESTS ===");
  await connectDB();
  const testSid = `adv-sid-${crypto.randomUUID()}`;
  const testJti = `adv-jti-${crypto.randomUUID()}`;
  const testEmail = `adv-reset-${crypto.randomUUID()}@example.com`;
  const rawToken = crypto.randomBytes(32).toString("hex");
  const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");
  let createdUserId: string | null = null;

  try {
    // 4a. Revoked session replay
    await revokeSessionToken(testSid, new Date(Date.now() + 60_000), undefined, "adv_test");
    await revokeSessionToken(testJti, new Date(Date.now() + 60_000), undefined, "adv_test");
    assert.equal(await isSessionRevoked(testSid), true);
    const jwtRes = await authOptions.callbacks!.jwt!({
      token: { sub: "507f1f77bcf86cd799439011", role: "admin", sid: testSid, jti: testJti },
      trigger: "update",
    } as any);
    assert.equal((jwtRes as any).isRevoked, true);
    assert.equal(jwtRes.role, undefined);

    await revokeAllUserSessions("507f1f77bcf86cd799439012", "adv_pw_change");
    assert.equal(
      await isUserSessionRevoked("507f1f77bcf86cd799439012", Math.floor(Date.now() / 1000) - 30),
      true
    );

    // 4b. Simultaneous password-reset race condition test
    const userDoc = await UserModel.create({
      name: "Adversarial Reset Test",
      email: testEmail,
      password: "OldPassword!12345",
      role: "employee",
      isActive: true,
      resetPasswordToken: hashedToken,
      resetPasswordExpires: new Date(Date.now() + 15 * 60 * 1000),
    });
    createdUserId = String(userDoc._id);

    const makeResetReq = () =>
      new Request("https://app.example.com/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.77" },
        body: JSON.stringify({
          email: testEmail,
          token: rawToken,
          password: "NewStrong!Password99",
        }),
      });

    const [resA, resB] = await Promise.all([
      resetPasswordPost(makeResetReq()),
      resetPasswordPost(makeResetReq()),
    ]);
    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(
      statuses,
      [200, 400],
      `Expected exactly one 200 and one 400 on concurrent reset, got ${statuses.join(",")}`
    );
    console.log("PASS [4]: Revoked session replay blocked & concurrent reset token consumed atomically [200, 400]");
  } finally {
    await RevokedSessionModel.deleteMany({ jti: { $in: [testSid, testJti] } });
    if (createdUserId) {
      await UserModel.deleteOne({ _id: createdUserId });
    }
  }

  console.log("=== 5. CSP, ISOLATION HEADERS & HTTPS ENFORCEMENT CHECKS ===");
  const headerRules = await nextConfig.headers!();
  const rootHeaders = headerRules[0]?.headers ?? [];
  const headerMap = new Map(rootHeaders.map((h) => [h.key, h.value]));
  const csp = headerMap.get("Content-Security-Policy") || "";
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes("object-src 'none'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.ok(csp.includes("base-uri 'self'"));
  assert.ok(csp.includes("form-action 'self'"));
  assert.equal(headerMap.get("Cross-Origin-Opener-Policy"), "same-origin");
  assert.equal(headerMap.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal(headerMap.get("Cross-Origin-Embedder-Policy"), "credentialless");
  assert.equal(headerMap.get("X-Frame-Options"), "DENY");
  assert.equal(headerMap.get("X-Content-Type-Options"), "nosniff");

  const proxySource = fs.readFileSync(path.resolve("src/proxy.ts"), "utf8");
  assert.ok(proxySource.includes("x-forwarded-proto"), "proxy.ts must enforce HTTPS redirect");
  console.log("PASS [5]: CSP, isolation headers & HTTPS enforcement verified");

  console.log("\nALL_ADVERSARIAL_SECURITY_TESTS_PASSED");
  process.exit(0);
}

run().catch((err) => {
  console.error("ADVERSARIAL_SECURITY_TEST_FAILED:", err);
  process.exit(1);
});
