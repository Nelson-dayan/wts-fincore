/**
 * Shared Input Validation Utility (Client & Server)
 * Enforces strict allowlist validation, length bounds, type/format checks,
 * and rejects XSS/HTML/script payloads and spreadsheet formula injection (CWE-20).
 */

export interface ValidationResult<T = string> {
  valid: boolean;
  value?: T;
  error?: string;
}

const CONTROL_CHARS_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const HTML_OR_SCRIPT_REGEX =
  /<\s*\/?\s*[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[^>]*|\/[^>]*)?>|<!--[\s\S]*?-->|<!\[CDATA\[|<!DOCTYPE/i;
const DANGEROUS_PROTOCOL_OR_HANDLER_REGEX =
  /(?:javascript|vbscript|data\s*:\s*text\/html)\s*:|\bon\w+\s*=/i;
// Formula injection: leading =, @, tab, CR, or +/- followed by formula/command triggers
const FORMULA_INJECTION_REGEX = /^(?:[=@\t\r]|[+-](?=[A-Za-z_(\["'=|]))/;

export const SAFE_TEXT_PATTERNS = {
  /** Letters, numbers, spaces, and common business punctuation */
  businessName: /^[A-Za-z0-9\s.,&'()\/\-_:#+]+$/,
  /** Human names: letters, spaces, dots, apostrophes, hyphens */
  personName: /^[A-Za-z\s.'\-]+$/,
  /** Codes & prefixes: uppercase/lowercase letters, digits, hyphens, underscores */
  code: /^[A-Za-z0-9_-]+$/,
  /** Tax / registration IDs: alphanumeric, spaces, hyphens, slashes */
  taxId: /^[A-Za-z0-9\s\-\/]+$/,
  /** ISO 4217 currency code */
  currency: /^[A-Z]{3}$/,
  /** MongoDB ObjectId */
  objectId: /^[a-fA-F0-9]{24}$/,
} as const;

/**
 * Checks whether a string contains unsafe HTML, script, event handler,
 * control character, or formula-injection payloads.
 */
export function findUnsafePayloadReason(raw: string): string | null {
  if (CONTROL_CHARS_REGEX.test(raw)) {
    return "contains invalid control characters";
  }
  if (HTML_OR_SCRIPT_REGEX.test(raw)) {
    return "HTML or script tags are not allowed";
  }
  if (DANGEROUS_PROTOCOL_OR_HANDLER_REGEX.test(raw)) {
    return "unsafe script or protocol content is not allowed";
  }
  if (FORMULA_INJECTION_REGEX.test(raw.trimStart())) {
    return "leading formula characters (=, @, +cmd, -cmd) are not allowed";
  }
  return null;
}

export interface SafeStringOptions {
  label?: string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  pattern?: RegExp;
  patternMessage?: string;
  allowFormulaPrefix?: boolean;
}

export function validateSafeString(
  input: unknown,
  opts: SafeStringOptions = {}
): ValidationResult<string> {
  const label = opts.label || "Field";
  const required = opts.required ?? false;
  const minLength = opts.minLength ?? 0;
  const maxLength = opts.maxLength ?? 500;

  if (input === undefined || input === null) {
    if (required) {
      return { valid: false, error: `${label} is required.` };
    }
    return { valid: true, value: "" };
  }

  if (typeof input !== "string") {
    return { valid: false, error: `${label} must be a text value.` };
  }

  const trimmed = input.trim();
  if (!trimmed) {
    if (required) {
      return { valid: false, error: `${label} is required.` };
    }
    return { valid: true, value: "" };
  }

  if (minLength > 0 && trimmed.length < minLength) {
    return {
      valid: false,
      error: `${label} must be at least ${minLength} characters.`,
    };
  }

  if (trimmed.length > maxLength) {
    return {
      valid: false,
      error: `${label} must not exceed ${maxLength} characters.`,
    };
  }

  if (CONTROL_CHARS_REGEX.test(trimmed)) {
    return { valid: false, error: `${label} contains invalid control characters.` };
  }
  if (HTML_OR_SCRIPT_REGEX.test(trimmed)) {
    return { valid: false, error: `${label}: HTML or script tags are not allowed.` };
  }
  if (DANGEROUS_PROTOCOL_OR_HANDLER_REGEX.test(trimmed)) {
    return { valid: false, error: `${label}: unsafe script or protocol content is not allowed.` };
  }
  if (!opts.allowFormulaPrefix && FORMULA_INJECTION_REGEX.test(trimmed)) {
    return {
      valid: false,
      error: `${label}: leading formula characters (=, @, +cmd, -cmd) are not allowed.`,
    };
  }

  if (opts.pattern && !opts.pattern.test(trimmed)) {
    return {
      valid: false,
      error: opts.patternMessage || `${label} contains unsupported characters.`,
    };
  }

  return { valid: true, value: trimmed };
}

export function validateEmailField(
  input: unknown,
  opts: { label?: string; required?: boolean } = {}
): ValidationResult<string> {
  const label = opts.label || "Email";
  const base = validateSafeString(input, {
    label,
    required: opts.required,
    maxLength: 254,
  });
  if (!base.valid) return base;
  if (!base.value) return { valid: true, value: "" };

  const email = base.value.toLowerCase();
  const emailRegex = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
  if (!emailRegex.test(email)) {
    return { valid: false, error: `${label} must be a valid email address.` };
  }
  return { valid: true, value: email };
}

export function validateUrlField(
  input: unknown,
  opts: { label?: string; required?: boolean; allowRelative?: boolean } = {}
): ValidationResult<string> {
  const label = opts.label || "URL";
  const base = validateSafeString(input, {
    label,
    required: opts.required,
    maxLength: 2048,
  });
  if (!base.valid) return base;
  if (!base.value) return { valid: true, value: "" };

  const val = base.value;
  if (opts.allowRelative && val.startsWith("/") && !val.startsWith("//")) {
    return { valid: true, value: val };
  }

  try {
    const parsed = new URL(val);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { valid: false, error: `${label} must start with http:// or https://.` };
    }
    return { valid: true, value: val };
  } catch {
    return { valid: false, error: `${label} must be a valid URL.` };
  }
}

export function validateCodeField(
  input: unknown,
  opts: { label?: string; required?: boolean; minLength?: number; maxLength?: number; uppercase?: boolean } = {}
): ValidationResult<string> {
  const label = opts.label || "Code";
  const base = validateSafeString(input, {
    label,
    required: opts.required,
    minLength: opts.minLength ?? 2,
    maxLength: opts.maxLength ?? 24,
    pattern: SAFE_TEXT_PATTERNS.code,
    patternMessage: `${label} may only contain letters, numbers, hyphens, and underscores.`,
  });
  if (!base.valid) return base;
  if (!base.value) return { valid: true, value: "" };
  return {
    valid: true,
    value: opts.uppercase !== false ? base.value.toUpperCase() : base.value,
  };
}

export function validateCurrencyField(
  input: unknown,
  opts: { label?: string; required?: boolean; defaultCurrency?: string } = {}
): ValidationResult<string> {
  const label = opts.label || "Currency";
  if ((input === undefined || input === null || String(input).trim() === "") && opts.defaultCurrency) {
    return { valid: true, value: opts.defaultCurrency };
  }
  const base = validateSafeString(input, {
    label,
    required: opts.required,
    minLength: 3,
    maxLength: 3,
  });
  if (!base.valid) return base;
  if (!base.value) return { valid: true, value: "" };
  const upper = base.value.toUpperCase();
  if (!SAFE_TEXT_PATTERNS.currency.test(upper)) {
    return { valid: false, error: `${label} must be a 3-letter ISO currency code (e.g. AED, USD).` };
  }
  return { valid: true, value: upper };
}

export function validateEnumField<T extends string>(
  input: unknown,
  allowed: readonly T[],
  opts: { label?: string; required?: boolean; defaultValue?: T; lowercase?: boolean } = {}
): ValidationResult<T | undefined> {
  const label = opts.label || "Value";
  if (input === undefined || input === null || String(input).trim() === "") {
    if (opts.defaultValue !== undefined) {
      return { valid: true, value: opts.defaultValue };
    }
    if (opts.required) {
      return { valid: false, error: `${label} is required.` };
    }
    return { valid: true, value: undefined };
  }
  if (typeof input !== "string") {
    return { valid: false, error: `${label} must be a valid option.` };
  }
  const normalized = (opts.lowercase ? input.trim().toLowerCase() : input.trim()) as T;
  if (!allowed.includes(normalized)) {
    return {
      valid: false,
      error: `${label} must be one of: ${allowed.join(", ")}.`,
    };
  }
  return { valid: true, value: normalized };
}

export function validateNumberField(
  input: unknown,
  opts: { label?: string; required?: boolean; min?: number; max?: number; integer?: boolean } = {}
): ValidationResult<number | undefined> {
  const label = opts.label || "Number";
  if (input === undefined || input === null || input === "") {
    if (opts.required) {
      return { valid: false, error: `${label} is required.` };
    }
    return { valid: true, value: undefined };
  }
  const num = typeof input === "number" ? input : Number(input);
  if (!Number.isFinite(num)) {
    return { valid: false, error: `${label} must be a valid number.` };
  }
  if (opts.integer && !Number.isInteger(num)) {
    return { valid: false, error: `${label} must be a whole number.` };
  }
  if (opts.min !== undefined && num < opts.min) {
    return { valid: false, error: `${label} must be at least ${opts.min}.` };
  }
  if (opts.max !== undefined && num > opts.max) {
    return { valid: false, error: `${label} must not exceed ${opts.max}.` };
  }
  return { valid: true, value: num };
}

export function validateObjectIdField(
  input: unknown,
  opts: { label?: string; required?: boolean } = {}
): ValidationResult<string | null> {
  const label = opts.label || "Identifier";
  if (input === undefined || input === null || String(input).trim() === "") {
    if (opts.required) {
      return { valid: false, error: `${label} is required.` };
    }
    return { valid: true, value: null };
  }
  if (typeof input !== "string") {
    return { valid: false, error: `${label} must be a valid ID.` };
  }
  const trimmed = input.trim();
  if (!SAFE_TEXT_PATTERNS.objectId.test(trimmed)) {
    return { valid: false, error: `${label} has an invalid format.` };
  }
  return { valid: true, value: trimmed };
}

/**
 * Rejects unexpected or privileged fields in JSON request bodies (CWE-20 / AO-3).
 */
export function findUnexpectedFields(
  body: Record<string, unknown>,
  allowedFields: readonly string[]
): string[] {
  const allowedSet = new Set(allowedFields);
  return Object.keys(body).filter((key) => !allowedSet.has(key));
}
