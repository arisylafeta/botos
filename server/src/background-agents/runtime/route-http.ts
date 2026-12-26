import { timingSafeEqual } from "node:crypto";
import { isLoopbackHost } from "@openbot/shared/this-machine";
import type { Context } from "hono";
import {
  checkAgentEndpointDns,
  type DnsLookup,
  EndpointNotAllowedError,
} from "../../agents/endpoint";
import type { AppVariables } from "../../auth/guards";
import type { Edition } from "../../edition";
import {
  BgAgentConflictError,
  BgAgentEndpointError,
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentTosViolationError,
  BgAgentValidationError,
} from "../errors";
import { BgStreamSubscriberLimitError } from "../events";

export const OFFICIAL_ACP_REGISTRY_PREFIX =
  "https://cdn.agentclientprotocol.com/registry/";
export const MAX_BODY_BYTES = 256 * 1024;
export const REGISTRY_FETCH_TIMEOUT_MS = 10_000;
const MAX_PINNED_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type RegistryFetchOptions = {
  allowPrivateHosts?: boolean;
  allowedHosts?: ReadonlySet<string>;
  thisMachineHost?: string;
  fetchImpl?: typeof fetch;
  createWebSocketImpl?: (
    url: string,
    headers?: Record<string, string>,
  ) => WebSocket;
  dnsLookup?: DnsLookup;
};

export class ResponseTooLargeError extends Error {
  constructor() {
    super("Fetched manifest exceeds the 256 KiB limit.");
    this.name = "ResponseTooLargeError";
  }
}

export async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  const headerLen = response.headers.get("content-length");
  if (headerLen !== null) {
    const parsed = Number(headerLen);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new ResponseTooLargeError();
    }
  }
  if (!response.body) return new Uint8Array(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ResponseTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function parseBackgroundAgentsEnabled(
  edition: Edition,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.SUPABOTS_BACKGROUND_AGENTS_ENABLED?.trim().toLowerCase();
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return edition === "personal";
}

export function isPinnedOfficialAcpRegistryUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith(OFFICIAL_ACP_REGISTRY_PREFIX)) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.hostname.toLowerCase() === "cdn.agentclientprotocol.com" &&
    parsed.port === "" &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.pathname.startsWith("/registry/") &&
    !trimmed.includes("..") &&
    !parsed.pathname.includes("..")
  );
}

export function isLoopbackCallbackBaseUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return isLoopbackHost(host) || host === "0.0.0.0" || host === "::";
  } catch {
    return false;
  }
}

export function verifyDesktopHostToken(
  expectedToken: string | undefined,
  offeredHeader: string | undefined,
): boolean {
  const expected = expectedToken?.trim();
  if (!expected || !offeredHeader) return false;
  const a = Buffer.from(offeredHeader);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function handleRouteError(
  context: Context<{ Variables: AppVariables }>,
  error: unknown,
): Response {
  context.header("Cache-Control", "no-store");
  if (error instanceof BgAgentValidationError)
    return context.json({ error: error.message }, 400);
  if (
    error instanceof BgAgentTosViolationError ||
    error instanceof BgAgentEndpointError
  ) {
    return context.json({ error: error.message, code: error.code }, 422);
  }
  if (error instanceof BgAgentForbiddenError)
    return context.json({ error: error.message }, 403);
  if (error instanceof BgAgentNotFoundError)
    return context.json({ error: error.message }, 404);
  if (error instanceof BgAgentConflictError)
    return context.json({ error: error.message }, 409);
  if (error instanceof BgStreamSubscriberLimitError)
    return context.json({ error: error.message }, 429);
  if (error instanceof EndpointNotAllowedError) {
    return context.json(
      { error: error.message, code: "endpoint_not_allowed" },
      422,
    );
  }
  throw error;
}

export async function readJsonBody(
  context: Context<{ Variables: AppVariables }>,
): Promise<unknown> {
  try {
    return await context.req.json();
  } catch {
    throw new BgAgentValidationError("Request body must be valid JSON.");
  }
}

export async function readOptionalJsonBody(
  context: Context<{ Variables: AppVariables }>,
): Promise<unknown> {
  const raw = await context.req.text();
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new BgAgentValidationError("Request body must be valid JSON.");
  }
}

export function createPinnedRegistryFetcher(
  registryFetchOptions?: RegistryFetchOptions,
) {
  return async (initialUrl: string): Promise<Response> => {
    const doFetch = registryFetchOptions?.fetchImpl ?? fetch;
    let current = initialUrl;

    for (let hop = 0; hop <= MAX_PINNED_REDIRECTS; hop += 1) {
      if (!isPinnedOfficialAcpRegistryUrl(current)) {
        throw new BgAgentForbiddenError(
          `Only official ACP Registry URLs (${OFFICIAL_ACP_REGISTRY_PREFIX}...) may be fetched directly. Paste custom manifest JSON instead.`,
        );
      }

      const dnsVerdict = await checkAgentEndpointDns(current, {
        allowPrivateHosts: false,
        ...(registryFetchOptions?.dnsLookup
          ? { dnsLookup: registryFetchOptions.dnsLookup }
          : {}),
      });
      if (!dnsVerdict.allowed) {
        throw new EndpointNotAllowedError(dnsVerdict.reason);
      }

      const response = await doFetch(dnsVerdict.url, {
        method: "GET",
        headers: { Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(REGISTRY_FETCH_TIMEOUT_MS),
      });
      if (!REDIRECT_STATUSES.has(response.status)) return response;

      await response.body?.cancel().catch(() => undefined);
      const location = response.headers.get("location");
      if (!location) {
        throw new BgAgentForbiddenError(
          "Registry redirect missing Location header.",
        );
      }

      let next: string;
      try {
        next = new URL(location, dnsVerdict.url).toString();
      } catch {
        throw new BgAgentForbiddenError(
          "Registry redirect carried a malformed Location header.",
        );
      }
      if (!isPinnedOfficialAcpRegistryUrl(next)) {
        throw new BgAgentForbiddenError(
          `Registry redirect left the official ACP Registry prefix (${OFFICIAL_ACP_REGISTRY_PREFIX}) and was refused.`,
        );
      }
      current = next;
    }

    throw new BgAgentForbiddenError(
      `Registry URL redirected more than ${MAX_PINNED_REDIRECTS} times.`,
    );
  };
}
