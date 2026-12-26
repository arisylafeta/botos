import {
  extractDiffFromContent,
  mapPermissionOptionKind,
  mapToolKindToPermissionKind,
  normalizeAcpUpdate,
} from "../acp-normalizer";
import {
  ACP_ERROR_METHOD_NOT_FOUND,
  ACP_ERROR_SESSION_NOT_FOUND,
  type AcpPermissionOption,
  AcpRpcError,
} from "../acp-rpc";
import { asString, errorMessage, isRecord } from "../shared/json-utils";
import type { BgAgentEvent, PermissionReply } from "../types";
import type { ActiveAcpSession } from "./transport-factory";

const PROMPT_RPC_TIMEOUT_MS = 24 * 60 * 60 * 1000;

export function emitAcpTerminalOnce(
  session: ActiveAcpSession,
  event: Extract<BgAgentEvent, { type: "run.terminal" }>,
): void {
  if (session.terminalEmitted) return;
  session.terminalEmitted = true;
  session.turnActive = false;
  session.onEvent(event);
}

export async function cancelPendingAcpPermissions(
  session: ActiveAcpSession,
): Promise<void> {
  for (const [reqId, pending] of session.pendingPermissions) {
    session.pendingPermissions.delete(reqId);
    await session.client
      .respond(pending.rpcId, { outcome: { outcome: "cancelled" } })
      .catch(() => {});
  }
}

export function resolveAcpPermissionOptionId(
  options: readonly AcpPermissionOption[],
  reply: PermissionReply,
): string | undefined {
  if (reply.optionId) return reply.optionId;
  const findByKinds = (...kinds: string[]) =>
    options.find((o) => kinds.includes((o.kind ?? "").toLowerCase()));
  const matched =
    reply.decision === "allow_once"
      ? (findByKinds("allow_once") ?? findByKinds("allow_always"))
      : reply.decision === "allow_always" || reply.decision === "allow_session"
        ? (findByKinds("allow_always") ?? findByKinds("allow_once"))
        : findByKinds("reject_once", "reject_always", "deny");
  return matched?.optionId ?? matched?.id;
}

export function wireAcpSessionHandlers(
  session: ActiveAcpSession,
  onSessionClosed: (session: ActiveAcpSession) => void,
): void {
  session.client.onNotification((method, params) => {
    if (method !== "session/update" || session.replayingHistory) return;
    if (!isRecord(params)) return;
    const update = isRecord(params.update) ? params.update : params;
    for (const ev of normalizeAcpUpdate(update, Date.now())) {
      session.onEvent(ev);
    }
  });

  session.client.onServerRequest((rpcId, method, params) => {
    if (method !== "session/request_permission") {
      void session.client
        .respondError(
          rpcId,
          ACP_ERROR_METHOD_NOT_FOUND,
          `Unsupported ACP client method: ${method}`,
        )
        .catch(() => {});
      return;
    }

    const rec = isRecord(params) ? params : {};
    const toolCall = isRecord(rec.toolCall) ? rec.toolCall : {};
    const rawOptions: AcpPermissionOption[] = Array.isArray(rec.options)
      ? rec.options.filter(isRecord).map((o) => ({
          optionId: asString(o.optionId),
          id: asString(o.id),
          name: asString(o.name),
          label: asString(o.label),
          kind: asString(o.kind),
        }))
      : [];

    const requestId = `acp_perm_${String(rpcId)}`;
    session.pendingPermissions.set(requestId, { rpcId, options: rawOptions });

    const rawInput = toolCall.rawInput;
    const inputRec = isRecord(rawInput) ? rawInput : undefined;
    const command = asString(inputRec?.command) ?? asString(inputRec?.cmd);
    const locations = Array.isArray(toolCall.locations)
      ? toolCall.locations.filter(isRecord)
      : [];
    const filePath =
      asString(locations[0]?.path) ??
      asString(inputRec?.path) ??
      asString(inputRec?.file_path);
    const diffObj = extractDiffFromContent(toolCall.content);
    const diffStr =
      diffObj?.unified ??
      (diffObj
        ? `--- ${diffObj.path}\n${diffObj.oldText ?? ""}\n+++ ${diffObj.path}\n${diffObj.newText ?? ""}`
        : undefined);

    const ts = Date.now();
    const title = String(
      toolCall.title ?? toolCall.name ?? "Permission required",
    );
    session.onEvent({
      type: "status",
      status: "waiting_permission",
      label: title,
      ts,
    });
    session.onEvent({
      type: "permission.requested",
      requestId,
      toolName: String(toolCall.name ?? toolCall.title ?? "tool"),
      kind: mapToolKindToPermissionKind(
        asString(toolCall.kind),
        toolCall._meta ?? rec._meta,
      ),
      title,
      ...(command ? { command } : {}),
      ...(filePath ? { filePath } : {}),
      ...(diffStr ? { diff: diffStr } : {}),
      ...(rawInput !== undefined ? { rawInput } : {}),
      options: rawOptions.map((opt, idx) => ({
        id: String(opt.optionId ?? opt.id ?? `opt_${idx}`),
        label: String(
          opt.name ?? opt.label ?? opt.optionId ?? `Option ${idx + 1}`,
        ),
        kind: mapPermissionOptionKind(opt.kind),
      })),
      ts,
    });
  });

  session.client.onClose((info) => {
    if (!session.terminalEmitted && session.turnActive) {
      const ok = info.code === 0;
      emitAcpTerminalOnce(session, {
        type: "run.terminal",
        outcome: ok ? "completed" : "failed",
        ...(ok
          ? {}
          : {
              error:
                info.stderr ||
                `ACP process exited unexpectedly (code=${String(info.code)})`,
            }),
        ...(info.code !== null ? { exitCode: info.code } : {}),
        ts: Date.now(),
      });
    }
    session.abortCleanup?.();
    onSessionClosed(session);
  });
}

export function dispatchAcpPromptTurn(
  session: ActiveAcpSession,
  promptBlocks: Array<Record<string, unknown>>,
  retryCancelOnBusy = false,
): void {
  const gen = ++session.turnGeneration;
  session.turnActive = true;
  session.terminalEmitted = false;

  void session.client
    .request<Record<string, unknown>>(
      "session/prompt",
      { sessionId: session.externalSessionId, prompt: promptBlocks },
      PROMPT_RPC_TIMEOUT_MS,
    )
    .then((res) => {
      // Suppress terminal events for turns superseded or cancelled by steerRun.
      if (
        session.steerCancelGeneration === gen ||
        session.turnGeneration !== gen
      ) {
        return;
      }
      session.abortCleanup?.();
      const stopReason = String(res?.stopReason ?? "end_turn").toLowerCase();
      const outcome: "completed" | "cancelled" | "failed" =
        stopReason === "cancelled" || stopReason === "canceled"
          ? "cancelled"
          : stopReason === "error"
            ? "failed"
            : "completed";
      emitAcpTerminalOnce(session, {
        type: "run.terminal",
        outcome,
        ...(typeof res?.summary === "string" ? { summary: res.summary } : {}),
        ts: Date.now(),
      });
    })
    .catch((err) => {
      if (
        session.steerCancelGeneration === gen ||
        session.turnGeneration !== gen
      ) {
        return;
      }
      if (
        retryCancelOnBusy &&
        err instanceof AcpRpcError &&
        err.code !== ACP_ERROR_SESSION_NOT_FOUND
      ) {
        session.steerCancelGeneration = gen;
        void session.client
          .notify("session/cancel", { sessionId: session.externalSessionId })
          .then(() => {
            dispatchAcpPromptTurn(session, promptBlocks, false);
          })
          .catch((retryErr) => {
            session.abortCleanup?.();
            emitAcpTerminalOnce(session, {
              type: "run.terminal",
              outcome: "failed",
              error: errorMessage(retryErr),
              ts: Date.now(),
            });
          });
        return;
      }
      session.abortCleanup?.();
      const isCancelled = Boolean(session.activeSignal?.aborted);
      emitAcpTerminalOnce(session, {
        type: "run.terminal",
        outcome: isCancelled ? "cancelled" : "failed",
        ...(isCancelled ? {} : { error: errorMessage(err) }),
        ts: Date.now(),
      });
    });
}
