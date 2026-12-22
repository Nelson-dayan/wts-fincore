import assert from "node:assert/strict";
import {
  validateSafeString,
  validateEmailField,
  validateUrlField,
  validateCodeField,
  validateCurrencyField,
  validateObjectIdField,
  findUnexpectedFields,
  SAFE_TEXT_PATTERNS,
} from "../src/lib/security/input-validation";
import { isSameOriginRequest, verifyCsrfTokenFromRequest } from "../src/lib/security/csrf";
import { validateServerImageSrc } from "../src/lib/security/image-upload-validation";
import { enforceApiRateLimit } from "../src/lib/rate-limit/api-rate-limit";

// 1. Input Validation (CWE-20)
assert.equal(validateSafeString("<script>alert(1)</script>", { label: "Name" }).valid, false);
assert.equal(validateSafeString("<img src=x onerror=alert(1)>", { label: "Name" }).valid, false);
assert.equal(validateSafeString("=CMD|'/C calc'!A0", { label: "Name" }).valid, false);
assert.equal(validateSafeString("@SUM(1+1)", { label: "Name" }).valid, false);
assert.equal(validateSafeString("+cmd|calc", { label: "Name" }).valid, false);
assert.equal(validateSafeString("-cmd|calc", { label: "Name" }).valid, false);
assert.equal(validateUrlField("javascript:alert(1)").valid, false);
assert.equal(validateEmailField("bad-email").valid, false);
assert.equal(validateCodeField("INV<1>").valid, false);
assert.equal(validateCurrencyField("INVALID").valid, false);
assert.equal(validateObjectIdField("not-an-id").valid, false);
assert.deepEqual(findUnexpectedFields({ name: "Ok", isAdmin: true }, ["name"]), ["isAdmin"]);

// Valid inputs accepted
assert.equal(
  validateSafeString("WTS FinCore LLC", {
    label: "Company",
    required: true,
    pattern: SAFE_TEXT_PATTERNS.businessName,
  }).valid,
  true
);
assert.equal(
  validateSafeString("Arpit Kumar", {
    label: "Name",
    required: true,
    pattern: SAFE_TEXT_PATTERNS.personName,
  }).valid,
  true
);
assert.equal(validateEmailField("user@example.com", { required: true }).valid, true);
assert.equal(validateUrlField("https://example.com").valid, true);
assert.equal(validateCodeField("wts-01").value, "WTS-01");
assert.equal(validateCurrencyField("aed").value, "AED");

// 2. CSRF (NGL-01 / NGL-08)
const crossOriginReq = new Request("https://app.example.com/api/admin/clients", {
  method: "POST",
  headers: { host: "app.example.com", origin: "https://evil.com" },
});
assert.equal(isSameOriginRequest(crossOriginReq), false);

const secFetchCrossReq = new Request("https://app.example.com/api/admin/clients", {
  method: "POST",
  headers: { host: "app.example.com", "sec-fetch-site": "cross-site" },
});
assert.equal(isSameOriginRequest(secFetchCrossReq), false);

const missingHeadersReq = new Request("https://app.example.com/api/admin/clients", {
  method: "POST",
  headers: { host: "app.example.com" },
});
assert.equal(isSameOriginRequest(missingHeadersReq), false);

const secFetchSameReq = new Request("https://app.example.com/api/admin/clients", {
  method: "POST",
  headers: { host: "app.example.com", "sec-fetch-site": "same-origin" },
});
assert.equal(isSameOriginRequest(secFetchSameReq), true);

const sameOriginReq = new Request("https://app.example.com/api/admin/clients", {
  method: "POST",
  headers: {
    host: "app.example.com",
    origin: "https://app.example.com",
    cookie: "__Host-next-auth.csrf-token=abc123token%7Chash",
    "x-csrf-token": "abc123token",
  },
});
assert.equal(isSameOriginRequest(sameOriginReq), true);
assert.equal(verifyCsrfTokenFromRequest(sameOriginReq), true);

const badCsrfReq = new Request("https://app.example.com/api/admin/clients", {
  method: "POST",
  headers: {
    host: "app.example.com",
    origin: "https://app.example.com",
    cookie: "__Host-next-auth.csrf-token=abc123token%7Chash",
    "x-csrf-token": "wrongtoken1",
  },
});
assert.equal(verifyCsrfTokenFromRequest(badCsrfReq), false);

// 3. Upload Validation (NGL-02)
assert.equal(validateServerImageSrc("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=").valid, false);
assert.equal(validateServerImageSrc("data:text/html;base64,PHNjcmlwdD4=").valid, false);
assert.equal(
  validateServerImageSrc(
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  ).valid,
  true
);

// 4. Rate Limiting (NGL-06)
const rlReq = new Request("https://app.example.com/api/admin/search", {
  headers: { "x-forwarded-for": "203.0.113.55" },
});
assert.equal(enforceApiRateLimit(rlReq, "test-bucket", "u1", 2, 60000), null);
assert.equal(enforceApiRateLimit(rlReq, "test-bucket", "u1", 2, 60000), null);
const blocked = enforceApiRateLimit(rlReq, "test-bucket", "u1", 2, 60000);
assert.ok(blocked !== null && blocked.status === 429);

console.log("ALL_SECURITY_ASSERTIONS_PASSED");
