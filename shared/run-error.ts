/**
 * Shared run error classification and secret sanitization for chat turns.
 *
 * Used on both the server (structured JSON analytics logs + defense-in-depth
 * sanitization before SSE/DB persistence) and the web UI (`<RunErrorCard>`).
 */

export type RunErrorCategory =
  | "rate_limit"
  | "timeout"
  | "auth"
  | "context_length"
  | "network"
  | "provider_5xx"
  | "unknown";

export type ClassifiedRunError = {
  category: RunErrorCategory;
  /** Concise, lowercase-start human phrase for `Run failed — <summary>`. */
  summary: string;
  /** Secret-redacted error details suitable for disclosure and logging. */
  sanitizedMessage: string;
};

const MAX_SANITIZED_LENGTH = 4_000;

const SUMMARY_BY_CATEGORY: Record<RunErrorCategory, string> = {
  rate_limit: "the model provider hit a rate limit",
  timeout: "the model took too long to respond",
  auth: "the provider returned an authentication error",
  context_length: "the conversation exceeded the model's context limit",
  network: "the connection to the model provider was interrupted",
  provider_5xx: "the model provider is temporarily unavailable",
  unknown: "the model returned an unexpected error",
};

const REDACTION_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  replacement: string | ((...args: string[]) => string);
}> = [
  // Authorization headers (Bearer, Basic, Token, ApiKey)
  {
    pattern:
      /(authorization\s*[:=]\s*["']?(?:bearer|basic|token|apikey)\s+)[^\s,"'&;}\r\n]+/gi,
    replacement: "$1[REDACTED]",
  },
  // Standalone Bearer / Basic credentials
  {
    pattern: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    replacement: "$1 [REDACTED]",
  },
  // Cookie / Set-Cookie headers
  {
    pattern: /((?:set-)?cookie\s*[:=]\s*)[^\r\n]+/gi,
    replacement: "$1[REDACTED]",
  },
  // x-api-key and similar header assignments
  {
    pattern: /(x-api-key\s*[:=]\s*["']?)[^\s,"'&;}\r\n]+(["']?)/gi,
    replacement: "$1[REDACTED]$2",
  },
  // JSON or key=value credential fields
  {
    pattern:
      /(["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|session[_-]?token|auth[_-]?token|secret[_-]?key|private[_-]?key|password|token|secret)["']?\s*[:=]\s*["']?)[^\s,"'&;)}\r\n]+(["']?)/gi,
    replacement: "$1[REDACTED]$2",
  },
  // Sensitive URL query parameters
  {
    pattern:
      /([?&](?:api[_-]?key|key|token|access[_-]?token|auth|secret)=)[^&#\s"'<>]+/gi,
    replacement: "$1[REDACTED]",
  },
  // JWT tokens (three base64url segments starting with eyJ)
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: "[REDACTED]",
  },
  // Common provider API key formats (OpenAI, Anthropic, OpenRouter, Stripe, Google, xAI, Groq, GitHub, Slack, Resend, HuggingFace)
  {
    pattern: /\bsk-(?:proj-|ant-|or-v1-|svcacct-)?[A-Za-z0-9_-]{12,}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\b(?:xai|gsk|re|hf)_[A-Za-z0-9_-]{12,}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\bxai-[A-Za-z0-9_-]{12,}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/g,
    replacement: "[REDACTED]",
  },
];

const CATEGORY_RULES: ReadonlyArray<{
  category: Exclude<RunErrorCategory, "unknown">;
  patterns: readonly RegExp[];
}> = [
  {
    category: "rate_limit",
    patterns: [
      /\b429\b/,
      /rate[\s_-]*limit/i,
      /too many requests/i,
      /resource[\s_-]*exhausted/i,
      /quota[\s_-]*(?:exceeded|limit|reached)/i,
      /requests? per min(?:ute)?/i,
      /tokens? per min(?:ute)?/i,
      /\b(?:rpm|tpm)\b.*\blimit\b/i,
    ],
  },
  {
    category: "context_length",
    patterns: [
      /context[\s_-]*length[\s_-]*exceeded/i,
      /maximum context length/i,
      /context[\s_-]*window/i,
      /prompt is too long/i,
      /input is too long/i,
      /too many tokens/i,
      /token limit/i,
      /exceeds? (?:the )?max(?:imum)? (?:context|token|input)/i,
      /payload too large/i,
      /request too large/i,
      /\b413\b/,
    ],
  },
  {
    category: "auth",
    patterns: [
      /\b401\b/,
      /\b403\b/,
      /\bunauthorized\b/i,
      /\bforbidden\b/i,
      /invalid[\s_-]*api[\s_-]*key/i,
      /incorrect api key/i,
      /missing api key/i,
      /invalid[\s_-]*x-api-key/i,
      /authentication[\s_-]*(?:error|failed|required)/i,
      /permission[\s_-]*(?:denied|error)/i,
      /expired[\s_-]*(?:token|key|credential)/i,
      /invalid[\s_-]*(?:token|credential|auth)/i,
    ],
  },
  {
    category: "timeout",
    patterns: [
      /\b504\b/,
      /gateway[\s_-]*timeout/i,
      /\btimed[\s_-]*out\b/i,
      /\btimeout\b/i,
      /\betimedout\b/i,
      /\besockettimedout\b/i,
      /deadline[\s_-]*exceeded/i,
    ],
  },
  {
    category: "network",
    patterns: [
      /\beconnreset\b/i,
      /\beconnrefused\b/i,
      /\benotfound\b/i,
      /\beai_again\b/i,
      /\behostunreach\b/i,
      /\bepipe\b/i,
      /socket hang up/i,
      /fetch failed/i,
      /failed to fetch/i,
      /network[\s_-]*error/i,
      /connection (?:closed|reset|refused|dropped|lost|interrupted|terminated)/i,
      /stream (?:interrupted|closed|ended unexpectedly|aborted)/i,
      /unexpected end of (?:json|stream|input)/i,
      /broken pipe/i,
      /\bterminated\b/i,
    ],
  },
  {
    category: "provider_5xx",
    patterns: [
      /\b50[023]\b/,
      /\b529\b/,
      /internal server error/i,
      /bad gateway/i,
      /service unavailable/i,
      /overloaded(?:_error)?/i,
      /server[\s_-]*error/i,
      /upstream[\s_-]*error/i,
      /temporarily unavailable/i,
    ],
  },
];

/** Extract a raw string message from an Error, plain object, or primitive. */
export function extractRunErrorMessage(error: unknown): string {
  if (typeof error === "string") return error.trim();
  if (error instanceof Error) return error.message.trim();
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message.trim();
  }
  if (error == null) return "";
  return String(error).trim();
}

/**
 * Redact accidental API keys, bearer/basic tokens, JWTs, cookies, and query secrets
 * from raw error text before displaying in UI details or writing to logs.
 */
export function sanitizeRunError(raw: string): string {
  let sanitized = raw.trim();
  if (!sanitized) return "Unknown error";

  for (const rule of REDACTION_PATTERNS) {
    sanitized =
      typeof rule.replacement === "string"
        ? sanitized.replace(rule.pattern, rule.replacement)
        : sanitized.replace(rule.pattern, rule.replacement);
  }

  if (sanitized.length > MAX_SANITIZED_LENGTH) {
    sanitized = `${sanitized.slice(0, MAX_SANITIZED_LENGTH)}… [truncated]`;
  }

  return sanitized;
}

/**
 * Classify a raw provider/runtime/network error into a machine-readable category,
 * a calm human-readable summary phrase, and a secret-redacted detail string.
 */
export function classifyRunError(raw: unknown): ClassifiedRunError {
  const extracted = extractRunErrorMessage(raw);
  const sanitizedMessage = sanitizeRunError(extracted);

  for (const rule of CATEGORY_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(sanitizedMessage))) {
      return {
        category: rule.category,
        summary: SUMMARY_BY_CATEGORY[rule.category],
        sanitizedMessage,
      };
    }
  }

  return {
    category: "unknown",
    summary: SUMMARY_BY_CATEGORY.unknown,
    sanitizedMessage,
  };
}

/** Validate an untrusted string as a known `RunErrorCategory`. */
export function isRunErrorCategory(value: unknown): value is RunErrorCategory {
  return typeof value === "string" && Object.hasOwn(SUMMARY_BY_CATEGORY, value);
}
