/**
 * Security validation and sanitization for phone and contact number fields.
 * Remediates Finding #04 (Improper Input Validation / Stored XSS via phone fields).
 *
 * Conforms to ITU-T E.164:
 * - 7 to 15 digits
 * - Optional leading '+'
 * - Allowed formatting characters: spaces, hyphens, parentheses, dots
 * - Strictly rejects HTML tags, scripts, letters, and out-of-range payloads
 */

export interface PhoneValidationResult {
  valid: boolean;
  normalized?: string;
  error?: string;
}

const PHONE_REGEX = /^\+?[0-9 \-\(\)\.]{7,25}$/;
const SCRIPT_OR_HTML_PATTERN = /<[^>]*>|javascript:|data:|vbscript:|alert\(|[<>'"`]/i;

export function validatePhoneNumber(
  input: unknown,
  options: { required?: boolean } = { required: true }
): PhoneValidationResult {
  if (input === null || input === undefined || input === "") {
    if (options.required) {
      return { valid: false, error: "Phone number is required." };
    }
    return { valid: true, normalized: "" };
  }

  if (typeof input !== "string") {
    return { valid: false, error: "Phone number must be a valid text string." };
  }

  const trimmed = input.trim();

  if (trimmed === "") {
    if (options.required) {
      return { valid: false, error: "Phone number is required." };
    }
    return { valid: true, normalized: "" };
  }

  // 1. Immediate rejection of control characters (newlines, carriage returns, tabs)
  if (/[\r\n\t\f\v]/.test(trimmed)) {
    return {
      valid: false,
      error: "Invalid phone number: line breaks, tabs, and control characters are prohibited.",
    };
  }

  // 2. Immediate rejection of malicious markup or XSS payloads
  if (SCRIPT_OR_HTML_PATTERN.test(trimmed)) {
    return {
      valid: false,
      error: "Invalid phone number: special characters, HTML tags, or script payloads are prohibited.",
    };
  }

  // 2. Reject alphabetic or non-phone characters
  if (/[a-zA-Z]/.test(trimmed)) {
    return {
      valid: false,
      error: "Invalid phone number: alphabetic characters are not allowed. Only digits and formatting symbols (+, -, space, parentheses) are accepted.",
    };
  }

  // 3. Overall pattern check
  if (!PHONE_REGEX.test(trimmed)) {
    return {
      valid: false,
      error: "Invalid phone number format. Must contain 7 to 15 digits with valid country code or formatting symbols.",
    };
  }

  // 4. Strict digit count validation (E.164: 7 to 15 digits)
  const digitsOnly = trimmed.replace(/\D/g, "");
  if (digitsOnly.length < 7 || digitsOnly.length > 15) {
    return {
      valid: false,
      error: `Invalid phone number length (${digitsOnly.length} digits). Standard phone numbers must contain between 7 and 15 digits.`,
    };
  }

  // 5. Clean up redundant consecutive whitespace
  const normalized = trimmed.replace(/\s+/g, " ");

  return {
    valid: true,
    normalized,
  };
}

