import { spawn } from "node:child_process";
import { createServer } from "node:net";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Everything a command does to the outside world, in one place so the tests can hand a command a
 * fake Docker, a fake network and a captured stdout.
 */
export interface Runtime {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  interactive: boolean;
  out(text: string): void;
  err(text: string): void;
  /** Runs a command and captures its output. A missing binary is code 127, not a throw. */
  run(
    command: string,
    args: string[],
    options?: { cwd?: string },
  ): Promise<RunResult>;
  /** Runs a command attached to this terminal. */
  runInherit(
    command: string,
    args: string[],
    options?: { cwd?: string },
  ): Promise<number>;
  fetch(url: string, init?: { signal?: AbortSignal }): Promise<Response>;
  sleep(ms: number): Promise<void>;
  isPortFree(port: number): Promise<boolean>;
}

export function nodeRuntime(): Runtime {
  return {
    env: process.env,
    platform: process.platform,
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
    run: (command, args, options) =>
      new Promise((resolve) => {
        const child = spawn(command, args, {
          cwd: options?.cwd,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk) => {
          stderr += chunk;
        });
        child.on("error", (error) =>
          resolve({ code: 127, stdout, stderr: stderr || error.message }),
        );
        child.on("close", (code) =>
          resolve({ code: code ?? 1, stdout, stderr }),
        );
      }),
    runInherit: (command, args, options) =>
      new Promise((resolve) => {
        const child = spawn(command, args, {
          cwd: options?.cwd,
          stdio: "inherit",
        });
        child.on("error", (error) => {
          process.stderr.write(`${command}: ${error.message}\n`);
          resolve(127);
        });
        child.on("close", (code) => resolve(code ?? 1));
      }),
    fetch: (url, init) => fetch(url, init),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    isPortFree: (port) =>
      new Promise((resolve) => {
        const server = createServer();
        server.once("error", () => resolve(false));
        server.listen({ port, host: "127.0.0.1" }, () =>
          server.close(() => resolve(true)),
        );
      }),
  };
}
