import type { UIMessage } from "ai";

export const CHAT_CSRF_HEADER = "x-botos-chat";
export const CHAT_CSRF_VALUE = "1";

export type ChannelRunStatus =
  | "running"
  | "waiting_input"
  | "completed"
  | "stopped"
  | "failed";

export type ActiveRunInfo = {
  id: string;
  status: ChannelRunStatus;
};

export type StoredChatMessagePart =
  | { type: "text"; text: string; state?: "streaming" | "done" }
  | { type: "reasoning"; text: string; state?: "streaming" | "done" }
  | {
      type: "file";
      mediaType: string;
      url: string;
      filename?: string;
    }
  | {
      type: `tool-${string}`;
      toolCallId: string;
      state:
        | "input-streaming"
        | "input-available"
        | "output-available"
        | "output-error"
        | "output-denied";
      input?: unknown;
      output?: unknown;
      errorText?: string;
    };

export type StoredChatMessage = {
  id: string;
  threadId: string;
  runId: string | null;
  seq: number;
  role: "user" | "assistant" | "system";
  parts: StoredChatMessagePart[];
  createdAt: string;
};

export type ChatMessagesResponse = {
  messages: StoredChatMessage[];
  activeRun: ActiveRunInfo | null;
};

export type BotChatMessage = UIMessage<
  { runId?: string | null; createdAt?: string; seq?: number },
  { truncated: { refetch: boolean } }
>;

export type SubmitToolOutputPayload = {
  runId: string;
  toolCallId: string;
  output: unknown;
  requestId?: string;
  expiresAt?: string;
};

export type SubmitToolOutputResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

/** Convert a persisted `channel_messages` row into an AI SDK `UIMessage`. */
export function toBotChatMessage(row: StoredChatMessage): BotChatMessage {
  return {
    id: row.id,
    role: row.role,
    metadata: {
      runId: row.runId,
      createdAt: row.createdAt,
      seq: row.seq,
    },
    parts: (row.parts ?? []).map((part) => {
      if (part.type === "text") {
        return {
          type: "text" as const,
          text: part.text,
          state: part.state ?? "done",
        };
      }
      if (part.type === "reasoning") {
        return {
          type: "reasoning" as const,
          text: part.text,
          state: part.state ?? "done",
        };
      }
      if (part.type === "file") {
        return {
          type: "file" as const,
          mediaType: part.mediaType,
          url: part.url,
          ...(part.filename ? { filename: part.filename } : {}),
        };
      }
      return {
        type: part.type,
        toolCallId: part.toolCallId,
        state: part.state,
        ...(part.input !== undefined ? { input: part.input } : {}),
        ...(part.output !== undefined ? { output: part.output } : {}),
        ...(part.errorText !== undefined ? { errorText: part.errorText } : {}),
      } as BotChatMessage["parts"][number];
    }),
  };
}

/** Extract plain text from a `BotChatMessage` for voice context and live-turn deduplication. */
export function messagePlainText(message: BotChatMessage): string {
  return message.parts
    .map((part) => (part.type === "text" ? part.text : ""))
    .filter(Boolean)
    .join("\n");
}
