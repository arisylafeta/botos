import type { DriverConnectionContext } from "../types";
import {
  DEFAULT_MAX_STDERR_BYTES,
  readBoundedTextStream,
} from "./stream-utils";

export interface SpawnPipedSubprocessOptions {
  argv: readonly string[];
  cwd?: string;
  env: Record<string, string>;
  maxStderrBytes?: number;
}

export interface PipedSubprocessHandle {
  proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  stderrPromise: Promise<string>;
}

/**
 * Spawns a child subprocess with piped stdin/stdout/stderr and bounded stderr capture.
 */
export function spawnPipedSubprocess(
  options: SpawnPipedSubprocessOptions,
): PipedSubprocessHandle {
  const proc = Bun.spawn([...options.argv], {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    env: options.env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderrPromise = readBoundedTextStream(
    proc.stderr,
    options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES,
  );
  return { proc, stderrPromise };
}

export interface TerminateSubprocessOptions {
  /** Signal sent before escalating to SIGKILL (default: "SIGTERM"). */
  signal?: NodeJS.Signals;
  /** Milliseconds to wait after `signal` before sending SIGKILL (default: 500). */
  graceMs?: number;
  /** Whether to close stdin before sending `signal` (default: true). */
  closeStdin?: boolean;
  /** Optional wait (ms) after closing stdin before sending `signal` (default: 0). */
  stdinGraceMs?: number;
}

/**
 * Deterministically terminates a child subprocess: optionally closes stdin, sends
 * `SIGTERM` (or configured signal), waits up to `graceMs`, and escalates to `SIGKILL`
 * while always clearing timers.
 */
export async function terminateSubprocess(
  proc: ReturnType<typeof Bun.spawn>,
  options: TerminateSubprocessOptions = {},
): Promise<void> {
  const {
    signal = "SIGTERM",
    graceMs = 500,
    closeStdin = true,
    stdinGraceMs = 0,
  } = options;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const waitExited = async (ms: number): Promise<boolean> => {
    const exited = await Promise.race([
      proc.exited.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
      }),
    ]);
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    return exited;
  };

  try {
    if (closeStdin) {
      try {
        const stdin = proc.stdin;
        if (stdin && typeof stdin !== "number") {
          stdin.end();
        }
      } catch {
        // Ignore already-closed stdin pipe
      }
      if (stdinGraceMs > 0) {
        const exitedAfterStdin = await waitExited(stdinGraceMs);
        if (exitedAfterStdin) return;
      }
    }

    try {
      proc.kill(signal);
    } catch {
      // Process already exited
    }

    const exitedAfterSignal = await waitExited(graceMs);
    if (!exitedAfterSignal) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Process already exited
      }
      await proc.exited.catch(() => {});
    }
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export interface QuickCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Runs a short read-only subprocess probe (e.g. `--version` or `auth status`) with
 * deterministic `SIGTERM` -> `SIGKILL` timeout cleanup.
 * Throws if spawning the binary itself fails (e.g. ENOENT).
 */
export async function runQuickCommand(
  argv: readonly string[],
  env: Record<string, string>,
  timeoutMs: number,
): Promise<QuickCommandResult> {
  const proc = Bun.spawn([...argv], {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timedOut = await Promise.race([
      proc.exited.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs);
      }),
    ]);

    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }

    if (timedOut) {
      await terminateSubprocess(proc, {
        signal: "SIGTERM",
        graceMs: 200,
        closeStdin: false,
      });
      return { exitCode: null, stdout: "", stderr: "", timedOut: true };
    }

    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text().catch(() => ""),
      new Response(proc.stderr).text().catch(() => ""),
    ]);

    return {
      exitCode: proc.exitCode,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
      timedOut: false,
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Resolves binary command + prefix arguments from `ctx.commandConfig` and driver defaults.
 */
export function resolveCommandParts(
  ctx: DriverConnectionContext,
  defaults: {
    binary?: string;
    binaryArgs?: readonly string[];
    fallbackBinary: string;
  },
): { command: string; prefixArgs: string[] } {
  const command =
    ctx.commandConfig?.command ?? defaults.binary ?? defaults.fallbackBinary;
  const prefixArgs = [
    ...(ctx.commandConfig?.args ?? defaults.binaryArgs ?? []),
  ];
  return { command, prefixArgs };
}

/**
 * Tracks live subprocesses per connectionId for clean teardown on `disposeConnection`.
 */
export class SubprocessRegistry {
  private readonly byConnection = new Map<
    string,
    Set<ReturnType<typeof Bun.spawn>>
  >();

  track(connectionId: string, proc: ReturnType<typeof Bun.spawn>): void {
    let set = this.byConnection.get(connectionId);
    if (!set) {
      set = new Set();
      this.byConnection.set(connectionId, set);
    }
    set.add(proc);
  }

  untrack(connectionId: string, proc: ReturnType<typeof Bun.spawn>): void {
    const set = this.byConnection.get(connectionId);
    if (!set) return;
    set.delete(proc);
    if (set.size === 0) {
      this.byConnection.delete(connectionId);
    }
  }

  async disposeConnection(
    connectionId: string,
    terminateOptions?: TerminateSubprocessOptions,
  ): Promise<void> {
    const procs = this.byConnection.get(connectionId);
    if (!procs) return;
    const list = [...procs];
    this.byConnection.delete(connectionId);
    await Promise.all(
      list.map((proc) => terminateSubprocess(proc, terminateOptions)),
    );
  }
}

/**
 * Binds an `AbortSignal` listener once and returns a cleanup callback.
 */
export function bindAbortSignal(
  signal: AbortSignal,
  onAbort: () => void,
): () => void {
  if (signal.aborted) {
    onAbort();
    return () => {};
  }
  signal.addEventListener("abort", onAbort, { once: true });
  return () => {
    signal.removeEventListener("abort", onAbort);
  };
}
