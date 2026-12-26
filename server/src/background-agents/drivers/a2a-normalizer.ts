import type { A2aAgentCard, A2aDialect } from "./a2a/rpc";
import { asString, isRecord } from "./shared/json-utils";
import type {
  BgAgentEvent,
  DriverCapabilities,
  DriverStartInput,
} from "./types";

export {
  type A2aAgentCard,
  A2aCrossOriginError,
  type A2aDialect,
  type A2aSupportedInterface,
  assertSameOriginRpcUrl,
  buildCardCandidateUrls,
  type DiscoveredA2aEndpoint,
  detectDialectFromCard,
  resolveRpcUrlFromCard,
} from "./a2a/rpc";

export interface NormalizedA2aFrame {
  taskId?: string;
  contextId?: string;
  events: BgAgentEvent[];
  terminal: boolean;
}

export function defaultA2aCapabilities(
  card?: A2aAgentCard,
): DriverCapabilities {
  return {
    streaming: card?.capabilities?.streaming ?? true,
    nativeMidTurnSteer: false,
    sessionResume: true,
    sessionFork: false,
    gitWorktree: false,
    interactivePermissions: false,
    structuredDiffs: false,
    mcpInjection: false,
    httpPushHooks: false,
    pushWebhooks: Boolean(card?.capabilities?.pushNotifications ?? false),
    costTelemetry: "none",
    resumableWatchCursor: true,
  };
}

export function buildA2aPushConfig(
  input: DriverStartInput,
): Record<string, unknown> | undefined {
  const url = input.callbacks.webhookUrl?.trim();
  if (!url) return undefined;
  return {
    url,
    token: input.callbacks.runAssertion,
    authentication: {
      schemes: ["Bearer"],
      credentials: input.callbacks.ephemeralToken,
    },
  };
}

export function buildA2aMessageParams(
  dialect: A2aDialect,
  text: string,
  opts: {
    contextId?: string;
    taskId?: string;
    pushConfig?: Record<string, unknown>;
  },
): Record<string, unknown> {
  const message: Record<string, unknown> = {
    messageId: crypto.randomUUID(),
    role: dialect === "1.0" ? "ROLE_USER" : "user",
    parts: dialect === "1.0" ? [{ text }] : [{ kind: "text", text }],
    ...(opts.contextId ? { contextId: opts.contextId } : {}),
    ...(opts.taskId ? { taskId: opts.taskId } : {}),
  };
  return {
    message,
    ...(opts.pushConfig
      ? { configuration: { pushNotificationConfig: opts.pushConfig } }
      : {}),
  };
}

type MappedA2aState =
  | "running"
  | "input_required"
  | "auth_required"
  | "completed"
  | "failed"
  | "cancelled";

const A2A_STATE_MAP = new Map<string, MappedA2aState>([
  ["SUBMITTED", "running"],
  ["WORKING", "running"],
  ["INPUT_REQUIRED", "input_required"],
  ["AUTH_REQUIRED", "auth_required"],
  ["COMPLETED", "completed"],
  ["FAILED", "failed"],
  ["REJECTED", "failed"],
  ["CANCELED", "cancelled"],
  ["CANCELLED", "cancelled"],
]);

function extractPartsTextAndArtifacts(
  parts: unknown,
  titleFallback: string,
  ts: number,
): { text: string; artifacts: BgAgentEvent[] } {
  if (!Array.isArray(parts)) return { text: "", artifacts: [] };
  const textChunks: string[] = [];
  const artifacts: BgAgentEvent[] = [];

  for (const part of parts) {
    if (!isRecord(part)) continue;
    if (typeof part.text === "string" && part.text.length > 0) {
      textChunks.push(part.text);
      continue;
    }
    const fileObj = isRecord(part.file) ? part.file : undefined;
    if (fileObj) {
      const uri = asString(fileObj.uri) ?? asString(fileObj.url);
      artifacts.push({
        type: "artifact",
        kind: uri?.startsWith("http") ? "url" : "file",
        title: String(fileObj.name ?? titleFallback),
        ...(uri ? { uri } : {}),
        meta: {
          ...(typeof fileObj.mimeType === "string"
            ? { mimeType: fileObj.mimeType }
            : {}),
        },
        ts,
      });
    } else if (typeof part.url === "string") {
      artifacts.push({
        type: "artifact",
        kind: "url",
        title: String(part.name ?? titleFallback),
        uri: part.url,
        ts,
      });
    }
  }

  return { text: textChunks.join(""), artifacts };
}

/**
 * Normalizes any A2A v1.0 or v0.3 Task, StatusUpdate, ArtifactUpdate, or Message payload
 * into canonical `BgAgentEvent[]`. Used by SSE streams, polling, and `ingestWebhook()`.
 */
export function normalizeA2aPayload(
  rawPayload: unknown,
  ts: number = Date.now(),
): NormalizedA2aFrame {
  if (!isRecord(rawPayload)) return { events: [], terminal: false };

  const payload = isRecord(rawPayload.result) ? rawPayload.result : rawPayload;
  const wrapped = isRecord(payload.statusUpdate)
    ? payload.statusUpdate
    : isRecord(payload.artifactUpdate)
      ? payload.artifactUpdate
      : isRecord(payload.task)
        ? payload.task
        : isRecord(payload.message)
          ? payload.message
          : undefined;

  const isStatusUpdate = Boolean(
    payload.statusUpdate ||
      payload.kind === "status-update" ||
      payload.type === "status-update",
  );
  const isArtifactUpdate = Boolean(
    payload.artifactUpdate ||
      payload.kind === "artifact-update" ||
      payload.type === "artifact-update",
  );

  const target = wrapped ?? payload;
  const taskId =
    asString(target.taskId) ??
    (!payload.message ? asString(target.id) : undefined) ??
    asString(payload.taskId);
  const contextId = asString(target.contextId) ?? asString(payload.contextId);

  const events: BgAgentEvent[] = [];
  let terminal = false;

  const pushText = (text: string) => {
    if (text) {
      events.push({ type: "text.delta", channel: "output", delta: text, ts });
    }
  };
  const emitArtifact = (item: Record<string, unknown>) => {
    const title = String(item.name ?? item.artifactId ?? "artifact");
    const { text, artifacts } = extractPartsTextAndArtifacts(
      item.parts,
      title,
      ts,
    );
    pushText(text);
    events.push(...artifacts);
  };

  const artifactCandidate = isRecord(target.artifact)
    ? target.artifact
    : isArtifactUpdate
      ? target
      : undefined;
  if (artifactCandidate) emitArtifact(artifactCandidate);
  if (Array.isArray(target.artifacts)) {
    for (const item of target.artifacts) {
      if (isRecord(item)) emitArtifact(item);
    }
  }

  if (payload.message || target.kind === "message") {
    const { text, artifacts } = extractPartsTextAndArtifacts(
      target.parts,
      "message",
      ts,
    );
    pushText(text);
    events.push(...artifacts);
    if (payload.message && !target.status) {
      events.push({
        type: "run.terminal",
        outcome: "completed",
        ...(text ? { summary: text } : {}),
        ts,
      });
      terminal = true;
    }
  }

  const statusObj = isRecord(target.status) ? target.status : undefined;
  if (statusObj || isStatusUpdate) {
    const rawState = statusObj?.state ?? target.state;
    const mapped =
      typeof rawState === "string"
        ? A2A_STATE_MAP.get(
            rawState
              .trim()
              .toUpperCase()
              .replace(/-/g, "_")
              .replace(/^TASK_STATE_/, ""),
          )
        : undefined;
    const statusMsg = isRecord(statusObj?.message)
      ? statusObj.message
      : undefined;
    const { text: statusText } = extractPartsTextAndArtifacts(
      statusMsg?.parts,
      "status",
      ts,
    );
    const label = statusText ? { label: statusText.slice(0, 120) } : {};

    switch (mapped) {
      case "running":
        pushText(statusText);
        events.push({ type: "status", status: "running", ...label, ts });
        break;
      case "input_required":
      case "auth_required":
        events.push({ type: "status", status: "waiting_input", ...label, ts });
        events.push({
          type: "input.requested",
          requestId: `${taskId ?? "a2a"}_input_${ts}`,
          prompt: statusText || "Remote A2A agent requires input to continue.",
          inputKind: mapped === "auth_required" ? "auth" : "question",
          ts,
        });
        break;
      case "completed":
        pushText(statusText);
        events.push({
          type: "run.terminal",
          outcome: "completed",
          ...(statusText ? { summary: statusText } : {}),
          ts,
        });
        terminal = true;
        break;
      case "failed":
        events.push({
          type: "run.terminal",
          outcome: "failed",
          error: statusText || "A2A task failed",
          ts,
        });
        terminal = true;
        break;
      case "cancelled":
        events.push({
          type: "run.terminal",
          outcome: "cancelled",
          ...(statusText ? { summary: statusText } : {}),
          ts,
        });
        terminal = true;
        break;
    }
  }

  return { taskId, contextId, events, terminal };
}
