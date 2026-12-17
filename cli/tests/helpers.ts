import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Prompter } from "../src/prompt.ts";
import type { RunResult, Runtime } from "../src/runtime.ts";

export interface FakeRuntime extends Runtime {
  stdout: string[];
  stderr: string[];
  calls: { command: string; args: string[]; inherit: boolean }[];
  fetched: string[];
}

type Responder = (args: string[]) => Partial<RunResult> | undefined;

export function fakeRuntime(
  options: {
    env?: NodeJS.ProcessEnv;
    docker?: Responder;
    inheritCode?: (args: string[]) => number;
    fetch?: (url: string) => Response | Promise<Response>;
    portFree?: boolean;
    interactive?: boolean;
  } = {},
): FakeRuntime {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const calls: FakeRuntime["calls"] = [];
  const fetched: string[] = [];
  return {
    env: options.env ?? {},
    platform: "linux",
    interactive: options.interactive ?? false,
    stdout,
    stderr,
    calls,
    fetched,
    out: (text) => stdout.push(text),
    err: (text) => stderr.push(text),
    async run(command, args) {
      calls.push({ command, args, inherit: false });
      const answer = options.docker?.(args);
      return { code: 0, stdout: "", stderr: "", ...answer };
    },
    async runInherit(command, args) {
      calls.push({ command, args, inherit: true });
      return options.inheritCode?.(args) ?? 0;
    },
    async fetch(url) {
      fetched.push(url);
      if (!options.fetch) throw new Error("connect ECONNREFUSED");
      return options.fetch(url);
    },
    sleep: async () => {},
    isPortFree: async () => options.portFree ?? true,
  };
}

/** Docker that is installed, running, and reports the given `compose ps` JSON. */
export function healthyDocker(ps: object[] = []): Responder {
  return (args) => {
    if (args[0] === "info") return { stdout: "29.0.0\n" };
    if (args[0] === "compose" && args[1] === "version")
      return { stdout: "v2.40.0\n" };
    if (args.includes("ps"))
      return { stdout: ps.map((row) => JSON.stringify(row)).join("\n") };
    return {};
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export const DEPLOYMENT_BODY = {
  edition: "team",
  authProviders: [],
  builtInBots: true,
  botComputers: false,
};

export function tempHome(): { home: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "botos-cli-test-"));
  return {
    home: join(dir, "home"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Answers the wizard's questions in order. */
export function scriptedPrompter(answers: (string | number | boolean)[]): {
  prompter: Prompter;
  asked: string[];
} {
  const queue = [...answers];
  const asked: string[] = [];
  const next = (question: string) => {
    asked.push(question);
    if (queue.length === 0)
      throw new Error(`No scripted answer for: ${question}`);
    return queue.shift();
  };
  return {
    asked,
    prompter: {
      ask: async (question, fallback) => {
        const answer = String(next(question));
        return answer === "" ? (fallback ?? "") : answer;
      },
      secret: async (question) => String(next(question)),
      choose: async (question) => Number(next(question)),
      confirm: async (question) => Boolean(next(question)),
      close: () => {},
    },
  };
}
