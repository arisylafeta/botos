import type { DriverConnectionContext } from "./types";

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

export interface SseEventFrame {
  event?: string;
  id?: string;
  data: string;
}

/**
 * Incremental Server-Sent Events (SSE) parser supporting multi-line `data:` blocks,
 * optional `event:` and `id:` fields, CRLF/LF line endings, and clean EOF flushing.
 */
export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (frame: SseEventFrame) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName: string | undefined;
  let eventId: string | undefined;
  let dataLines: string[] = [];

  const flush = () => {
    if (dataLines.length === 0) {
      eventName = undefined;
      eventId = undefined;
      return;
    }
    const frame: SseEventFrame = {
      ...(eventName ? { event: eventName } : {}),
      ...(eventId ? { id: eventId } : {}),
      data: dataLines.join("\n"),
    };
    eventName = undefined;
    eventId = undefined;
    dataLines = [];
    onEvent(frame);
  };

  const processLine = (line: string) => {
    if (line === "") {
      flush();
      return;
    }
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "data") {
      dataLines.push(value);
    } else if (field === "event") {
      eventName = value;
    } else if (field === "id") {
      eventId = value;
    }
  };

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        processLine(line);
        newline = buffer.indexOf("\n");
      }
    }
    const tail = (buffer + decoder.decode()).replace(/\r$/, "");
    if (tail.length > 0) {
      processLine(tail);
    }
    flush();
  } finally {
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
    reader.releaseLock();
  }
}

const MAX_STDERR_BYTES = 16_384;

function appendBounded(current: string, chunk: string): string {
  const combined = current + chunk;
  if (combined.length <= MAX_STDERR_BYTES) return combined;
  return combined.slice(combined.length - MAX_STDERR_BYTES);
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
  private readonly signal?: AbortSignal;
  private readonly onAbort?: () => void;
  private stderrTail = "";
  private closePromise: Promise<void> | null = null;

  constructor(options: LocalSubprocessTransportOptions) {
    super();
    this.kind = options.kindOverride ?? "local_stdio";
    this.closeGraceMs = options.closeGraceMs ?? 500;
    this.signal = options.signal;

    this.proc = Bun.spawn([options.command, ...options.args], {
      cwd: options.cwd,
      env: options.env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    const stdoutDone = this.pumpStdout(this.proc.stdout);
    const stderrDone = this.pumpStderr(this.proc.stderr);

    void Promise.allSettled([stdoutDone, stderrDone, this.proc.exited]).then(
      ([, , exitRes]) => {
        const code = exitRes.status === "fulfilled" ? exitRes.value : null;
        this.detachAbortListener();
        this.emitClose({
          code,
          stderr: this.stderrTail.trim() || undefined,
        });
      },
    );

    if (this.signal) {
      const abortHandler = () => {
        void this.close();
      };
      this.onAbort = abortHandler;
      if (this.signal.aborted) {
        void this.close();
      } else {
        this.signal.addEventListener("abort", abortHandler, { once: true });
      }
    }
  }

  private detachAbortListener(): void {
    if (this.signal && this.onAbort) {
      this.signal.removeEventListener("abort", this.onAbort);
    }
  }

  private async pumpStdout(stream: ReadableStream<Uint8Array>): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const handleLine = (line: string) => {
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
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline !== -1) {
          const line = buffer.slice(0, newline).replace(/\r$/, "");
          buffer = buffer.slice(newline + 1);
          handleLine(line);
          newline = buffer.indexOf("\n");
        }
      }
      const tail = (buffer + decoder.decode()).replace(/\r$/, "");
      if (tail.trim()) handleLine(tail);
    } catch (error) {
      if (!this.closed) {
        this.emitError(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    } finally {
      reader.releaseLock();
    }
  }

  private async pumpStderr(stream: ReadableStream<Uint8Array>): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        this.stderrTail = appendBounded(
          this.stderrTail,
          decoder.decode(value, { stream: true }),
        );
      }
      this.stderrTail = appendBounded(this.stderrTail, decoder.decode());
    } catch {
      // Ignore stderr stream close races on subprocess shutdown.
    } finally {
      reader.releaseLock();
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
    this.detachAbortListener();
    try {
      this.proc.stdin.end();
    } catch {
      // stdin already closed
    }

    let killTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const exitedQuickly = await Promise.race([
        this.proc.exited.then(() => true),
        new Promise<boolean>((resolve) => {
          killTimer = setTimeout(() => resolve(false), 150);
        }),
      ]);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }

      if (!exitedQuickly) {
        try {
          this.proc.kill("SIGTERM");
        } catch {
          // Process already exited
        }
        const exitedAfterTerm = await Promise.race([
          this.proc.exited.then(() => true),
          new Promise<boolean>((resolve) => {
            killTimer = setTimeout(() => resolve(false), this.closeGraceMs);
          }),
        ]);
        if (killTimer) {
          clearTimeout(killTimer);
          killTimer = undefined;
        }
        if (!exitedAfterTerm) {
          try {
            this.proc.kill("SIGKILL");
          } catch {
            // Process already exited
          }
          await this.proc.exited.catch(() => {});
        }
      }
    } finally {
      if (killTimer) clearTimeout(killTimer);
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
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.jsonrpc === "2.0" ||
    "method" in obj ||
    ("id" in obj && ("result" in obj || "error" in obj))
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
  private readonly onExternalAbort?: () => void;

  constructor(options: DesktopOutboxTransportOptions) {
    super();
    this.options = options;

    if (options.signal) {
      const abortHandler = () => {
        void this.close();
      };
      this.onExternalAbort = abortHandler;
      if (options.signal.aborted) {
        this.controller.abort();
      } else {
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }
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
    if (res && typeof res === "object" && !Array.isArray(res)) {
      const rec = res as Record<string, unknown>;
      if (Array.isArray(rec.events)) {
        for (const ev of rec.events) {
          if (isJsonRpcLike(ev)) this.emitMessage(ev);
        }
      }
      if (isJsonRpcLike(rec.response)) {
        this.emitMessage(rec.response);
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
    if (this.options.signal && this.onExternalAbort) {
      this.options.signal.removeEventListener("abort", this.onExternalAbort);
    }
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
  private readonly externalSignal?: AbortSignal;
  private readonly onExternalAbort?: () => void;
  private remoteSessionId: string | undefined;

  constructor(options: AcpRemoteHttpTransportOptions) {
    super();
    this.endpointUrl = options.endpointUrl;
    this.fetchFn = options.fetchFn ?? fetch;
    this.authToken = options.authToken;
    this.customHeaders = { ...(options.customHeaders ?? {}) };
    this.externalSignal = options.signal;

    if (this.externalSignal) {
      const abortHandler = () => {
        void this.close();
      };
      this.onExternalAbort = abortHandler;
      if (this.externalSignal.aborted) {
        void this.close();
      } else {
        this.externalSignal.addEventListener("abort", abortHandler, {
          once: true,
        });
      }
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

    const headers: Record<string, string> = {
      ...this.customHeaders,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (this.authToken) {
      headers.Authorization = `Bearer ${this.authToken}`;
    }
    if (this.remoteSessionId) {
      headers["Acp-Session-Id"] = this.remoteSessionId;
    }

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
        const errText = await response.text().catch(() => "");
        const summary = `ACP remote HTTP ${response.status}${errText ? `: ${errText.slice(0, 200)}` : ""}`;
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
    if (this.externalSignal && this.onExternalAbort) {
      this.externalSignal.removeEventListener("abort", this.onExternalAbort);
    }
    for (const ctrl of this.activeControllers) {
      ctrl.abort();
    }
    this.activeControllers.clear();
    this.emitClose({ code: 0 });
  }
}
