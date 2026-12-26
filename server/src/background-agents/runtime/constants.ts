import { randomBytes } from "node:crypto";
import {
  type BackgroundAgentLimitsConfig,
  BackgroundAgentLimitsConfigSchema,
  DEFAULT_BACKGROUND_AGENT_LIMITS,
} from "@openbot/shared/background-agents";
import type {
  BgAgentEvent,
  DriverStartInput,
  PermissionReply,
} from "../drivers/types";
import type { BgPermissionPolicy } from "../permission-policy";

/** Priority-isolated `work_items` queue kinds for Background Agent workers. */
export const BG_AGENT_CONTROL_KIND = "bg_agent.control" as const;
export const BG_AGENT_CALLBACK_KIND = "bg_agent.callback" as const;
export const BG_AGENT_DISPATCH_KIND = "bg_agent.dispatch" as const;
export const BG_AGENT_WATCH_KIND = "bg_agent.watch" as const;
export const BG_AGENT_REAP_KIND = "bg_agent.reap" as const;

/** Postgres `LISTEN/NOTIFY` topic for cross-replica blocking MCP `ask_bot` wakeups. */
export const BG_REPLY_NOTIFY_CHANNEL = "openbot_bg_reply" as const;

export const MAX_MESSAGE_CONTENT_CHARS = 32_000;
export const MICROS_PER_USD = 1_000_000;
export const DAY_MS = 24 * 60 * 60 * 1_000;
export const DEFAULT_HOST_COMMAND_TTL_MS = 5 * 60 * 1_000;
export const DEFAULT_HOST_COMMAND_LEASE_MS = 30_000;

export type RecordEventInput = {
  sessionId: string;
  runId: string;
  event: BgAgentEvent;
  externalEventId?: string | null;
  autoReviewed?: boolean;
};

export type RecordEventResult = {
  handled: boolean;
  deduplicated?: boolean;
  latched?: boolean;
  permissionVerdict?: ReturnType<BgPermissionPolicy["evaluatePermission"]>;
  actionCardId?: string | null;
};

export type ControlWorkPayload =
  | {
      op: "steer";
      sessionId: string;
      runId: string;
      instruction: string;
      mode: "auto" | "steer" | "follow_up";
    }
  | {
      op: "permission_reply";
      sessionId: string;
      runId: string;
      requestId: string;
      reply: PermissionReply;
    }
  | {
      op: "input_reply";
      sessionId: string;
      runId: string;
      requestId: string;
      answer: string;
    }
  | {
      op: "cancel";
      sessionId: string;
      runId: string;
      reason?: string;
    };

export type DispatchWorkPayload = {
  sessionId: string;
  runId: string;
  encryptedCallbackToken: string;
  forkFromExternalSessionId?: string;
};

export type WatchWorkPayload = {
  sessionId: string;
  runId: string;
  externalSessionId: string;
  externalRunId: string;
};

export type CallbackWorkPayload = {
  sessionId: string;
  busyRetries?: number;
};

export function parseLimits(
  raw: Partial<BackgroundAgentLimitsConfig> | null | undefined,
): BackgroundAgentLimitsConfig {
  return BackgroundAgentLimitsConfigSchema.parse({
    ...DEFAULT_BACKGROUND_AGENT_LIMITS,
    ...(raw ?? {}),
  });
}

export function clipText(input: string, maxLen: number): string {
  const trimmed = input.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxLen - 1))}…`;
}

export function deriveTitle(message: string, explicit?: string): string {
  const candidate = explicit?.trim();
  if (candidate) return clipText(candidate, 80);
  const firstLine = message.trim().split(/\r?\n/)[0] ?? "Background task";
  return clipText(firstLine, 80) || "Background task";
}

export function formatUsd(micros: number): string {
  return `$${(micros / MICROS_PER_USD).toFixed(4).replace(/0+$/, "").replace(/\.$/, ".00")}`;
}

export function mintEphemeralCallbackToken(): string {
  return `bgt_${randomBytes(32).toString("base64url")}`;
}

export function buildBackgroundContextInstructions(input: {
  bot: { id: string; name: string };
  agentName: string;
  sessionId: string;
  runId: string;
  callbacks: DriverStartInput["callbacks"];
  constraints?: string;
  expecting?: string;
}): string {
  const lines = [
    "[SupaBots Background Context]",
    `Originating Bot: ${input.bot.name} (id: ${input.bot.id})`,
    `Background Agent: ${input.agentName}`,
    `Session ID: ${input.sessionId}`,
    `Run ID: ${input.runId}`,
    "",
    "How to communicate back to the Bot in 1 call:",
    `- Preferred (injected session MCP at ${input.callbacks.mcpSessionUrl}):`,
    "  * report_progress({ summary, step?, total_steps?, percent? }) for live progress updates (does not interrupt the Bot)",
    "  * ask_bot({ question, context?, options?, blocking?: true }) to ask the Bot a mid-run question",
    "  * deliver_result({ status, headline, summary, deliverables?, verification?, recommend_action_card? }) when done",
    "  * request_human_decision({ headline, summary, choices?, recommendation?, safety_note? }) when human sign-off is needed",
    `- Remote static MCP alternative: notify_bot({ message, session_id: "${input.sessionId}" })`,
    `- Signed callback URL fallback: POST ${input.callbacks.webhookUrl} with Authorization: Bearer <ephemeralToken> and X-Supabots-Run-Assertion`,
  ];
  if (input.constraints?.trim()) {
    lines.push("", `Constraints: ${input.constraints.trim()}`);
  }
  if (input.expecting?.trim()) {
    lines.push("", `Expected deliverable: ${input.expecting.trim()}`);
  }
  return lines.join("\n");
}
