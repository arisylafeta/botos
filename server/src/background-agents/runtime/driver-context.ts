import { randomUUID } from "node:crypto";
import {
  type BackgroundAgentRemoteConfig,
  BackgroundAgentRemoteConfigSchema,
  type HostCommandKind,
  isDriverLocalityCompatible,
} from "@openbot/shared/background-agents";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  backgroundRunAssertionTtlMs,
  mintBackgroundRunAssertion,
} from "../../agents/callback-token";
import { EndpointNotAllowedError } from "../../agents/endpoint";
import type { AuditInitiator } from "../../audit";
import { decryptCredentialForUse, decryptSecret } from "../../credentials";
import {
  type BackgroundAgentHostCommandRow,
  type BackgroundAgentRow,
  type BackgroundAgentRunRow,
  type BackgroundAgentSessionRow,
  backgroundAgentHostCommands,
  backgroundAgentRuns,
  backgroundAgents,
} from "../../db/schema";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverProbeResult,
  DriverRemoteConfig,
  DriverStartInput,
} from "../drivers/types";
import {
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentValidationError,
} from "../errors";
import type { BgAgentActor } from "../store";
import type { SessionQueries } from "./session-queries";
import {
  assertLocalHostSubprocessAllowed,
  buildBackgroundContextInstructions,
  DEFAULT_HOST_COMMAND_LEASE_MS,
  DEFAULT_HOST_COMMAND_TTL_MS,
  MICROS_PER_USD,
  type RuntimeCore,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export type NormalizedDriverRemoteConfig = DriverRemoteConfig & {
  pollIntervalMs?: number;
  authHeaderName?: string;
  authPrefix?: string;
  config?: Record<string, unknown>;
};

export const HttpAsyncRemoteConfigExtrasSchema = z.object({
  pollIntervalMs: z.number().int().positive().max(300_000).optional(),
  authHeaderName: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9-]+$/)
    .optional(),
  authPrefix: z
    .string()
    .max(64)
    .regex(/^[^\r\n\0]*$/)
    .optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

export function normalizeRemoteConfig(
  raw: unknown,
): NormalizedDriverRemoteConfig | null {
  if (!isRecord(raw)) return null;
  const parsed = BackgroundAgentRemoteConfigSchema.safeParse(raw);
  const src: Partial<BackgroundAgentRemoteConfig> = parsed.success
    ? parsed.data
    : (raw as Partial<BackgroundAgentRemoteConfig>);
  const extrasParsed = HttpAsyncRemoteConfigExtrasSchema.safeParse(raw);
  const extras = extrasParsed.success ? extrasParsed.data : {};
  const httpFallbackOnly =
    src.httpFallbackOnly !== undefined
      ? src.httpFallbackOnly
      : src.transportMode === "http_responses" ||
          src.transportMode === "hooks_agent"
        ? true
        : undefined;

  return {
    ...(src.profile !== undefined ? { profile: src.profile } : {}),
    ...(src.agentId !== undefined ? { agentId: src.agentId } : {}),
    ...(src.sessionKeyPrefix !== undefined
      ? { sessionKeyPrefix: src.sessionKeyPrefix }
      : {}),
    ...(src.transportMode !== undefined
      ? { transportMode: src.transportMode }
      : {}),
    ...(src.modelOverride !== undefined
      ? { modelOverride: src.modelOverride }
      : {}),
    ...(src.permissionMode !== undefined
      ? { permissionMode: src.permissionMode }
      : {}),
    ...(src.allowTokenOnlyPush !== undefined
      ? { allowTokenOnlyPush: src.allowTokenOnlyPush }
      : {}),
    ...(src.endpoints !== undefined ? { endpoints: src.endpoints } : {}),
    ...(src.a2aVersion !== undefined ? { a2aVersion: src.a2aVersion } : {}),
    ...(httpFallbackOnly !== undefined ? { httpFallbackOnly } : {}),
    ...(src.customHeaders !== undefined
      ? { customHeaders: src.customHeaders }
      : {}),
    ...(extras.pollIntervalMs !== undefined
      ? { pollIntervalMs: extras.pollIntervalMs }
      : {}),
    ...(extras.authHeaderName !== undefined
      ? { authHeaderName: extras.authHeaderName }
      : {}),
    ...(extras.authPrefix !== undefined
      ? { authPrefix: extras.authPrefix }
      : {}),
    ...(extras.config !== undefined ? { config: extras.config } : {}),
  };
}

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
    credentialReader,
    streamBus,
    callbackBase,
    guardedFetch,
    guardedCreateWebSocket,
    now,
    trackConnectionId,
  } = core;

  async function decryptOptionalCredential(
    credentialId: string | null | undefined,
  ): Promise<string | null> {
    if (!credentialId) return null;
    try {
      return await decryptCredentialForUse(
        encryptionKey,
        credentialReader,
        credentialId,
      );
    } catch {
      return null;
    }
  }

  async function decryptWorkToken(encrypted: string): Promise<string> {
    return decryptSecret(encryptionKey, encrypted);
  }

  async function enqueueHostCommand(input: {
    hostId: string;
    ownerUserId: string;
    backgroundAgentId: string;
    sessionId?: string | null;
    runId?: string | null;
    commandKind: HostCommandKind;
    priority?: number;
    payload?: Record<string, unknown>;
    expiresAt?: Date;
  }): Promise<BackgroundAgentHostCommandRow> {
    const id = `bgh_${randomUUID()}`;
    const [row] = await database
      .insert(backgroundAgentHostCommands)
      .values({
        id,
        hostId: input.hostId,
        ownerUserId: input.ownerUserId,
        backgroundAgentId: input.backgroundAgentId,
        sessionId: input.sessionId ?? null,
        runId: input.runId ?? null,
        commandKind: input.commandKind,
        priority: input.priority ?? 10,
        payload: {
          ...(input.payload ?? {}),
          ...(input.expiresAt
            ? { expiresAt: input.expiresAt.toISOString() }
            : {
                expiresAt: new Date(
                  now().getTime() + DEFAULT_HOST_COMMAND_TTL_MS,
                ).toISOString(),
              }),
        },
        status: "pending",
      })
      .returning();
    if (!row) {
      throw new Error("Failed to enqueue background agent host command.");
    }
    return row;
  }

  async function resolveDriverConnectionContext(
    agent: BackgroundAgentRow,
    options?: { actorUserId?: string | null },
  ): Promise<DriverConnectionContext> {
    trackConnectionId(agent.id);
    const [outboundToken, webhookSecret, deviceKey] = await Promise.all([
      decryptOptionalCredential(agent.outboundCredentialId),
      decryptOptionalCredential(agent.webhookSecretCredentialId),
      decryptOptionalCredential(agent.deviceCredentialId),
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
      const hostId = agent.hostId;
      ctx.desktopBridge = {
        enqueueCommand: async (input) => {
          let resolvedOwnerUserId =
            options?.actorUserId?.trim() || agent.ownerUserId?.trim() || null;
          if (!resolvedOwnerUserId && input.sessionId) {
            const loadedSession = await queries.loadSessionAndAgent(
              input.sessionId,
            );
            resolvedOwnerUserId = loadedSession?.session.ownerUserId ?? null;
          }
          if (!resolvedOwnerUserId) {
            throw new BgAgentValidationError(
              "Desktop bridge command requires a valid owning or acting user ID.",
            );
          }

          const cmd = await enqueueHostCommand({
            hostId,
            ownerUserId: resolvedOwnerUserId,
            backgroundAgentId: input.connectionId,
            sessionId: input.sessionId ?? null,
            runId: input.runId ?? null,
            commandKind: input.op as HostCommandKind,
            priority:
              input.op === "cancel" ||
              input.op === "permission_reply" ||
              input.op === "steer" ||
              input.op === "input_reply"
                ? 1
                : 10,
            payload: input.payload,
            expiresAt: input.expiresAt,
          });
          return { commandId: cmd.id };
        },
        awaitCommandResult: async (commandId, signal) => {
          const deadline = Date.now() + 60_000;
          while (Date.now() < deadline) {
            if (signal?.aborted) {
              return { ok: false, error: "Aborted" };
            }
            const [row] = await database
              .select()
              .from(backgroundAgentHostCommands)
              .where(eq(backgroundAgentHostCommands.id, commandId))
              .limit(1);
            if (!row) return { ok: false, error: "Host command not found." };
            if (row.status === "acked") {
              return { ok: true, result: row.result };
            }
            if (row.status === "failed" || row.status === "expired") {
              const errMsg =
                isRecord(row.result) && "error" in row.result
                  ? String(row.result.error)
                  : `Host command ${row.status}.`;
              return { ok: false, error: errMsg };
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          return { ok: false, error: "Timed out waiting for Desktop host." };
        },
      };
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
                if (err instanceof EndpointNotAllowedError) {
                  ssrfRefusal = err;
                }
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
                if (err instanceof EndpointNotAllowedError) {
                  ssrfRefusal = err;
                }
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

  async function leaseNextHostCommand(input: {
    hostId: string;
    limit?: number;
    leaseMs?: number;
  }): Promise<BackgroundAgentHostCommandRow[]> {
    const limit = Math.max(1, Math.min(input.limit ?? 5, 25));
    const leaseMs = Math.max(
      5_000,
      Math.min(input.leaseMs ?? DEFAULT_HOST_COMMAND_LEASE_MS, 120_000),
    );

    return database.transaction(async (tx) => {
      await tx
        .update(backgroundAgents)
        .set({ lastHeartbeatAt: sql`now()`, updatedAt: sql`now()` })
        .where(
          and(
            eq(backgroundAgents.hostId, input.hostId),
            isNull(backgroundAgents.deletedAt),
          ),
        );

      const due = await tx.execute(sql`
        select "id"
        from "background_agent_host_commands"
        where "host_id" = ${input.hostId}
          and (
            "status" = 'pending'
            or ("status" = 'leased' and ("leased_until" is null or "leased_until" <= now()))
          )
        order by "priority" asc, "created_at" asc
        limit ${limit}
        for update skip locked
      `);

      const rawDue: unknown = due;
      const rows = (
        Array.isArray(rawDue)
          ? rawDue
          : isRecord(rawDue) && Array.isArray(rawDue.rows)
            ? rawDue.rows
            : []
      ) as Array<{ id: string }>;
      if (rows.length === 0) return [];

      const leased: BackgroundAgentHostCommandRow[] = [];
      for (const row of rows) {
        const [updated] = await tx
          .update(backgroundAgentHostCommands)
          .set({
            status: "leased",
            leasedUntil: sql`now() + make_interval(secs => ${leaseMs / 1000})`,
            updatedAt: sql`now()`,
          })
          .where(eq(backgroundAgentHostCommands.id, row.id))
          .returning();
        if (updated) leased.push(updated);
      }
      return leased;
    });
  }

  async function recordHostEvent(input: {
    hostId: string;
    commandId?: string;
    commandStatus?: "acked" | "failed";
    result?: Record<string, unknown>;
    sessionId?: string;
    runId?: string;
    event?: BgAgentEvent;
  }): Promise<{ ok: true }> {
    // Strictly authorize cross-host event injection before mutating any state.
    if (input.event !== undefined || input.sessionId || input.runId) {
      if (!input.sessionId || !input.runId) {
        throw new BgAgentValidationError(
          "Desktop host events require both sessionId and runId.",
        );
      }
      const loaded = await queries.loadSessionAndAgent(input.sessionId);
      if (!loaded) {
        throw new BgAgentNotFoundError("Background agent session not found.");
      }
      if (
        loaded.agent.executionLocality !== "desktop_bridge" ||
        loaded.agent.hostId !== input.hostId
      ) {
        throw new BgAgentForbiddenError(
          "Desktop host is not authorized to post events for this Background Agent session.",
        );
      }
      const [runRow] = await database
        .select({ id: backgroundAgentRuns.id })
        .from(backgroundAgentRuns)
        .where(
          and(
            eq(backgroundAgentRuns.id, input.runId),
            eq(backgroundAgentRuns.sessionId, loaded.session.id),
          ),
        )
        .limit(1);
      if (!runRow) {
        throw new BgAgentNotFoundError(
          "Background agent run not found for this session.",
        );
      }
    }

    await database
      .update(backgroundAgents)
      .set({ lastHeartbeatAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          eq(backgroundAgents.hostId, input.hostId),
          isNull(backgroundAgents.deletedAt),
        ),
      );

    if (input.commandId && input.commandStatus) {
      await database
        .update(backgroundAgentHostCommands)
        .set({
          status: input.commandStatus,
          result: input.result ?? null,
          leasedUntil: null,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(backgroundAgentHostCommands.id, input.commandId),
            eq(backgroundAgentHostCommands.hostId, input.hostId),
          ),
        );
    }

    if (input.sessionId && input.runId && input.event) {
      await getRecordEvent()({
        sessionId: input.sessionId,
        runId: input.runId,
        event: input.event,
      });
    }

    return { ok: true };
  }

  return {
    decryptOptionalCredential,
    decryptWorkToken,
    enqueueHostCommand,
    resolveDriverConnectionContext,
    buildCallbacksForRun,
    buildDriverStartInput,
    probeAgent,
    leaseNextHostCommand,
    recordHostEvent,
  };
}
