import {
  BackgroundAgentDriverSchema,
  driverRunsHostSubprocess,
  ExecutionLocalitySchema,
  isDriverLocalityCompatible,
  listBuiltinBackgroundAgentManifests,
} from "@openbot/shared/background-agents";
import type { Context } from "hono";
import { type AppVariables, requireAdmin } from "../../auth/guards";
import {
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentValidationError,
} from "../errors";
import {
  createPreSaveProbeHandler,
  isLoopbackCallbackBaseUrl,
  readJsonBody,
  TokenActionSchema,
} from "../runtime/route-helpers";
import type {
  CreateBackgroundAgentInput,
  UpdateBackgroundAgentInput,
} from "../store";
import {
  type BgRouteApp,
  type BgRouteContext,
  isRecord,
  parseBodyOrThrow,
  withRouteErrors,
} from "./shared";

const CONNECTION_INVALIDATING_PATCH_KEYS = [
  "outboundSecret",
  "webhookSecret",
  "deviceKey",
  "endpointUrl",
  "commandConfig",
  "remoteConfig",
  "driver",
  "executionLocality",
  "authMode",
  "enabled",
  "status",
] as const;

const LOCAL_HOST_DISABLED_MSG =
  "Local host Background Agents are disabled on hosted team deployments. Use a Desktop bridge or remote gateway instead.";

function patchInvalidatesDriverConnection(body: unknown): boolean {
  return (
    isRecord(body) &&
    CONNECTION_INVALIDATING_PATCH_KEYS.some((key) => body[key] !== undefined)
  );
}

function enforcePublicAdmin(
  context: Context<{ Variables: AppVariables }>,
  body: unknown,
): Response | undefined {
  return isRecord(body) && body.visibility === "public"
    ? requireAdmin(context)
    : undefined;
}

/** Registers CRUD, probe, and credential/token rotation routes for Background Agents. */
export function registerAgentRoutes(app: BgRouteApp, ctx: BgRouteContext) {
  const {
    deps,
    limitBody,
    isLocalHostDetectAllowed,
    resolveDetectedLocalClis,
    adminGuardedFetch,
    probeGuardedWsFactory,
  } = ctx;

  const disposeConnection = (id: string) =>
    deps.runtime?.driverRegistry.disposeConnection(id).catch(() => {});

  app.get(
    "/",
    deps.requireUser,
    withRouteErrors(async (context) => {
      const agents = await deps.store.list(context.var.actor);
      const include = (context.req.query("include") ?? "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      const detectedPayload = include.includes("detected")
        ? await resolveDetectedLocalClis(context.var.actor, {
            forceRescan: false,
            knownAgents: agents,
          })
        : null;
      return context.json({
        agents,
        ...(include.includes("catalog")
          ? { catalog: listBuiltinBackgroundAgentManifests() }
          : {}),
        ...(detectedPayload ? { detected: detectedPayload.detected } : {}),
      });
    }),
  );

  app.post(
    "/",
    deps.requireUser,
    limitBody,
    withRouteErrors(async (context) => {
      const body = await readJsonBody(context);
      const denied = enforcePublicAdmin(context, body);
      if (denied) return denied;
      if (!isLocalHostDetectAllowed() && isRecord(body)) {
        const driverParsed = BackgroundAgentDriverSchema.safeParse(body.driver);
        const localityParsed = ExecutionLocalitySchema.safeParse(
          body.executionLocality,
        );
        const isConsumerOauthPublic =
          body.authMode === "consumer_oauth" && body.visibility === "public";
        if (
          !isConsumerOauthPublic &&
          driverParsed.success &&
          localityParsed.success &&
          isDriverLocalityCompatible(driverParsed.data, localityParsed.data) &&
          driverRunsHostSubprocess(driverParsed.data, localityParsed.data)
        ) {
          throw new BgAgentForbiddenError(LOCAL_HOST_DISABLED_MSG);
        }
      }
      const created = await deps.store.create(
        context.var.actor,
        body as CreateBackgroundAgentInput,
      );
      if (
        created.agent.executionLocality === "remote_http" &&
        isLoopbackCallbackBaseUrl(deps.runtime?.callbackBaseUrl)
      ) {
        console.warn(
          `[background-agents] Registered remote_http agent "${created.agent.slug}" while callbackBaseUrl is loopback (${deps.runtime?.callbackBaseUrl}). Set PUBLIC_URL to a reachable origin so remote callbacks and MCP tool calls can reach this server.`,
        );
      }
      return context.json(
        {
          ...created,
          mcpConnectionPath: `/api/background-agents/mcp/connections/${created.agent.id}`,
        },
        201,
      );
    }),
  );

  app.post(
    "/probe",
    deps.requireUser,
    limitBody,
    createPreSaveProbeHandler({
      runtime: deps.runtime,
      isLocalHostDetectAllowed,
      registryFetchOptions: deps.registryFetchOptions,
      adminGuardedFetch,
      probeGuardedWsFactory,
    }),
  );

  const handleSavedProbe = withRouteErrors(async (context) => {
    if (!deps.runtime) {
      return context.json({ error: "Runtime not configured." }, 503);
    }
    const id = context.req.param("id");
    if (!id) throw new BgAgentNotFoundError("Background agent not found.");
    const saved = await deps.store.get(context.var.actor, id);
    if (!isDriverLocalityCompatible(saved.driver, saved.executionLocality)) {
      throw new BgAgentValidationError(
        `Driver "${saved.driver}" is not compatible with executionLocality "${saved.executionLocality}".`,
      );
    }
    if (
      !isLocalHostDetectAllowed() &&
      driverRunsHostSubprocess(saved.driver, saved.executionLocality)
    ) {
      throw new BgAgentForbiddenError(
        "Local host Background Agent probes are disabled on hosted team deployments. Use a Desktop bridge or remote gateway instead.",
      );
    }
    return context.json(await deps.runtime.probeAgent(context.var.actor, id));
  });
  app.post("/:id/probe", deps.requireUser, handleSavedProbe);
  app.post("/:id/test", deps.requireUser, handleSavedProbe);

  app.get(
    "/:id",
    deps.requireUser,
    withRouteErrors(async (context) =>
      context.json({
        agent: await deps.store.get(context.var.actor, context.req.param("id")),
      }),
    ),
  );

  app.patch(
    "/:id",
    deps.requireUser,
    limitBody,
    withRouteErrors(async (context) => {
      const id = context.req.param("id");
      const body = await readJsonBody(context);
      const denied = enforcePublicAdmin(context, body);
      if (denied) return denied;
      if (!isLocalHostDetectAllowed() && isRecord(body)) {
        const existing = await deps.store.get(context.var.actor, id);
        const driverParsed = BackgroundAgentDriverSchema.safeParse(body.driver);
        const localityParsed = ExecutionLocalitySchema.safeParse(
          body.executionLocality,
        );
        const nextDriver = driverParsed.success
          ? driverParsed.data
          : existing.driver;
        const nextLocality = localityParsed.success
          ? localityParsed.data
          : existing.executionLocality;
        if (
          isDriverLocalityCompatible(nextDriver, nextLocality) &&
          driverRunsHostSubprocess(nextDriver, nextLocality)
        ) {
          throw new BgAgentForbiddenError(LOCAL_HOST_DISABLED_MSG);
        }
      }
      const agent = await deps.store.update(
        context.var.actor,
        id,
        body as UpdateBackgroundAgentInput,
      );
      if (patchInvalidatesDriverConnection(body)) await disposeConnection(id);
      return context.json({ agent });
    }),
  );

  app.delete(
    "/:id",
    deps.requireUser,
    withRouteErrors(async (context) => {
      const id = context.req.param("id");
      const result = await deps.store.delete(context.var.actor, id);
      await disposeConnection(id);
      return context.json(result);
    }),
  );

  app.post(
    "/:id/rotate-callback-token",
    deps.requireUser,
    withRouteErrors(async (context) =>
      context.json(
        await deps.store.rotateCallbackToken(
          context.var.actor,
          context.req.param("id"),
        ),
      ),
    ),
  );

  app.post(
    "/:id/token",
    deps.requireUser,
    limitBody,
    withRouteErrors(async (context) => {
      const id = context.req.param("id");
      const { action, target, secret } = parseBodyOrThrow(
        TokenActionSchema,
        await readJsonBody(context),
        "Invalid token action.",
      );
      if (target === "callback_token") {
        if (action === "rotate") {
          return context.json(
            await deps.store.rotateCallbackToken(context.var.actor, id),
          );
        }
        await deps.store.revokeCallbackToken(context.var.actor, id);
        return context.json({ revoked: true, target });
      }
      let payload:
        | { webhookSecret: string; issuedAt: string }
        | { revoked: true; target: "webhook_secret" };
      if (action === "rotate") {
        payload = await deps.store.rotateWebhookSecret(
          context.var.actor,
          id,
          secret,
        );
      } else {
        await deps.store.revokeWebhookSecret(context.var.actor, id);
        payload = { revoked: true, target };
      }
      await disposeConnection(id);
      return context.json(payload);
    }),
  );
}
