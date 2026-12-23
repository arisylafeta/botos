import { sanitizeRunError } from "@openbot/shared/run-error";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  type ChannelMessagePart,
  type ChannelMessageRole,
  type ChannelRunStatus,
  channelMessages,
  channelRuns,
} from "../db/schema/chat";
import {
  channelAgents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
} from "../db/schema/core";
import {
  sanitizeVaultSecretToolOutput,
  VAULT_REQUEST_SECRET_TOOL,
} from "./pause-tools";
import type {
  ChannelMessageRecord,
  ChannelRunRecord,
  TerminalRunStatus,
} from "./types";

export class RunAlreadyActiveError extends Error {
  constructor(threadId: string) {
    super(`A run is already active for thread ${threadId}.`);
    this.name = "RunAlreadyActiveError";
  }
}

export class ToolOutputConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolOutputConflictError";
  }
}

export class ToolOutputExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolOutputExpiredError";
  }
}

export class ToolOutputNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolOutputNotFoundError";
  }
}

export class ToolOutputForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolOutputForbiddenError";
  }
}

export class ToolOutputInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolOutputInvalidError";
  }
}

export type ThreadAccess = {
  channelId: string;
  threadId: string;
  agentIds: string[];
};

export type StartRunInput = {
  id?: string;
  threadId: string;
  agentId: string;
  actorUserId: string | null;
  workerId: string;
};

export type AppendMessageInput = {
  id: string;
  threadId: string;
  runId: string | null;
  role: ChannelMessageRole;
  parts: ChannelMessagePart[];
  /** When true, insert with `ON CONFLICT DO NOTHING` and return the existing row on conflict. */
  ifNotExists?: boolean;
};

export type SubmitToolOutputInput = {
  threadId: string;
  runId: string;
  toolCallId: string;
  output: unknown;
  actorUserId: string;
  workerId?: string;
  expectedRequestId?: string;
  expiresAt?: Date;
};

export type SweepStaleRunsOptions = {
  multiNode: boolean;
  staleAfterSeconds?: number;
};

export interface ChatStore {
  resolveThreadAccess(
    actorUserId: string,
    threadId: string,
  ): Promise<ThreadAccess | null>;
  listMessages(threadId: string): Promise<ChannelMessageRecord[]>;
  getActiveRun(threadId: string): Promise<ChannelRunRecord | null>;
  startRun(input: StartRunInput): Promise<ChannelRunRecord>;
  heartbeatRun(runId: string, workerId: string): Promise<boolean>;
  appendMessage(input: AppendMessageInput): Promise<ChannelMessageRecord>;
  finishRunCas(
    runId: string,
    terminalStatus: TerminalRunStatus,
    error?: string | null,
  ): Promise<ChannelRunRecord | null>;
  submitToolOutputCas(
    input: SubmitToolOutputInput,
  ): Promise<{ run: ChannelRunRecord; message: ChannelMessageRecord }>;
  /** Remove trailing assistant messages produced by failed runs before a clean retry. */
  deleteTrailingFailedAssistantMessages?(threadId: string): Promise<number>;
  /** Look up the most recent failed run for a thread (used to preserve agentId on retry and runId on error reports). */
  getLatestFailedRun?(threadId: string): Promise<ChannelRunRecord | null>;
  sweepStaleRuns(options: SweepStaleRunsOptions): Promise<string[]>;
}

function isPgUniqueViolation(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 3) return false;
  const record = error as { code?: unknown; errno?: unknown; cause?: unknown };
  if (record.code === "23505" || record.errno === "23505") return true;
  return isPgUniqueViolation(record.cause, depth + 1);
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseExpiryMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function mapRunRow(row: typeof channelRuns.$inferSelect): ChannelRunRecord {
  return {
    id: row.id,
    threadId: row.threadId,
    agentId: row.agentId,
    actorUserId: row.actorUserId,
    workerId: row.workerId,
    heartbeatAt: row.heartbeatAt,
    status: row.status,
    error: row.error,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

function mapMessageRow(
  row: typeof channelMessages.$inferSelect,
): ChannelMessageRecord {
  return {
    id: row.id,
    threadId: row.threadId,
    runId: row.runId,
    seq: Number(row.seq),
    role: row.role,
    parts: Array.isArray(row.parts) ? row.parts : [],
    createdAt: row.createdAt,
  };
}

export function createChatStore(database: Database): ChatStore {
  return {
    async resolveThreadAccess(actorUserId, threadId) {
      const [row] = await database
        .select({
          channelId: intelligenceChannelMappings.channelId,
          threadId: intelligenceChannelMappings.threadId,
        })
        .from(intelligenceChannelMappings)
        .innerJoin(
          channels,
          and(
            eq(channels.id, intelligenceChannelMappings.channelId),
            isNull(channels.deletedAt),
          ),
        )
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actorUserId),
          ),
        )
        .where(
          and(
            eq(intelligenceChannelMappings.threadId, threadId),
            eq(intelligenceChannelMappings.userId, actorUserId),
          ),
        )
        .limit(1);
      if (!row) return null;

      const agents = await database
        .select({ agentId: channelAgents.agentId })
        .from(channelAgents)
        .where(eq(channelAgents.channelId, row.channelId));

      return {
        channelId: row.channelId,
        threadId: row.threadId,
        agentIds: agents.map((entry) => entry.agentId),
      };
    },

    async listMessages(threadId) {
      const rows = await database
        .select()
        .from(channelMessages)
        .where(eq(channelMessages.threadId, threadId))
        .orderBy(asc(channelMessages.seq));
      return rows.map(mapMessageRow);
    },

    async getActiveRun(threadId) {
      const rows = await database
        .select()
        .from(channelRuns)
        .where(
          and(
            eq(channelRuns.threadId, threadId),
            inArray(channelRuns.status, ["running", "waiting_input"]),
          ),
        )
        .orderBy(
          sql`CASE WHEN ${channelRuns.status} = 'running' THEN 0 ELSE 1 END`,
          desc(channelRuns.startedAt),
        )
        .limit(1);
      return rows[0] ? mapRunRow(rows[0]) : null;
    },

    async startRun(input) {
      try {
        const [inserted] = await database
          .insert(channelRuns)
          .values({
            ...(input.id && isUuid(input.id) ? { id: input.id } : {}),
            threadId: input.threadId,
            agentId: input.agentId,
            actorUserId: input.actorUserId,
            workerId: input.workerId,
            status: "running",
          })
          .returning();
        if (!inserted) {
          throw new Error("Failed to insert channel_runs row.");
        }
        return mapRunRow(inserted);
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw new RunAlreadyActiveError(input.threadId);
        }
        throw error;
      }
    },

    async heartbeatRun(runId, workerId) {
      const updated = await database
        .update(channelRuns)
        .set({ heartbeatAt: sql`now()` })
        .where(
          and(
            eq(channelRuns.id, runId),
            eq(channelRuns.workerId, workerId),
            eq(channelRuns.status, "running"),
          ),
        )
        .returning({ id: channelRuns.id });
      return updated.length > 0;
    },

    async appendMessage(input) {
      if (input.ifNotExists) {
        const [inserted] = await database
          .insert(channelMessages)
          .values({
            id: input.id,
            threadId: input.threadId,
            runId: input.runId,
            role: input.role,
            parts: input.parts,
          })
          .onConflictDoNothing()
          .returning();
        if (inserted) return mapMessageRow(inserted);
        const [existing] = await database
          .select()
          .from(channelMessages)
          .where(eq(channelMessages.id, input.id))
          .limit(1);
        if (!existing) {
          throw new Error(
            `Failed to insert or reload channel_messages row ${input.id}.`,
          );
        }
        return mapMessageRow(existing);
      }
      const [inserted] = await database
        .insert(channelMessages)
        .values({
          id: input.id,
          threadId: input.threadId,
          runId: input.runId,
          role: input.role,
          parts: input.parts,
        })
        .returning();
      if (!inserted) {
        throw new Error("Failed to insert channel_messages row.");
      }
      return mapMessageRow(inserted);
    },

    async finishRunCas(runId, terminalStatus, error) {
      const status: ChannelRunStatus = terminalStatus;
      const safeError = error != null ? sanitizeRunError(error) : null;
      const [updated] = await database
        .update(channelRuns)
        .set({
          status,
          error: safeError,
          heartbeatAt: sql`now()`,
          finishedAt: terminalStatus === "waiting_input" ? null : sql`now()`,
        })
        .where(
          and(eq(channelRuns.id, runId), eq(channelRuns.status, "running")),
        )
        .returning();
      return updated ? mapRunRow(updated) : null;
    },

    async submitToolOutputCas(input) {
      return await database.transaction(async (tx) => {
        const [run] = await tx
          .select()
          .from(channelRuns)
          .where(
            and(
              eq(channelRuns.id, input.runId),
              eq(channelRuns.threadId, input.threadId),
            ),
          )
          .for("update");

        if (!run) {
          throw new ToolOutputNotFoundError(
            `Run ${input.runId} not found for thread ${input.threadId}.`,
          );
        }
        if (run.actorUserId !== null && run.actorUserId !== input.actorUserId) {
          throw new ToolOutputForbiddenError(
            "Only the run owner can submit tool output.",
          );
        }
        if (run.status !== "waiting_input") {
          throw new ToolOutputConflictError(
            `Run ${input.runId} is not waiting for input (status: ${run.status}).`,
          );
        }
        if (input.expiresAt && input.expiresAt.getTime() <= Date.now()) {
          throw new ToolOutputExpiredError("Tool input request has expired.");
        }

        const candidateMessages = await tx
          .select()
          .from(channelMessages)
          .where(
            and(
              eq(channelMessages.threadId, input.threadId),
              eq(channelMessages.runId, input.runId),
            ),
          )
          .orderBy(desc(channelMessages.seq))
          .for("update");

        let targetMessage: typeof channelMessages.$inferSelect | undefined;
        let partIndex = -1;
        for (const msg of candidateMessages) {
          const parts = Array.isArray(msg.parts) ? msg.parts : [];
          const idx = parts.findIndex(
            (part) =>
              part.type.startsWith("tool-") &&
              "toolCallId" in part &&
              part.toolCallId === input.toolCallId,
          );
          if (idx !== -1) {
            targetMessage = msg;
            partIndex = idx;
            break;
          }
        }

        if (!targetMessage || partIndex === -1) {
          throw new ToolOutputNotFoundError(
            `Tool call ${input.toolCallId} not found on run ${input.runId}.`,
          );
        }

        const parts = [...(targetMessage.parts ?? [])];
        const part = parts[partIndex];
        if (!part?.type.startsWith("tool-") || !("toolCallId" in part)) {
          throw new ToolOutputNotFoundError(
            `Tool call ${input.toolCallId} not found on run ${input.runId}.`,
          );
        }
        if (part.state !== "input-available") {
          throw new ToolOutputConflictError(
            `Tool call ${input.toolCallId} is no longer awaiting input (state: ${part.state}).`,
          );
        }

        const partInput = asRecord(part.input);
        if (partInput) {
          const storedRequestId =
            typeof partInput.requestId === "string"
              ? partInput.requestId
              : undefined;
          if (
            input.expectedRequestId !== undefined &&
            storedRequestId !== input.expectedRequestId
          ) {
            throw new ToolOutputConflictError(
              "Tool output requestId does not match the pending challenge.",
            );
          }
          if (
            storedRequestId !== undefined &&
            input.expectedRequestId !== storedRequestId
          ) {
            throw new ToolOutputConflictError(
              "Tool output is missing the required requestId.",
            );
          }
          const storedExpiry = parseExpiryMs(partInput.expiresAt);
          if (storedExpiry !== null && storedExpiry <= Date.now()) {
            throw new ToolOutputExpiredError("Tool input request has expired.");
          }
        } else if (input.expectedRequestId !== undefined) {
          throw new ToolOutputConflictError(
            "Tool output requestId does not match the pending challenge.",
          );
        }

        const toolName = part.type.slice("tool-".length);
        let safeOutput = input.output;
        if (toolName === VAULT_REQUEST_SECRET_TOOL) {
          const sanitized = sanitizeVaultSecretToolOutput(
            input.output,
            part.input,
          );
          if (!sanitized) {
            throw new ToolOutputInvalidError(
              "Invalid vault_request_secret tool output.",
            );
          }
          safeOutput = sanitized;
        }

        parts[partIndex] = {
          ...part,
          state: "output-available",
          output: safeOutput,
        };

        let updatedRun: typeof channelRuns.$inferSelect | undefined;
        try {
          [updatedRun] = await tx
            .update(channelRuns)
            .set({
              status: "running",
              workerId: input.workerId ?? run.workerId,
              heartbeatAt: sql`now()`,
              finishedAt: null,
            })
            .where(
              and(
                eq(channelRuns.id, input.runId),
                eq(channelRuns.status, "waiting_input"),
              ),
            )
            .returning();
        } catch (error) {
          if (isPgUniqueViolation(error)) {
            throw new RunAlreadyActiveError(input.threadId);
          }
          throw error;
        }

        if (!updatedRun) {
          throw new ToolOutputConflictError(
            `Run ${input.runId} is no longer waiting for input.`,
          );
        }

        const [updatedMessage] = await tx
          .update(channelMessages)
          .set({ parts })
          .where(eq(channelMessages.id, targetMessage.id))
          .returning();
        if (!updatedMessage) {
          throw new ToolOutputNotFoundError(
            `Message ${targetMessage.id} disappeared during update.`,
          );
        }

        return {
          run: mapRunRow(updatedRun),
          message: mapMessageRow(updatedMessage),
        };
      });
    },

    async deleteTrailingFailedAssistantMessages(threadId) {
      const rows = await database
        .select({
          id: channelMessages.id,
          role: channelMessages.role,
          runId: channelMessages.runId,
        })
        .from(channelMessages)
        .where(eq(channelMessages.threadId, threadId))
        .orderBy(desc(channelMessages.seq));

      const trailingAssistant: Array<{ id: string; runId: string }> = [];
      for (const row of rows) {
        if (row.role !== "assistant") break;
        if (row.runId) {
          trailingAssistant.push({ id: row.id, runId: row.runId });
        }
      }
      if (trailingAssistant.length === 0) return 0;

      const runIds = [...new Set(trailingAssistant.map((item) => item.runId))];
      const failedRuns = await database
        .select({ id: channelRuns.id })
        .from(channelRuns)
        .where(
          and(
            inArray(channelRuns.id, runIds),
            eq(channelRuns.status, "failed"),
          ),
        );
      const failedRunIds = new Set(failedRuns.map((row) => row.id));
      const toDelete = trailingAssistant
        .filter((item) => failedRunIds.has(item.runId))
        .map((item) => item.id);
      if (toDelete.length === 0) return 0;

      await database
        .delete(channelMessages)
        .where(inArray(channelMessages.id, toDelete));
      return toDelete.length;
    },

    async getLatestFailedRun(threadId) {
      const rows = await database
        .select()
        .from(channelRuns)
        .where(
          and(
            eq(channelRuns.threadId, threadId),
            eq(channelRuns.status, "failed"),
          ),
        )
        .orderBy(desc(channelRuns.startedAt))
        .limit(1);
      return rows[0] ? mapRunRow(rows[0]) : null;
    },

    async sweepStaleRuns(options) {
      const staleAfterSeconds = Math.max(1, options.staleAfterSeconds ?? 45);
      const condition = options.multiNode
        ? and(
            eq(channelRuns.status, "running"),
            sql`${channelRuns.heartbeatAt} < now() - make_interval(secs => ${staleAfterSeconds})`,
          )
        : eq(channelRuns.status, "running");

      const swept = await database
        .update(channelRuns)
        .set({
          status: "failed",
          error: options.multiNode
            ? "Run lease expired."
            : "Server restarted while run was in progress.",
          finishedAt: sql`now()`,
        })
        .where(condition)
        .returning({ id: channelRuns.id });

      return swept.map((row) => row.id);
    },
  };
}
