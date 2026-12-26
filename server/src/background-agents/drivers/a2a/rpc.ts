import { buildRemoteHeaders, readHttpErrorBody } from "../shared/http-utils";
import { asBoolean, asString, isRecord } from "../shared/json-utils";
import type { DriverConnectionContext } from "../types";

export type A2aDialect = "1.0" | "0.3";

export interface A2aSupportedInterface {
  url: string;
  protocolBinding?: string;
  protocolVersion?: string;
}

export interface A2aAgentCard {
  name?: string;
  description?: string;
  version?: string;
  url?: string;
  protocolVersion?: string;
  supportedInterfaces?: A2aSupportedInterface[];
  capabilities?: {
    streaming?: boolean;
    pushNotifications?: boolean;
    stateTransitionHistory?: boolean;
  };
}

export interface DiscoveredA2aEndpoint {
  dialect: A2aDialect;
  rpcUrl: string;
  card: A2aAgentCard;
}

export type CachedA2aEndpoint = DiscoveredA2aEndpoint & { endpointUrl: string };

export class A2aCrossOriginError extends Error {
  readonly code = "A2A_CROSS_ORIGIN_RPC_URL";

  constructor(message: string) {
    super(message);
    this.name = "A2aCrossOriginError";
  }
}

export class A2aAuthError extends Error {
  readonly httpStatus: number;

  constructor(message: string, httpStatus: number) {
    super(message);
    this.name = "A2aAuthError";
    this.httpStatus = httpStatus;
  }
}

export function detectDialectFromCard(
  card: A2aAgentCard,
  override?: "1.0" | "0.3" | "auto",
): A2aDialect {
  if (override === "1.0" || override === "0.3") return override;
  if (
    Array.isArray(card.supportedInterfaces) &&
    card.supportedInterfaces.length > 0
  ) {
    const hasV1 = card.supportedInterfaces.some((i) =>
      String(i.protocolVersion ?? "").startsWith("1."),
    );
    return hasV1 || !card.protocolVersion ? "1.0" : "0.3";
  }
  return typeof card.protocolVersion === "string" &&
    card.protocolVersion.startsWith("1.")
    ? "1.0"
    : "0.3";
}

/**
 * Verifies that a discovered A2A RPC URL shares exact origin (`protocol + host + port`)
 * with `endpointUrl`, preventing an untrusted Agent Card from exfiltrating credentials.
 */
export function assertSameOriginRpcUrl(
  candidateUrl: string,
  endpointUrl: string,
): string {
  let base: URL;
  try {
    base = new URL(endpointUrl);
  } catch {
    throw new A2aCrossOriginError(`Invalid A2A endpointUrl "${endpointUrl}".`);
  }

  let resolved: URL;
  try {
    resolved = new URL(candidateUrl, base);
  } catch {
    throw new A2aCrossOriginError(
      `A2A Agent Card advertised invalid rpcUrl "${candidateUrl}".`,
    );
  }

  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
    throw new A2aCrossOriginError(
      `A2A Agent Card rpcUrl "${candidateUrl}" must use http:// or https:// (got "${resolved.protocol}").`,
    );
  }

  if (resolved.origin !== base.origin) {
    throw new A2aCrossOriginError(
      `A2A Agent Card rpcUrl "${candidateUrl}" is cross-origin relative to endpointUrl "${endpointUrl}" (expected origin ${base.origin}, got ${resolved.origin}). Refusing to send credentials to a different origin.`,
    );
  }

  return resolved.toString();
}

export function resolveRpcUrlFromCard(
  baseEndpoint: string,
  card: A2aAgentCard,
  dialect: A2aDialect,
): string {
  let selected: string | undefined;
  if (dialect === "1.0" && Array.isArray(card.supportedInterfaces)) {
    const jsonRpc = card.supportedInterfaces.find(
      (i) => (i.protocolBinding ?? "").toUpperCase() === "JSONRPC" && i.url,
    );
    const chosen =
      jsonRpc ?? card.supportedInterfaces.find((i) => Boolean(i.url));
    if (chosen?.url) selected = chosen.url.trim();
  }
  if (!selected && typeof card.url === "string" && card.url.trim()) {
    selected = card.url.trim();
  }
  return assertSameOriginRpcUrl(selected ?? baseEndpoint, baseEndpoint);
}

export function buildCardCandidateUrls(endpointUrl: string): string[] {
  const parsed = new URL(endpointUrl);
  const trimmedPath = parsed.pathname.replace(/\/+$/, "");
  const candidates: string[] = [];
  if (trimmedPath) {
    candidates.push(
      `${parsed.origin}${trimmedPath}/.well-known/agent-card.json`,
    );
  }
  candidates.push(`${parsed.origin}/.well-known/agent-card.json`);
  candidates.push(`${parsed.origin}/.well-known/agent.json`);
  return Array.from(new Set(candidates));
}

export function buildA2aHeaders(
  ctx: DriverConnectionContext,
  dialect: A2aDialect,
  extra: Record<string, string> = {},
): Record<string, string> {
  return buildRemoteHeaders({
    customHeaders: ctx.remoteConfig?.customHeaders,
    bearerToken: ctx.secrets?.outboundToken,
    extra: {
      "Content-Type": "application/json",
      ...(dialect === "1.0" ? { "A2A-Version": "1.0" } : {}),
      ...extra,
    },
  });
}

export function buildA2aTaskParams(
  dialect: A2aDialect,
  taskId: string,
): Record<string, unknown> {
  return dialect === "1.0"
    ? { id: taskId, name: `tasks/${taskId}` }
    : { id: taskId };
}

function parseA2aAgentCard(raw: unknown): A2aAgentCard {
  if (!isRecord(raw)) return {};
  const supportedInterfaces = Array.isArray(raw.supportedInterfaces)
    ? raw.supportedInterfaces
        .filter(isRecord)
        .filter(
          (item): item is Record<string, unknown> & { url: string } =>
            typeof item.url === "string",
        )
        .map((item) => ({
          url: item.url,
          protocolBinding: asString(item.protocolBinding),
          protocolVersion: asString(item.protocolVersion),
        }))
    : undefined;
  const cap = isRecord(raw.capabilities) ? raw.capabilities : undefined;
  return {
    name: asString(raw.name),
    description: asString(raw.description),
    version: asString(raw.version),
    url: asString(raw.url),
    protocolVersion: asString(raw.protocolVersion),
    ...(supportedInterfaces ? { supportedInterfaces } : {}),
    ...(cap
      ? {
          capabilities: {
            streaming: asBoolean(cap.streaming),
            pushNotifications: asBoolean(cap.pushNotifications),
            stateTransitionHistory: asBoolean(cap.stateTransitionHistory),
          },
        }
      : {}),
  };
}

export async function discoverA2aEndpoint(
  ctx: DriverConnectionContext,
  cache: Map<string, CachedA2aEndpoint>,
): Promise<DiscoveredA2aEndpoint> {
  if (!ctx.endpointUrl) {
    throw new Error(
      `A2A driver requires ctx.endpointUrl for "${ctx.connectionId}".`,
    );
  }

  const cached = cache.get(ctx.connectionId);
  if (cached && cached.endpointUrl === ctx.endpointUrl) {
    assertSameOriginRpcUrl(cached.rpcUrl, ctx.endpointUrl);
    return cached;
  }

  const fetchFn = ctx.fetchFn ?? fetch;
  const headers = buildRemoteHeaders({
    customHeaders: ctx.remoteConfig?.customHeaders,
    bearerToken: ctx.secrets?.outboundToken,
    extra: { Accept: "application/json" },
  });

  let card: A2aAgentCard | null = null;
  let lastStatus = 0;

  for (const candidateUrl of buildCardCandidateUrls(ctx.endpointUrl)) {
    const res = await fetchFn(candidateUrl, { method: "GET", headers });
    lastStatus = res.status;
    if (res.status === 401 || res.status === 403) {
      throw new A2aAuthError(
        `A2A Agent Card authentication failed (${res.status})`,
        res.status,
      );
    }
    if (res.ok) {
      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.includes("json") || contentType === "") {
        card = parseA2aAgentCard(await res.json());
        break;
      }
    }
  }

  if (!card) {
    if (
      ctx.remoteConfig?.a2aVersion === "1.0" ||
      ctx.remoteConfig?.a2aVersion === "0.3"
    ) {
      const fallback: CachedA2aEndpoint = {
        dialect: ctx.remoteConfig.a2aVersion,
        rpcUrl: assertSameOriginRpcUrl(ctx.endpointUrl, ctx.endpointUrl),
        card: {},
        endpointUrl: ctx.endpointUrl,
      };
      cache.set(ctx.connectionId, fallback);
      return fallback;
    }
    throw new Error(
      `Failed to discover A2A Agent Card at ${ctx.endpointUrl} (last HTTP ${lastStatus})`,
    );
  }

  const dialect = detectDialectFromCard(card, ctx.remoteConfig?.a2aVersion);
  // Fail-closed same-origin check BEFORE caching or sending credentials to rpcUrl.
  const rpcUrl = resolveRpcUrlFromCard(ctx.endpointUrl, card, dialect);
  const result: CachedA2aEndpoint = {
    dialect,
    rpcUrl,
    card,
    endpointUrl: ctx.endpointUrl,
  };
  cache.set(ctx.connectionId, result);
  return result;
}

export async function postA2aJsonRpc(
  ctx: DriverConnectionContext,
  endpoint: DiscoveredA2aEndpoint,
  method: string,
  params: Record<string, unknown>,
  extraHeaders: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  if (ctx.endpointUrl) {
    assertSameOriginRpcUrl(endpoint.rpcUrl, ctx.endpointUrl);
  }
  const fetchFn = ctx.fetchFn ?? fetch;
  return fetchFn(endpoint.rpcUrl, {
    method: "POST",
    headers: buildA2aHeaders(ctx, endpoint.dialect, extraHeaders),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method,
      params,
    }),
    signal,
  });
}

export async function sendA2aRpcCall(
  ctx: DriverConnectionContext,
  endpoint: DiscoveredA2aEndpoint,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const response = await postA2aJsonRpc(
    ctx,
    endpoint,
    method,
    params,
    { Accept: "application/json" },
    signal,
  );
  if (!response.ok) {
    const detail = await readHttpErrorBody(response, 200);
    throw new Error(
      `A2A ${method} failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
    );
  }

  const rawBody: unknown = await response.json();
  const body = isRecord(rawBody) ? rawBody : {};
  if (isRecord(body.error)) {
    throw new Error(
      `A2A ${method} RPC error ${String(body.error.code ?? "")}: ${String(body.error.message ?? "unknown")}`,
    );
  }
  return body;
}

export async function registerA2aPushNotification(
  ctx: DriverConnectionContext,
  endpoint: DiscoveredA2aEndpoint,
  taskId: string,
  pushConfig: Record<string, unknown>,
): Promise<void> {
  const method =
    endpoint.dialect === "1.0"
      ? "CreateTaskPushNotificationConfig"
      : "tasks/pushNotificationConfig/set";
  const params =
    endpoint.dialect === "1.0"
      ? {
          parent: `tasks/${taskId}`,
          taskId,
          pushNotificationConfig: pushConfig,
        }
      : { id: taskId, pushNotificationConfig: pushConfig };

  try {
    await sendA2aRpcCall(ctx, endpoint, method, params);
  } catch {
    // Non-fatal if remote server already accepted inline config or disables push CRUD.
  }
}
