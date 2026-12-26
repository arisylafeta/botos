import {
  ACTIVE_RUN_STATUSES,
  type SessionStatus,
} from "@openbot/shared/background-agents";
import { and, eq, inArray } from "drizzle-orm";
import { backgroundRunAssertionTtlMs } from "../../agents/callback-token";
import {
  type BackgroundAgentDiffSummary,
  backgroundAgentRuns,
  backgroundAgentSessions,
} from "../../db/schema";
import type { BudgetAndLimitsOps } from "./budget-and-limits";
import { createInteractiveEventHandlers } from "./projector-interactive";
import { createTerminalEventHandler } from "./projector-terminal";
import type { SessionQueries } from "./session-queries";
import {
  DAY_MS,
  parseLimits,
  type RecordEventInput,
  type RecordEventResult,
  type RuntimeCore,
} from "./types";

export type { RecordEventInput, RecordEventResult };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function createEventProjector(
  core: RuntimeCore,
  queries: SessionQueries,
  budget: BudgetAndLimitsOps,
) {
  const {
    database,
    streamBus,
    now,
    withSessionEventQueue,
    withEventWriteSlot,
  } = core;

  const interactive = createInteractiveEventHandlers(core, budget);
  const handleTerminal = createTerminalEventHandler(core, budget);

  async function recordEventInner(
    input: RecordEventInput,
  ): Promise<RecordEventResult> {
    const loaded = await queries.loadSessionAndAgent(input.sessionId);
    if (!loaded) return { handled: false };
    const { session, agent } = loaded;
    const [run] = await database
      .select()
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.id, input.runId),
          eq(backgroundAgentRuns.sessionId, session.id),
        ),
      )
      .limit(1);

    if (!run) return { handled: false };

    const timestamp = now();
    const limits = parseLimits(agent.limitsConfig);
    const maxCallbackExpiry = new Date(run.createdAt.getTime() + DAY_MS);
    const desiredExpiry = new Date(
      Math.min(
        maxCallbackExpiry.getTime(),
        timestamp.getTime() +
          backgroundRunAssertionTtlMs(limits.defaultTimeoutSec * 1_000),
      ),
    );

    const { event } = input;

    switch (event.type) {
      case "session.bound": {
        const nextMeta = {
          ...(isRecord(session.metadata) ? session.metadata : {}),
          ...(event.sessionFilePath
            ? { piSessionFile: event.sessionFilePath }
            : {}),
        };
        await database
          .update(backgroundAgentSessions)
          .set({
            externalSessionId: event.externalSessionId,
            metadata: nextMeta,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentSessions.id, session.id));

        await database
          .update(backgroundAgentRuns)
          .set({
            externalRunId: event.externalRunId,
            ...(event.model ? { modelUsed: event.model } : {}),
            heartbeatAt: timestamp,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentRuns.id, run.id));
        return { handled: true };
      }

      case "status": {
        if (
          !ACTIVE_RUN_STATUSES.includes(
            run.status as (typeof ACTIVE_RUN_STATUSES)[number],
          )
        ) {
          return { handled: true, latched: false };
        }
        if (
          event.status === "completed" ||
          event.status === "failed" ||
          event.status === "cancelled"
        ) {
          return recordEventInner({
            sessionId: input.sessionId,
            runId: input.runId,
            externalEventId: input.externalEventId,
            event: {
              type: "run.terminal",
              outcome: event.status,
              summary: event.label,
              ts: event.ts,
            },
          });
        }
        const sessionStatus: SessionStatus =
          event.status === "waiting_permission"
            ? "waiting_permission"
            : event.status === "waiting_input"
              ? "waiting_bot"
              : "running";
        await database
          .update(backgroundAgentRuns)
          .set({
            status: event.status,
            heartbeatAt: timestamp,
            callbackExpiresAt: desiredExpiry,
            updatedAt: timestamp,
          })
          .where(
            and(
              eq(backgroundAgentRuns.id, run.id),
              inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
            ),
          );
        await database
          .update(backgroundAgentSessions)
          .set({ status: sessionStatus, updatedAt: timestamp })
          .where(eq(backgroundAgentSessions.id, session.id));

        streamBus.publish(session.ownerUserId, {
          type: "run.updated",
          sessionId: session.id,
          runId: run.id,
          backgroundAgentId: agent.id,
          status: event.status,
          ts: timestamp.toISOString(),
        });
        return { handled: true };
      }

      case "text.delta": {
        streamBus.publishProgressDebounced(session.ownerUserId, {
          type: "progress",
          sessionId: session.id,
          runId: run.id,
          summary: event.delta.slice(0, 400),
          ts: timestamp.toISOString(),
        });
        return { handled: true };
      }

      case "tool.activity": {
        if (event.phase === "completed" || event.phase === "failed") {
          await budget.appendMessage({
            sessionId: session.id,
            runId: run.id,
            direction: "system",
            kind: "progress",
            externalEventId: input.externalEventId,
            contentText: `${event.name} (${event.phase})${event.output ? `: ${event.output.slice(0, 400)}` : ""}`,
            payload: {
              callId: event.callId,
              toolName: event.name,
              phase: event.phase,
              ...(event.diff ? { diff: event.diff } : {}),
              ...(event.autoReviewed !== undefined
                ? { autoReviewed: event.autoReviewed }
                : {}),
            },
            ownerUserId: session.ownerUserId,
          });
        } else {
          streamBus.publishProgressDebounced(session.ownerUserId, {
            type: "progress",
            sessionId: session.id,
            runId: run.id,
            summary: `Running ${event.name}…`,
            ts: timestamp.toISOString(),
          });
        }
        return { handled: true };
      }

      case "plan.updated": {
        const nextMeta = {
          ...(isRecord(session.metadata) ? session.metadata : {}),
          plan: event.steps,
        };
        await database
          .update(backgroundAgentSessions)
          .set({ metadata: nextMeta, updatedAt: timestamp })
          .where(eq(backgroundAgentSessions.id, session.id));
        streamBus.publishProgressDebounced(session.ownerUserId, {
          type: "progress",
          sessionId: session.id,
          runId: run.id,
          summary:
            event.steps.find((s) => s.status === "in_progress")?.title ??
            `Plan updated (${event.steps.length} steps)`,
          step: event.steps.filter((s) => s.status === "completed").length + 1,
          totalSteps: event.steps.length,
          ts: timestamp.toISOString(),
        });
        return { handled: true };
      }

      case "permission.requested":
        return interactive.handlePermissionRequested(
          session,
          agent,
          run,
          event,
          input,
          timestamp,
        );

      case "input.requested":
        return interactive.handleInputRequested(
          session,
          agent,
          run,
          event,
          input,
          timestamp,
        );

      case "artifact": {
        const { inserted } = await budget.appendMessage({
          sessionId: session.id,
          runId: run.id,
          direction: "agent_to_bot",
          kind: "artifact",
          externalEventId: input.externalEventId,
          contentText: `${event.title}${event.uri ? ` (${event.uri})` : ""}`,
          payload: {
            kind: event.kind,
            title: event.title,
            ...(event.uri ? { uri: event.uri } : {}),
            ...(event.meta ? { meta: event.meta } : {}),
          },
          ownerUserId: session.ownerUserId,
        });
        if (!inserted) return { handled: true, deduplicated: true };

        if (event.kind === "pr" && event.uri) {
          const nextDiff: BackgroundAgentDiffSummary = {
            filesChanged: session.diffSummary?.filesChanged ?? 0,
            insertions: session.diffSummary?.insertions ?? 0,
            deletions: session.diffSummary?.deletions ?? 0,
            commits: session.diffSummary?.commits ?? [],
            dirty: session.diffSummary?.dirty ?? false,
            ...(session.diffSummary?.files
              ? { files: session.diffSummary.files }
              : {}),
            ...(session.diffSummary?.patchPreview
              ? { patchPreview: session.diffSummary.patchPreview }
              : {}),
            prUrl: event.uri,
          };
          await database
            .update(backgroundAgentSessions)
            .set({ diffSummary: nextDiff, updatedAt: timestamp })
            .where(eq(backgroundAgentSessions.id, session.id));
        }
        return { handled: true };
      }

      case "usage":
        return interactive.handleUsage(
          session,
          agent,
          run,
          event,
          input,
          timestamp,
        );

      case "cursor": {
        await database
          .update(backgroundAgentRuns)
          .set({
            watchCursor: event.cursor,
            heartbeatAt: timestamp,
            callbackExpiresAt: desiredExpiry,
            updatedAt: timestamp,
          })
          .where(eq(backgroundAgentRuns.id, run.id));
        return { handled: true };
      }

      case "run.terminal":
        return handleTerminal(session, agent, run, event, input, timestamp);
    }
  }

  async function recordEvent(
    input: RecordEventInput,
  ): Promise<RecordEventResult> {
    return withSessionEventQueue(input.sessionId, () =>
      withEventWriteSlot(() => recordEventInner(input)),
    );
  }

  return { recordEvent };
}
