import type { AuditInitiator } from "@openbot/toolkit/initiator";
import type { UIMessageChunk } from "ai";
import type {
  ChannelMessagePart,
  ChannelMessageRole,
  ChannelRunStatus,
} from "../db/schema/chat";

export type {
  ChannelMessageFilePart,
  ChannelMessagePart,
  ChannelMessageReasoningPart,
  ChannelMessageRole,
  ChannelMessageTextPart,
  ChannelMessageToolPart,
  ChannelRunStatus,
} from "../db/schema/chat";

export type TerminalRunStatus = Exclude<ChannelRunStatus, "running">;

export type ChannelRunRecord = {
  id: string;
  threadId: string;
  agentId: string;
  actorUserId: string | null;
  workerId: string;
  heartbeatAt: Date;
  status: ChannelRunStatus;
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
};

export type ChannelMessageRecord = {
  id: string;
  threadId: string;
  runId: string | null;
  seq: number;
  role: ChannelMessageRole;
  parts: ChannelMessagePart[];
  createdAt: Date;
};

export type ChatStreamChunk = UIMessageChunk;

type RunContextBase = {
  threadId: string;
  channelId?: string;
  agentId: string;
  actorUserId: string | null;
  /** Mandatory initiator attribution so governance checks can never be silently dropped. */
  initiator: AuditInitiator;
  /** Optional model override requested for this turn. */
  modelOverride?: string;
  /** Optional reasoning effort level requested for this turn. */
  effort?: string;
  /** Handoff / recursion depth guard carried across agent hops. */
  handoffDepth?: number;
  /** Group conversation identifier when running inside a multi-bot channel. */
  groupId?: string;
  /** Visibility scope (e.g. private/shared/group) for governance attribution. */
  visibility?: string;
  /** Parent run identifier when spawned or resumed from another run. */
  parentRunId?: string;
  /** Original initiator that started a chain of handoffs or follow-up turns. */
  origin?: AuditInitiator;
  /** Origin thread/run identifier when spawned from another run. */
  sourceThreadId?: string;
  sourceRunId?: string;
};

/**
 * Discriminated union of every caller that can enter `runChannelTurn`.
 * Keeps initiator, governance, handoff, and group attribution explicit at compile time.
 */
export type RunContext =
  | (RunContextBase & {
      kind: "chat";
      actorUserId: string;
      initiator: { kind: "person" };
    })
  | (RunContextBase & {
      kind: "voice";
      actorUserId: string;
      voiceSessionId?: string;
      initiator: { kind: "person" };
    })
  | (RunContextBase & {
      kind: "routine";
      routineId: string;
      routineRunId?: string;
      initiator: { kind: "routine"; id: string };
    })
  | (RunContextBase & {
      kind: "responsibility";
      responsibilityId: string;
      responsibilityRunId?: string;
      initiator: { kind: "responsibility"; id: string };
    })
  | (RunContextBase & {
      kind: "approval_resume";
      actorUserId: string;
      approvalId: string;
      requestId?: string;
      resumedToolCallId: string;
      initiator: AuditInitiator;
    })
  | (RunContextBase & {
      kind: "handoff";
      fromAgentId: string;
      handoffDepth: number;
      sourceThreadId: string;
      sourceRunId?: string;
      initiator: { kind: "handoff"; id: string; origin?: AuditInitiator };
    })
  | (RunContextBase & {
      kind: "group";
      channelId: string;
      speakerAgentIds: readonly string[];
      mentionTriggered: boolean;
      initiator: AuditInitiator;
    })
  | (RunContextBase & {
      kind: "proactive";
      proactiveItemId?: string;
      initiator: AuditInitiator;
    })
  | (RunContextBase & {
      kind: "subagent";
      parentAgentId: string;
      parentRunId: string;
      handoffDepth: number;
      initiator: AuditInitiator;
    })
  | (RunContextBase & {
      kind: "delivery";
      transport: string;
      externalThreadId: string;
      externalMessageId?: string;
      initiator: AuditInitiator;
    })
  | (RunContextBase & {
      kind: "background_agent_callback";
      bgSessionId: string;
      bgRunId?: string;
      backgroundAgentId: string;
      handoffDepth: number;
      initiator: {
        kind: "background_agent";
        id: string;
        sessionId?: string;
        origin?: AuditInitiator;
      };
    });

/** Tools whose invocation pauses the run in `waiting_input` until the user responds. */
export const PAUSE_TOOLS: ReadonlySet<string> = new Set([
  "askApproval",
  "askChoice",
  "askForm",
  "computer_request_secret",
  "computer_request_help",
  "computer_request_sign_in",
  "vault_request_secret",
  "request_app_connect",
]);

export const CHAT_CSRF_HEADER = "x-botos-chat";
export const CHAT_CSRF_VALUE = "1";
