import {
  type AcpTransport,
  type AcpTransportCloseInfo,
  type JsonRpcErrorObject,
  type JsonRpcMessage,
  TransportEmitter,
} from "./acp/transport-base";
import { errorMessage } from "./shared/json-utils";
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

export {
  AcpRemoteHttpTransport,
  type AcpRemoteHttpTransportOptions,
  DesktopOutboxTransport,
  type DesktopOutboxTransportOptions,
} from "./acp/remote-transports";
export {
  type AcpTransport,
  type AcpTransportCloseInfo,
  type JsonRpcErrorObject,
  type JsonRpcMessage,
  readSseStream,
  type SseEventFrame,
};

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
          this.emitMessage(JSON.parse(trimmed) as JsonRpcMessage);
        } catch (error) {
          this.emitError(
            new Error(`Malformed ACP JSON-RPC line: ${errorMessage(error)}`),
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
    this.proc.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`,
    );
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
    if (options.cwd) dockerArgs.push("-w", options.cwd);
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
