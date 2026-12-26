import {
  type ClaudeSession,
  handleClaudeIncomingLine,
  type PendingClaudePermission,
} from "../claude-stream-parser";
import { bindAbortSignal, terminateSubprocess } from "../shared/process-utils";
import {
  readStrictLfLines,
  writeJsonLineToSubprocess,
} from "../shared/stream-utils";
import type { BgAgentEvent, DriverStartInput, PermissionReply } from "../types";

export function createClaudeSession(
  connectionId: string,
  input: DriverStartInput,
  proc: ReturnType<typeof Bun.spawn>,
  onEvent: (e: BgAgentEvent) => void,
): ClaudeSession {
  let resolveInit!: () => void;
  let rejectInit!: (err: unknown) => void;
  const initReady = new Promise<void>((resolve, reject) => {
    resolveInit = resolve;
    rejectInit = reject;
  });
  initReady.catch(() => {});

  const provisionalSessionId = input.externalSessionId ?? input.sessionId;
  return {
    connectionId,
    proc,
    provisionalSessionId,
    runId: input.runId,
    externalSessionId: provisionalSessionId,
    model: input.model,
    initReceived: false,
    initReady,
    resolveInit,
    rejectInit,
    turnActive: true,
    cancelRequested: false,
    steerInterruptPending: false,
    receivedPartialText: false,
    receivedPartialThought: false,
    seenToolCallIds: new Set(),
    toolNamesById: new Map(),
    turnSettledWaiters: [],
    pendingPermissions: new Map(),
    nextControlReqId: 1,
    onEvent,
    disposed: false,
  };
}

export function resetClaudeTurnState(session: ClaudeSession): void {
  session.turnActive = true;
  session.receivedPartialText = false;
  session.receivedPartialThought = false;
  session.seenToolCallIds.clear();
  session.lastAssistantText = undefined;
}

export function writeClaudeUserPrompt(
  session: ClaudeSession,
  prompt: string,
): void {
  writeJsonLineToSubprocess(
    session.proc,
    {
      type: "user",
      message: { role: "user", content: prompt },
      parent_tool_use_id: null,
      session_id: session.initReceived ? session.externalSessionId : "",
    },
    "Claude Code",
  );
}

export function sendClaudeInterruptFrame(session: ClaudeSession): void {
  writeJsonLineToSubprocess(
    session.proc,
    {
      type: "control_request",
      request_id: `ctrl_int_${session.nextControlReqId++}`,
      request: { subtype: "interrupt" },
    },
    "Claude Code",
  );
}

export function writeClaudePermissionResponse(
  session: ClaudeSession,
  pending: PendingClaudePermission,
  requestId: string,
  reply: PermissionReply,
): void {
  const isAllow =
    reply.decision === "allow_once" ||
    reply.decision === "allow_session" ||
    reply.decision === "allow_always";

  // Wire requirement: request_id MUST be nested inside `response`, never top-level.
  const innerDecision: Record<string, unknown> = isAllow
    ? {
        behavior: "allow",
        updatedInput:
          reply.updatedInput !== undefined
            ? reply.updatedInput
            : (pending.rawInput ?? {}),
        ...(reply.decision === "allow_always" &&
        pending.suggestions !== undefined
          ? { updatedPermissions: pending.suggestions }
          : {}),
      }
    : {
        behavior: "deny",
        message: reply.note ?? "Denied by user",
        interrupt: reply.decision === "cancel",
      };

  writeJsonLineToSubprocess(
    session.proc,
    {
      type: "control_response",
      response: {
        subtype: "success",
        request_id: requestId,
        response: innerDecision,
      },
    },
    "Claude Code",
  );
}

export async function waitForClaudeInit(
  session: ClaudeSession,
  timeoutMs?: number,
): Promise<void> {
  if (session.initReceived) return;
  if (timeoutMs === undefined) {
    await session.initReady;
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      session.initReady,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `Claude Code did not emit system:init within ${timeoutMs}ms`,
              ),
            ),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function waitForClaudeTurnSettled(
  session: ClaudeSession,
  timeoutMs: number,
): Promise<void> {
  if (!session.turnActive) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    session.turnSettledWaiters.push(done);
  });
}

function flushTurnSettledWaiters(session: ClaudeSession): void {
  for (const resolve of session.turnSettledWaiters.splice(0)) resolve();
}

export function attachClaudeAbortListener(
  session: ClaudeSession,
  signal: AbortSignal,
): void {
  session.abortCleanup?.();
  session.abortCleanup = bindAbortSignal(signal, () => {
    session.cancelRequested = true;
    if (!session.initReceived) {
      session.rejectInit(
        new DOMException("Run aborted before system:init", "AbortError"),
      );
      return;
    }
    if (!session.disposed && session.turnActive) {
      sendClaudeInterruptFrame(session);
    }
  });
}

export function attachClaudeStreamLoops(
  session: ClaudeSession,
  stderrPromise: Promise<string>,
  hooks: { onSessionIdBound: (sid: string) => void; onProcessExit: () => void },
): void {
  const stdout = session.proc.stdout;
  const stdoutDone =
    stdout && typeof stdout !== "number"
      ? readStrictLfLines(
          stdout,
          (line) =>
            handleClaudeIncomingLine(session, line, {
              onSessionIdBound: hooks.onSessionIdBound,
              onTurnSettled: () => flushTurnSettledWaiters(session),
            }),
          { ignoreReadErrors: true },
        )
      : Promise.resolve();

  void Promise.all([stdoutDone, stderrPromise]).then(async ([, stderrText]) => {
    const exitCode = await session.proc.exited.catch(() => -1);
    const errMsg =
      stderrText.trim() ||
      `Claude Code exited unexpectedly with code ${exitCode}`;

    if (!session.initReceived) session.rejectInit(new Error(errMsg));
    session.pendingPermissions.clear();
    session.abortCleanup?.();
    session.abortCleanup = undefined;
    flushTurnSettledWaiters(session);
    hooks.onProcessExit();

    if (!session.disposed && session.turnActive) {
      session.turnActive = false;
      const outcome = session.cancelRequested ? "cancelled" : "failed";
      const ts = Date.now();
      session.onEvent({ type: "status", status: outcome, ts });
      session.onEvent({
        type: "run.terminal",
        outcome,
        ...(outcome === "failed" ? { error: errMsg } : {}),
        exitCode,
        ts,
      });
    }
    session.disposed = true;
  });
}

export async function destroyClaudeSession(
  session: ClaudeSession,
  cleanup: () => void,
): Promise<void> {
  session.disposed = true;
  session.abortCleanup?.();
  session.abortCleanup = undefined;
  if (!session.initReceived) {
    session.rejectInit(new Error("Claude native session disposed"));
  }
  flushTurnSettledWaiters(session);
  session.pendingPermissions.clear();
  cleanup();
  await terminateSubprocess(session.proc);
}
