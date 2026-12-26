import {
  asNonEmptyString,
  asNumber,
  asString,
  isRecord,
  parseJsonObject,
} from "../shared/json-utils";
import { iterateSseFrames } from "../shared/stream-utils";
import type { BgAgentEvent, DriverRunHandle } from "../types";

export function extractOpenResponsesOutputText(
  resp: Record<string, unknown>,
): string | undefined {
  if (typeof resp.output_text === "string" && resp.output_text.length > 0) {
    return resp.output_text;
  }
  if (!Array.isArray(resp.output)) return undefined;
  const chunks: string[] = [];
  for (const item of resp.output) {
    if (!isRecord(item)) continue;
    if (Array.isArray(item.content)) {
      for (const part of item.content) {
        if (isRecord(part) && typeof part.text === "string") {
          chunks.push(part.text);
        }
      }
    } else if (typeof item.text === "string") {
      chunks.push(item.text);
    }
  }
  return chunks.length > 0 ? chunks.join("") : undefined;
}

export function emitOpenResponsesUsage(
  rawUsage: unknown,
  model: string | undefined,
  ts: number,
  onEvent: (e: BgAgentEvent) => void,
): void {
  if (!isRecord(rawUsage)) return;
  const inDetails = isRecord(rawUsage.input_tokens_details)
    ? rawUsage.input_tokens_details
    : undefined;
  const outDetails = isRecord(rawUsage.output_tokens_details)
    ? rawUsage.output_tokens_details
    : undefined;
  const inputTokens =
    asNumber(rawUsage.input_tokens) ?? asNumber(rawUsage.prompt_tokens);
  const outputTokens =
    asNumber(rawUsage.output_tokens) ?? asNumber(rawUsage.completion_tokens);
  const cachedTokens =
    asNumber(rawUsage.cached_tokens) ?? asNumber(inDetails?.cached_tokens);
  const reasoningTokens =
    asNumber(rawUsage.reasoning_tokens) ??
    asNumber(outDetails?.reasoning_tokens);
  if (
    [inputTokens, outputTokens, cachedTokens, reasoningTokens].every(
      (v) => v === undefined,
    )
  ) {
    return;
  }
  onEvent({
    type: "usage",
    inputTokens,
    outputTokens,
    cachedTokens,
    reasoningTokens,
    model,
    ts,
  });
}

export async function handleOpenResponsesJsonResponse(
  res: Response,
  sessionKey: string,
  initialRunId: string,
  fallbackModel: string | undefined,
  onEvent: (e: BgAgentEvent) => void,
): Promise<DriverRunHandle> {
  const parsed: unknown = await res.json();
  const obj = isRecord(parsed) ? parsed : {};
  const externalRunId = asNonEmptyString(obj.id) ?? initialRunId;
  const model = asNonEmptyString(obj.model);
  const now = Date.now();
  onEvent({
    type: "session.bound",
    externalSessionId: sessionKey,
    externalRunId,
    model: model ?? fallbackModel,
    ts: now,
  });
  const outputText = extractOpenResponsesOutputText(obj);
  if (outputText) {
    onEvent({
      type: "text.delta",
      channel: "output",
      delta: outputText,
      ts: now,
    });
  }
  emitOpenResponsesUsage(obj.usage, model, now, onEvent);
  const failed = obj.status === "failed";
  const errMsg = isRecord(obj.error)
    ? asNonEmptyString(obj.error.message)
    : undefined;
  onEvent({
    type: "run.terminal",
    outcome: failed ? "failed" : "completed",
    summary: outputText,
    error: failed ? (errMsg ?? "OpenClaw response failed") : undefined,
    ts: now,
  });
  return {
    externalSessionId: sessionKey,
    externalRunId,
    attachRequired: false,
  };
}

function emitFunctionCallItem(
  item: unknown,
  phase: "started" | "completed",
  ts: number,
  onEvent: (e: BgAgentEvent) => void,
): void {
  if (!isRecord(item) || item.type !== "function_call") return;
  onEvent({
    type: "tool.activity",
    callId:
      asNonEmptyString(item.call_id) ?? asNonEmptyString(item.id) ?? "tool",
    name: asNonEmptyString(item.name) ?? "tool",
    phase,
    ...(phase === "completed"
      ? { output: asNonEmptyString(item.arguments) }
      : {}),
    ts,
  });
}

export async function consumeOpenResponsesSseStream(opts: {
  body: ReadableStream<Uint8Array>;
  signal: AbortSignal;
  sessionKey: string;
  initialRunId: string;
  fallbackModel?: string;
  onRunIdChanged: (newRunId: string) => void;
  onEvent: (e: BgAgentEvent) => void;
}): Promise<DriverRunHandle> {
  const { body, signal, sessionKey, fallbackModel, onRunIdChanged, onEvent } =
    opts;
  let externalRunId = opts.initialRunId;
  let boundEmitted = false;
  let terminalEmitted = false;
  let accumulatedText = "";
  let lastCursor: string | undefined;

  const ensureBound = (model: string | undefined, ts: number) => {
    if (boundEmitted) return;
    boundEmitted = true;
    onEvent({
      type: "session.bound",
      externalSessionId: sessionKey,
      externalRunId,
      model: model ?? fallbackModel,
      ts,
    });
    onEvent({ type: "status", status: "running", ts });
  };

  const emitDone = (
    outcome: "completed" | "failed" | "cancelled",
    ts: number,
    extra?: { summary?: string; error?: string },
  ) => {
    onEvent({ type: "run.terminal", outcome, ...extra, ts });
    terminalEmitted = true;
  };

  for await (const frame of iterateSseFrames(body, signal)) {
    const rawData = frame.data.trim();
    if (!rawData) continue;
    if (rawData === "[DONE]") {
      if (!terminalEmitted) {
        emitDone("completed", Date.now(), {
          summary: accumulatedText || undefined,
        });
      }
      break;
    }

    const parsed = parseJsonObject(rawData);
    if (!parsed) continue;
    const eventType = asNonEmptyString(parsed.type) ?? frame.event ?? "";
    const ts = Date.now();
    if (frame.id && frame.id !== lastCursor) {
      lastCursor = frame.id;
      onEvent({ type: "cursor", cursor: lastCursor, ts });
    }

    if (eventType === "response.created") {
      const resp = isRecord(parsed.response) ? parsed.response : parsed;
      const respId = asNonEmptyString(resp.id);
      if (respId && respId !== externalRunId) {
        externalRunId = respId;
        onRunIdChanged(respId);
      }
      ensureBound(asNonEmptyString(resp.model), ts);
      continue;
    }

    ensureBound(undefined, ts);

    if (eventType === "response.output_text.delta") {
      const delta = asString(parsed.delta) ?? "";
      if (delta) {
        accumulatedText += delta;
        onEvent({ type: "text.delta", channel: "output", delta, ts });
      }
    } else if (
      eventType === "response.reasoning_summary_text.delta" ||
      eventType === "response.reasoning.delta"
    ) {
      const delta = asString(parsed.delta) ?? "";
      if (delta) onEvent({ type: "text.delta", channel: "thought", delta, ts });
    } else if (eventType === "response.output_item.added") {
      emitFunctionCallItem(parsed.item, "started", ts, onEvent);
    } else if (eventType === "response.output_item.done") {
      emitFunctionCallItem(parsed.item, "completed", ts, onEvent);
    } else if (eventType === "response.completed") {
      const resp = isRecord(parsed.response) ? parsed.response : parsed;
      const respId = asNonEmptyString(resp.id);
      if (respId) externalRunId = respId;
      emitOpenResponsesUsage(
        resp.usage,
        asNonEmptyString(resp.model),
        ts,
        onEvent,
      );
      emitDone("completed", ts, {
        summary:
          extractOpenResponsesOutputText(resp) || accumulatedText || undefined,
      });
      break;
    } else if (eventType === "response.failed" || eventType === "error") {
      const resp = isRecord(parsed.response) ? parsed.response : parsed;
      const errObj = isRecord(resp.error) ? resp.error : parsed;
      const error =
        asNonEmptyString(errObj.message) ??
        asNonEmptyString(parsed.error) ??
        "OpenClaw response failed";
      emitDone("failed", ts, { error });
      break;
    } else if (
      eventType === "response.cancelled" ||
      eventType === "response.incomplete"
    ) {
      emitDone("cancelled", ts, { summary: accumulatedText || undefined });
      break;
    }
  }

  if (!terminalEmitted) {
    emitDone(
      signal.aborted ? "cancelled" : "completed",
      Date.now(),
      signal.aborted ? undefined : { summary: accumulatedText || undefined },
    );
  }

  return {
    externalSessionId: sessionKey,
    externalRunId,
    watchCursor: lastCursor,
    attachRequired: false,
  };
}
