import { asNumber, asString, isRecord } from "../shared/json-utils";
import { writeJsonLineToSubprocess } from "../shared/stream-utils";
import type { BgAgentEvent, DriverStartInput, PermissionReply } from "../types";

export interface PiRpcResponse {
  type: "response";
  id?: string;
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

export interface PendingPiRpcCommand {
  resolve: (res: PiRpcResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface PendingPiExtensionUiRequest {
  id: string;
  method: "confirm" | "select" | "input" | "editor";
  options?: string[];
}

export interface PiSession {
  connectionId: string;
  proc: ReturnType<typeof Bun.spawn>;
  externalSessionId: string;
  sessionFilePath?: string;
  model?: string;
  runId: string;
  turnSettled: boolean;
  promptInFlight: boolean;
  cancelRequested: boolean;
  terminalEmitted: boolean;
  lastAssistantText?: string;
  lastError?: string;
  pendingRpcs: Map<string, PendingPiRpcCommand>;
  pendingUiRequests: Map<string, PendingPiExtensionUiRequest>;
  toolArgsByCallId: Map<string, unknown>;
  nextReqId: number;
  onEvent: (e: BgAgentEvent) => void;
  abortCleanup?: () => void;
  disposed: boolean;
}

const FIRE_AND_FORGET_UI_METHODS = new Set([
  "notify",
  "setStatus",
  "setWidget",
  "setTitle",
  "set_editor_text",
]);
const CONFIRM_YES_VALUES = new Set(["true", "yes", "y", "allow", "confirm"]);

export function stringifyPiToolResult(result: unknown): string | undefined {
  if (result === undefined || result === null) return undefined;
  if (typeof result === "string") return result;
  if (isRecord(result) && Array.isArray(result.content)) {
    const texts = result.content
      .filter(isRecord)
      .map((item) => asString(item.text))
      .filter((t): t is string => Boolean(t));
    if (texts.length > 0) return texts.join("\n");
  }
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

export function extractPiDiff(
  toolName: string,
  args: unknown,
  result: unknown,
):
  | { path: string; oldText?: string; newText?: string; unified?: string }
  | undefined {
  const lower = toolName.toLowerCase();
  if (lower !== "edit" && lower !== "write") return undefined;
  const argRec = isRecord(args) ? args : undefined;
  const resRec = isRecord(result) ? result : undefined;
  const details = isRecord(resRec?.details) ? resRec.details : undefined;
  const path =
    asString(argRec?.path) ??
    asString(argRec?.file_path) ??
    asString(details?.path);
  if (!path) return undefined;
  const unified = asString(details?.diff);
  const oldText = asString(argRec?.oldText) ?? asString(argRec?.old_string);
  const newText =
    asString(argRec?.newText) ??
    asString(argRec?.new_string) ??
    asString(argRec?.content);
  return {
    path,
    ...(oldText !== undefined ? { oldText } : {}),
    ...(newText !== undefined ? { newText } : {}),
    ...(unified !== undefined ? { unified } : {}),
  };
}

export function parsePiForkTarget(input: DriverStartInput): {
  sessionArg?: string;
  forkEntryId?: string;
  lookupForkMessage?: boolean;
} {
  const forkRef = input.forkFromExternalSessionId;
  if (!forkRef) return { sessionArg: input.externalSessionId };
  const hashIdx = forkRef.indexOf("#");
  if (hashIdx > 0) {
    return {
      sessionArg: forkRef.slice(0, hashIdx),
      forkEntryId: forkRef.slice(hashIdx + 1),
    };
  }
  if (input.externalSessionId) {
    return { sessionArg: input.externalSessionId, forkEntryId: forkRef };
  }
  if (forkRef.endsWith(".jsonl") || forkRef.includes("/")) {
    return { sessionArg: forkRef, lookupForkMessage: true };
  }
  return { forkEntryId: forkRef };
}

export function extractPiModelFromState(
  data: Record<string, unknown>,
): string | undefined {
  if (typeof data.model === "string") return data.model;
  if (isRecord(data.model)) {
    const id = asString(data.model.id);
    const provider = asString(data.model.provider);
    return id && provider ? `${provider}/${id}` : id;
  }
  return undefined;
}

export function extractPiMessageText(message: unknown): string | undefined {
  if (!isRecord(message)) return undefined;
  const { content } = message;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const texts: string[] = [];
  for (const part of content) {
    if (
      isRecord(part) &&
      part.type === "text" &&
      typeof part.text === "string"
    ) {
      texts.push(part.text);
    }
  }
  return texts.length > 0 ? texts.join("") : undefined;
}

export function extractPiMessageUsage(
  message: unknown,
  model: string | undefined,
  ts: number,
): BgAgentEvent | undefined {
  if (!isRecord(message) || !isRecord(message.usage)) return undefined;
  const u = message.usage;
  const inputTokens = asNumber(u.input) ?? asNumber(u.inputTokens);
  const outputTokens = asNumber(u.output) ?? asNumber(u.outputTokens);
  const cacheRead = asNumber(u.cacheRead);
  const cacheWrite = asNumber(u.cacheWrite);
  const cachedTokens =
    cacheRead !== undefined || cacheWrite !== undefined
      ? (cacheRead ?? 0) + (cacheWrite ?? 0)
      : asNumber(u.cachedTokens);
  const costObj = isRecord(u.cost) ? u.cost : undefined;
  const costTotal = asNumber(costObj?.total) ?? asNumber(u.costUsd);
  const costUsdMicros =
    costTotal !== undefined ? Math.round(costTotal * 1_000_000) : undefined;
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedTokens === undefined &&
    costUsdMicros === undefined
  ) {
    return undefined;
  }
  return {
    type: "usage",
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(costUsdMicros !== undefined ? { costUsdMicros } : {}),
    ...(model ? { model } : {}),
    ts,
  };
}

export function handlePiExtensionUiRequest(
  session: PiSession,
  msg: Record<string, unknown>,
  ts: number,
): void {
  const method = asString(msg.method);
  const id = asString(msg.id);
  if (method && FIRE_AND_FORGET_UI_METHODS.has(method)) {
    const label =
      asString(msg.message) ?? asString(msg.statusText) ?? asString(msg.title);
    if (label)
      session.onEvent({ type: "status", status: "running", label, ts });
    return;
  }
  if (!id) return;

  if (method === "confirm") {
    const title = asString(msg.title) ?? "Confirm extension action";
    const message = asString(msg.message);
    session.pendingUiRequests.set(id, { id, method: "confirm" });
    session.onEvent({
      type: "status",
      status: "waiting_permission",
      label: title,
      ts,
    });
    session.onEvent({
      type: "permission.requested",
      requestId: id,
      toolName: "extension_confirm",
      kind: "other",
      title: message ? `${title}: ${message}` : title,
      rawInput: msg,
      options: [
        { id: "confirm", label: "Confirm", kind: "allow_once" },
        { id: "deny", label: "Deny", kind: "deny" },
      ],
      ts,
    });
    return;
  }

  if (method === "select") {
    const title = asString(msg.title) ?? "Select an option";
    const rawOptions = Array.isArray(msg.options) ? msg.options : [];
    const choices = rawOptions.map((opt) =>
      isRecord(opt)
        ? (asString(opt.label) ?? asString(opt.value) ?? String(opt))
        : String(opt),
    );
    session.pendingUiRequests.set(id, {
      id,
      method: "select",
      options: choices,
    });
    session.onEvent({
      type: "status",
      status: "waiting_input",
      label: title,
      ts,
    });
    session.onEvent({
      type: "input.requested",
      requestId: id,
      prompt: title,
      choices,
      inputKind: "select",
      ts,
    });
    return;
  }

  if (method === "input" || method === "editor") {
    const title = asString(msg.title) ?? "Input requested";
    const extra = asString(msg.placeholder) ?? asString(msg.prefill);
    session.pendingUiRequests.set(id, { id, method });
    session.onEvent({
      type: "status",
      status: "waiting_input",
      label: title,
      ts,
    });
    session.onEvent({
      type: "input.requested",
      requestId: id,
      prompt: extra ? `${title} (${extra})` : title,
      inputKind: "text",
      ts,
    });
  }
}

function takePendingUi(
  session: PiSession,
  requestId: string,
): PendingPiExtensionUiRequest {
  const pending = session.pendingUiRequests.get(requestId);
  if (!pending) {
    throw new Error(
      `No pending Pi extension UI request found for id "${requestId}"`,
    );
  }
  session.pendingUiRequests.delete(requestId);
  return pending;
}

function replyUi(
  session: PiSession,
  id: string,
  body: Record<string, unknown>,
): void {
  writeJsonLineToSubprocess(
    session.proc,
    { type: "extension_ui_response", id, ...body },
    "Pi RPC",
  );
  session.onEvent({ type: "status", status: "running", ts: Date.now() });
}

export function sendPiPermissionUiResponse(
  session: PiSession,
  requestId: string,
  reply: PermissionReply,
): void {
  const pending = takePendingUi(session, requestId);
  if (reply.decision === "cancel") {
    replyUi(session, requestId, { cancelled: true });
  } else if (pending.method === "confirm") {
    const confirmed =
      reply.decision === "allow_once" ||
      reply.decision === "allow_session" ||
      reply.decision === "allow_always";
    replyUi(session, requestId, { confirmed });
  } else if (reply.decision === "deny") {
    replyUi(session, requestId, { cancelled: true });
  } else {
    const value = reply.optionId ?? reply.note ?? pending.options?.[0] ?? "";
    replyUi(session, requestId, { value });
  }
}

export function sendPiInputUiResponse(
  session: PiSession,
  requestId: string,
  answer: string,
): void {
  const pending = takePendingUi(session, requestId);
  if (pending.method === "confirm") {
    const normalized = answer.trim().toLowerCase();
    replyUi(
      session,
      requestId,
      normalized === "cancel"
        ? { cancelled: true }
        : { confirmed: CONFIRM_YES_VALUES.has(normalized) },
    );
  } else {
    replyUi(session, requestId, { value: answer });
  }
}
