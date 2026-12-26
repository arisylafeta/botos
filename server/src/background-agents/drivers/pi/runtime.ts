import { buildSafeChildEnv } from "../env-guard";
import { handlePiIncomingLine } from "../pi-protocol";
import { asString, errorMessage, isRecord } from "../shared/json-utils";
import {
  bindAbortSignal,
  resolveCommandParts,
  runQuickCommand,
  terminateSubprocess,
} from "../shared/process-utils";
import {
  readStrictLfLines,
  writeJsonLineToSubprocess,
} from "../shared/stream-utils";
import type {
  BgAgentEvent,
  DriverCapabilities,
  DriverConnectionContext,
  DriverProbeResult,
  DriverStartInput,
} from "../types";
import {
  extractPiModelFromState,
  type PiRpcResponse,
  type PiSession,
} from "./protocol-helpers";

const PI_EXTRA_SAFE_ENV_KEYS = [
  "PI_CODING_AGENT_DIR",
  "PI_CODING_AGENT_SESSION_DIR",
] as const;

export const PI_RPC_CAPABILITIES: DriverCapabilities = {
  streaming: true,
  nativeMidTurnSteer: true,
  sessionResume: true,
  sessionFork: true,
  gitWorktree: true,
  interactivePermissions: true,
  structuredDiffs: true,
  mcpInjection: false,
  httpPushHooks: false,
  pushWebhooks: false,
  costTelemetry: "exact",
  resumableWatchCursor: false,
  modes: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
};

export interface PiRpcDriverOptions {
  binary?: string;
  binaryArgs?: readonly string[];
  rpcTimeoutMs?: number;
  probeTimeoutMs?: number;
}

export function buildPiChildEnv(
  ctx: Pick<DriverConnectionContext, "authMode" | "commandConfig" | "secrets">,
  sourceEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  return buildSafeChildEnv(
    [...PI_EXTRA_SAFE_ENV_KEYS, ...(ctx.commandConfig?.envAllowlist ?? [])],
    undefined,
    ctx.authMode,
    sourceEnv,
  );
}

export function buildPiRpcArgv(
  ctx: DriverConnectionContext,
  input: DriverStartInput,
  sessionArg: string | undefined,
  options: PiRpcDriverOptions,
): string[] {
  const { command, prefixArgs } = resolveCommandParts(ctx, {
    binary: options.binary,
    binaryArgs: options.binaryArgs,
    fallbackBinary: "pi",
  });
  const argv = [command, ...prefixArgs];
  const flags: Array<readonly [string, ...string[]]> = [
    ["--mode", "rpc"],
    ["--no-themes"],
    ...(input.model ? ([["--model", input.model]] as const) : []),
    ...(input.effort ? ([["--thinking", input.effort]] as const) : []),
    ...(sessionArg ? ([["--session", sessionArg]] as const) : []),
  ];
  for (const flag of flags) {
    if (!prefixArgs.includes(flag[0])) argv.push(...flag);
  }
  return argv;
}

export async function probePiRpc(
  ctx: DriverConnectionContext,
  options: PiRpcDriverOptions,
): Promise<DriverProbeResult> {
  const { command, prefixArgs } = resolveCommandParts(ctx, {
    binary: options.binary,
    binaryArgs: options.binaryArgs,
    fallbackBinary: "pi",
  });
  const env = buildPiChildEnv(ctx);
  const timeoutMs = options.probeTimeoutMs ?? 5_000;
  const fail = (
    status: DriverProbeResult["status"],
    error: string,
    binaryPath?: string,
  ): DriverProbeResult => ({
    ok: false,
    status,
    ...(binaryPath ? { binaryPath } : {}),
    capabilities: PI_RPC_CAPABILITIES,
    error,
  });

  let versionOut: Awaited<ReturnType<typeof runQuickCommand>>;
  try {
    versionOut = await runQuickCommand(
      [command, ...prefixArgs, "--version"],
      env,
      timeoutMs,
    );
  } catch (err) {
    return fail("offline", errorMessage(err));
  }
  if (versionOut.timedOut) {
    return fail("offline", `Command timed out after ${timeoutMs}ms`);
  }
  if (versionOut.exitCode !== 0) {
    return fail(
      "error",
      versionOut.stderr ||
        versionOut.stdout ||
        `pi --version exited with code ${versionOut.exitCode}`,
      command,
    );
  }
  return {
    ok: true,
    status: "online",
    version: versionOut.stdout.split("\n")[0]?.trim() || undefined,
    binaryPath: command,
    capabilities: PI_RPC_CAPABILITIES,
  };
}

export function createPiSession(
  connectionId: string,
  input: DriverStartInput,
  proc: ReturnType<typeof Bun.spawn>,
  onEvent: (e: BgAgentEvent) => void,
): PiSession {
  return {
    connectionId,
    proc,
    externalSessionId: input.externalSessionId ?? input.sessionId,
    model: input.model,
    runId: input.runId,
    turnSettled: true,
    promptInFlight: false,
    cancelRequested: false,
    terminalEmitted: false,
    pendingRpcs: new Map(),
    pendingUiRequests: new Map(),
    toolArgsByCallId: new Map(),
    nextReqId: 1,
    onEvent,
    disposed: false,
  };
}

export function sendPiRpcCommand(
  session: PiSession,
  command: Record<string, unknown>,
  timeoutMs: number,
): Promise<PiRpcResponse> {
  if (session.disposed) {
    return Promise.reject(new Error("Pi RPC session is disposed"));
  }
  const id = `pi_req_${session.nextReqId++}`;
  const commandType = asString(command.type) ?? "unknown";
  return new Promise<PiRpcResponse>((resolve, reject) => {
    const timer = setTimeout(() => {
      session.pendingRpcs.delete(id);
      reject(
        new Error(`Pi RPC "${commandType}" timed out after ${timeoutMs}ms`),
      );
    }, timeoutMs);
    session.pendingRpcs.set(id, { resolve, reject, timer });
    try {
      writeJsonLineToSubprocess(session.proc, { ...command, id }, "Pi RPC");
    } catch (err) {
      clearTimeout(timer);
      session.pendingRpcs.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export async function initializePiSessionState(
  session: PiSession,
  input: DriverStartInput,
  forkTarget: { forkEntryId?: string; lookupForkMessage?: boolean },
  sendCommand: (command: Record<string, unknown>) => Promise<PiRpcResponse>,
): Promise<void> {
  if (input.forkFromExternalSessionId) {
    let entryId = forkTarget.forkEntryId;
    if (!entryId && forkTarget.lookupForkMessage) {
      const forkMsgs = await sendCommand({ type: "get_fork_messages" });
      if (forkMsgs.success && isRecord(forkMsgs.data)) {
        const msgs = Array.isArray(forkMsgs.data.messages)
          ? forkMsgs.data.messages
          : [];
        const lastMsg = msgs.at(-1);
        if (isRecord(lastMsg) && typeof lastMsg.entryId === "string") {
          entryId = lastMsg.entryId;
        }
      }
      entryId = entryId ?? input.forkFromExternalSessionId;
    }
    const forkRes = await sendCommand({
      type: "fork",
      entryId: entryId ?? input.forkFromExternalSessionId,
    });
    if (!forkRes.success) throw new Error(forkRes.error ?? "Pi fork failed");
  }

  const stateRes = await sendCommand({ type: "get_state" });
  if (stateRes.success && isRecord(stateRes.data)) {
    const stateSessionId = asString(stateRes.data.sessionId);
    if (stateSessionId) session.externalSessionId = stateSessionId;
    const sessionFile = asString(stateRes.data.sessionFile);
    if (sessionFile) session.sessionFilePath = sessionFile;
    const stateModel = extractPiModelFromState(stateRes.data);
    if (stateModel) session.model = stateModel;
  }
}

/**
 * Applies a successful `prompt` response disposition.
 * Returns `true` if handled synchronously by an extension (no `agent_settled` expected).
 */
export function handlePiPromptDisposition(
  session: PiSession,
  promptRes: PiRpcResponse,
  clearAbortOnHandled = false,
): boolean {
  const disposition = isRecord(promptRes.data)
    ? asString(promptRes.data.disposition)
    : undefined;
  if (disposition === "handled") {
    session.turnSettled = true;
    session.terminalEmitted = true;
    if (clearAbortOnHandled) {
      session.abortCleanup?.();
      session.abortCleanup = undefined;
    }
    const summary =
      (isRecord(promptRes.data)
        ? asString(promptRes.data.message)
        : undefined) ?? "Handled by Pi extension";
    const ts = Date.now();
    session.onEvent({
      type: "status",
      status: "completed",
      label: "handled",
      ts,
    });
    session.onEvent({
      type: "run.terminal",
      outcome: "completed",
      summary,
      structuredOutput: promptRes.data,
      ts,
    });
    return true;
  }

  session.turnSettled = false;
  session.terminalEmitted = false;
  session.onEvent({ type: "status", status: "running", ts: Date.now() });
  return false;
}

export function dispatchPiAbortCommands(
  session: PiSession,
  sendCommand: (command: Record<string, unknown>) => Promise<PiRpcResponse>,
  destroySession: () => Promise<void>,
): void {
  if (session.disposed || session.turnSettled) return;
  // Mirror Pi TUI Escape semantics: clear_queue first, then abort.
  void sendCommand({ type: "clear_queue" })
    .catch(() => {})
    .finally(() => {
      if (!session.disposed && !session.turnSettled) {
        void sendCommand({ type: "abort" }).catch(() => {
          void destroySession();
        });
      }
    });
}

export function attachPiAbortListener(
  session: PiSession,
  signal: AbortSignal,
  dispatchAbort: () => void,
): void {
  session.abortCleanup?.();
  session.abortCleanup = bindAbortSignal(signal, () => {
    session.cancelRequested = true;
    if (!session.disposed && !session.promptInFlight && !session.turnSettled) {
      dispatchAbort();
    }
  });
}

function rejectPendingPiRpcs(session: PiSession, reason: string): void {
  for (const [, pending] of session.pendingRpcs) {
    clearTimeout(pending.timer);
    pending.reject(new Error(reason));
  }
  session.pendingRpcs.clear();
  session.pendingUiRequests.clear();
  session.abortCleanup?.();
  session.abortCleanup = undefined;
}

export function attachPiStreamLoops(
  session: PiSession,
  stderrPromise: Promise<string>,
  onProcessExit: () => void,
): void {
  const stdout = session.proc.stdout;
  // Strict LF-only (\n) framing — never splits on \u2028 or \u2029.
  const stdoutDone =
    stdout && typeof stdout !== "number"
      ? readStrictLfLines(
          stdout,
          (line) => handlePiIncomingLine(session, line),
          { ignoreReadErrors: true },
        )
      : Promise.resolve();

  void Promise.all([stdoutDone, stderrPromise]).then(async ([, stderrText]) => {
    const exitCode = await session.proc.exited.catch(() => -1);
    const errMsg =
      stderrText.trim() ||
      `Pi RPC process exited unexpectedly with code ${exitCode}`;

    rejectPendingPiRpcs(session, errMsg);
    onProcessExit();

    if (!session.disposed && !session.turnSettled && !session.terminalEmitted) {
      session.turnSettled = true;
      session.terminalEmitted = true;
      const outcome = session.cancelRequested
        ? "cancelled"
        : session.lastAssistantText && exitCode === 0
          ? "completed"
          : "failed";
      const ts = Date.now();
      session.onEvent({ type: "status", status: outcome, ts });
      session.onEvent({
        type: "run.terminal",
        outcome,
        ...(outcome === "completed" && session.lastAssistantText
          ? { summary: session.lastAssistantText }
          : {}),
        ...(outcome === "failed" ? { error: session.lastError ?? errMsg } : {}),
        exitCode,
        ts,
      });
    }
    session.disposed = true;
  });
}

export async function destroyPiSession(session: PiSession): Promise<void> {
  session.disposed = true;
  rejectPendingPiRpcs(session, "Pi RPC session disposed");
  await terminateSubprocess(session.proc);
}
