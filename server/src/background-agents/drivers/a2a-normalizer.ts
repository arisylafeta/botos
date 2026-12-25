import { asString, isRecord } from "./shared/json-utils";
import type {
  BgAgentEvent,
  DriverCapabilities,
  DriverStartInput,
} from "./types";

export type A2aDialect = "1.0" | "0.3";

export interface A2aSupportedInterface {
  url: string;
  protocolBinding?: string;
  protocolVersion?: string;
}

export interface A2aAgentCard {
  name?: string;
  description?: string;
  version?: string;
  url?: string;
  protocolVersion?: string;
  supportedInterfaces?: A2aSupportedInterface[];
  capabilities?: {
    streaming?: boolean;
    pushNotifications?: boolean;
    stateTransitionHistory?: boolean;
  };
}

export interface DiscoveredA2aEndpoint {
  dialect: A2aDialect;
  rpcUrl: string;
  card: A2aAgentCard;
}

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

export function detectDialectFromCard(
  card: A2aAgentCard,
  override?: "1.0" | "0.3" | "auto",
): A2aDialect {
  if (override === "1.0" || override === "0.3") return override;
  if (
    Array.isArray(card.supportedInterfaces) &&
    card.supportedInterfaces.length > 0
  ) {
    const hasV1 = card.supportedInterfaces.some((i) =>
      String(i.protocolVersion ?? "").startsWith("1."),
    );
    return hasV1 || !card.protocolVersion ? "1.0" : "0.3";
  }
  if (
    typeof card.protocolVersion === "string" &&
    card.protocolVersion.startsWith("1.")
  ) {
    return "1.0";
  }
  return "0.3";
}

export class A2aCrossOriginError extends Error {
  readonly code = "A2A_CROSS_ORIGIN_RPC_URL";

  constructor(message: string) {
    super(message);
    this.name = "A2aCrossOriginError";
  }
}

/**
 * Verifies that a discovered A2A RPC URL shares exact origin (`protocol + host + port`)
 * with the configured `endpointUrl`, preventing an untrusted or compromised Agent Card
 * from exfiltrating outbound auth headers, custom headers, `ephemeralToken`, or
 * `runAssertion` to a cross-origin host.
 */
export function assertSameOriginRpcUrl(
  candidateUrl: string,
  endpointUrl: string,
): string {
  let base: URL;
  try {
    base = new URL(endpointUrl);
  } catch {
    throw new A2aCrossOriginError(`Invalid A2A endpointUrl "${endpointUrl}".`);
  }

  let resolved: URL;
  try {
    resolved = new URL(candidateUrl, base);
  } catch {
    throw new A2aCrossOriginError(
      `A2A Agent Card advertised invalid rpcUrl "${candidateUrl}".`,
    );
  }

  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
    throw new A2aCrossOriginError(
      `A2A Agent Card rpcUrl "${candidateUrl}" must use http:// or https:// (got "${resolved.protocol}").`,
    );
  }

  if (resolved.origin !== base.origin) {
    throw new A2aCrossOriginError(
      `A2A Agent Card rpcUrl "${candidateUrl}" is cross-origin relative to endpointUrl "${endpointUrl}" (expected origin ${base.origin}, got ${resolved.origin}). Refusing to send credentials to a different origin.`,
    );
  }

  return resolved.toString();
}

export function resolveRpcUrlFromCard(
  baseEndpoint: string,
  card: A2aAgentCard,
  dialect: A2aDialect,
): string {
  let selected: string | undefined;
  if (dialect === "1.0" && Array.isArray(card.supportedInterfaces)) {
    const jsonRpc = card.supportedInterfaces.find(
      (i) => (i.protocolBinding ?? "").toUpperCase() === "JSONRPC" && i.url,
    );
    if (jsonRpc?.url) {
      selected = jsonRpc.url.trim();
    } else {
      const first = card.supportedInterfaces.find((i) => Boolean(i.url));
      if (first?.url) {
        selected = first.url.trim();
      }
    }
  }
  if (!selected && typeof card.url === "string" && card.url.trim()) {
    selected = card.url.trim();
  }
  return assertSameOriginRpcUrl(selected ?? baseEndpoint, baseEndpoint);
}

export function buildCardCandidateUrls(endpointUrl: string): string[] {
  const parsed = new URL(endpointUrl);
  const trimmedPath = parsed.pathname.replace(/\/+$/, "");
  const candidates: string[] = [];

  if (trimmedPath && trimmedPath !== "") {
    candidates.push(
      `${parsed.origin}${trimmedPath}/.well-known/agent-card.json`,
    );
  }
  candidates.push(`${parsed.origin}/.well-known/agent-card.json`);
  candidates.push(`${parsed.origin}/.well-known/agent.json`);

  return Array.from(new Set(candidates));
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
  const message: Record<string, unknown> =
    dialect === "1.0"
      ? {
          messageId: crypto.randomUUID(),
          role: "ROLE_USER",
          parts: [{ text }],
          ...(opts.contextId ? { contextId: opts.contextId } : {}),
          ...(opts.taskId ? { taskId: opts.taskId } : {}),
        }
      : {
          messageId: crypto.randomUUID(),
          role: "user",
          parts: [{ kind: "text", text }],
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

function mapA2aState(
  rawState: unknown,
):
  | "running"
  | "input_required"
  | "auth_required"
  | "completed"
  | "failed"
  | "cancelled"
  | undefined {
  if (typeof rawState !== "string") return undefined;
  const normalized = rawState.trim().toUpperCase().replace(/-/g, "_");
  switch (normalized) {
    case "TASK_STATE_SUBMITTED":
    case "SUBMITTED":
    case "TASK_STATE_WORKING":
    case "WORKING":
      return "running";
    case "TASK_STATE_INPUT_REQUIRED":
    case "INPUT_REQUIRED":
      return "input_required";
    case "TASK_STATE_AUTH_REQUIRED":
    case "AUTH_REQUIRED":
      return "auth_required";
    case "TASK_STATE_COMPLETED":
    case "COMPLETED":
      return "completed";
    case "TASK_STATE_FAILED":
    case "FAILED":
    case "TASK_STATE_REJECTED":
    case "REJECTED":
      return "failed";
    case "TASK_STATE_CANCELED":
    case "TASK_STATE_CANCELLED":
    case "CANCELED":
    case "CANCELLED":
      return "cancelled";
    default:
      return undefined;
  }
}

/**
 * Normalizes any A2A v1.0 or v0.3 Task, StatusUpdate, ArtifactUpdate, or Message payload
 * into canonical `BgAgentEvent[]`. Used by SSE streams, polling, and `ingestWebhook()`.
 */
export function normalizeA2aPayload(
  rawPayload: unknown,
  ts: number = Date.now(),
): NormalizedA2aFrame {
  if (!isRecord(rawPayload)) {
    return { events: [], terminal: false };
  }

  let payload: Record<string, unknown> = rawPayload;
  // Unwrap JSON-RPC 2.0 envelope if present.
  if (isRecord(payload.result)) {
    payload = payload.result;
  }

  // Unwrap v1.0 SendMessageResponse / StreamResponse oneof wrapper keys.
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

  // 1. Artifact update or Task artifacts list.
  const artifactCandidate = isRecord(target.artifact)
    ? target.artifact
    : isArtifactUpdate
      ? target
      : undefined;
  if (artifactCandidate) {
    const title = String(
      artifactCandidate.name ?? artifactCandidate.artifactId ?? "artifact",
    );
    const { text, artifacts } = extractPartsTextAndArtifacts(
      artifactCandidate.parts,
      title,
      ts,
    );
    if (text) {
      events.push({ type: "text.delta", channel: "output", delta: text, ts });
    }
    events.push(...artifacts);
  }
  if (Array.isArray(target.artifacts)) {
    for (const item of target.artifacts) {
      if (!isRecord(item)) continue;
      const title = String(item.name ?? item.artifactId ?? "artifact");
      const { text, artifacts } = extractPartsTextAndArtifacts(
        item.parts,
        title,
        ts,
      );
      if (text) {
        events.push({ type: "text.delta", channel: "output", delta: text, ts });
      }
      events.push(...artifacts);
    }
  }

  // 2. Direct Message payload (non-task synchronous reply).
  if (payload.message || target.kind === "message") {
    const { text, artifacts } = extractPartsTextAndArtifacts(
      target.parts,
      "message",
      ts,
    );
    if (text) {
      events.push({ type: "text.delta", channel: "output", delta: text, ts });
    }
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

  // 3. Task status or StatusUpdate status.
  const statusObj = isRecord(target.status) ? target.status : undefined;
  if (statusObj || isStatusUpdate) {
    const mapped = mapA2aState(statusObj?.state ?? target.state);
    const statusMsg = isRecord(statusObj?.message)
      ? statusObj.message
      : undefined;
    const { text: statusText } = extractPartsTextAndArtifacts(
      statusMsg?.parts,
      "status",
      ts,
    );

    if (mapped === "running") {
      if (statusText) {
        events.push({
          type: "text.delta",
          channel: "output",
          delta: statusText,
          ts,
        });
      }
      events.push({
        type: "status",
        status: "running",
        ...(statusText ? { label: statusText.slice(0, 120) } : {}),
        ts,
      });
    } else if (mapped === "input_required" || mapped === "auth_required") {
      events.push({
        type: "status",
        status: "waiting_input",
        ...(statusText ? { label: statusText.slice(0, 120) } : {}),
        ts,
      });
      events.push({
        type: "input.requested",
        requestId: `${taskId ?? "a2a"}_input_${ts}`,
        prompt: statusText || "Remote A2A agent requires input to continue.",
        inputKind: mapped === "auth_required" ? "auth" : "question",
        ts,
      });
    } else if (mapped === "completed") {
      if (statusText) {
        events.push({
          type: "text.delta",
          channel: "output",
          delta: statusText,
          ts,
        });
      }
      events.push({
        type: "run.terminal",
        outcome: "completed",
        ...(statusText ? { summary: statusText } : {}),
        ts,
      });
      terminal = true;
    } else if (mapped === "failed") {
      events.push({
        type: "run.terminal",
        outcome: "failed",
        error: statusText || "A2A task failed",
        ts,
      });
      terminal = true;
    } else if (mapped === "cancelled") {
      events.push({
        type: "run.terminal",
        outcome: "cancelled",
        ...(statusText ? { summary: statusText } : {}),
        ts,
      });
      terminal = true;
    }
  }

  return { taskId, contextId, events, terminal };
}
