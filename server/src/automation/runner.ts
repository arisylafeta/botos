import {
  HeadlessToolSuspension,
  type HeadlessWaiting,
} from "@openbot/toolkit/headless-tools";
import type { DrawnComponent, TurnRunner } from "@openbot/toolkit/turn-types";
import { BOT_PAUSED_REASON, isBotPaused } from "../agents/lifecycle";
import type { AgentActor } from "../agents/profile-types";
import type { AuditInitiator } from "../audit";
import type { GoalBarrierPort } from "../bot-dock/barrier-port";
import {
  isProactiveInitiator,
  proactiveInitiator,
} from "../proactive/initiator";
import type { ChannelActivityPort, ChannelLookupPort } from "./channel-port";

export type { ChannelActivityPort, ChannelLookupPort } from "./channel-port";

export type AutomationInitiator =
  | "routine"
  | "trigger"
  | "proactive"
  | "goal_continuation"
  | "approval_resume";

export interface AutomationTurnRequest {
  readonly initiator: AutomationInitiator;
  readonly ownerUserId: string;
  readonly botId: string;
  readonly channelId: string;
  readonly prompt: string;
  readonly readOnly: boolean;
  readonly barrierTarget?: string;
  readonly threadId?: string;
  readonly routineId?: string;
  readonly runId?: string;
  readonly telemetry?: Parameters<TurnRunner>[0]["telemetry"];
  readonly auditInitiator?: AuditInitiator;
  readonly userMessage?: Parameters<TurnRunner>[0]["userMessage"];
  readonly continuation?: Parameters<TurnRunner>[0]["continuation"];
  readonly skipPauseCheck?: boolean;
  readonly skipBusySignal?: boolean;
  readonly onText?: (text: string) => void;
  /** Runs after `runTurn` settles and BEFORE `signalBusy(false)` / barrier clear in `finally`. */
  readonly onOutcome?: (
    outcome: Exclude<AutomationTurnOutcome, { status: "skipped" }>,
  ) => Promise<void> | void;
}

export type AutomationTurnOutcome =
  | {
      readonly status: "succeeded";
      readonly replyText: string;
      readonly components?: DrawnComponent[];
      readonly threadId: string;
    }
  | {
      readonly status: "waiting";
      readonly message: string;
      readonly waiting: HeadlessWaiting;
      readonly suspension: HeadlessToolSuspension;
      readonly threadId: string;
    }
  | { readonly status: "skipped"; readonly reason: string }
  | {
      readonly status: "failed";
      readonly reason: string;
      readonly error: unknown;
      readonly threadId: string;
    };

export interface AutomationRunner {
  executeTurn(
    req: AutomationTurnRequest,
    signal?: AbortSignal,
  ): Promise<AutomationTurnOutcome>;
}

export interface AutomationRunnerDeps {
  readonly runTurn: TurnRunner;
  readonly channelLookup?: ChannelLookupPort;
  readonly channelActivity?: Pick<ChannelActivityPort, "get" | "signalBusy">;
  readonly goalBarrier?: GoalBarrierPort;
  readonly isBotPausedFn?: (
    ownerUserId: string,
    botId: string,
  ) => Promise<boolean>;
  readonly actorFor?: (ownerUserId: string) => Promise<AgentActor>;
}

/** Best-effort channel activity writer that never turns a recorded run outcome into a throw. */
export async function recordActivitySafe(
  channels: Pick<ChannelActivityPort, "recordActivity">,
  actor: AgentActor,
  channelId: string,
  activity: { text: string; agentId: string | null; at?: Date },
  options?: { id?: string; onError?: (error: unknown) => void },
): Promise<boolean> {
  try {
    await channels.recordActivity(
      actor,
      channelId,
      {
        text: activity.text,
        agentId: activity.agentId,
        at: activity.at ?? new Date(),
      },
      options?.id ? { id: options.id } : undefined,
    );
    return true;
  } catch (error) {
    options?.onError?.(error);
    return false;
  }
}

function resolveAuditInitiator(
  req: AutomationTurnRequest,
): AuditInitiator | undefined {
  if (!req.readOnly && req.initiator !== "proactive") return req.auditInitiator;
  // Fail-closed: read-only / proactive turns always carry a proactive initiator so write gates hold.
  if (isProactiveInitiator(req.auditInitiator)) return req.auditInitiator;
  return proactiveInitiator(req.runId ?? req.routineId ?? req.botId);
}

/**
 * Single parameterized headless turn runner shared by routines, triggers, proactive check-ins,
 * started tasks, and goal continuations.
 */
export function createAutomationRunner(
  deps: AutomationRunnerDeps,
): AutomationRunner {
  const checkPaused = deps.isBotPausedFn ?? isBotPaused;
  const actorFor =
    deps.actorFor ??
    (async (id: string): Promise<AgentActor> => ({ id, role: "user" }));

  async function resolveThreadId(
    req: AutomationTurnRequest,
  ): Promise<string | null> {
    if (req.threadId) return req.threadId;
    if (deps.channelLookup?.getChannel) {
      const actor = await actorFor(req.ownerUserId);
      return (
        (await deps.channelLookup.getChannel(actor, req.channelId))?.threadId ??
        null
      );
    }
    if (deps.channelActivity?.get) {
      const actor = await actorFor(req.ownerUserId);
      return (
        (await deps.channelActivity.get(actor, req.channelId))?.threadId ?? null
      );
    }
    if (!deps.channelLookup) return null;
    const direct = await deps.channelLookup.findDirectChannel(
      req.ownerUserId,
      req.botId,
    );
    return direct?.threadId ?? null;
  }

  return {
    async executeTurn(req, signal) {
      const threadId = await resolveThreadId(req);
      if (!threadId)
        return { status: "skipped", reason: "the channel is gone" };
      if (
        !req.skipPauseCheck &&
        (await checkPaused(req.ownerUserId, req.botId))
      ) {
        return { status: "skipped", reason: BOT_PAUSED_REASON };
      }

      const barrier = req.barrierTarget?.trim();
      if (barrier && deps.goalBarrier) {
        await deps.goalBarrier.setWaitBarrier(req.ownerUserId, req.botId, {
          type: "session",
          target: barrier,
          reason: `Waiting for ${req.initiator} automation turn.`,
        });
      }
      if (!req.skipBusySignal && deps.channelActivity) {
        await deps.channelActivity.signalBusy(threadId, true).catch(() => {});
      }

      try {
        let outcome: Exclude<AutomationTurnOutcome, { status: "skipped" }>;
        try {
          const initiator = resolveAuditInitiator(req);
          const result = await deps.runTurn({
            ownerUserId: req.ownerUserId,
            routineId:
              req.routineId ?? req.runId ?? `${req.initiator}:${req.botId}`,
            agentId: req.botId,
            threadId,
            instruction: req.prompt,
            ...(req.runId ? { runId: req.runId } : {}),
            ...(req.telemetry ? { telemetry: req.telemetry } : {}),
            ...(initiator ? { initiator } : {}),
            ...(req.userMessage ? { userMessage: req.userMessage } : {}),
            ...(req.continuation ? { continuation: req.continuation } : {}),
            ...(req.onText ? { onText: req.onText } : {}),
            ...(signal ? { signal } : {}),
          });
          outcome = {
            status: "succeeded",
            replyText: result.replyText,
            ...(result.components ? { components: result.components } : {}),
            threadId,
          };
        } catch (error) {
          outcome =
            error instanceof HeadlessToolSuspension
              ? {
                  status: "waiting",
                  message: error.message,
                  waiting: error.waiting,
                  suspension: error,
                  threadId,
                }
              : {
                  status: "failed",
                  reason:
                    error instanceof Error ? error.message : String(error),
                  error,
                  threadId,
                };
        }
        await req.onOutcome?.(outcome);
        return outcome;
      } finally {
        if (!req.skipBusySignal && deps.channelActivity) {
          await deps.channelActivity
            .signalBusy(threadId, false)
            .catch(() => {});
        }
        if (barrier && deps.goalBarrier) {
          await deps.goalBarrier
            .clearWaitBarrierIfMatches(req.ownerUserId, req.botId, barrier)
            .catch(() => {});
        }
      }
    },
  };
}
