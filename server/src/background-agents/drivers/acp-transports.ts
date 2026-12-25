import { buildRemoteHeaders, readHttpErrorBody } from "./shared/http-utils";
import { isRecord } from "./shared/json-utils";
import {
  bindAbortSignal,
  spawnPipedSubprocess,
  terminateSubprocess,
} from "./shared/process-utils";
import {
  readSseStream,
  readStrictLfLines,
  type SseEventFrame,
} from "./shared/stream-utils";
import type { DriverConnectionContext } from "./types";

export { readSseStream, type SseEventFrame };

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcMessage {
  jsonrpc?: "2.0";
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export interface AcpTransportCloseInfo {
  code: number | null;
  stderr?: string;
}

export interface AcpTransport {
  readonly kind:
    | "local_stdio"
    | "sandbox_exec"
    | "desktop_outbox"
    | "remote_http";
  send(message: JsonRpcMessage): Promise<void>;
  onMessage(handler: (message: JsonRpcMessage) => void): () => void;
  onError(handler: (error: Error) => void): () => void;
  onClose(handler: (info: AcpTransportCloseInfo) => void): () => void;
  close(): Promise<void>;
}

class TransportEmitter {
  protected readonly messageHandlers = new Set<(m: JsonRpcMessage) => void>();
  protected readonly errorHandlers = new Set<(e: Error) => void>();
  protected readonly closeHandlers = new Set<
    (info: AcpTransportCloseInfo) => void
  >();
  protected closed = false;

  onMessage(handler: (message: JsonRpcMessage) => void): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onError(handler: (error: Error) => void): () => void {
    this.errorHandlers.add(handler);
    return () => this.errorHandlers.delete(handler);
  }

  onClose(handler: (info: AcpTransportCloseInfo) => void): () => void {
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }

  protected emitMessage(msg: JsonRpcMessage): void {
    for (const handler of this.messageHandlers) {
      handler(msg);
    }
  }

  protected emitError(err: Error): void {
    for (const handler of this.errorHandlers) {
      handler(err);
    }
  }

  protected emitClose(info: AcpTransportCloseInfo): void {
    if (this.closed) return;
    this.closed = true;
    for (const handler of this.closeHandlers) {
      handler(info);
    }
  }
}

export interface LocalSubprocessTransportOptions {
  command: string;
  args: readonly string[];
  cwd?: string;
  env: Record<string, string>;
  signal?: AbortSignal;
  closeGraceMs?: number;
  kindOverride?: "local_stdio" | "sandbox_exec";
}

/**
 * Bun.spawn stdio NDJSON transport for local ACP binaries (and base transport for `docker exec -i`).
 * Drains stdout & stderr completely before emitting `onClose` so trailing JSON-RPC frames are never dropped.
 */
export class LocalSubprocessTransport
  extends TransportEmitter
  implements AcpTransport
{
  readonly kind: "local_stdio" | "sandbox_exec";
  private readonly proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  private readonly closeGraceMs: number;
  private readonly abortCleanup?: () => void;
  private stderrTail = "";
  private closePromise: Promise<void> | null = null;

  constructor(options: LocalSubprocessTransportOptions) {
    super();
    this.kind = options.kindOverride ?? "local_stdio";
    this.closeGraceMs = options.closeGraceMs ?? 500;

    const { proc, stderrPromise } = spawnPipedSubprocess({
      argv: [options.command, ...options.args],
      cwd: options.cwd,
      env: options.env,
    });
    this.proc = proc;

    const stderrDone = stderrPromise.then((tail) => {
      this.stderrTail = tail;
    });

    const stdoutDone = readStrictLfLines(
      this.proc.stdout,
      (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const parsed = JSON.parse(trimmed) as JsonRpcMessage;
          this.emitMessage(parsed);
        } catch (error) {
          this.emitError(
            new Error(
              `Malformed ACP JSON-RPC line: ${
                error instanceof Error ? error.message : String(error)
              }`,
            ),
          );
        }
      },
      { ignoreReadErrors: false },
    ).catch((error) => {
      if (!this.closed) {
        this.emitError(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    });

    void Promise.allSettled([stdoutDone, stderrDone, this.proc.exited]).then(
      ([, , exitRes]) => {
        const code = exitRes.status === "fulfilled" ? exitRes.value : null;
        this.abortCleanup?.();
        this.emitClose({
          code,
          stderr: this.stderrTail.trim() || undefined,
        });
      },
    );

    if (options.signal) {
      this.abortCleanup = bindAbortSignal(options.signal, () => {
        void this.close();
      });
    }
  }

  async send(message: JsonRpcMessage): Promise<void> {
    if (this.closed) {
      throw new Error(
        "Cannot send ACP message on closed subprocess transport.",
      );
    }
    const payload = `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`;
    this.proc.stdin.write(payload);
    await this.proc.stdin.flush();
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = this.performClose();
    return this.closePromise;
  }

  private async performClose(): Promise<void> {
    this.abortCleanup?.();
    try {
      await terminateSubprocess(this.proc, {
        signal: "SIGTERM",
        graceMs: this.closeGraceMs,
        closeStdin: true,
        stdinGraceMs: 150,
      });
    } finally {
      this.emitClose({
        code: this.proc.exitCode,
        stderr: this.stderrTail.trim() || undefined,
      });
    }
  }
}

const CONTAINER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

export interface SandboxExecStdioTransportOptions {
  containerId: string;
  command: string;
  args: readonly string[];
  cwd?: string;
  env: Record<string, string>;
  dockerBinary?: string;
  dockerEnv?: Record<string, string>;
  signal?: AbortSignal;
  closeGraceMs?: number;
}

/**
 * Runs ACP v1 over stdio inside an isolated container via `docker exec -i`.
 * Only passes explicitly stripped safe env vars using `-e KEY=VAL`.
 */
export class SandboxExecStdioTransport extends LocalSubprocessTransport {
  constructor(options: SandboxExecStdioTransportOptions) {
    if (!CONTAINER_ID_RE.test(options.containerId)) {
      throw new Error(
        `Invalid sandbox containerId "${options.containerId}": must match ${CONTAINER_ID_RE.source}`,
      );
    }

    const dockerArgs: string[] = ["exec", "-i"];
    if (options.cwd) {
      dockerArgs.push("-w", options.cwd);
    }
    for (const [key, value] of Object.entries(options.env)) {
      dockerArgs.push("-e", `${key}=${value}`);
    }
    dockerArgs.push(options.containerId, options.command, ...options.args);

    const hostEnv: Record<string, string> = options.dockerEnv ?? {};
    if (!options.dockerEnv) {
      for (const k of ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONFIG"]) {
        const v = process.env[k];
        if (typeof v === "string") hostEnv[k] = v;
      }
    }

    super({
      command: options.dockerBinary ?? "docker",
      args: dockerArgs,
      env: hostEnv,
      signal: options.signal,
      closeGraceMs: options.closeGraceMs,
      kindOverride: "sandbox_exec",
    });
  }
}

export interface DesktopOutboxTransportOptions {
  connectionId: string;
  sessionId?: string | null;
  runId?: string | null;
  desktopBridge: NonNullable<DriverConnectionContext["desktopBridge"]>;
  commandTtlMs?: number;
  signal?: AbortSignal;
}

function mapRpcMethodToDesktopOp(message: JsonRpcMessage): string {
  if (!message.method) {
    // Client -> agent JSON-RPC response (e.g. reply to session/request_permission)
    return "permission_reply";
  }
  switch (message.method) {
    case "initialize":
    case "authenticate":
      return "probe";
    case "session/cancel":
      return "cancel";
    default:
      return "start_run";
  }
}

function isJsonRpcLike(value: unknown): value is JsonRpcMessage {
  if (!isRecord(value)) return false;
  return (
    value.jsonrpc === "2.0" ||
    "method" in value ||
    ("id" in value && ("result" in value || "error" in value))
  );
}

/**
 * Delegates ACP JSON-RPC frames across the Postgres-backed `desktopBridge` outbox
 * (`background_agent_host_commands`) so desktop sessions survive server restarts.
 */
export class DesktopOutboxTransport
  extends TransportEmitter
  implements AcpTransport
{
  readonly kind = "desktop_outbox" as const;
  private readonly options: DesktopOutboxTransportOptions;
  private readonly controller = new AbortController();
  private readonly abortCleanup?: () => void;

  constructor(options: DesktopOutboxTransportOptions) {
    super();
    this.options = options;

    if (options.signal) {
      this.abortCleanup = bindAbortSignal(options.signal, () => {
        void this.close();
      });
    }
  }

  async send(message: JsonRpcMessage): Promise<void> {
    if (this.closed) {
      throw new Error("Cannot send ACP message on closed desktop transport.");
    }
    const rpc: JsonRpcMessage = { jsonrpc: "2.0", ...message };
    const op = mapRpcMethodToDesktopOp(rpc);
    const ttlMs = this.options.commandTtlMs ?? 60_000;

    const { commandId } = await this.options.desktopBridge.enqueueCommand({
      connectionId: this.options.connectionId,
      sessionId: this.options.sessionId ?? null,
      runId: this.options.runId ?? null,
      op,
      payload: { rpc },
      expiresAt: new Date(Date.now() + ttlMs),
    });

    const outcome = await this.options.desktopBridge.awaitCommandResult(
      commandId,
      this.controller.signal,
    );

    if (this.closed) return;

    if (!outcome.ok) {
      if (rpc.id !== undefined) {
        this.emitMessage({
          jsonrpc: "2.0",
          id: rpc.id,
          error: {
            code: -32000,
            message: outcome.error ?? "Desktop host command failed",
          },
        });
      } else {
        this.emitError(
          new Error(outcome.error ?? "Desktop host command failed"),
        );
      }
      return;
    }

    const res = outcome.result;
    if (isRecord(res)) {
      if (Array.isArray(res.events)) {
        for (const ev of res.events) {
          if (isJsonRpcLike(ev)) this.emitMessage(ev);
        }
      }
      if (isJsonRpcLike(res.response)) {
        this.emitMessage(res.response);
        return;
      }
      if (isJsonRpcLike(res)) {
        this.emitMessage(res);
        return;
      }
    }

    if (rpc.id !== undefined && rpc.method) {
      this.emitMessage({
        jsonrpc: "2.0",
        id: rpc.id,
        result: res ?? {},
      });
    }
  }

  async close(): Promise<void> {
    this.abortCleanup?.();
    this.controller.abort();
    this.emitClose({ code: 0 });
  }
}

export interface AcpRemoteHttpTransportOptions {
  endpointUrl: string;
  fetchFn?: typeof fetch;
  authToken?: string | null;
  customHeaders?: Record<string, string>;
  signal?: AbortSignal;
}

/**
 * Forward-compatible ACP v2 Streamable HTTP transport (JSON-RPC over HTTP POST returning either
 * `application/json` or incremental `text/event-stream`, preserving session affinity headers).
 */
export class AcpRemoteHttpTransport
  extends TransportEmitter
  implements AcpTransport
{
  readonly kind = "remote_http" as const;
  private readonly endpointUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly authToken?: string | null;
  private readonly customHeaders: Record<string, string>;
  private readonly activeControllers = new Set<AbortController>();
  private readonly abortCleanup?: () => void;
  private remoteSessionId: string | undefined;

  constructor(options: AcpRemoteHttpTransportOptions) {
    super();
    this.endpointUrl = options.endpointUrl;
    this.fetchFn = options.fetchFn ?? fetch;
    this.authToken = options.authToken;
    this.customHeaders = { ...(options.customHeaders ?? {}) };

    if (options.signal) {
      this.abortCleanup = bindAbortSignal(options.signal, () => {
        void this.close();
      });
    }
  }

  async send(message: JsonRpcMessage): Promise<void> {
    if (this.closed) {
      throw new Error(
        "Cannot send ACP message on closed remote HTTP transport.",
      );
    }
    const rpc: JsonRpcMessage = { jsonrpc: "2.0", ...message };
    const reqController = new AbortController();
    this.activeControllers.add(reqController);

    const headers = buildRemoteHeaders({
      customHeaders: this.customHeaders,
      bearerToken: this.authToken,
      extra: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(this.remoteSessionId
          ? { "Acp-Session-Id": this.remoteSessionId }
          : {}),
      },
    });

    try {
      const response = await this.fetchFn(this.endpointUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(rpc),
        signal: reqController.signal,
      });

      const returnedSession =
        response.headers.get("acp-session-id") ??
        response.headers.get("mcp-session-id");
      if (returnedSession) {
        this.remoteSessionId = returnedSession;
      }

      if (response.status === 202 || response.status === 204) {
        return;
      }

      if (!response.ok) {
        const errText = await readHttpErrorBody(response, 200);
        const summary = `ACP remote HTTP ${response.status}${errText ? `: ${errText}` : ""}`;
        if (rpc.id !== undefined) {
          this.emitMessage({
            jsonrpc: "2.0",
            id: rpc.id,
            error: {
              code:
                response.status === 401 || response.status === 403
                  ? -32000
                  : -32001,
              message: summary,
            },
          });
        } else {
          this.emitError(new Error(summary));
        }
        return;
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream") && response.body) {
        await readSseStream(
          response.body,
          (frame) => {
            if (!frame.data.trim()) return;
            try {
              const parsed = JSON.parse(frame.data) as JsonRpcMessage;
              this.emitMessage(parsed);
            } catch (error) {
              this.emitError(
                new Error(
                  `Invalid JSON-RPC frame in remote ACP SSE: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                ),
              );
            }
          },
          reqController.signal,
        );
        return;
      }

      const text = (await response.text()).trim();
      if (!text) return;
      const parsed = JSON.parse(text) as JsonRpcMessage | JsonRpcMessage[];
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          this.emitMessage(item);
        }
      } else {
        this.emitMessage(parsed);
      }
    } catch (error) {
      if (reqController.signal.aborted || this.closed) return;
      const err = error instanceof Error ? error : new Error(String(error));
      if (rpc.id !== undefined) {
        this.emitMessage({
          jsonrpc: "2.0",
          id: rpc.id,
          error: { code: -32001, message: err.message },
        });
      } else {
        this.emitError(err);
      }
    } finally {
      this.activeControllers.delete(reqController);
    }
  }

  async close(): Promise<void> {
    this.abortCleanup?.();
    for (const ctrl of this.activeControllers) {
      ctrl.abort();
    }
    this.activeControllers.clear();
    this.emitClose({ code: 0 });
  }
}
