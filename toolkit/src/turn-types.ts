import type { AgUiMessage as Message } from "./stream";

/** Durable wait metadata carried across headless turns and persisted in JSONB. */
export type HeadlessWaiting = {
  kind: string;
  requestId?: string;
  [key: string]: unknown;
};

import type { ApprovalContinuation } from "./continuation";
import type { AuditInitiator } from "./initiator";

/** A display component the Bot drew in a turn and the server allowed, with the props it drew. */
export type DrawnComponent = { name: string; args: Record<string, unknown> };

/** Default TTL (seconds) for a thread execution lease. */
export const THREAD_LOCK_TTL_SECONDS = 120;

/** Internal symbol marking a plan-backed agent run as completed. */
export const PLAN_RUN_COMPLETED = Symbol("plan-run-completed");

/** Forwarded property key carrying the user-picked slash skill slug for a turn. */
export const PICKED_SKILL_PROP = "openbotSkill";

/**
 * A turn that finished and said nothing.
 */
export class EmptyTurnError extends Error {
  constructor() {
    super("The turn finished without saying anything.");
    this.name = "EmptyTurnError";
  }
}

/** Everything a headless turn needs, injectable so tests never dial a model. */
export type TurnRunner = (input: {
  ownerUserId: string;
  routineId: string;
  agentId: string;
  threadId: string;
  instruction: string;
  initiator?: AuditInitiator;
  signal?: AbortSignal;
  continuation?: {
    snapshot: ApprovalContinuation;
    result: { content: string; error?: string };
    messageId: string;
  };
  userMessage?: Message;
  runId?: string;
  depth?: number;
  telemetry?: {
    trigger: "human" | "routine" | "followup" | "subagent" | "unknown";
    surface?: "web" | "desktop" | "mobile" | "external_channel" | "unknown";
    rootTaskId?: string;
    inheritedRootTaskId?: string;
    parentRunId?: string;
    attempt?: number;
  };
  onText?: (text: string) => void;
  skill?: string;
}) => Promise<{ replyText: string; components?: DrawnComponent[] }>;

/** Minimal structural shape retained for legacy approval wiring seams. */
export type IntelligenceLike = {
  getOrCreateThread(params: {
    threadId: string;
    userId: string;
    agentId: string;
    learningContainerId?: string;
  }): Promise<unknown>;
  getThreadMessages(params: { threadId: string; userId: string }): Promise<{
    messages: {
      id: string;
      role: string;
      content?: unknown;
      activityType?: string;
      toolCalls?: { id: string; name: string; args: string }[];
      toolCallId?: string;
    }[];
  }>;
  ɵacquireThreadLock(params: {
    threadId: string;
    runId: string;
    userId: string;
    agentId: string;
    ttlSeconds?: number;
    learningContainerId?: string;
    analyticsContext?: Record<string, unknown>;
  }): Promise<unknown>;
  ɵrenewThreadLock(params: {
    threadId: string;
    runId: string;
    ttlSeconds: number;
  }): Promise<unknown>;
  ɵcleanupThreadLock(params: {
    threadId: string;
    runId: string;
  }): Promise<void>;
  ɵrecordRunStop?(params: {
    threadId: string;
    runId: string;
    userId: string;
    agentId: string;
    signal?: AbortSignal;
  }): Promise<void>;
};
