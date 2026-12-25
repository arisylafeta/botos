import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { Observable } from "rxjs";

export type RemoteMastraAgentOptions = {
  agentId: string;
  remoteAgentId: string;
  baseUrl: string;
  resourceId: string;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
};

type MastraChunk = {
  type?: string;
  payload?: Record<string, unknown>;
  [key: string]: unknown;
};

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

function toMastraMessages(messages: readonly Message[]): Array<{
  role: string;
  content: unknown;
}> {
  const out: Array<{ role: string; content: unknown }> = [];
  for (const msg of messages) {
    if (msg.role === "user" || msg.role === "system") {
      out.push({ role: msg.role, content: msg.content ?? "" });
    } else if (msg.role === "assistant") {
      const text = typeof msg.content === "string" ? msg.content : "";
      if (text) {
        out.push({ role: "assistant", content: text });
      }
    } else if (msg.role === "tool") {
      out.push({
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: msg.toolCallId,
            result: msg.content,
          },
        ],
      });
    }
  }
  return out;
}

function parseFramePayload(raw: string): MastraChunk[] {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "[DONE]") return [];
  const out: MastraChunk[] = [];
  // Handle SSE `data:` lines as well as raw JSON / RS-delimited Mastra v1 records.
  const lines = trimmed.split("\n");
  const dataLines: string[] = [];
  let sawSseData = false;
  for (const line of lines) {
    const clean = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (clean.startsWith("data:")) {
      sawSseData = true;
      dataLines.push(clean.slice(5).trimStart());
    }
  }
  const candidates = sawSseData
    ? [dataLines.join("\n").trim()]
    : lines.map((l) => l.trim()).filter(Boolean);
  for (const candidate of candidates) {
    if (!candidate || candidate === "[DONE]") continue;
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        out.push(parsed as MastraChunk);
      }
    } catch {
      // Ignore malformed trailing fragments.
    }
  }
  return out;
}

/**
 * Lightweight zero-SDK Mastra remote agent adapter backed by native `fetch`.
 * Speaks Mastra's HTTP `/api/agents/:id/stream` protocol (RS `\x1e`-delimited JSON or SSE)
 * and translates streamed chunks into standard AG-UI `BaseEvent`s.
 */
export class RemoteMastraAgent extends AbstractAgent {
  private readonly options: RemoteMastraAgentOptions;
  private activeAbortController: AbortController | undefined;

  constructor(options: RemoteMastraAgentOptions) {
    super({ agentId: options.agentId });
    this.options = options;
  }

  override abortRun(): void {
    this.activeAbortController?.abort();
    super.abortRun();
  }

  override clone(): RemoteMastraAgent {
    const cloned = new RemoteMastraAgent({ ...this.options });
    cloned.threadId = this.threadId;
    const chain = this as unknown as { middlewares: unknown[] };
    (cloned as unknown as { middlewares: unknown[] }).middlewares = [
      ...chain.middlewares,
    ];
    return cloned;
  }

  override run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      const controller = new AbortController();
      this.activeAbortController = controller;
      const doFetch = this.options.fetch ?? fetch;
      const endpoint = `${normalizeBaseUrl(this.options.baseUrl)}/api/agents/${encodeURIComponent(this.options.remoteAgentId)}/stream`;

      const emit = (event: BaseEvent) => {
        if (!subscriber.closed) subscriber.next(event);
      };

      let openTextId: string | null = null;
      let openReasoningId: string | null = null;
      const openTools = new Set<string>();

      const closeReasoning = () => {
        if (!openReasoningId) return;
        const id = openReasoningId;
        openReasoningId = null;
        emit({
          type: EventType.REASONING_MESSAGE_END,
          messageId: id,
        } as BaseEvent);
        emit({ type: EventType.REASONING_END, messageId: id } as BaseEvent);
      };

      const closeText = () => {
        if (!openTextId) return;
        const id = openTextId;
        openTextId = null;
        emit({
          type: EventType.TEXT_MESSAGE_END,
          messageId: id,
        } as BaseEvent);
      };

      const closeOpenTools = () => {
        for (const toolCallId of openTools) {
          emit({ type: EventType.TOOL_CALL_END, toolCallId } as BaseEvent);
        }
        openTools.clear();
      };

      const handleChunk = (chunk: MastraChunk): { failed?: string } => {
        // Direct AG-UI pass-through if the Mastra server speaks AG-UI directly.
        if (
          typeof chunk.type === "string" &&
          chunk.type === chunk.type.toUpperCase() &&
          chunk.type.includes("_")
        ) {
          if (chunk.type === EventType.RUN_ERROR) {
            return {
              failed:
                typeof chunk.message === "string"
                  ? chunk.message
                  : "Remote Mastra agent failed.",
            };
          }
          if (
            chunk.type !== EventType.RUN_STARTED &&
            chunk.type !== EventType.RUN_FINISHED
          ) {
            emit(chunk as unknown as BaseEvent);
          }
          return {};
        }

        const payload =
          chunk.payload && typeof chunk.payload === "object"
            ? chunk.payload
            : chunk;
        switch (chunk.type) {
          case "text-delta": {
            const delta =
              typeof payload.text === "string"
                ? payload.text
                : typeof payload.textDelta === "string"
                  ? payload.textDelta
                  : "";
            if (!delta) return {};
            closeReasoning();
            if (!openTextId) {
              openTextId = `msg-${crypto.randomUUID()}`;
              emit({
                type: EventType.TEXT_MESSAGE_START,
                messageId: openTextId,
                role: "assistant",
              } as BaseEvent);
            }
            emit({
              type: EventType.TEXT_MESSAGE_CONTENT,
              messageId: openTextId,
              delta,
            } as BaseEvent);
            return {};
          }
          case "reasoning-delta": {
            const delta =
              typeof payload.text === "string"
                ? payload.text
                : typeof payload.textDelta === "string"
                  ? payload.textDelta
                  : "";
            if (!delta) return {};
            closeText();
            if (!openReasoningId) {
              openReasoningId = `msg-reason-${crypto.randomUUID()}`;
              emit({
                type: EventType.REASONING_START,
                messageId: openReasoningId,
              } as BaseEvent);
              emit({
                type: EventType.REASONING_MESSAGE_START,
                messageId: openReasoningId,
                role: "reasoning",
              } as BaseEvent);
            }
            emit({
              type: EventType.REASONING_MESSAGE_CONTENT,
              messageId: openReasoningId,
              delta,
            } as BaseEvent);
            return {};
          }
          case "tool-call-input-streaming-start": {
            const toolCallId =
              typeof payload.toolCallId === "string" ? payload.toolCallId : "";
            const toolCallName =
              typeof payload.toolName === "string" ? payload.toolName : "";
            if (!toolCallId || !toolCallName) return {};
            closeReasoning();
            closeText();
            if (!openTools.has(toolCallId)) {
              openTools.add(toolCallId);
              emit({
                type: EventType.TOOL_CALL_START,
                toolCallId,
                toolCallName,
              } as BaseEvent);
            }
            return {};
          }
          case "tool-call-delta": {
            const toolCallId =
              typeof payload.toolCallId === "string" ? payload.toolCallId : "";
            const delta =
              typeof payload.argsTextDelta === "string"
                ? payload.argsTextDelta
                : "";
            if (toolCallId && delta && openTools.has(toolCallId)) {
              emit({
                type: EventType.TOOL_CALL_ARGS,
                toolCallId,
                delta,
              } as BaseEvent);
            }
            return {};
          }
          case "tool-call": {
            const toolCallId =
              typeof payload.toolCallId === "string" ? payload.toolCallId : "";
            const toolCallName =
              typeof payload.toolName === "string" ? payload.toolName : "";
            if (!toolCallId || !toolCallName) return {};
            closeReasoning();
            closeText();
            if (!openTools.has(toolCallId)) {
              emit({
                type: EventType.TOOL_CALL_START,
                toolCallId,
                toolCallName,
              } as BaseEvent);
              emit({
                type: EventType.TOOL_CALL_ARGS,
                toolCallId,
                delta: JSON.stringify(payload.args ?? {}),
              } as BaseEvent);
            }
            openTools.delete(toolCallId);
            emit({
              type: EventType.TOOL_CALL_END,
              toolCallId,
            } as BaseEvent);
            return {};
          }
          case "tool-result": {
            const toolCallId =
              typeof payload.toolCallId === "string" ? payload.toolCallId : "";
            if (!toolCallId) return {};
            if (openTools.has(toolCallId)) {
              openTools.delete(toolCallId);
              emit({ type: EventType.TOOL_CALL_END, toolCallId } as BaseEvent);
            }
            const raw = payload.result;
            emit({
              type: EventType.TOOL_CALL_RESULT,
              messageId: `msg-tool-${crypto.randomUUID()}`,
              toolCallId,
              content:
                typeof raw === "string" ? raw : JSON.stringify(raw ?? null),
              role: "tool",
            } as BaseEvent);
            return {};
          }
          case "error": {
            const err = payload.error;
            const message =
              typeof err === "string"
                ? err
                : err &&
                    typeof err === "object" &&
                    typeof (err as { message?: unknown }).message === "string"
                  ? (err as { message: string }).message
                  : "Remote Mastra agent error.";
            return { failed: message };
          }
          default:
            return {};
        }
      };

      const execute = async () => {
        emit({
          type: EventType.RUN_STARTED,
          threadId: input.threadId,
          runId: input.runId,
        } as BaseEvent);
        try {
          const clientTools = Object.fromEntries(
            (input.tools ?? []).map((tool) => [
              tool.name,
              {
                id: tool.name,
                description: tool.description,
                inputSchema: tool.parameters,
              },
            ]),
          );
          const response = await doFetch(endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "text/event-stream, application/json",
              ...this.options.headers,
            },
            body: JSON.stringify({
              messages: toMastraMessages(input.messages ?? []),
              memory: {
                thread: input.threadId,
                resource: this.options.resourceId,
              },
              ...(Object.keys(clientTools).length > 0 ? { clientTools } : {}),
            }),
            signal: controller.signal,
          });
          if (!response.ok || !response.body) {
            throw new Error(
              `Remote Mastra agent returned HTTP ${response.status}.`,
            );
          }

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let streamError: string | undefined;

          const processBuffer = (flush: boolean) => {
            // Split on ASCII Record Separator (\x1e) or SSE blank lines (\n\n) or NDJSON lines when flushing.
            const normalized = buffer.replaceAll("\r\n", "\n");
            const delimiter = normalized.includes("\u001e")
              ? "\u001e"
              : normalized.includes("\n\n")
                ? "\n\n"
                : null;
            if (delimiter) {
              const parts = normalized.split(delimiter);
              buffer = flush ? "" : (parts.pop() ?? "");
              for (const part of parts) {
                for (const chunk of parseFramePayload(part)) {
                  const res = handleChunk(chunk);
                  if (res.failed) streamError = res.failed;
                }
              }
            } else if (flush && normalized.trim()) {
              buffer = "";
              for (const chunk of parseFramePayload(normalized)) {
                const res = handleChunk(chunk);
                if (res.failed) streamError = res.failed;
              }
            } else {
              buffer = normalized;
            }
          };

          try {
            while (!streamError) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              processBuffer(false);
            }
            if (!streamError) {
              buffer += decoder.decode();
              processBuffer(true);
            }
          } finally {
            reader.releaseLock();
          }

          closeReasoning();
          closeText();
          closeOpenTools();
          if (streamError) {
            emit({
              type: EventType.RUN_ERROR,
              message: streamError,
            } as BaseEvent);
          } else {
            emit({
              type: EventType.RUN_FINISHED,
              threadId: input.threadId,
              runId: input.runId,
            } as BaseEvent);
          }
          subscriber.complete();
        } catch (error) {
          closeReasoning();
          closeText();
          closeOpenTools();
          emit({
            type: EventType.RUN_ERROR,
            message:
              error instanceof Error
                ? error.message
                : "Remote Mastra agent failed.",
          } as BaseEvent);
          subscriber.complete();
        } finally {
          if (this.activeAbortController === controller) {
            this.activeAbortController = undefined;
          }
        }
      };

      void execute();

      return () => {
        controller.abort();
      };
    });
  }
}

/**
 * Discovers runnable agents exposed by a remote Mastra server (`GET /api/agents`)
 * and returns a {@link RemoteMastraAgent} for the matching agent id, or `null` if none advertised.
 */
export async function discoverRemoteMastraAgent(options: {
  agentId: string;
  baseUrl: string;
  preferredAgentId?: string;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
}): Promise<RemoteMastraAgent | null> {
  const doFetch = options.fetch ?? fetch;
  const response = await doFetch(
    `${normalizeBaseUrl(options.baseUrl)}/api/agents`,
    {
      method: "GET",
      headers: {
        accept: "application/json",
        ...options.headers,
      },
    },
  );
  if (!response.ok) {
    throw new Error(
      `Remote Mastra agent discovery failed with HTTP ${response.status}.`,
    );
  }
  const catalog = (await response.json()) as unknown;
  const advertisedIds =
    catalog && typeof catalog === "object" && !Array.isArray(catalog)
      ? Object.keys(catalog as Record<string, unknown>)
      : [];
  const pickedId =
    (options.preferredAgentId &&
    advertisedIds.includes(options.preferredAgentId)
      ? options.preferredAgentId
      : undefined) ??
    (advertisedIds.includes(options.agentId) ? options.agentId : undefined) ??
    advertisedIds[0];
  if (!pickedId) return null;

  return new RemoteMastraAgent({
    agentId: options.agentId,
    remoteAgentId: pickedId,
    baseUrl: options.baseUrl,
    resourceId: options.agentId,
    headers: options.headers,
    fetch: options.fetch,
  });
}
