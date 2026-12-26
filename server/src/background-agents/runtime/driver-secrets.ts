import { randomUUID } from "node:crypto";
import {
  type BackgroundAgentRemoteConfig,
  BackgroundAgentRemoteConfigSchema,
  type HostCommandKind,
} from "@openbot/shared/background-agents";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { decryptCredentialForUse, decryptSecret } from "../../credentials";
import {
  type BackgroundAgentHostCommandRow,
  type BackgroundAgentRow,
  backgroundAgentHostCommands,
  backgroundAgentRuns,
  backgroundAgents,
} from "../../db/schema";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverRemoteConfig,
} from "../drivers/types";
import {
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentValidationError,
} from "../errors";
import type { SessionQueries } from "./session-queries";
import {
  DEFAULT_HOST_COMMAND_LEASE_MS,
  DEFAULT_HOST_COMMAND_TTL_MS,
  type RuntimeCore,
} from "./types";

export function isRecord(value: unknown): value is Record<string, unknown> {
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

export function createDriverSecretAndHostOps(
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
  const { database, encryptionKey, credentialReader, now } = core;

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
    const [row] = await database
      .insert(backgroundAgentHostCommands)
      .values({
        id: `bgh_${randomUUID()}`,
        hostId: input.hostId,
        ownerUserId: input.ownerUserId,
        backgroundAgentId: input.backgroundAgentId,
        sessionId: input.sessionId ?? null,
        runId: input.runId ?? null,
        commandKind: input.commandKind,
        priority: input.priority ?? 10,
        payload: {
          ...(input.payload ?? {}),
          expiresAt: (
            input.expiresAt ??
            new Date(now().getTime() + DEFAULT_HOST_COMMAND_TTL_MS)
          ).toISOString(),
        },
        status: "pending",
      })
      .returning();
    if (!row) {
      throw new Error("Failed to enqueue background agent host command.");
    }
    return row;
  }

  function buildDesktopBridge(
    agent: BackgroundAgentRow,
    hostId: string,
    actorUserId?: string | null,
  ): NonNullable<DriverConnectionContext["desktopBridge"]> {
    return {
      enqueueCommand: async (input) => {
        let resolvedOwnerUserId =
          actorUserId?.trim() || agent.ownerUserId?.trim() || null;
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
          if (signal?.aborted) return { ok: false, error: "Aborted" };
          const [row] = await database
            .select()
            .from(backgroundAgentHostCommands)
            .where(eq(backgroundAgentHostCommands.id, commandId))
            .limit(1);
          if (!row) return { ok: false, error: "Host command not found." };
          if (row.status === "acked") return { ok: true, result: row.result };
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
    buildDesktopBridge,
    leaseNextHostCommand,
    recordHostEvent,
  };
}
