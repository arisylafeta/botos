/**
 * Strangler seam for Wave 4 (`A14`) domain-scoped Hono RPC (`hc<DomainRoutes>`) clients.
 *
 * Centralizes three cross-cutting browser transport invariants in one place so every domain client
 * behaves identically to `lib/client.ts` and `lib/api/request.ts`:
 * 1. Dynamic `x-supabots-org` header propagation read per request (never cached across org switches).
 * 2. Session cookies (`credentials: "include"`), `OpenBot-Client` header, reachability tracking,
 *    and client-version refusal detection.
 * 3. RFC-9457 Problem Details (`application/problem+json`) and legacy `{ error, code }` decoding
 *    into the app's canonical `ClientError`.
 */

import { ClientError, withClientName } from "@/lib/client";
import { noteRefusal } from "@/lib/client-version/refusal";
import { noteAnswer, noteNoAnswer } from "@/lib/desktop/reachability";
import { organizationId } from "@/lib/organizations/current";

/** Canonical organization routing header sent on Wave 4 domain RPC requests. */
export const SUPABOTS_ORG_HEADER = "x-supabots-org";

export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

/**
 * RFC-9457 Problem Details payload (`application/problem+json`), plus legacy `{ error, code }`.
 */
export interface ProblemDetails {
  readonly type?: string;
  readonly title?: string;
  readonly status?: number;
  readonly detail?: string;
  readonly instance?: string;
  readonly code?: string;
  readonly error?: string;
  readonly [extension: string]: unknown;
}

export interface DomainClientOptions {
  /** Underlying fetch implementation (defaults to `globalThis.fetch`). */
  readonly fetch?: FetchLike;
  /** Supplies the active organization id per request (defaults to `organizationId`). */
  readonly getOrganizationId?: () => string;
  /** Extra headers evaluated per request and merged before caller-supplied headers. */
  readonly headers?: () => Record<string, string>;
}

export interface DomainRequestInit extends Omit<RequestInit, "body"> {
  /** JSON-serializable payload (automatically sets `content-type: application/json`). */
  readonly json?: unknown;
  /** Raw fetch body when not sending JSON. */
  readonly body?: BodyInit | null;
  /** Fallback message shown if the server sends no RFC-9457 `detail`/`title` or legacy `error`. */
  readonly fallback?: string;
}

export interface HcClientInit {
  readonly fetch: FetchLike;
  readonly headers: () => Record<string, string>;
}

export interface DomainClient {
  readonly basePath: string;
  readonly fetch: FetchLike;
  readonly headers: () => Record<string, string>;
  request(path: string, init?: DomainRequestInit): Promise<Response>;
  json<T>(path: string, init?: DomainRequestInit): Promise<T>;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses an unknown decoded JSON value into an RFC-9457 `ProblemDetails` record, or `null` when
 * the payload is not a JSON object.
 */
export function parseProblemDetails(value: unknown): ProblemDetails | null {
  if (!isPlainRecord(value)) return null;
  return {
    ...value,
    ...(typeof value.type === "string" ? { type: value.type } : {}),
    ...(typeof value.title === "string" ? { title: value.title } : {}),
    ...(typeof value.status === "number" ? { status: value.status } : {}),
    ...(typeof value.detail === "string" ? { detail: value.detail } : {}),
    ...(typeof value.instance === "string" ? { instance: value.instance } : {}),
    ...(typeof value.code === "string" ? { code: value.code } : {}),
    ...(typeof value.error === "string" ? { error: value.error } : {}),
  };
}

/**
 * Decodes a non-OK HTTP response into `ClientError`, preferring RFC-9457 `detail`, then legacy
 * `error`, then RFC-9457 `title`, then the caller's `fallback`.
 */
export async function decodeProblemDetails(
  response: Response,
  fallback?: string,
): Promise<ClientError> {
  const raw: unknown = await response.json().catch(() => null);
  const problem = parseProblemDetails(raw);
  const message =
    nonEmptyString(problem?.detail) ??
    nonEmptyString(problem?.error) ??
    nonEmptyString(problem?.title) ??
    fallback ??
    "That request failed.";
  const code = nonEmptyString(problem?.code);
  return new ClientError(message, response.status, code, problem ?? undefined);
}

function mergeRequestHeaders(
  defaults: Record<string, string>,
  callerHeaders?: HeadersInit,
): Headers {
  const merged = new Headers();
  for (const [key, value] of Object.entries(defaults)) {
    merged.set(key, value);
  }
  if (callerHeaders) {
    const incoming = new Headers(callerHeaders);
    incoming.forEach((value, key) => {
      merged.set(key, value);
    });
  }
  const named = withClientName(merged);
  return named instanceof Headers ? named : new Headers(named);
}

function joinBasePath(basePath: string, path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  if (!basePath) return path;
  const trimmedBase = basePath.endsWith("/") ? basePath.slice(0, -1) : basePath;
  if (!path) return trimmedBase;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${trimmedBase}${normalizedPath}`;
}

/**
 * Canonical browser `fetch` wrapper for domain RPC clients: attaches `credentials: "include"`,
 * `OpenBot-Client`, reachability tracking, and 400 client-version refusal detection.
 */
export async function clientFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  transport: FetchLike = globalThis.fetch,
): Promise<Response> {
  let response: Response;
  try {
    response = await transport(input, {
      ...init,
      headers: withClientName(init.headers),
      credentials: "include",
    });
  } catch (error) {
    noteNoAnswer(error);
    throw error;
  }
  const noted = noteAnswer(response);
  if (response.status === 502) await noted;
  if (response.status === 400) await noteRefusal(response);
  return response;
}

/**
 * Creates the per-request header supplier and fetch wrapper shared by `createDomainClient` and
 * Wave 4 `hc<DomainRoutes>(basePath, createHcClientInit(options))`.
 */
export function createHcClientInit(
  options: DomainClientOptions = {},
): HcClientInit {
  const transport = options.fetch ?? globalThis.fetch;
  const getOrg = options.getOrganizationId ?? organizationId;
  const extraHeaders = options.headers;

  const headers = (): Record<string, string> => ({
    ...(extraHeaders ? extraHeaders() : {}),
    [SUPABOTS_ORG_HEADER]: getOrg(),
  });

  const wrappedFetch: FetchLike = (input, init) => {
    const mergedHeaders = mergeRequestHeaders(headers(), init?.headers);
    return clientFetch(input, { ...init, headers: mergedHeaders }, transport);
  };

  return { fetch: wrappedFetch, headers };
}

/**
 * Adapter factory ready for Wave 4 (`A14`) Hono `hc<DomainRoutes>` cutover:
 * `createDomainClientWith("/api/bots", (base, init) => hc<BotsRoutes>(base, init))`.
 */
export function createDomainClientWith<TClient>(
  basePath: string,
  factory: (basePath: string, init: HcClientInit) => TClient,
  options: DomainClientOptions = {},
): TClient {
  return factory(basePath, createHcClientInit(options));
}

/**
 * Creates a lightweight domain HTTP client that propagates `x-supabots-org` on every request and
 * decodes RFC-9457 errors into `ClientError`.
 */
export function createDomainClient(
  basePath = "",
  options: DomainClientOptions = {},
): DomainClient {
  const { fetch: domainFetch, headers } = createHcClientInit(options);

  async function request(
    path: string,
    init: DomainRequestInit = {},
  ): Promise<Response> {
    const { json, fallback, body, headers: callerHeaders, ...rest } = init;
    const finalHeaders = new Headers(callerHeaders);
    let serializedBody = body;
    if (json !== undefined) {
      if (!finalHeaders.has("content-type")) {
        finalHeaders.set("content-type", "application/json");
      }
      serializedBody = JSON.stringify(json);
    }
    const response = await domainFetch(joinBasePath(basePath, path), {
      ...rest,
      headers: finalHeaders,
      body: serializedBody,
    });
    if (!response.ok) {
      throw await decodeProblemDetails(response, fallback);
    }
    return response;
  }

  async function json<T>(
    path: string,
    init: DomainRequestInit = {},
  ): Promise<T> {
    const response = await request(path, init);
    if (response.status === 204) {
      return undefined as T;
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new ClientError(
        init.fallback ?? "That request failed.",
        response.status,
      );
    }
  }

  return {
    basePath,
    fetch: domainFetch,
    headers,
    request,
    json,
  };
}
