import { randomUUID } from "node:crypto";
import {
  driverRunsHostSubprocess,
  isDriverLocalityCompatible,
} from "@openbot/shared/background-agents";
import type { Context } from "hono";
import {
  checkAgentEndpointDns,
  checkAgentWsEndpointDns,
  type createAgentFetch,
  type createAgentWebSocketFactory,
  EndpointNotAllowedError,
} from "../../agents/endpoint";
import type { AppVariables } from "../../auth/guards";
import { BgAgentForbiddenError, BgAgentValidationError } from "../errors";
import type { BackgroundAgentRuntime } from "../runtime";
import { normalizeRemoteConfig } from "./driver-context";
import {
  handleRouteError,
  type RegistryFetchOptions,
  readJsonBody,
} from "./route-http";
import { PreSaveProbeSchema } from "./route-schemas";

export function createPreSaveProbeHandler(deps: {
  runtime?: BackgroundAgentRuntime;
  isLocalHostDetectAllowed: () => boolean;
  registryFetchOptions?: RegistryFetchOptions;
  adminGuardedFetch: ReturnType<typeof createAgentFetch>;
  probeGuardedWsFactory: ReturnType<typeof createAgentWebSocketFactory>;
}) {
  return async (context: Context<{ Variables: AppVariables }>) => {
    try {
      if (!deps.runtime) {
        return context.json({ error: "Runtime not configured." }, 503);
      }
      const parsed = PreSaveProbeSchema.safeParse(await readJsonBody(context));
      if (!parsed.success) {
        return context.json(
          {
            error: parsed.error.issues[0]?.message ?? "Invalid probe request.",
          },
          400,
        );
      }
      const data = parsed.data;
      if (!isDriverLocalityCompatible(data.driver, data.executionLocality)) {
        throw new BgAgentValidationError(
          `Driver "${data.driver}" is not compatible with executionLocality "${data.executionLocality}".`,
        );
      }
      if (
        !deps.isLocalHostDetectAllowed() &&
        driverRunsHostSubprocess(data.driver, data.executionLocality)
      ) {
        throw new BgAgentForbiddenError(
          "Local host Background Agent probes are disabled on hosted team deployments. Use a Desktop bridge or remote gateway instead.",
        );
      }

      let normalizedEndpoint: string | null = null;
      if (data.endpointUrl) {
        const trimmed = data.endpointUrl.trim();
        const dnsOpts = {
          allowPrivateHosts:
            deps.registryFetchOptions?.allowPrivateHosts ?? false,
          allowedHosts: deps.registryFetchOptions?.allowedHosts,
          dnsLookup: deps.registryFetchOptions?.dnsLookup,
        };
        const verdict = /^wss?:/i.test(trimmed)
          ? await checkAgentWsEndpointDns(trimmed, {
              ...dnsOpts,
              thisMachineHost: deps.registryFetchOptions?.thisMachineHost,
            })
          : await checkAgentEndpointDns(trimmed, dnsOpts);
        if (!verdict.allowed) throw new EndpointNotAllowedError(verdict.reason);
        normalizedEndpoint = verdict.url;
      } else if (data.executionLocality === "remote_http") {
        throw new BgAgentValidationError(
          "Remote background agents require an endpointUrl to probe.",
        );
      }

      const driver = deps.runtime.driverRegistry.require(data.driver);
      const probeConnectionId = `probe-draft-${randomUUID()}`;
      let ssrfRefusal: EndpointNotAllowedError | null = null;
      const captureSsrf = async <T>(fn: () => Promise<T>): Promise<T> => {
        try {
          return await fn();
        } catch (err) {
          if (err instanceof EndpointNotAllowedError) ssrfRefusal = err;
          throw err;
        }
      };

      const probeFetch: typeof fetch = Object.assign(
        (
          input: Parameters<typeof fetch>[0],
          init?: Parameters<typeof fetch>[1],
        ) =>
          captureSsrf(() => {
            const targetUrl =
              typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.toString()
                  : input.url;
            return deps.adminGuardedFetch(targetUrl, init);
          }),
        { preconnect: fetch.preconnect },
      );
      const probeCreateWebSocket = (
        wsUrl: string,
        headers?: Record<string, string>,
      ): Promise<WebSocket> =>
        captureSsrf(() => deps.probeGuardedWsFactory(wsUrl, headers));

      const startedAt = Date.now();
      let rawResult: Awaited<ReturnType<typeof driver.probe>>;
      try {
        rawResult = await driver.probe({
          connectionId: probeConnectionId,
          slug: data.slug,
          name: data.name,
          driver: data.driver,
          executionLocality: data.executionLocality,
          authMode: data.authMode,
          endpointUrl: normalizedEndpoint,
          commandConfig: data.commandConfig ?? null,
          remoteConfig: normalizeRemoteConfig(data.remoteConfig),
          secrets: {
            outboundToken: data.outboundSecret ?? null,
            webhookSecret: data.webhookSecret ?? null,
            devicePrivateKeyPem: data.deviceKey ?? null,
          },
          fetchFn: probeFetch,
          createWebSocket: probeCreateWebSocket,
        });
      } finally {
        await driver.disposeConnection?.(probeConnectionId).catch(() => {});
      }
      if (ssrfRefusal) throw ssrfRefusal;

      return context.json({
        ...rawResult,
        latencyMs: rawResult.latencyMs ?? Math.max(0, Date.now() - startedAt),
      });
    } catch (error) {
      return handleRouteError(context, error);
    }
  };
}
