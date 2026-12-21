import type { Message } from "@ag-ui/core";
import { subagentThreadId } from "@openbot/shared/subagent";
import { queryOptions } from "@tanstack/react-query";
import { fetchChatMessages } from "@/lib/chat/transport";
import { type BotChatMessage, toBotChatMessage } from "@/lib/chat/types";

export type StoredThread =
  | { state: "found"; messages: Message[] }
  | { state: "missing" };

function chatMessagesToAgUi(messages: readonly BotChatMessage[]): Message[] {
  const out: Message[] = [];
  for (const msg of messages) {
    if (msg.role === "user") {
      const text = msg.parts
        .filter(
          (part): part is { type: "text"; text: string } =>
            part.type === "text",
        )
        .map((part) => part.text)
        .join("");
      out.push({ id: msg.id, role: "user", content: text });
      continue;
    }
    if (msg.role === "assistant") {
      const text = msg.parts
        .filter(
          (part): part is { type: "text"; text: string } =>
            part.type === "text",
        )
        .map((part) => part.text)
        .join("");
      const toolCalls: NonNullable<
        Extract<Message, { role: "assistant" }>["toolCalls"]
      > = [];
      const toolResults: Message[] = [];
      for (const part of msg.parts) {
        if (typeof part.type === "string" && part.type.startsWith("tool-")) {
          const p = part as {
            toolCallId: string;
            input?: unknown;
            output?: unknown;
            state?: string;
          };
          toolCalls.push({
            id: p.toolCallId,
            type: "function",
            function: {
              name: part.type.slice("tool-".length),
              arguments: JSON.stringify(p.input ?? {}),
            },
          });
          if (p.state === "output-available" || p.output !== undefined) {
            toolResults.push({
              id: `${p.toolCallId}-result`,
              role: "tool",
              toolCallId: p.toolCallId,
              content:
                typeof p.output === "string"
                  ? p.output
                  : JSON.stringify(p.output ?? ""),
            });
          }
        }
      }
      out.push({
        id: msg.id,
        role: "assistant",
        ...(text ? { content: text } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      });
      out.push(...toolResults);
    }
  }
  return out;
}

/**
 * A subagent's steps, read from its own thread through `/api/chat/:threadId/messages`.
 */
export const subagentKeys = {
  all: ["subagents"] as const,
  steps: (
    toolCallId: string,
    parentThreadId: string | undefined,
    settled: boolean,
  ) => ["subagents", "steps", toolCallId, { parentThreadId, settled }] as const,
};

export function subagentStepsQueryOptions(input: {
  toolCallId: string;
  parentThreadId: string | undefined;
  threadId: string | undefined;
  agentId: string;
  live: boolean;
}) {
  const { toolCallId, parentThreadId, threadId, live } = input;
  return queryOptions({
    queryKey: subagentKeys.steps(toolCallId, parentThreadId, !live),
    queryFn: async (): Promise<StoredThread> => {
      const target =
        threadId ?? (await subagentThreadId(parentThreadId ?? "", toolCallId));
      try {
        const res = await fetchChatMessages(target);
        return {
          state: "found",
          messages: chatMessagesToAgUi(res.messages.map(toBotChatMessage)),
        };
      } catch {
        return { state: "missing" };
      }
    },
    enabled: Boolean(threadId ?? parentThreadId),
    refetchInterval: live ? 1500 : false,
    placeholderData: (previous) => previous,
  });
}
