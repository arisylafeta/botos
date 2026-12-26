import {
  asNonEmptyString,
  asNumber,
  asString,
  getByPath,
  isRecord,
} from "../shared/json-utils";
import type { BgAgentEvent, DriverCommandConfig } from "../types";

export interface CliJsonlParserConfig {
  textPath?: string;
  thoughtPath?: string;
  toolNamePath?: string;
  toolCallIdPath?: string;
  toolInputPath?: string;
  toolOutputPath?: string;
  sessionIdPath?: string;
  costUsdPath?: string;
  errorPath?: string;
  doneCondition?: { path: string; equals: string | boolean };
}

export interface CliJsonlCommandConfig extends DriverCommandConfig {
  promptMode?: "arg-flag" | "positional" | "stdin" | "template";
  promptFlag?: string;
  resumeArgs?: readonly string[];
  cancelSignal?: "SIGINT" | "SIGTERM";
  versionArgs?: readonly string[];
  jsonl?: CliJsonlParserConfig;
}

export interface NormalizedCliJsonlRecord {
  events: BgAgentEvent[];
  sessionId?: string;
  terminalOutcome?: "completed" | "failed";
  summary?: string;
  error?: string;
}

export function renderArgTemplate(
  args: readonly string[],
  vars: Record<string, string>,
): { rendered: string[]; hadPromptToken: boolean } {
  let hadPromptToken = false;
  const rendered = args.map((arg) => {
    if (arg.includes("{{prompt}}")) hadPromptToken = true;
    return arg.replace(
      /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
      (_m, k: string) => vars[k] ?? "",
    );
  });
  return { rendered, hadPromptToken };
}

function extractSummary(record: Record<string, unknown>): string | undefined {
  return (
    asString(record.summary) ??
    asString(record.result) ??
    asString(record.response)
  );
}

function extractMessageDelta(record: Record<string, unknown>): string {
  const direct =
    asString(record.delta) ?? asString(record.text) ?? asString(record.content);
  if (direct !== undefined) return direct;
  if (!isRecord(record.message)) return "";
  const content = record.message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (isRecord(p) && typeof p.text === "string" ? p.text : ""))
      .join("");
  }
  return "";
}

function normalizeConfiguredRecord(
  record: Record<string, unknown>,
  cfg: CliJsonlParserConfig,
  sessionId: string | undefined,
  ts: number,
): NormalizedCliJsonlRecord | null {
  const events: BgAgentEvent[] = [];

  if (cfg.thoughtPath) {
    const thought = asNonEmptyString(getByPath(record, cfg.thoughtPath));
    if (thought) {
      events.push({
        type: "text.delta",
        channel: "thought",
        delta: thought,
        ts,
      });
    }
  }
  if (cfg.textPath) {
    const text = asNonEmptyString(getByPath(record, cfg.textPath));
    if (text) {
      events.push({ type: "text.delta", channel: "output", delta: text, ts });
    }
  }
  if (cfg.toolNamePath) {
    const toolName = asNonEmptyString(getByPath(record, cfg.toolNamePath));
    if (toolName) {
      const callId = String(
        (cfg.toolCallIdPath
          ? getByPath(record, cfg.toolCallIdPath)
          : undefined) ??
          record.tool_id ??
          record.callId ??
          `cli_tool_${ts}`,
      );
      const input = cfg.toolInputPath
        ? getByPath(record, cfg.toolInputPath)
        : (record.parameters ?? record.input);
      const output = cfg.toolOutputPath
        ? getByPath(record, cfg.toolOutputPath)
        : undefined;
      events.push({
        type: "tool.activity",
        callId,
        name: toolName,
        phase: output !== undefined ? "completed" : "started",
        ...(input !== undefined ? { input } : {}),
        ...(typeof output === "string" ? { output } : {}),
        ts,
      });
    }
  }
  if (cfg.costUsdPath) {
    const cost = asNumber(getByPath(record, cfg.costUsdPath));
    if (cost !== undefined) {
      events.push({
        type: "usage",
        costUsdMicros: Math.round(cost * 1_000_000),
        ts,
      });
    }
  }
  if (cfg.errorPath) {
    const err = asString(getByPath(record, cfg.errorPath))?.trim();
    if (err) {
      return { events, sessionId, terminalOutcome: "failed", error: err };
    }
  }
  if (
    cfg.doneCondition &&
    getByPath(record, cfg.doneCondition.path) === cfg.doneCondition.equals
  ) {
    return {
      events,
      sessionId,
      terminalOutcome: "completed",
      summary: extractSummary(record),
    };
  }
  return events.length > 0 || sessionId ? { events, sessionId } : null;
}

export function normalizeJsonlRecord(
  record: Record<string, unknown>,
  cfg: CliJsonlParserConfig | undefined,
  ts: number,
): NormalizedCliJsonlRecord {
  const rawSid = cfg?.sessionIdPath
    ? getByPath(record, cfg.sessionIdPath)
    : (record.session_id ?? record.sessionId ?? record.conversation_id);
  const sessionId =
    typeof rawSid === "string" && rawSid.trim() ? rawSid.trim() : undefined;

  if (cfg) {
    const configured = normalizeConfiguredRecord(record, cfg, sessionId, ts);
    if (configured) return configured;
  }

  const events: BgAgentEvent[] = [];
  const kind = String(record.type ?? record.event ?? "").toLowerCase();

  switch (kind) {
    case "init":
    case "session":
      return { events, sessionId };

    case "thought":
    case "thinking":
    case "reasoning": {
      const delta = String(record.delta ?? record.text ?? record.content ?? "");
      if (delta)
        events.push({ type: "text.delta", channel: "thought", delta, ts });
      return { events, sessionId };
    }

    case "text":
    case "delta":
    case "text.delta":
    case "message":
    case "assistant": {
      const delta = extractMessageDelta(record);
      if (delta)
        events.push({ type: "text.delta", channel: "output", delta, ts });
      return { events, sessionId };
    }

    case "tool_use":
    case "tool_call":
    case "tool_start": {
      const input = record.input ?? record.parameters;
      events.push({
        type: "tool.activity",
        callId: String(
          record.callId ?? record.tool_id ?? record.id ?? `tool_${ts}`,
        ),
        name: String(record.name ?? record.tool_name ?? "tool"),
        phase: "started",
        ...(input !== undefined ? { input } : {}),
        ts,
      });
      return { events, sessionId };
    }

    case "tool_result":
    case "tool_end": {
      const failed =
        record.isError === true ||
        String(record.status ?? "").toLowerCase() === "error";
      const output =
        typeof record.output === "string"
          ? record.output
          : record.result !== undefined
            ? String(record.result)
            : undefined;
      events.push({
        type: "tool.activity",
        callId: String(
          record.callId ?? record.tool_id ?? record.id ?? `tool_${ts}`,
        ),
        name: String(record.name ?? record.tool_name ?? "tool"),
        phase: failed ? "failed" : "completed",
        ...(output !== undefined ? { output } : {}),
        ts,
      });
      return { events, sessionId };
    }

    case "usage": {
      const costUsd = asNumber(
        record.costUsd ?? record.cost_usd ?? record.total_cost_usd,
      );
      events.push({
        type: "usage",
        inputTokens: asNumber(record.inputTokens ?? record.input_tokens),
        outputTokens: asNumber(record.outputTokens ?? record.output_tokens),
        cachedTokens: asNumber(record.cachedTokens ?? record.cached_tokens),
        ...(costUsd !== undefined
          ? { costUsdMicros: Math.round(costUsd * 1_000_000) }
          : {}),
        ts,
      });
      return { events, sessionId };
    }

    case "artifact": {
      const rawKind = String(record.kind ?? "file").toLowerCase();
      const artKind: "pr" | "commit" | "diff" | "file" | "url" =
        rawKind === "pr" ||
        rawKind === "commit" ||
        rawKind === "diff" ||
        rawKind === "url"
          ? rawKind
          : "file";
      const uri = asString(record.uri ?? record.url);
      events.push({
        type: "artifact",
        kind: artKind,
        title: String(record.title ?? record.name ?? "Artifact"),
        ...(uri !== undefined ? { uri } : {}),
        ts,
      });
      return { events, sessionId };
    }

    case "result":
    case "done":
    case "completed": {
      const costUsd = asNumber(
        record.total_cost_usd ?? record.cost_usd ?? record.costUsd,
      );
      if (costUsd !== undefined) {
        events.push({
          type: "usage",
          costUsdMicros: Math.round(costUsd * 1_000_000),
          ts,
        });
      }
      const failed =
        record.is_error === true ||
        String(record.status ?? "").toLowerCase() === "error";
      const summary = extractSummary(record);
      return {
        events,
        sessionId,
        terminalOutcome: failed ? "failed" : "completed",
        summary,
        error: failed
          ? String(record.error ?? summary ?? "CLI run failed")
          : undefined,
      };
    }

    case "error":
      return {
        events,
        sessionId,
        terminalOutcome: "failed",
        error:
          asString(record.message) ??
          asString(record.error) ??
          "CLI JSONL error",
      };

    default: {
      const text = asNonEmptyString(record.text);
      if (text)
        events.push({ type: "text.delta", channel: "output", delta: text, ts });
      return { events, sessionId };
    }
  }
}
