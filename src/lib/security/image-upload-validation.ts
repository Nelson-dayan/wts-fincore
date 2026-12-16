export const MAX_IMAGE_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_IMAGE_DATA_URL_LENGTH = 3 * 1024 * 1024; // ~2 MB raw + base64 overhead

const ALLOWED_IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);
const DANGEROUS_EXTENSIONS = new Set([
  "php", "php3", "php4", "php5", "php7", "php8", "phtml", "phar",
  "asp", "aspx", "jsp", "jspx", "cfm", "cgi", "pl", "py", "rb",
  "sh", "bash", "bat", "cmd", "ps1", "exe", "dll", "msi",
  "js", "mjs", "cjs", "ts", "html", "htm", "xhtml", "xml",
]);

/**
 * Validate an uploaded filename against path traversal, null bytes,
 * double/executable extensions, and non-image extensions.
 */
export function validateUploadFilename(filename: string): { valid: boolean; error?: string } {
  if (!filename || typeof filename !== "string") {
    return { valid: false, error: "Filename is required." };
  }

  // Reject null bytes, control chars, path separators, and parent-directory traversal
  if (/[\x00-\x1f\x7f]/.test(filename) || filename.includes("\0")) {
    return { valid: false, error: "Invalid filename characters." };
  }
  if (filename.includes("/") || filename.includes("\\") || filename.includes("..")) {
    return { valid: false, error: "Path traversal sequences are not allowed in filenames." };
  }

  const trimmed = filename.trim();
  const segments = trimmed.split(".").filter(Boolean);
  if (segments.length < 2) {
    return { valid: false, error: "File must have a valid image extension." };
  }

  const ext = segments[segments.length - 1].toLowerCase();
  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return { valid: false, error: `Unsupported file extension (.${ext}). Allowed: PNG, JPG, GIF, WebP, SVG.` };
  }

  // Reject double extensions where any earlier segment is a known executable/script extension
  for (let i = 1; i < segments.length - 1; i++) {
    const mid = segments[i].toLowerCase();
    if (DANGEROUS_EXTENSIONS.has(mid)) {
      return { valid: false, error: "Double or executable file extensions are not allowed." };
    }
  }

  return { valid: true };
}

/**
 * Validate raster image magic bytes (PNG, JPEG, GIF, WebP) from raw bytes.
 * Rejects HTML/SVG/PHP polyglots and MIME mismatches.
 */
export function validateImageMagicBytes(
  bytes: Uint8Array,
  declaredMime?: string
): { valid: boolean; detectedMime?: string; error?: string } {
  if (!bytes || bytes.length < 4) {
    return { valid: false, error: "File is empty or too small to be a valid image." };
  }

  let detectedMime: string | null = null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    detectedMime = "image/png";
  }
  // JPEG: FF D8 FF
  else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    detectedMime = "image/jpeg";
  }
  // GIF: GIF87a or GIF89a
  else if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    detectedMime = "image/gif";
  }
  // WebP: RIFF....WEBP
  else if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    detectedMime = "image/webp";
  }

  if (!detectedMime) {
    return { valid: false, error: "File content does not match a valid PNG, JPEG, GIF, or WebP image." };
  }

  if (declaredMime) {
    const norm = declaredMime.toLowerCase().trim();
    const normalizedDeclared = norm === "image/jpg" || norm === "image/pjpeg" ? "image/jpeg" : norm;
    if (normalizedDeclared !== detectedMime) {
      return { valid: false, error: "Image content does not match its declared MIME type." };
    }
  }

  // Scan the header/tail for embedded script/PHP/HTML polyglot markers
  const sampleLen = Math.min(bytes.length, 4096);
  let ascii = "";
  for (let i = 0; i < sampleLen; i++) {
    ascii += String.fromCharCode(bytes[i]);
  }
  const lower = ascii.toLowerCase();
  if (lower.includes("<?php") || lower.includes("<script") || lower.includes("<svg")) {
    return { valid: false, error: "Image contains disallowed script or markup content." };
  }

  return { valid: true, detectedMime };
}

/**
 * Server-side validation for image data URLs or safe image paths/URLs.
 */
export function validateServerImageSrc(value: unknown): { valid: boolean; error?: string } {
  if (value === undefined || value === null || value === "") {
    return { valid: true };
  }
  if (typeof value !== "string") {
    return { valid: false, error: "Image value must be a string." };
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return { valid: true };
  }

  if (trimmed.startsWith("data:")) {
    if (trimmed.length > MAX_IMAGE_DATA_URL_LENGTH) {
      return { valid: false, error: "Image exceeds maximum allowed size (2MB)." };
    }
    const match = trimmed.match(/^data:(image\/(?:png|jpeg|jpg|gif|webp));base64,([A-Za-z0-9+/=]+)$/i);
    if (!match) {
      return { valid: false, error: "Only base64-encoded PNG, JPEG, GIF, or WebP images are allowed." };
    }
    const declaredMime = match[1].toLowerCase();
    const b64 = match[2];
    const buf = Buffer.from(b64, "base64");
    if (buf.length > MAX_IMAGE_UPLOAD_BYTES) {
      return { valid: false, error: "Decoded image exceeds maximum allowed size (2MB)." };
    }
    return validateImageMagicBytes(new Uint8Array(buf), declaredMime);
  }

  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.includes("..")) {
    return { valid: true };
  }

  if (trimmed.startsWith("https://")) {
    try {
      new URL(trimmed);
      return { valid: true };
    } catch {
      return { valid: false, error: "Invalid image URL." };
    }
  }

  return { valid: false, error: "Invalid or unsupported image source." };
}

