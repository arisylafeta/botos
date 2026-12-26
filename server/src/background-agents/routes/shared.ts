import type { Context, Hono, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod";
import type {
  createAgentFetch,
  createAgentWebSocketFactory,
} from "../../agents/endpoint";
import type { AppVariables } from "../../auth/guards";
import { currentEdition, type Edition } from "../../edition";
import type { BgCallbackIngress } from "../callbacks";
import type {
  DetectLocalOptions,
  DetectedLocalAgent as RawDetectedLocalAgent,
} from "../drivers/detect-local";
import { BgAgentValidationError } from "../errors";
import type { McpCallbackServer } from "../mcp-callback";
import type { BackgroundAgentRuntime } from "../runtime";
import {
  type createDetectLocalResolver,
  type createPinnedRegistryFetcher,
  type createSseStreamHandler,
  handleRouteError,
  MAX_BODY_BYTES,
  parseBackgroundAgentsEnabled,
  type RegistryFetchOptions,
} from "../runtime/route-helpers";
import type { BgAgentRegistryStore } from "../store";

export type BgRouteApp = Hono<{ Variables: AppVariables }>;
export type BgMiddleware = MiddlewareHandler<{ Variables: AppVariables }>;

export type BackgroundAgentRouteDeps = {
  requireUser: BgMiddleware;
  store: BgAgentRegistryStore;
  runtime?: BackgroundAgentRuntime;
  ingress?: BgCallbackIngress;
  mcp?: McpCallbackServer;
  desktopHostToken?: string;
  sseKeepaliveMs?: number;
  enabled?: boolean;
  edition?: Edition;
  allowLocalHostDetect?: boolean;
  detectLocalFn?: (
    options?: DetectLocalOptions,
  ) => Promise<RawDetectedLocalAgent[]>;
  detectLocalCacheTtlMs?: number;
  originGuard?: MiddlewareHandler;
  registryFetchOptions?: RegistryFetchOptions;
};

export type BgRouteContext = {
  deps: BackgroundAgentRouteDeps;
  limitBody: BgMiddleware;
  isLocalHostDetectAllowed: () => boolean;
  resolveDetectedLocalClis: ReturnType<typeof createDetectLocalResolver>;
  adminGuardedFetch: ReturnType<typeof createAgentFetch>;
  probeGuardedWsFactory: ReturnType<typeof createAgentWebSocketFactory>;
  fetchPinnedOfficialUrl: ReturnType<typeof createPinnedRegistryFetcher>;
  handleSseStream: ReturnType<typeof createSseStreamHandler>;
};

export function createEnabledGuard(enabledOverride?: boolean): BgMiddleware {
  return async (context, next) => {
    context.header("Cache-Control", "no-store");
    const enabled =
      enabledOverride ?? parseBackgroundAgentsEnabled(currentEdition());
    if (!enabled) {
      return context.json(
        { error: "Background Agents are not enabled on this deployment." },
        404,
      );
    }
    await next();
  };
}

export function createBodyLimitMiddleware(): BgMiddleware {
  return bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (context) => {
      context.header("Cache-Control", "no-store");
      return context.json(
        { error: "Request body exceeds the 256 KiB limit." },
        413,
      );
    },
  });
}

export function buildEndpointGuardOptions(opts?: RegistryFetchOptions) {
  return {
    allowPrivateHosts: opts?.allowPrivateHosts ?? false,
    ...(opts?.allowedHosts ? { allowedHosts: opts.allowedHosts } : {}),
    ...(opts?.thisMachineHost ? { thisMachineHost: opts.thisMachineHost } : {}),
    ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    ...(opts?.dnsLookup ? { dnsLookup: opts.dnsLookup } : {}),
  };
}

export function parseBodyOrThrow<T extends z.ZodType>(
  schema: T,
  body: unknown,
  fallbackMessage: string,
): z.output<T> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BgAgentValidationError(
      parsed.error.issues[0]?.message ?? fallbackMessage,
    );
  }
  return parsed.data;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

export function withRouteErrors<P extends string = string>(
  handler: (
    context: Context<{ Variables: AppVariables }, P>,
  ) => Promise<Response>,
) {
  return async (context: Context<{ Variables: AppVariables }, P>) => {
    try {
      return await handler(context);
    } catch (error) {
      return handleRouteError(context, error);
    }
  };
}
