import { asNumber, getByPath, isRecord } from "./shared/json-utils";
import type { BgAgentEvent } from "./types";

const BLOCKED_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

export function interpolateTemplateString(
  template: string,
  vars: Record<string, unknown>,
  encodeValues: boolean,
): string {
  return template.replace(
    /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g,
    (_m, key: string) => {
      const val = getByPath(vars, key);
      if (val === undefined || val === null) return "";
      const str = String(val);
      return encodeValues ? encodeURIComponent(str) : str;
    },
  );
}

export function renderTemplateValue(
  value: unknown,
  vars: Record<string, unknown>,
): unknown {
  if (typeof value === "string") {
    const exactMatch = /^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}$/.exec(value);
    if (exactMatch?.[1]) {
      const resolved = getByPath(vars, exactMatch[1]);
      return resolved !== undefined ? resolved : "";
    }
    return interpolateTemplateString(value, vars, false);
  }
  if (Array.isArray(value)) {
    return value.map((item) => renderTemplateValue(item, vars));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (BLOCKED_OBJECT_KEYS.has(k)) continue;
      out[k] = renderTemplateValue(v, vars);
    }
    return out;
  }
  return value;
}

export function joinHttpAsyncEndpointUrl(
  baseUrl: string,
  pathTemplate: string,
  vars: Record<string, unknown>,
): string {
  const renderedPath = interpolateTemplateString(
    pathTemplate,
    vars,
    true,
  ).trim();
  if (
    SCHEME_PREFIX_RE.test(renderedPath) ||
    renderedPath.startsWith("//") ||
    renderedPath.includes("\\")
  ) {
    throw new Error(
      `http_async endpoint path "${pathTemplate}" must be a same-origin relative path.`,
    );
  }

  const base = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/+$/, "");
  const cleanRel = renderedPath.startsWith("/")
    ? renderedPath
    : `/${renderedPath}`;
  const resolved = new URL(`${basePath}${cleanRel}`, base.origin);

  if (resolved.origin !== base.origin) {
    throw new Error(
      `http_async endpoint path "${pathTemplate}" escapes base origin "${base.origin}".`,
    );
  }
  return resolved.toString();
}

export function mapHttpAsyncStatus(
  raw: unknown,
  statusMap?: Record<string, string>,
):
  | "running"
  | "waiting_input"
  | "waiting_permission"
  | "completed"
  | "failed"
  | "cancelled"
  | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  const mapped =
    statusMap?.[trimmed] ??
    statusMap?.[trimmed.toUpperCase()] ??
    statusMap?.[trimmed.toLowerCase()] ??
    trimmed.toLowerCase();

  switch (mapped.toLowerCase()) {
    case "queued":
    case "pending":
    case "creating":
    case "dispatching":
    case "running":
    case "in_progress":
    case "working":
      return "running";
    case "waiting_input":
    case "input_required":
    case "needs_input":
      return "waiting_input";
    case "waiting_permission":
    case "approval_required":
    case "needs_approval":
      return "waiting_permission";
    case "completed":
    case "finished":
    case "succeeded":
    case "done":
    case "success":
      return "completed";
    case "failed":
    case "error":
    case "errored":
      return "failed";
    case "cancelled":
    case "canceled":
    case "aborted":
    case "expired":
      return "cancelled";
    default:
      return undefined;
  }
}

export function normalizeHttpAsyncWebhook(
  payload: unknown,
  statusMap?: Record<string, string>,
  ts: number = Date.now(),
): BgAgentEvent[] {
  if (!isRecord(payload)) return [];
  const rec = payload;
  const eventType = String(rec.type ?? rec.event ?? "").toLowerCase();
  const events: BgAgentEvent[] = [];

  if (isRecord(rec.usage)) {
    const u = rec.usage;
    const costUsd = asNumber(u.costUsd ?? u.cost_usd ?? u.total_cost_usd);
    const costUsdMicros =
      asNumber(u.costUsdMicros ?? u.cost_usd_micros) ??
      (costUsd !== undefined ? Math.round(costUsd * 1_000_000) : undefined);
    events.push({
      type: "usage",
      inputTokens: asNumber(u.inputTokens ?? u.input_tokens),
      outputTokens: asNumber(u.outputTokens ?? u.output_tokens),
      cachedTokens: asNumber(u.cachedTokens ?? u.cached_tokens),
      reasoningTokens: asNumber(u.reasoningTokens ?? u.reasoning_tokens),
      ...(costUsdMicros !== undefined ? { costUsdMicros } : {}),
      ...(typeof u.model === "string" ? { model: u.model } : {}),
      ts,
    });
  }

  if (typeof rec.prUrl === "string" && rec.prUrl) {
    events.push({
      type: "artifact",
      kind: "pr",
      title: String(rec.prTitle ?? "Pull Request"),
      uri: rec.prUrl,
      ts,
    });
  }

  if (Array.isArray(rec.artifacts)) {
    for (const item of rec.artifacts) {
      if (!isRecord(item)) continue;
      const rawKind = String(item.kind ?? "url").toLowerCase();
      const kind: "pr" | "commit" | "diff" | "file" | "url" =
        rawKind === "pr" ||
        rawKind === "commit" ||
        rawKind === "diff" ||
        rawKind === "file"
          ? rawKind
          : "url";
      events.push({
        type: "artifact",
        kind,
        title: String(item.title ?? item.name ?? "Artifact"),
        ...(typeof (item.uri ?? item.url) === "string"
          ? { uri: String(item.uri ?? item.url) }
          : {}),
        ...(isRecord(item.meta) ? { meta: item.meta } : {}),
        ts,
      });
    }
  }

  switch (eventType) {
    case "text.delta":
    case "delta":
    case "output": {
      const delta = String(rec.delta ?? rec.text ?? rec.content ?? "");
      if (delta) {
        events.push({
          type: "text.delta",
          channel: rec.channel === "thought" ? "thought" : "output",
          delta,
          ts,
        });
      }
      return events;
    }
    case "progress": {
      const label = String(rec.summary ?? rec.message ?? rec.label ?? "");
      events.push({
        type: "status",
        status: "running",
        ...(label ? { label } : {}),
        ts,
      });
      return events;
    }
    case "question":
    case "input.requested": {
      events.push({ type: "status", status: "waiting_input", ts });
      events.push({
        type: "input.requested",
        requestId: String(rec.requestId ?? rec.id ?? `http_q_${ts}`),
        prompt: String(rec.prompt ?? rec.question ?? "Input required"),
        ...(Array.isArray(rec.choices)
          ? { choices: rec.choices.map(String) }
          : {}),
        inputKind:
          rec.inputKind === "select" ||
          rec.inputKind === "confirm" ||
          rec.inputKind === "text" ||
          rec.inputKind === "auth"
            ? rec.inputKind
            : "question",
        ts,
      });
      return events;
    }
    case "permission.requested": {
      events.push({ type: "status", status: "waiting_permission", ts });
      const rawOptions = Array.isArray(rec.options)
        ? rec.options.filter(isRecord)
        : [
            { id: "allow_once", label: "Allow once", kind: "allow_once" },
            { id: "deny", label: "Deny", kind: "deny" },
          ];
      events.push({
        type: "permission.requested",
        requestId: String(rec.requestId ?? rec.id ?? `http_perm_${ts}`),
        toolName: String(rec.toolName ?? rec.tool ?? "action"),
        kind:
          rec.kind === "command" ||
          rec.kind === "edit" ||
          rec.kind === "network" ||
          rec.kind === "mcp"
            ? rec.kind
            : "other",
        title: String(rec.title ?? "Permission required"),
        ...(typeof rec.command === "string" ? { command: rec.command } : {}),
        ...(typeof rec.filePath === "string" ? { filePath: rec.filePath } : {}),
        ...(typeof rec.diff === "string" ? { diff: rec.diff } : {}),
        options: rawOptions.map((o, idx) => ({
          id: String(o.id ?? `opt_${idx}`),
          label: String(o.label ?? o.id ?? `Option ${idx + 1}`),
          kind:
            o.kind === "allow_always"
              ? "allow_always"
              : o.kind === "allow_once"
                ? "allow_once"
                : "deny",
        })),
        ts,
      });
      return events;
    }
    case "completed":
    case "run.completed":
    case "done": {
      events.push({
        type: "run.terminal",
        outcome: "completed",
        ...(typeof (rec.summary ?? rec.output) === "string"
          ? { summary: String(rec.summary ?? rec.output) }
          : {}),
        ...(rec.structuredOutput !== undefined
          ? { structuredOutput: rec.structuredOutput }
          : {}),
        ts,
      });
      return events;
    }
    case "failed":
    case "run.failed":
    case "error": {
      events.push({
        type: "run.terminal",
        outcome: "failed",
        error: String(rec.error ?? rec.message ?? "Remote HTTP worker failed"),
        ts,
      });
      return events;
    }
    case "cancelled":
    case "canceled":
    case "run.cancelled": {
      events.push({
        type: "run.terminal",
        outcome: "cancelled",
        ...(typeof rec.summary === "string" ? { summary: rec.summary } : {}),
        ts,
      });
      return events;
    }
    default:
      break;
  }

  // Flat status-snapshot webhook fallback.
  const mappedStatus = mapHttpAsyncStatus(rec.status, statusMap);
  if (mappedStatus === "completed") {
    events.push({
      type: "run.terminal",
      outcome: "completed",
      ...(typeof (rec.summary ?? rec.output) === "string"
        ? { summary: String(rec.summary ?? rec.output) }
        : {}),
      ts,
    });
  } else if (mappedStatus === "failed") {
    events.push({
      type: "run.terminal",
      outcome: "failed",
      error: String(rec.error ?? rec.message ?? "Remote HTTP worker failed"),
      ts,
    });
  } else if (mappedStatus === "cancelled") {
    events.push({
      type: "run.terminal",
      outcome: "cancelled",
      ts,
    });
  } else if (mappedStatus) {
    events.push({
      type: "status",
      status: mappedStatus,
      ...(typeof rec.summary === "string" ? { label: rec.summary } : {}),
      ts,
    });
  }

  return events;
}
