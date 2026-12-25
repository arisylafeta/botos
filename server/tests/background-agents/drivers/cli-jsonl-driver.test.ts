import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type CliJsonlCommandConfig,
  CliJsonlDriver,
} from "../../../src/background-agents/drivers/cli-jsonl-driver";
import { WorkspaceConfinementError } from "../../../src/background-agents/drivers/env-guard";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverStartInput,
} from "../../../src/background-agents/drivers/types";

function makeInput(
  cwd: string,
  overrides: Partial<DriverStartInput> = {},
): DriverStartInput {
  return {
    sessionId: "bgs_cli_1",
    runId: "bgr_cli_1",
    idempotencyKey: "idem-cli-1",
    prompt: "Lint and fix tests",
    cwd,
    permissionMode: "worktree_auto",
    callbacks: {
      mcpSessionUrl: "http://127.0.0.1:9999/mcp/bgs_cli_1",
      webhookUrl: "http://127.0.0.1:9999/callbacks/bgs_cli_1",
      claudeHookBaseUrl: "http://127.0.0.1:9999/hooks/bgs_cli_1",
      ephemeralToken: "tok-cli",
      runAssertion: "assert-cli",
    },
    signal: new AbortController().signal,
    ...overrides,
  };
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await Bun.sleep(15);
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe("CliJsonlDriver", () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let outsideDir: string;
  let fakeCliScript: string;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), "bg-cli-jsonl-"));
    workspaceDir = path.join(tmpRoot, "work");
    outsideDir = path.join(tmpRoot, "outside");
    mkdirSync(workspaceDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    fakeCliScript = path.join(tmpRoot, "fake-cli.ts");

    writeFileSync(
      fakeCliScript,
      `
if (process.argv.includes("--version")) {
  console.log("fake-cli 2.4.1");
  process.exit(0);
}

const mode = process.argv[2] || "default";
const leaked = ["DATABASE_URL", "KEY_ENCRYPTION_KEY", "BETTER_AUTH_SECRET", "AGENT_TOOL_TOKEN", "ANTHROPIC_API_KEY"]
  .filter((k) => Boolean(process.env[k]));

if (mode === "declarative") {
  console.log(JSON.stringify({ meta: { sid: "decl_sess_9" }, payload: { chunk: "Declarative output" }, cost: 0.025 }));
  console.log(JSON.stringify({ state: "finished", summary: "Declarative complete" }));
  process.exit(0);
}

if (mode === "stdin") {
  const reader = Bun.stdin.stream().getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl = buf.indexOf("\\n");
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) { nl = buf.indexOf("\\n"); continue; }
      const msg = JSON.parse(line);
      if (msg.type === "prompt") {
        console.log(JSON.stringify({ type: "text", delta: "Received prompt: " + msg.prompt }));
      } else if (msg.type === "steer") {
        console.log(JSON.stringify({ type: "text", delta: "Steered: " + msg.instruction }));
        console.log(JSON.stringify({ type: "result", summary: "Steer handled" }));
        process.exit(0);
      }
      nl = buf.indexOf("\\n");
    }
  }
  process.exit(0);
}

if (mode === "hang") {
  console.log(JSON.stringify({ type: "text", delta: "working..." }));
  await Bun.sleep(10_000);
  process.exit(0);
}

// Default generic NDJSON mode (including \\u2028 inside JSON string + plain text line)
console.log(JSON.stringify({ type: "init", session_id: "cli_sess_42" }));
console.log(JSON.stringify({ type: "thinking", delta: "leaked=" + leaked.join(",") }));
console.log(JSON.stringify({ type: "text", delta: "Line with \\u2028 separator intact" }));
console.log(JSON.stringify({ type: "tool_use", tool_id: "t1", tool_name: "grep", input: { q: "auth" } }));
console.log(JSON.stringify({ type: "tool_result", tool_id: "t1", tool_name: "grep", output: "2 matches" }));
console.log("plain stdout fallback line");
console.log(JSON.stringify({ type: "result", summary: "Fixed 2 tests", total_cost_usd: 0.012 }));
`,
      "utf8",
    );

    for (const k of [
      "DATABASE_URL",
      "KEY_ENCRYPTION_KEY",
      "BETTER_AUTH_SECRET",
      "AGENT_TOOL_TOKEN",
      "ANTHROPIC_API_KEY",
    ]) {
      savedEnv[k] = process.env[k];
    }
    process.env.DATABASE_URL = "postgres://leaked";
    process.env.KEY_ENCRYPTION_KEY = "enc-leaked";
    process.env.BETTER_AUTH_SECRET = "auth-leaked";
    process.env.AGENT_TOOL_TOKEN = "tool-leaked";
    process.env.ANTHROPIC_API_KEY = "sk-ant-leaked";
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("probe, generic NDJSON streaming, LF-only \\u2028 safety, env secret stripping, and workspace confinement", async () => {
    const driver = new CliJsonlDriver();
    const cmdConfig: CliJsonlCommandConfig = {
      command: process.execPath,
      args: [fakeCliScript, "default", "{{prompt}}"],
      allowedWorkspaces: [workspaceDir],
      envAllowlist: ["DATABASE_URL", "ANTHROPIC_API_KEY"],
      versionArgs: [fakeCliScript, "--version"],
    };

    const ctx: DriverConnectionContext = {
      connectionId: "conn_cli_1",
      slug: "fake-cli",
      name: "Fake CLI",
      driver: "cli_jsonl",
      executionLocality: "local_host",
      authMode: "consumer_oauth",
      commandConfig: cmdConfig,
    };

    const probe = await driver.probe(ctx);
    expect(probe.ok).toBe(true);
    expect(probe.version).toBe("2.4.1");

    // Workspace symlink escape rejected before spawn
    const escapeLink = path.join(workspaceDir, "bad-link");
    symlinkSync(outsideDir, escapeLink);
    await expect(
      driver.startOrResumeRun(ctx, makeInput(escapeLink), () => {}),
    ).rejects.toThrow(WorkspaceConfinementError);

    const events: BgAgentEvent[] = [];
    await driver.startOrResumeRun(ctx, makeInput(workspaceDir), (e) =>
      events.push(e),
    );
    await waitFor(() => events.some((e) => e.type === "run.terminal"));

    // Session re-bound from init event
    expect(
      events.some(
        (e) =>
          e.type === "session.bound" && e.externalSessionId === "cli_sess_42",
      ),
    ).toBe(true);
    // Zero secrets leaked (including ANTHROPIC_API_KEY under consumer_oauth!)
    expect(
      events.some(
        (e) =>
          e.type === "text.delta" &&
          e.channel === "thought" &&
          e.delta === "leaked=",
      ),
    ).toBe(true);
    // Unicode U+2028 was NOT split
    expect(
      events.some(
        (e) =>
          e.type === "text.delta" &&
          e.delta === "Line with \u2028 separator intact",
      ),
    ).toBe(true);
    // Plain text fallback preserved
    expect(
      events.some(
        (e) =>
          e.type === "text.delta" && e.delta === "plain stdout fallback line\n",
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "tool.activity" &&
          e.name === "grep" &&
          e.phase === "completed",
      ),
    ).toBe(true);
    expect(
      events.some((e) => e.type === "usage" && e.costUsdMicros === 12_000),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "run.terminal" &&
          e.outcome === "completed" &&
          e.summary === "Fixed 2 tests",
      ),
    ).toBe(true);
  });

  test("declarative jsonl path mapping extracts custom fields without custom TS code", async () => {
    const driver = new CliJsonlDriver();
    const cmdConfig: CliJsonlCommandConfig = {
      command: process.execPath,
      args: [fakeCliScript, "declarative"],
      promptMode: "arg-flag",
      allowedWorkspaces: [workspaceDir],
      jsonl: {
        sessionIdPath: "meta.sid",
        textPath: "payload.chunk",
        costUsdPath: "cost",
        doneCondition: { path: "state", equals: "finished" },
      },
    };
    const ctx: DriverConnectionContext = {
      connectionId: "conn_cli_decl",
      slug: "decl-cli",
      name: "Decl CLI",
      driver: "cli_jsonl",
      executionLocality: "local_host",
      authMode: "none",
      commandConfig: cmdConfig,
    };

    const events: BgAgentEvent[] = [];
    await driver.startOrResumeRun(ctx, makeInput(workspaceDir), (e) =>
      events.push(e),
    );
    await waitFor(() => events.some((e) => e.type === "run.terminal"));

    expect(
      events.some(
        (e) =>
          e.type === "session.bound" && e.externalSessionId === "decl_sess_9",
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) => e.type === "text.delta" && e.delta === "Declarative output",
      ),
    ).toBe(true);
    expect(
      events.some((e) => e.type === "usage" && e.costUsdMicros === 25_000),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "run.terminal" &&
          e.outcome === "completed" &&
          e.summary === "Declarative complete",
      ),
    ).toBe(true);
  });

  test("stdin steering and cancelRun clean termination", async () => {
    const driver = new CliJsonlDriver();
    const stdinCtx: DriverConnectionContext = {
      connectionId: "conn_cli_stdin",
      slug: "stdin-cli",
      name: "Stdin CLI",
      driver: "cli_jsonl",
      executionLocality: "local_host",
      authMode: "none",
      commandConfig: {
        command: process.execPath,
        args: [fakeCliScript, "stdin"],
        promptMode: "stdin",
        allowedWorkspaces: [workspaceDir],
      } as CliJsonlCommandConfig,
    };

    const steerEvents: BgAgentEvent[] = [];
    const handle = await driver.startOrResumeRun(
      stdinCtx,
      makeInput(workspaceDir),
      (e) => steerEvents.push(e),
    );
    await waitFor(() =>
      steerEvents.some(
        (e) => e.type === "text.delta" && e.delta.includes("Received prompt"),
      ),
    );

    await driver.steerRun(stdinCtx, handle, "Focus on auth.ts", "steer");
    await waitFor(() =>
      steerEvents.some(
        (e) =>
          e.type === "run.terminal" &&
          e.outcome === "completed" &&
          e.summary === "Steer handled",
      ),
    );

    // Cancel a hanging subprocess cleanly
    const hangCtx: DriverConnectionContext = {
      ...stdinCtx,
      connectionId: "conn_cli_hang",
      commandConfig: {
        command: process.execPath,
        args: [fakeCliScript, "hang"],
        promptMode: "arg-flag",
        allowedWorkspaces: [workspaceDir],
      } as CliJsonlCommandConfig,
    };
    const cancelEvents: BgAgentEvent[] = [];
    const hangHandle = await driver.startOrResumeRun(
      hangCtx,
      makeInput(workspaceDir, { runId: "bgr_hang" }),
      (e) => cancelEvents.push(e),
    );
    await waitFor(() =>
      cancelEvents.some(
        (e) => e.type === "text.delta" && e.delta === "working...",
      ),
    );
    await driver.cancelRun(hangCtx, hangHandle);
    await waitFor(() =>
      cancelEvents.some(
        (e) => e.type === "run.terminal" && e.outcome === "cancelled",
      ),
    );
  });

  test("pre-aborted signal fails fast with AbortError without spawning subprocess", async () => {
    const markerFile = path.join(tmpRoot, "cli-should-not-spawn.txt");
    const markerScript = path.join(tmpRoot, "cli-marker.ts");
    writeFileSync(
      markerScript,
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(markerFile)}, "spawned");`,
      "utf8",
    );

    const driver = new CliJsonlDriver();
    const aborted = new AbortController();
    aborted.abort();

    const ctx: DriverConnectionContext = {
      connectionId: "conn_cli_aborted",
      slug: "aborted-cli",
      name: "Aborted CLI",
      driver: "cli_jsonl",
      executionLocality: "local_host",
      authMode: "none",
      commandConfig: {
        command: process.execPath,
        args: [markerScript],
        promptMode: "stdin",
        allowedWorkspaces: [workspaceDir],
      } as CliJsonlCommandConfig,
    };

    await expect(
      driver.startOrResumeRun(
        ctx,
        makeInput(workspaceDir, { signal: aborted.signal }),
        () => {},
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await Bun.file(markerFile).exists()).toBe(false);
  });
});
