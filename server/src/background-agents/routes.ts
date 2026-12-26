import { Hono } from "hono";
import {
  createAgentFetch,
  createAgentWebSocketFactory,
} from "../agents/endpoint";
import type { AppVariables } from "../auth/guards";
import { currentEdition } from "../edition";
import { parseAllowLocalHostDetect } from "./actor-types";
import { registerAgentRoutes } from "./routes/agents";
import { registerDesktopRoutes } from "./routes/desktop";
import {
  createBotBackgroundAgentRoutes,
  registerAgentGrantRoutes,
  registerBotGrantRoutes,
} from "./routes/grants";
import { registerIngressRoutes } from "./routes/ingress";
import { registerRegistryRoutes } from "./routes/registry";
import { registerSessionRoutes } from "./routes/sessions";
import {
  type BackgroundAgentRouteDeps,
  type BgRouteContext,
  buildEndpointGuardOptions,
  createBodyLimitMiddleware,
  createEnabledGuard,
} from "./routes/shared";
import {
  createDetectLocalResolver,
  createPinnedRegistryFetcher,
  createSseStreamHandler,
  DEFAULT_SSE_KEEPALIVE_MS,
  type DetectedLocalCliDto,
  isPinnedOfficialAcpRegistryUrl,
  OFFICIAL_ACP_REGISTRY_PREFIX,
  parseBackgroundAgentsEnabled,
} from "./runtime/route-helpers";

export {
  type BackgroundAgentRouteDeps,
  createBotBackgroundAgentRoutes,
  type DetectedLocalCliDto,
  isPinnedOfficialAcpRegistryUrl,
  OFFICIAL_ACP_REGISTRY_PREFIX,
  parseAllowLocalHostDetect,
  parseBackgroundAgentsEnabled,
};

export function createBackgroundAgentRoutes(deps: BackgroundAgentRouteDeps) {
  const app = new Hono<{ Variables: AppVariables }>();
  const keepaliveMs = deps.sseKeepaliveMs ?? DEFAULT_SSE_KEEPALIVE_MS;

  app.use("*", createEnabledGuard(deps.enabled));

  const baseEndpointOptions = buildEndpointGuardOptions(
    deps.registryFetchOptions,
  );
  const adminGuardedFetch = createAgentFetch(baseEndpointOptions);
  const probeGuardedWsFactory = createAgentWebSocketFactory({
    ...baseEndpointOptions,
    ...(deps.registryFetchOptions?.createWebSocketImpl
      ? { createWebSocketImpl: deps.registryFetchOptions.createWebSocketImpl }
      : {}),
  });

  const isLocalHostDetectAllowed = (): boolean => {
    const edition = deps.edition ?? currentEdition();
    return deps.allowLocalHostDetect ?? parseAllowLocalHostDetect(edition);
  };

  const ctx: BgRouteContext = {
    deps,
    limitBody: createBodyLimitMiddleware(),
    isLocalHostDetectAllowed,
    resolveDetectedLocalClis: createDetectLocalResolver({
      store: deps.store,
      isLocalHostDetectAllowed,
      detectLocalFn: deps.detectLocalFn,
      detectLocalCacheTtlMs: deps.detectLocalCacheTtlMs,
    }),
    adminGuardedFetch,
    probeGuardedWsFactory,
    fetchPinnedOfficialUrl: createPinnedRegistryFetcher(
      deps.registryFetchOptions,
    ),
    handleSseStream: createSseStreamHandler({
      runtime: deps.runtime,
      keepaliveMs,
    }),
  };

  // Machine-authenticated routes first, then static user routes before `/:id`.
  registerIngressRoutes(app, ctx);
  registerDesktopRoutes(app, ctx);
  registerSessionRoutes(app, ctx);
  registerRegistryRoutes(app, ctx);
  registerBotGrantRoutes(app, ctx);
  registerAgentRoutes(app, ctx);
  registerAgentGrantRoutes(app, ctx);

  return app;
}
