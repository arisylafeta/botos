import type { ChatStreamChunk } from "./types";

export type RawAgUiEvent = Record<string, unknown> & { type?: unknown };

function safeParseJson(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { raw };
  }
}

/**
 * Built-in PromptDock AG-UI custom events explicitly allowed to cross into the
 * transient AI SDK stream (`data-*`). Never forward `openbot.headless.*` or
 * untrusted custom events.
 */
export const ALLOWED_BUILTIN_DOCK_CUSTOM_EVENTS = new Set<string>([
  "subagent.start",
  "subagent.progress",
  "subagent.complete",
  "todos.updated",
  "goal.updated",
]);

/**
 * Normalizes a single AG-UI event payload into AI SDK `UIMessageChunk`s.
 * Keeps tool-arg buffering per `toolCallId` so `tool-input-available` carries parsed input.
 */
export function createAgUiEventNormalizer(options?: {
  /** Only true for trusted built-in Pi agents. */
  allowBuiltInDockEvents?: boolean;
}) {
  const allowBuiltInDockEvents = options?.allowBuiltInDockEvents === true;
  const openText = new Set<string>();
  const openReasoning = new Set<string>();
  const toolNames = new Map<string, string>();
  const toolArgs = new Map<string, string>();

  const flushToolInput = (toolCallId: string): ChatStreamChunk[] => {
    const rawArgs = toolArgs.get(toolCallId) ?? "";
    const toolName = toolNames.get(toolCallId) ?? "tool";
    toolArgs.delete(toolCallId);
    toolNames.delete(toolCallId);
    return [
      {
        type: "tool-input-available",
        toolCallId,
        toolName,
        input: safeParseJson(rawArgs),
      },
    ];
  };

  return {
    push(event: RawAgUiEvent): ChatStreamChunk[] {
      const type = typeof event.type === "string" ? event.type : "";
      switch (type) {
        case "RUN_STARTED":
          return [
            {
              type: "start",
              ...(typeof event.runId === "string"
                ? { messageId: event.runId }
                : {}),
            },
          ];
        case "TEXT_MESSAGE_START": {
          const id =
            typeof event.messageId === "string" ? event.messageId : "msg";
          openText.add(id);
          return [{ type: "text-start", id }];
        }
        case "TEXT_MESSAGE_CONTENT": {
          const id =
            typeof event.messageId === "string" ? event.messageId : "msg";
          const delta = typeof event.delta === "string" ? event.delta : "";
          if (!delta) return [];
          const out: ChatStreamChunk[] = [];
          if (!openText.has(id)) {
            openText.add(id);
            out.push({ type: "text-start", id });
          }
          out.push({ type: "text-delta", id, delta });
          return out;
        }
        case "TEXT_MESSAGE_END": {
          const id =
            typeof event.messageId === "string" ? event.messageId : "msg";
          if (!openText.delete(id)) return [];
          return [{ type: "text-end", id }];
        }
        case "REASONING_MESSAGE_START":
        case "REASONING_START": {
          const id =
            typeof event.messageId === "string" ? event.messageId : "reasoning";
          if (openReasoning.has(id)) return [];
          openReasoning.add(id);
          return [{ type: "reasoning-start", id }];
        }
        case "REASONING_MESSAGE_CONTENT": {
          const id =
            typeof event.messageId === "string" ? event.messageId : "reasoning";
          const delta = typeof event.delta === "string" ? event.delta : "";
          if (!delta) return [];
          const out: ChatStreamChunk[] = [];
          if (!openReasoning.has(id)) {
            openReasoning.add(id);
            out.push({ type: "reasoning-start", id });
          }
          out.push({ type: "reasoning-delta", id, delta });
          return out;
        }
        case "REASONING_MESSAGE_END":
        case "REASONING_END": {
          const id =
            typeof event.messageId === "string" ? event.messageId : "reasoning";
          if (!openReasoning.delete(id)) return [];
          return [{ type: "reasoning-end", id }];
        }
        case "TOOL_CALL_START": {
          const toolCallId =
            typeof event.toolCallId === "string" ? event.toolCallId : "";
          const toolName =
            typeof event.toolCallName === "string"
              ? event.toolCallName
              : "tool";
          if (!toolCallId) return [];
          toolNames.set(toolCallId, toolName);
          toolArgs.set(toolCallId, "");
          return [{ type: "tool-input-start", toolCallId, toolName }];
        }
        case "TOOL_CALL_ARGS": {
          const toolCallId =
            typeof event.toolCallId === "string" ? event.toolCallId : "";
          const delta = typeof event.delta === "string" ? event.delta : "";
          if (!toolCallId || !delta) return [];
          toolArgs.set(toolCallId, (toolArgs.get(toolCallId) ?? "") + delta);
          return [
            { type: "tool-input-delta", toolCallId, inputTextDelta: delta },
          ];
        }
        case "TOOL_CALL_END": {
          const toolCallId =
            typeof event.toolCallId === "string" ? event.toolCallId : "";
          if (!toolCallId || !toolNames.has(toolCallId)) return [];
          return flushToolInput(toolCallId);
        }
        case "TOOL_CALL_RESULT": {
          const toolCallId =
            typeof event.toolCallId === "string" ? event.toolCallId : "";
          if (!toolCallId) return [];
          const out: ChatStreamChunk[] = [];
          if (toolNames.has(toolCallId)) {
            out.push(...flushToolInput(toolCallId));
          }
          const content = event.content;
          const output =
            typeof content === "string" ? safeParseJson(content) : content;
          out.push({ type: "tool-output-available", toolCallId, output });
          return out;
        }
        case "RUN_FINISHED": {
          const out: ChatStreamChunk[] = [];
          for (const id of openReasoning)
            out.push({ type: "reasoning-end", id });
          openReasoning.clear();
          for (const id of openText) out.push({ type: "text-end", id });
          openText.clear();
          for (const toolCallId of [...toolNames.keys()]) {
            out.push(...flushToolInput(toolCallId));
          }
          out.push({ type: "finish", finishReason: "stop" });
          return out;
        }
        case "RUN_ERROR": {
          const message =
            typeof event.message === "string"
              ? event.message
              : "Agent run failed.";
          return [{ type: "error", errorText: message }];
        }
        case "CUSTOM": {
          if (!allowBuiltInDockEvents) return [];
          const name = typeof event.name === "string" ? event.name : "";
          if (!ALLOWED_BUILTIN_DOCK_CUSTOM_EVENTS.has(name)) return [];
          return [
            {
              type: `data-${name}` as `data-${string}`,
              data: event.value ?? null,
              transient: true,
            },
          ];
        }
        default:
          return [];
      }
    },
  };
}
