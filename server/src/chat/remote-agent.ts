import type { ChatStreamChunk } from "./types";

export type RemoteAgentKind = "remote_ag_ui" | "remote_mastra";

export type RemoteAgentRequest = {
  kind: RemoteAgentKind;
  endpoint: string;
  headers?: Record<string, string>;
  threadId: string;
  runId: string;
  messages: Array<{
    id: string;
    role: "user" | "assistant" | "system";
    content: string;
  }>;
  state?: Record<string, unknown>;
  signal?: AbortSignal;
  /** Optional custom fetch for testing or SSRF-hardened transports. */
  fetchFn?: typeof fetch;
};

type RawAgUiEvent = Record<string, unknown> & { type?: unknown };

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
 * untrusted remote AG-UI custom events.
 */
const ALLOWED_BUILTIN_DOCK_CUSTOM_EVENTS = new Set<string>([
  "subagent.start",
  "subagent.progress",
  "subagent.complete",
  "todos.updated",
  "goal.updated",
]);

/**
 * Normalizes a single AG-UI SSE event payload into AI SDK `UIMessageChunk`s.
 * Keeps tool-arg buffering per `toolCallId` so `tool-input-available` carries parsed input.
 */
export function createAgUiEventNormalizer(options?: {
  /** Only true for trusted built-in Pi agents; false for BYO remote AG-UI agents. */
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
              : "Remote agent run failed.";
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

/**
 * Streams a BYO remote agent (`remote_ag_ui` / `remote_mastra`) via HTTP POST + SSE
 * and yields normalized AI SDK `UIMessageChunk`s with zero `@copilotkit/*` imports.
 */
export async function* streamRemoteAgentChunks(
  request: RemoteAgentRequest,
): AsyncGenerator<ChatStreamChunk> {
  const doFetch = request.fetchFn ?? fetch;
  const response = await doFetch(request.endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
      ...request.headers,
    },
    body: JSON.stringify({
      threadId: request.threadId,
      runId: request.runId,
      messages: request.messages,
      state: request.state ?? {},
      tools: [],
      context: [],
      forwardedProps: { adapter: request.kind },
    }),
    signal: request.signal,
  });

  if (!response.ok || !response.body) {
    throw new Error(
      `Remote agent (${request.kind}) returned HTTP ${response.status}.`,
    );
  }

  const normalizer = createAgUiEventNormalizer();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const drainFrame = (frame: string): ChatStreamChunk[] => {
    const dataLines: string[] = [];
    for (const rawLine of frame.split("\n")) {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return [];
    const payload = dataLines.join("\n").trim();
    if (!payload || payload === "[DONE]") return [];
    const parsed = JSON.parse(payload) as RawAgUiEvent;
    return normalizer.push(parsed);
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder
        .decode(value, { stream: true })
        .replaceAll("\r\n", "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        for (const chunk of drainFrame(frame)) {
          yield chunk;
        }
        boundary = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode().replaceAll("\r\n", "\n");
    if (buffer.trim()) {
      for (const chunk of drainFrame(buffer)) {
        yield chunk;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
