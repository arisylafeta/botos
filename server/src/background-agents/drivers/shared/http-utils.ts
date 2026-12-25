import { isRecord } from "./json-utils";

/**
 * Reserved HTTP headers that user-supplied `customHeaders` MUST NEVER set or shadow
 * (matched case-insensitively to prevent lowercase `"authorization"` / `"content-type"` overrides).
 */
export const DEFAULT_RESERVED_HTTP_HEADERS: readonly string[] = [
  "authorization",
  "content-type",
  "host",
  "content-length",
  "transfer-encoding",
  "x-supabots-run-assertion",
];

/**
 * Additional headers stripped from custom WebSocket upgrade headers.
 */
export const WS_RESERVED_HTTP_HEADERS: readonly string[] = [
  ...DEFAULT_RESERVED_HTTP_HEADERS,
  "upgrade",
  "connection",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  "sec-websocket-protocol",
];

function hasHeaderCrlf(value: string): boolean {
  return value.includes("\r") || value.includes("\n");
}

/**
 * Copies non-reserved custom headers after case-insensitive filtering and CRLF rejection.
 */
export function sanitizeCustomHeaders(
  customHeaders?: Record<string, string>,
  reservedNames: readonly string[] = DEFAULT_RESERVED_HTTP_HEADERS,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!customHeaders) return headers;

  const reservedLower = new Set<string>(
    reservedNames.map((name) => name.toLowerCase()),
  );

  for (const [k, v] of Object.entries(customHeaders)) {
    if (typeof k !== "string" || typeof v !== "string") continue;
    const trimmedKey = k.trim();
    if (!trimmedKey || hasHeaderCrlf(trimmedKey) || hasHeaderCrlf(v)) continue;
    if (reservedLower.has(trimmedKey.toLowerCase())) continue;
    headers[trimmedKey] = v;
  }

  return headers;
}

export interface BuildRemoteHeadersOptions {
  customHeaders?: Record<string, string>;
  /** Bearer token placed into `Authorization: Bearer <token>` (or `authHeaderName`). */
  bearerToken?: string | null;
  /** Custom auth header name (defaults to `"Authorization"`). */
  authHeaderName?: string;
  /** Custom auth header value prefix (defaults to `"Bearer "` when `bearerToken` is set). */
  authPrefix?: string;
  /** Explicit driver-controlled headers that always win over `customHeaders`. */
  extra?: Record<string, string>;
  /** Additional header names (any casing) forbidden in `customHeaders`. */
  reservedHeaders?: readonly string[];
}

/**
 * Merges user-supplied `customHeaders` with driver-controlled auth and protocol headers.
 * Strips reserved headers (`authorization`, `content-type`, `host`, `x-supabots-run-assertion`,
 * etc.) and any keys present in `extra` or `authHeaderName` case-insensitively before applying
 * authoritative driver headers.
 */
export function buildRemoteHeaders(
  options: BuildRemoteHeadersOptions,
): Record<string, string> {
  const reserved: string[] = [...DEFAULT_RESERVED_HTTP_HEADERS];
  if (options.reservedHeaders) {
    reserved.push(...options.reservedHeaders);
  }
  if (options.authHeaderName) {
    reserved.push(options.authHeaderName);
  }
  if (options.extra) {
    reserved.push(...Object.keys(options.extra));
  }

  const headers = sanitizeCustomHeaders(options.customHeaders, reserved);

  const token = options.bearerToken?.trim();
  if (token) {
    const headerName = options.authHeaderName?.trim() || "Authorization";
    const prefix = options.authPrefix ?? "Bearer ";
    headers[headerName] = `${prefix}${token}`;
  }

  if (options.extra) {
    for (const [k, v] of Object.entries(options.extra)) {
      headers[k] = v;
    }
  }

  return headers;
}

/**
 * Extracts a concise, human-readable error message from a failed HTTP response.
 */
export async function readHttpErrorBody(
  res: Response,
  maxChars = 300,
): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `${res.status} ${res.statusText}`;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (isRecord(parsed)) {
        if (
          isRecord(parsed.error) &&
          typeof parsed.error.message === "string"
        ) {
          return parsed.error.message;
        }
        if (typeof parsed.message === "string") {
          return parsed.message;
        }
        if (typeof parsed.error === "string") {
          return parsed.error;
        }
      }
    } catch {
      // Plain text error body
    }
    return text.slice(0, maxChars);
  } catch {
    return `${res.status} ${res.statusText}`;
  }
}

/**
 * Abort-aware timer helper for reconnect backoff and polling intervals.
 */
export function sleepWithAbort(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Builds the deterministic SupaBots gateway session key (`supabots:<botId|bg>:<sessionId>`).
 */
export function buildDriverSessionKey(
  sessionId: string,
  botId?: string,
  maxLength?: number,
): string {
  const scope = botId && botId.trim().length > 0 ? botId.trim() : "bg";
  const raw = `supabots:${scope}:${sessionId}`;
  if (maxLength !== undefined && raw.length > maxLength) {
    return raw.slice(0, maxLength);
  }
  return raw;
}

interface TrackedAbortEntry {
  runId?: string;
  controller: AbortController;
}

/**
 * Tracks active per-connection `AbortController` instances so individual runs or entire
 * connections can be aborted deterministically on `cancelRun` / `disposeConnection`.
 */
export class AbortControllerRegistry {
  private readonly byConnection = new Map<string, Set<TrackedAbortEntry>>();

  track(
    connectionId: string,
    controller: AbortController,
    runId?: string,
  ): { updateRunId: (id: string) => void; untrack: () => void } {
    let set = this.byConnection.get(connectionId);
    if (!set) {
      set = new Set();
      this.byConnection.set(connectionId, set);
    }
    const entry: TrackedAbortEntry = { runId, controller };
    set.add(entry);

    return {
      updateRunId: (id: string) => {
        entry.runId = id;
      },
      untrack: () => {
        set.delete(entry);
        if (set.size === 0) {
          this.byConnection.delete(connectionId);
        }
      },
    };
  }

  abortRun(connectionId: string, runId: string): void {
    const set = this.byConnection.get(connectionId);
    if (!set) return;
    for (const entry of set) {
      if (entry.runId === runId) {
        entry.controller.abort();
      }
    }
  }

  disposeConnection(connectionId: string): void {
    const set = this.byConnection.get(connectionId);
    if (!set) return;
    for (const entry of set) {
      entry.controller.abort();
    }
    set.clear();
    this.byConnection.delete(connectionId);
  }
}
