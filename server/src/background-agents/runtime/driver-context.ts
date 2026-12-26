import { isDriverLocalityCompatible } from "@openbot/shared/background-agents";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { eq } from "drizzle-orm";
import {
  backgroundRunAssertionTtlMs,
  mintBackgroundRunAssertion,
} from "../../agents/callback-token";
import { EndpointNotAllowedError } from "../../agents/endpoint";
import type { AuditInitiator } from "../../audit";
import {
  type BackgroundAgentRow,
  type BackgroundAgentRunRow,
  type BackgroundAgentSessionRow,
  backgroundAgents,
} from "../../db/schema";
import type { BgAgentActor } from "../actor-types";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverProbeResult,
  DriverStartInput,
} from "../drivers/types";
import { BgAgentNotFoundError, BgAgentValidationError } from "../errors";
import {
  createDriverSecretAndHostOps,
  HttpAsyncRemoteConfigExtrasSchema,
  isRecord,
  type NormalizedDriverRemoteConfig,
  normalizeRemoteConfig,
} from "./driver-secrets";
import type { SessionQueries } from "./session-queries";
import {
  assertLocalHostSubprocessAllowed,
  buildBackgroundContextInstructions,
  MICROS_PER_USD,
  type RuntimeCore,
} from "./types";

export {
  HttpAsyncRemoteConfigExtrasSchema,
  type NormalizedDriverRemoteConfig,
  normalizeRemoteConfig,
};

export type DriverContextOps = ReturnType<typeof createDriverContextOps>;

export function createDriverContextOps(
  core: RuntimeCore,
  queries: SessionQueries,
  getRecordEvent: () => (input: {
    sessionId: string;
    runId: string;
    event: BgAgentEvent;
    externalEventId?: string | null;
    autoReviewed?: boolean;
  }) => Promise<unknown>,
) {
  const {
    database,
    driverRegistry,
    encryptionKey,
    streamBus,
    callbackBase,
    guardedFetch,
    guardedCreateWebSocket,
    now,
    trackConnectionId,
  } = core;

  const secretHostOps = createDriverSecretAndHostOps(
    core,
    queries,
    getRecordEvent,
  );

  async function resolveDriverConnectionContext(
    agent: BackgroundAgentRow,
    options?: { actorUserId?: string | null },
  ): Promise<DriverConnectionContext> {
    trackConnectionId(agent.id);
    const [outboundToken, webhookSecret, deviceKey] = await Promise.all([
      secretHostOps.decryptOptionalCredential(agent.outboundCredentialId),
      secretHostOps.decryptOptionalCredential(agent.webhookSecretCredentialId),
      secretHostOps.decryptOptionalCredential(agent.deviceCredentialId),
    ]);

    const ctx: DriverConnectionContext = {
      connectionId: agent.id,
      slug: agent.slug,
      name: agent.name,
      driver: agent.driver,
      executionLocality: agent.executionLocality,
      authMode: agent.authMode,
      endpointUrl: agent.endpointUrl,
      commandConfig: agent.commandConfig
        ? {
            ...agent.commandConfig,
            ...(agent.manifestId &&
            !(agent.commandConfig as { manifestId?: unknown }).manifestId
              ? { manifestId: agent.manifestId }
              : {}),
          }
        : agent.manifestId
          ? { manifestId: agent.manifestId }
          : null,
      remoteConfig: normalizeRemoteConfig(agent.remoteConfig),
      secrets: {
        outboundToken,
        webhookSecret,
        devicePrivateKeyPem: deviceKey,
      },
      fetchFn: guardedFetch,
      createWebSocket: guardedCreateWebSocket,
    };

    if (agent.executionLocality === "desktop_bridge" && agent.hostId) {
      ctx.desktopBridge = secretHostOps.buildDesktopBridge(
        agent,
        agent.hostId,
        options?.actorUserId,
      );
    }

    return ctx;
  }

  function buildCallbacksForRun(input: {
    sessionId: string;
    runId: string;
    backgroundAgentId: string;
    botId: string;
    actorId: string;
    threadId: string;
    depth: number;
    originInitiator?: AuditInitiator;
    ephemeralToken: string;
    timeoutMs: number;
  }): DriverStartInput["callbacks"] {
    const ttlMs = backgroundRunAssertionTtlMs(input.timeoutMs);
    const baseOrigin = !input.originInitiator
      ? undefined
      : input.originInitiator.kind === "background_agent" ||
          input.originInitiator.kind === "handoff"
        ? input.originInitiator.origin
        : input.originInitiator;
    const runAssertion = mintBackgroundRunAssertion(
      {
        backgroundAgentId: input.backgroundAgentId,
        sessionId: input.sessionId,
        runId: input.runId,
        botId: input.botId,
        actorId: input.actorId,
        threadId: input.threadId,
        depth: input.depth,
        initiator: {
          kind: "background_agent",
          id: input.backgroundAgentId,
          sessionId: input.sessionId,
          ...(baseOrigin ? { origin: baseOrigin } : {}),
        },
      },
      encryptionKey,
      ttlMs,
      now().getTime(),
    );

    return {
      mcpSessionUrl: `${callbackBase}/api/background-agents/mcp/${encodeURIComponent(input.sessionId)}`,
      webhookUrl: `${callbackBase}/api/background-agents/callbacks/${encodeURIComponent(input.sessionId)}`,
      claudeHookBaseUrl: `${callbackBase}/api/background-agents/hooks/claude/${encodeURIComponent(input.sessionId)}`,
      ephemeralToken: input.ephemeralToken,
      runAssertion,
    };
  }

  async function buildDriverStartInput(input: {
    session: BackgroundAgentSessionRow;
    run: BackgroundAgentRunRow;
    agent: BackgroundAgentRow;
    ephemeralToken: string;
    signal: AbortSignal;
    forkFromExternalSessionId?: string;
  }): Promise<DriverStartInput> {
    const botName = await queries.resolveBotName(input.session.botId);
    const envelope = (
      isRecord(input.run.inputEnvelope) ? input.run.inputEnvelope : {}
    ) as {
      prompt?: string;
      constraints?: string;
      expecting?: string;
      model?: string;
      effort?: string;
      attachments?: DriverStartInput["attachments"];
    };
    const timeoutMs = Math.max(
      30_000,
      input.run.timeoutAt.getTime() - input.run.createdAt.getTime(),
    );
    const callbacks = buildCallbacksForRun({
      sessionId: input.session.id,
      runId: input.run.id,
      backgroundAgentId: input.agent.id,
      botId: input.session.botId,
      actorId: input.session.ownerUserId,
      threadId: input.session.originThreadId,
      depth: input.session.handoffDepth,
      originInitiator: input.session.originInitiator,
      ephemeralToken: input.ephemeralToken,
      timeoutMs,
    });
    const instructions = buildBackgroundContextInstructions({
      bot: { id: input.session.botId, name: botName },
      agentName: input.agent.name,
      sessionId: input.session.id,
      runId: input.run.id,
      callbacks,
      constraints: envelope.constraints,
      expecting: envelope.expecting,
    });
    const cwd =
      input.session.worktreePath ?? input.session.workspacePath ?? undefined;

    return {
      sessionId: input.session.id,
      runId: input.run.id,
      idempotencyKey: input.run.idempotencyKey,
      bot: { id: input.session.botId, name: botName },
      ...(input.session.externalSessionId && !input.forkFromExternalSessionId
        ? { externalSessionId: input.session.externalSessionId }
        : {}),
      ...(input.forkFromExternalSessionId
        ? { forkFromExternalSessionId: input.forkFromExternalSessionId }
        : {}),
      prompt: envelope.prompt ?? "",
      instructions,
      ...(cwd ? { cwd } : {}),
      ...(envelope.model ? { model: envelope.model } : {}),
      ...(envelope.effort ? { effort: envelope.effort } : {}),
      permissionMode: input.session.permissionMode,
      ...(input.run.budgetLimitUsdMicros !== null
        ? { maxBudgetUsd: input.run.budgetLimitUsdMicros / MICROS_PER_USD }
        : {}),
      ...(envelope.attachments ? { attachments: envelope.attachments } : {}),
      callbacks,
      signal: input.signal,
    };
  }

  async function probeAgent(
    actor: BgAgentActor,
    backgroundAgentId: string,
  ): Promise<DriverProbeResult> {
    const agent = await queries.loadAgentById(backgroundAgentId);
    if (!agent || !queries.canAccessAgent(actor, agent)) {
      throw new BgAgentNotFoundError("Background agent not found.");
    }
    if (!isDriverLocalityCompatible(agent.driver, agent.executionLocality)) {
      throw new BgAgentValidationError(
        `Driver "${agent.driver}" is not compatible with executionLocality "${agent.executionLocality}".`,
      );
    }
    assertLocalHostSubprocessAllowed(agent.driver, agent.executionLocality, {
      allowLocalHostSubprocess: core.isLocalHostAllowed(),
      actionLabel: "Local host Background Agent probes",
    });

    const driver = driverRegistry.require(agent.driver);
    const baseCtx = await resolveDriverConnectionContext(agent, {
      actorUserId: actor.id,
    });
    let ssrfRefusal: EndpointNotAllowedError | null = null;
    const baseFetch = baseCtx.fetchFn;
    const baseCreateWs = baseCtx.createWebSocket;
    const ctx: DriverConnectionContext = {
      ...baseCtx,
      ...(baseFetch
        ? {
            fetchFn: (async (
              input: Parameters<typeof fetch>[0],
              init?: Parameters<typeof fetch>[1],
            ) => {
              try {
                return await baseFetch(input, init);
              } catch (err) {
                if (err instanceof EndpointNotAllowedError) ssrfRefusal = err;
                throw err;
              }
            }) as typeof fetch,
          }
        : {}),
      ...(baseCreateWs
        ? {
            createWebSocket: async (url, headers) => {
              try {
                return await baseCreateWs(url, headers);
              } catch (err) {
                if (err instanceof EndpointNotAllowedError) ssrfRefusal = err;
                throw err;
              }
            },
          }
        : {}),
    };
    const startedAt = Date.now();
    const rawResult = await driver.probe(ctx);
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const timestamp = now();
    if (ssrfRefusal) {
      const refusalErr: EndpointNotAllowedError = ssrfRefusal;
      await database
        .update(backgroundAgents)
        .set({
          status: "error",
          lastProbeAt: timestamp,
          lastError: sanitizeRunError(refusalErr.message),
          updatedAt: timestamp,
        })
        .where(eq(backgroundAgents.id, agent.id));
      throw refusalErr;
    }
    const result: DriverProbeResult = {
      ...rawResult,
      latencyMs: rawResult.latencyMs ?? latencyMs,
    };
    const { modes, models, ...restCaps } = result.capabilities;
    const mutableCapabilities = {
      ...restCaps,
      ...(modes ? { modes: [...modes] } : {}),
      ...(models
        ? {
            models: models.map((m) => ({
              id: m.id,
              label: m.label,
              ...(m.efforts ? { efforts: [...m.efforts] } : {}),
            })),
          }
        : {}),
    };
    await database
      .update(backgroundAgents)
      .set({
        status: result.status,
        capabilities: mutableCapabilities,
        lastProbeAt: timestamp,
        lastHeartbeatAt: result.ok ? timestamp : agent.lastHeartbeatAt,
        lastError: result.error ? sanitizeRunError(result.error) : null,
        updatedAt: timestamp,
      })
      .where(eq(backgroundAgents.id, agent.id));

    if (agent.ownerUserId) {
      streamBus.publish(agent.ownerUserId, {
        type: "agent.status",
        backgroundAgentId: agent.id,
        status: result.status,
        ts: timestamp.toISOString(),
      });
    }
    return result;
  }

  return {
    decryptOptionalCredential: secretHostOps.decryptOptionalCredential,
    decryptWorkToken: secretHostOps.decryptWorkToken,
    enqueueHostCommand: secretHostOps.enqueueHostCommand,
    resolveDriverConnectionContext,
    buildCallbacksForRun,
    buildDriverStartInput,
    probeAgent,
    leaseNextHostCommand: secretHostOps.leaseNextHostCommand,
    recordHostEvent: secretHostOps.recordHostEvent,
  };
}
