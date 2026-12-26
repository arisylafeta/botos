import type { AuditInitiator } from "@openbot/toolkit/initiator";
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

/** Native UI message stream chunk union wire-compatible with `x-vercel-ai-ui-message-stream: v1`. */
export type ChatStreamChunk =
  | { type: "start"; messageId?: string; messageMetadata?: unknown }
  | { type: "start-step" }
  | { type: "finish-step" }
  | { type: "finish"; finishReason?: string; messageMetadata?: unknown }
  | { type: "abort"; reason?: string }
  | { type: "error"; errorText: string }
  | { type: "text-start"; id: string; providerMetadata?: unknown }
  | {
      type: "text-delta";
      id: string;
      delta: string;
      providerMetadata?: unknown;
    }
  | { type: "text-end"; id: string; providerMetadata?: unknown }
  | { type: "reasoning-start"; id: string; providerMetadata?: unknown }
  | {
      type: "reasoning-delta";
      id: string;
      delta: string;
      providerMetadata?: unknown;
    }
  | { type: "reasoning-end"; id: string; providerMetadata?: unknown }
  | {
      type: "file";
      url: string;
      mediaType: string;
      filename?: string;
      providerMetadata?: unknown;
    }
  | {
      type: "source-url";
      sourceId: string;
      url: string;
      title?: string;
      providerMetadata?: unknown;
    }
  | {
      type: "source-document";
      sourceId: string;
      mediaType: string;
      title: string;
      filename?: string;
      providerMetadata?: unknown;
    }
  | {
      type: "tool-input-start";
      toolCallId: string;
      toolName: string;
      dynamic?: boolean;
      providerExecuted?: boolean;
      title?: string;
    }
  | {
      type: "tool-input-delta";
      toolCallId: string;
      inputTextDelta: string;
    }
  | {
      type: "tool-input-available";
      toolCallId: string;
      toolName: string;
      input: unknown;
      dynamic?: boolean;
      providerExecuted?: boolean;
      providerMetadata?: unknown;
      title?: string;
    }
  | {
      type: "tool-input-error";
      toolCallId: string;
      toolName: string;
      input: unknown;
      errorText: string;
      dynamic?: boolean;
      providerExecuted?: boolean;
      providerMetadata?: unknown;
      title?: string;
    }
  | {
      type: "tool-output-available";
      toolCallId: string;
      output: unknown;
      dynamic?: boolean;
      providerExecuted?: boolean;
      preliminary?: boolean;
    }
  | {
      type: "tool-output-error";
      toolCallId: string;
      errorText: string;
      dynamic?: boolean;
      providerExecuted?: boolean;
    }
  | {
      type: "tool-output-denied";
      toolCallId: string;
    }
  | {
      type: `data-${string}`;
      id?: string;
      data: unknown;
      transient?: boolean;
    };

type RunContextBase = {
  threadId: string;
  channelId?: string;
  agentId: string;
  actorUserId: string | null;
  initiator: AuditInitiator;
  modelOverride?: string;
  effort?: string;
  handoffDepth?: number;
  groupId?: string;
  visibility?: string;
  parentRunId?: string;
  origin?: AuditInitiator;
  sourceThreadId?: string;
  sourceRunId?: string;
};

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
