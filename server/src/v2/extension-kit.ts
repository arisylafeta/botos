import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  type DelegateOptions,
  delegateV1,
  problem,
  toProblemResponse,
  type V2Context,
  type V2Deps,
} from "./org";

/**
 * Shared helpers for the `/api/v2` extension modules (T5): skills, memory, routines,
 * capabilities, computers, deliveries and the enterprise stubs.
 *
 * Every helper keeps the T4 contract: errors are RFC-9457 `application/problem+json`, successes are
 * the OpenAPI envelope, and the domain work stays in the v1 route it delegates to.
 */

/** Refuses a non-admin caller with a 403 problem. Returns `null` when the caller is an admin. */
export function requireAdmin(
  context: V2Context,
  detail = "Only an admin can do this.",
): Response | null {
  if (context.var.actor.role === "admin") return null;
  return problem(context, 403, detail, { code: "admin_only" });
}

/**
 * A clean refusal for an operation this deployment does not offer (an enterprise-only module, or a
 * feature whose backing service is not configured). Never a raw 404: the UI reads `code`.
 */
export function notAvailable(
  context: Context,
  detail: string,
  code = "not_available",
  status: ContentfulStatusCode = 501,
): Response {
  return problem(context, status, detail, { code });
}

/** `{ [key]: [], nextCursor: null }` — the empty cursor page every list operation answers with. */
export function emptyPage<K extends string>(
  key: K,
  extra: Record<string, unknown> = {},
): Record<K, never[]> & { nextCursor: null } {
  return { [key]: [], nextCursor: null, ...extra } as Record<K, never[]> & {
    nextCursor: null;
  };
}

/** Reads a JSON request body, `undefined` when there is none or it is not JSON. */
export async function readJson<T = unknown>(
  context: Context,
): Promise<T | undefined> {
  const text = await context.req.text().catch(() => "");
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

/**
 * True when the v1 app has no route at this path at all — the store behind it was not configured
 * for this deployment — as opposed to a mounted route answering 404 for a missing entity (which
 * always answers JSON). Hono's default not-found answer is plain text.
 */
export function isUnmounted(response: Response): boolean {
  if (response.status !== 404) return false;
  const contentType = response.headers.get("content-type") ?? "";
  return !contentType.includes("json");
}

export type RelayOptions<T> = DelegateOptions & {
  /** Maps the v1 JSON payload to the v2 envelope. */
  map?: (data: T, context: V2Context) => unknown | Promise<unknown>;
  /** Answer used when the v1 route is not mounted on this deployment (see `isUnmounted`). */
  fallback?: (context: V2Context) => Response | Promise<Response>;
  /** Overrides the success status (e.g. 201 for a create, 204 for a no-content operation). */
  status?: ContentfulStatusCode | 204;
};

/**
 * Delegates to a v1 route and answers with its (optionally mapped) JSON payload.
 *
 * - v1 route missing on this deployment → `fallback` when given, else a 404 problem.
 * - v1 error → RFC-9457 problem preserving status and `code`.
 * - `status: 204` (or a v1 204) → empty body.
 */
export async function relay<T = Record<string, unknown>>(
  context: V2Context,
  deps: Pick<V2Deps, "v1Fetch">,
  v1Path: string,
  options: RelayOptions<T> = {},
): Promise<Response> {
  const { map, fallback, status, ...delegateOptions } = options;
  const response = await delegateV1(context, deps, v1Path, delegateOptions);
  if (fallback && isUnmounted(response)) {
    return fallback(context);
  }
  if (response.status >= 400) {
    return toProblemResponse(context, response);
  }
  if (response.status >= 300 && response.status < 400) {
    return response;
  }
  if (status === 204) {
    return context.body(null, 204);
  }
  if (response.status === 204) {
    if (!map) return context.body(null, 204);
    return context.json(
      (await map(undefined as T, context)) as Record<string, unknown>,
      (status ?? 200) as ContentfulStatusCode,
    );
  }
  const data = (await response.json().catch(() => null)) as T;
  const payload = map ? await map(data, context) : data;
  return context.json(
    payload as Record<string, unknown>,
    (status ?? response.status) as ContentfulStatusCode,
  );
}

/** Percent-encodes one path segment. */
export const seg = (value: string) => encodeURIComponent(value);
