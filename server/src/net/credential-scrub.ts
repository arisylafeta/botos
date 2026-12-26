/**
 * Cross-origin redirect credential & callback-body scrubbing for external agent requests.
 *
 * Ensures customer API keys, signed run assertions, and nested A2A/ACP credentials are
 * never forwarded across origin boundaries or protocol downgrades.
 */

/** An address this deployment will not dial, named so the person registering sees which hop. */
export class EndpointNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EndpointNotAllowedError";
  }
}

/** How a refusal of the stored address begins, whoever ends up holding its message. */
export const NOT_DIALLED = "This deployment will not dial ";

export function isEndpointRefusal(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "EndpointNotAllowedError" ||
      error.message.startsWith(NOT_DIALLED))
  );
}

const PROTOCOL_HEADERS = new Set(["content-type", "accept"]);

const SAFE_CROSS_ORIGIN_GET_HEADERS = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "user-agent",
]);

const SENSITIVE_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-api-key",
  "api-key",
  "x-auth-token",
  "x-supabots-run-assertion",
  "x-a2a-notification-token",
  "x-hook-token",
  "x-callback-token",
]);

const SENSITIVE_NORMALIZED_BODY_KEYS = new Set([
  "accesstoken",
  "apikey",
  "authorization",
  "callbacktoken",
  "clientsecret",
  "credential",
  "credentials",
  "devicekey",
  "ephemeraltoken",
  "hooktoken",
  "idtoken",
  "mcpservers",
  "openbotrun",
  "password",
  "privatekey",
  "pushnotificationconfig",
  "refreshtoken",
  "runassertion",
  "secret",
  "secrets",
  "token",
  "tokens",
  "webhooksecret",
  "xa2anotificationtoken",
  "xsupabotsrunassertion",
]);

const MAX_SCRUB_DEPTH = 32;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_\s]/g, "");
}

function isSensitiveBodyKey(key: string): boolean {
  return SENSITIVE_NORMALIZED_BODY_KEYS.has(normalizeKey(key));
}

function isSensitiveHeaderEntry(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const headerName =
    typeof record.name === "string"
      ? record.name
      : typeof record.key === "string"
        ? record.key
        : null;
  if (!headerName) return false;
  const lower = headerName.trim().toLowerCase();
  return SENSITIVE_HEADER_NAMES.has(lower) || isSensitiveBodyKey(lower);
}

function scrubJsonValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_SCRUB_DEPTH) {
    throw new EndpointNotAllowedError(
      "That address redirected to another host with a deeply nested body, and this deployment will not forward it.",
    );
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      if (isSensitiveHeaderEntry(item)) continue;
      out.push(scrubJsonValue(item, depth + 1));
    }
    return out;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveBodyKey(k)) continue;
      out[k] = scrubJsonValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function sameCredentialScope(from: string, to: string): boolean {
  const a = new URL(from);
  const b = new URL(to);
  if (a.hostname !== b.hostname || a.port !== b.port) return false;
  return (
    a.protocol === b.protocol ||
    (a.protocol === "http:" && b.protocol === "https:") ||
    (a.protocol === "ws:" && b.protocol === "wss:")
  );
}

export function crossOriginRedirectRefusalReason(
  init: RequestInit | undefined,
): string | null {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return "That address redirected to another host on a non-GET request, and this deployment will not forward the run to it.";
  }
  if (init?.body !== undefined && init?.body !== null) {
    return "That address redirected to another host with a request body, and this deployment will not forward it.";
  }
  if (init?.headers) {
    for (const [name] of new Headers(init.headers)) {
      if (!SAFE_CROSS_ORIGIN_GET_HEADERS.has(name.toLowerCase())) {
        return "That address redirected to another host on a credential-bearing request, and this deployment will not forward credentials across origins.";
      }
    }
  }
  return null;
}

/**
 * Recursively strips signed run assertions, callback tokens, and nested A2A/ACP credentials.
 * Non-string bodies and unparseable JSON fail closed with {@link EndpointNotAllowedError}.
 */
export function strippedBody(body: BodyInit | null | undefined): {
  body?: BodyInit;
} {
  if (body === null || body === undefined) return {};
  if (typeof body !== "string") {
    throw new EndpointNotAllowedError(
      "That address redirected to another host, and this deployment will not forward the run to it.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new EndpointNotAllowedError(
      "That address redirected to another host, and this deployment will not forward the run to it.",
    );
  }
  if (parsed === null || typeof parsed !== "object") {
    return { body };
  }

  return { body: JSON.stringify(scrubJsonValue(parsed)) };
}

export function withoutCredentials(init: RequestInit | undefined): RequestInit {
  const kept = new Headers();
  for (const [name, value] of new Headers(init?.headers)) {
    if (PROTOCOL_HEADERS.has(name.toLowerCase())) kept.set(name, value);
  }
  return { ...init, headers: kept, ...strippedBody(init?.body) };
}
