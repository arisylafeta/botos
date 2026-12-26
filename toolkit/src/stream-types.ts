import { z } from "zod";

export const AgUiEventType = {
  TEXT_MESSAGE_START: "TEXT_MESSAGE_START",
  TEXT_MESSAGE_CONTENT: "TEXT_MESSAGE_CONTENT",
  TEXT_MESSAGE_END: "TEXT_MESSAGE_END",
  TEXT_MESSAGE_CHUNK: "TEXT_MESSAGE_CHUNK",
  TOOL_CALL_START: "TOOL_CALL_START",
  TOOL_CALL_ARGS: "TOOL_CALL_ARGS",
  TOOL_CALL_END: "TOOL_CALL_END",
  TOOL_CALL_CHUNK: "TOOL_CALL_CHUNK",
  TOOL_CALL_RESULT: "TOOL_CALL_RESULT",
  STATE_SNAPSHOT: "STATE_SNAPSHOT",
  STATE_DELTA: "STATE_DELTA",
  MESSAGES_SNAPSHOT: "MESSAGES_SNAPSHOT",
  ACTIVITY_SNAPSHOT: "ACTIVITY_SNAPSHOT",
  ACTIVITY_DELTA: "ACTIVITY_DELTA",
  RAW: "RAW",
  CUSTOM: "CUSTOM",
  RUN_STARTED: "RUN_STARTED",
  RUN_FINISHED: "RUN_FINISHED",
  RUN_ERROR: "RUN_ERROR",
  STEP_STARTED: "STEP_STARTED",
  STEP_FINISHED: "STEP_FINISHED",
  REASONING_START: "REASONING_START",
  REASONING_MESSAGE_START: "REASONING_MESSAGE_START",
  REASONING_MESSAGE_CONTENT: "REASONING_MESSAGE_CONTENT",
  REASONING_MESSAGE_END: "REASONING_MESSAGE_END",
  REASONING_MESSAGE_CHUNK: "REASONING_MESSAGE_CHUNK",
  REASONING_END: "REASONING_END",
  REASONING_ENCRYPTED_VALUE: "REASONING_ENCRYPTED_VALUE",
} as const;

export type AgUiEventTypeValue =
  (typeof AgUiEventType)[keyof typeof AgUiEventType];

export type AgUiPartSource =
  | { type: "data"; value: string; mimeType?: string }
  | { type: "url"; value: string; mimeType?: string };

export type AgUiContentPart =
  | { type: "text"; text: string; metadata?: Record<string, unknown> }
  | {
      type: "image" | "audio" | "video" | "document";
      source: AgUiPartSource;
      metadata?: Record<string, unknown>;
    }
  | {
      type: "binary";
      mimeType: string;
      id?: string;
      url?: string;
      data?: string;
      filename?: string;
      metadata?: Record<string, unknown>;
    };

export type AgUiToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type AgUiTool = {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
};

export type AgUiContextItem = {
  description: string;
  value: string;
};

export type AgUiMessage =
  | {
      id: string;
      role: "user";
      content: string | AgUiContentPart[];
      name?: string;
      metadata?: Record<string, unknown>;
    }
  | {
      id: string;
      role: "assistant";
      content?: string | AgUiContentPart[] | null;
      name?: string;
      toolCalls?: AgUiToolCall[];
      metadata?: Record<string, unknown>;
    }
  | {
      id: string;
      role: "tool";
      content: string | AgUiContentPart[];
      toolCallId: string;
      error?: string;
      name?: string;
      metadata?: Record<string, unknown>;
    }
  | {
      id: string;
      role: "system" | "developer" | "reasoning";
      content: string;
      name?: string;
      metadata?: Record<string, unknown>;
    }
  | {
      id: string;
      role: "activity";
      activityType: string;
      content: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    };

export type AgUiResumeEntry = {
  interruptId: string;
  status: "resolved" | "cancelled";
  payload?: unknown;
  reason?: string;
};

export type AgUiInterrupt = {
  id: string;
  toolCallId?: string;
  reason?: string;
  message?: string;
  payload?: unknown;
  metadata?: Record<string, unknown>;
};

export type AgUiRunFinishedOutcome =
  | { type: "success"; result?: unknown }
  | { type: "interrupt"; interrupts: AgUiInterrupt[] }
  | { type: "cancelled"; reason?: string };

export type AgUiRunInput = {
  threadId: string;
  runId: string;
  parentRunId?: string;
  state?: unknown;
  messages: AgUiMessage[];
  tools: AgUiTool[];
  context: AgUiContextItem[];
  forwardedProps?: unknown;
  resume?: AgUiResumeEntry[];
};

export type AgUiBaseEvent = {
  type: string;
  timestamp?: number;
  rawEvent?: unknown;
  [key: string]: unknown;
};

export type AgUiRunFinishedEvent = AgUiBaseEvent & {
  type: typeof AgUiEventType.RUN_FINISHED;
  threadId?: string;
  runId?: string;
  result?: unknown;
  outcome?: AgUiRunFinishedOutcome;
};

export const AgUiRunInputSchema = z.object({
  threadId: z.string(),
  runId: z.string(),
  parentRunId: z.string().optional(),
  state: z.unknown(),
  messages: z.array(
    z
      .object({
        id: z.string(),
        role: z.enum([
          "user",
          "assistant",
          "tool",
          "system",
          "developer",
          "reasoning",
          "activity",
        ]),
      })
      .passthrough(),
  ),
  tools: z.array(
    z
      .object({
        name: z.string(),
        description: z.string(),
        parameters: z.record(z.string(), z.unknown()).optional(),
      })
      .passthrough(),
  ),
  context: z.array(
    z.object({
      description: z.string(),
      value: z.string(),
    }),
  ),
  forwardedProps: z.unknown(),
  resume: z
    .array(
      z
        .object({
          interruptId: z.string(),
          status: z.enum(["resolved", "cancelled"]),
          payload: z.unknown().optional(),
          reason: z.string().optional(),
        })
        .passthrough(),
    )
    .optional(),
});

export function applyAgUiEvent(
  event: AgUiBaseEvent,
  messages: AgUiMessage[],
  state: unknown,
): { messages: AgUiMessage[]; state: unknown } {
  const nextMessages = [...messages];
  let nextState = state;
  switch (event.type) {
    case AgUiEventType.TEXT_MESSAGE_START: {
      const id = String(event.messageId ?? "");
      const rawRole = typeof event.role === "string" ? event.role : "assistant";
      if (id && !nextMessages.some((m) => m.id === id)) {
        const msg: AgUiMessage =
          rawRole === "user"
            ? { id, role: "user", content: "" }
            : rawRole === "system" ||
                rawRole === "developer" ||
                rawRole === "reasoning"
              ? { id, role: rawRole, content: "" }
              : {
                  id,
                  role: "assistant",
                  content: "",
                  ...(typeof event.name === "string"
                    ? { name: event.name }
                    : {}),
                };
        nextMessages.push(msg);
      }
      break;
    }
    case AgUiEventType.TEXT_MESSAGE_CONTENT: {
      const id = String(event.messageId ?? "");
      const delta = typeof event.delta === "string" ? event.delta : "";
      const idx = nextMessages.findIndex((m) => m.id === id);
      if (idx >= 0) {
        const existing = nextMessages[idx];
        if (
          existing &&
          existing.role !== "activity" &&
          typeof existing.content === "string"
        ) {
          nextMessages[idx] = {
            ...existing,
            content: existing.content + delta,
          };
        }
      }
      break;
    }
    case AgUiEventType.TOOL_CALL_START: {
      const callId = String(event.toolCallId ?? "");
      const callName = String(event.toolCallName ?? "");
      const parentId =
        typeof event.parentMessageId === "string" && event.parentMessageId
          ? event.parentMessageId
          : callId;
      const newCall: AgUiToolCall = {
        id: callId,
        type: "function",
        function: { name: callName, arguments: "" },
      };
      const idx = nextMessages.findIndex(
        (m) => m.role === "assistant" && m.id === parentId,
      );
      if (idx >= 0) {
        const existing = nextMessages[idx];
        if (existing && existing.role === "assistant") {
          nextMessages[idx] = {
            ...existing,
            toolCalls: [...(existing.toolCalls ?? []), newCall],
          };
        }
      } else {
        nextMessages.push({
          id: parentId,
          role: "assistant",
          toolCalls: [newCall],
        });
      }
      break;
    }
    case AgUiEventType.TOOL_CALL_ARGS: {
      const callId = String(event.toolCallId ?? "");
      const delta = typeof event.delta === "string" ? event.delta : "";
      for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
        const m = nextMessages[i];
        if (m?.role !== "assistant" || !m.toolCalls) continue;
        const cIdx = m.toolCalls.findIndex((c) => c.id === callId);
        if (cIdx < 0) continue;
        const calls = [...m.toolCalls];
        const cur = calls[cIdx];
        if (cur) {
          calls[cIdx] = {
            ...cur,
            function: {
              ...cur.function,
              arguments: cur.function.arguments + delta,
            },
          };
          nextMessages[i] = { ...m, toolCalls: calls };
        }
        break;
      }
      break;
    }
    case AgUiEventType.TOOL_CALL_RESULT: {
      const id = String(event.messageId ?? crypto.randomUUID());
      const toolCallId = String(event.toolCallId ?? "");
      const content =
        typeof event.content === "string"
          ? event.content
          : JSON.stringify(event.content ?? "");
      nextMessages.push({ id, role: "tool", toolCallId, content });
      break;
    }
    case AgUiEventType.MESSAGES_SNAPSHOT: {
      if (Array.isArray(event.messages)) {
        return {
          messages: [...(event.messages as AgUiMessage[])],
          state: nextState,
        };
      }
      break;
    }
    case AgUiEventType.STATE_SNAPSHOT: {
      nextState = event.snapshot;
      break;
    }
    default:
      break;
  }
  return { messages: nextMessages, state: nextState };
}
