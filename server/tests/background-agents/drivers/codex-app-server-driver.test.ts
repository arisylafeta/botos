import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildCodexChildEnv,
  CODEX_APP_SERVER_CAPABILITIES,
  type CodexAppServerDriver,
  createCodexAppServerDriver,
} from "../../../src/background-agents/drivers/codex-app-server-driver";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverStartInput,
} from "../../../src/background-agents/drivers/types";
import {
  createTempEnvScope,
  createTestDriverContext,
  createTestStartInput,
  createWorkspaceFixture,
  waitForCondition,
} from "./test-helpers";

const workspaceFixture = createWorkspaceFixture("supabots-codex-driver-test");
const { tempDir, allowedDir, outsideDir, escapeSymlink } = workspaceFixture;

const mockScriptPath = join(tempDir, "mock-codex.ts");

writeFileSync(
  mockScriptPath,
  `
const args = process.argv.slice(2);

if (args.includes("--version")) {
  if (process.env.MOCK_VERSION_FAIL === "1") {
    console.error("codex broken");
    process.exit(2);
  }
  console.log("codex-cli 0.180.0");
  process.exit(0);
}

if (args.includes("login") && args.includes("status")) {
  if (process.env.MOCK_NEEDS_AUTH === "1") {
    console.error("Not logged in");
    process.exit(1);
  }
  console.log("Logged in as dev@example.com");
  process.exit(0);
}

const mode = process.env.MOCK_CODEX_MODE || "full";
const received: Array<Record<string, unknown>> = [];

function emit(obj: Record<string, unknown>) {
  // Deliberately OMIT "jsonrpc": "2.0" to exercise Codex JSON-RPC-lite framing!
  process.stdout.write(JSON.stringify(obj) + "\\n");
}

let turnCounter = 0;
let initializedSeen = false;
let currentTurnId = "";

const decoder = new TextDecoder();
let buf = "";
for await (const chunk of Bun.stdin.stream()) {
  buf += decoder.decode(chunk, { stream: true });
  let idx = buf.indexOf("\\n");
  while (idx !== -1) {
    const line = buf.slice(0, idx).replace(/\\r$/, "");
    buf = buf.slice(idx + 1);
    if (line.length > 0) {
      handleMsg(JSON.parse(line));
    }
    idx = buf.indexOf("\\n");
  }
}

function handleMsg(msg: Record<string, unknown>) {
  received.push(msg);

  // Server-request responses from client (no method, has id)
  if (!msg.method && msg.id !== undefined) {
    if (msg.id === 77) {
      emit({
        method: "item/agentMessage/delta",
        params: {
          threadId: "thr_main",
          turnId: currentTurnId,
          itemId: "msg_after_cmd_approval",
          delta: "CMD_APPROVAL_ECHO:" + JSON.stringify(msg.result),
        },
      });
      // Next ask for fileChange approval
      emit({
        id: 78,
        method: "item/fileChange/requestApproval",
        params: {
          threadId: "thr_main",
          turnId: currentTurnId,
          itemId: "fc_1",
          approvalId: "fc_req_78",
          reason: "Update README.md",
          grantRoot: "/repo",
          diff: "--- a/README.md\\n+++ b/README.md\\n@@ -1 +1 @@\\n-old\\n+new",
        },
      });
    } else if (msg.id === 78) {
      emit({
        method: "item/agentMessage/delta",
        params: {
          threadId: "thr_main",
          turnId: currentTurnId,
          itemId: "msg_after_fc_approval",
          delta: "FC_APPROVAL_ECHO:" + JSON.stringify(msg.result),
        },
      });
      emit({
        method: "turn/completed",
        params: {
          threadId: "thr_main",
          turn: { id: currentTurnId, status: "completed" },
        },
      });
    }
    return;
  }

  const method = String(msg.method || "");
  const id = msg.id;
  const params = (msg.params || {}) as Record<string, unknown>;

  if (method === "initialize") {
    emit({ id, result: { userAgent: "codex-cli/0.180.0", protocolVersion: "2" } });
    return;
  }

  if (method === "initialized") {
    initializedSeen = true;
    return;
  }

  if (method === "thread/start") {
    emit({
      id,
      result: {
        thread: { id: "thr_main" },
        model: params.model || "gpt-5.3-codex",
        sandbox: params.sandbox,
      },
    });
    return;
  }

  if (method === "thread/resume") {
    emit({
      id,
      result: {
        thread: { id: String(params.threadId || "thr_resumed") },
        model: "gpt-5.3-codex",
      },
    });
    return;
  }

  if (method === "thread/fork") {
    emit({
      id,
      result: {
        thread: { id: "thr_forked_from_" + String(params.threadId || "") },
        model: "gpt-5.3-codex",
      },
    });
    return;
  }

  if (method === "turn/start") {
    turnCounter += 1;
    currentTurnId = "turn_" + turnCounter;
    emit({ id, result: { turn: { id: currentTurnId, status: "inProgress" } } });

    if (mode === "env-and-contract") {
      const envSnapshot = {
        argv: args,
        initializedSeen,
        receivedMethods: received.map((m) => m.method),
        threadStartParams: received.find((m) => m.method === "thread/start")?.params,
        turnStartParams: params,
        envKeys: Object.keys(process.env),
        customAllowed: process.env.CUSTOM_ALLOWED_VAR ?? null,
        hasDatabaseUrl: "DATABASE_URL" in process.env,
        hasEncryptionKey: "KEY_ENCRYPTION_KEY" in process.env,
        hasAuthSecret: "BETTER_AUTH_SECRET" in process.env,
        hasAgentToolToken: "AGENT_TOOL_TOKEN" in process.env,
        hasAnthropicKey: "ANTHROPIC_API_KEY" in process.env,
        hasOpenAiKey: "OPENAI_API_KEY" in process.env,
        hasCodexKey: "CODEX_API_KEY" in process.env,
      };
      emit({
        method: "item/agentMessage/delta",
        params: { threadId: params.threadId, turnId: currentTurnId, itemId: "env_1", delta: JSON.stringify(envSnapshot) },
      });
      emit({
        method: "turn/completed",
        params: { threadId: params.threadId, turn: { id: currentTurnId, status: "completed" } },
      });
      return;
    }

    if (mode === "streaming") {
      emit({ method: "turn/started", params: { threadId: params.threadId, turn: { id: currentTurnId } } });
      emit({ method: "item/reasoning/summaryTextDelta", params: { threadId: params.threadId, turnId: currentTurnId, itemId: "r1", delta: "Planning fix..." } });
      emit({ method: "item/reasoning/textDelta", params: { threadId: params.threadId, turnId: currentTurnId, itemId: "r1", delta: " Checking tests." } });
      emit({
        method: "item/started",
        params: {
          threadId: params.threadId,
          turnId: currentTurnId,
          item: { id: "cmd_1", type: "commandExecution", command: "bun test", cwd: params.cwd },
        },
      });
      emit({
        method: "item/commandExecution/outputDelta",
        params: { threadId: params.threadId, turnId: currentTurnId, itemId: "cmd_1", delta: "2 pass\\n" },
      });
      emit({
        method: "item/completed",
        params: {
          threadId: params.threadId,
          turnId: currentTurnId,
          item: { id: "cmd_1", type: "commandExecution", command: "bun test", aggregatedOutput: "2 pass\\n", status: "completed" },
        },
      });
      emit({
        method: "item/completed",
        params: {
          threadId: params.threadId,
          turnId: currentTurnId,
          item: {
            id: "fc_done",
            type: "fileChange",
            status: "completed",
            changes: [{ path: "src/app.ts", kind: "update", diff: "@@ -1 +1 @@\\n-a\\n+b" }],
          },
        },
      });
      emit({
        method: "item/agentMessage/delta",
        params: { threadId: params.threadId, turnId: currentTurnId, itemId: "m1", delta: "All tests pass." },
      });
      emit({
        method: "thread/tokenUsage/updated",
        params: {
          threadId: params.threadId,
          turnId: currentTurnId,
          tokenUsage: {
            total: { inputTokens: 1500, outputTokens: 250, cachedInputTokens: 400, reasoningOutputTokens: 120 },
            modelContextWindow: 200000,
          },
        },
      });
      emit({
        method: "turn/completed",
        params: { threadId: params.threadId, turn: { id: currentTurnId, status: "completed" } },
      });
      return;
    }

    if (mode === "steer-active") {
      emit({ method: "turn/started", params: { threadId: params.threadId, turn: { id: currentTurnId } } });
      return;
    }

    if (mode === "steer-settled-fallback") {
      if (turnCounter === 1) {
        emit({ method: "turn/started", params: { threadId: params.threadId, turn: { id: currentTurnId } } });
      } else {
        emit({
          method: "item/agentMessage/delta",
          params: {
            threadId: params.threadId,
            turnId: currentTurnId,
            itemId: "fallback_msg",
            delta: "FALLBACK_TURN:" + JSON.stringify(params),
          },
        });
        emit({
          method: "turn/completed",
          params: { threadId: params.threadId, turn: { id: currentTurnId, status: "completed" } },
        });
      }
      return;
    }

    if (mode === "approvals") {
      emit({ method: "turn/started", params: { threadId: params.threadId, turn: { id: currentTurnId } } });
      emit({
        id: 77,
        method: "item/commandExecution/requestApproval",
        params: {
          kind: "command",
          threadId: params.threadId,
          turnId: currentTurnId,
          itemId: "cmd_approve",
          approvalId: "cmd_req_77",
          command: "bun test --watch=false",
          reason: "Run unit test suite",
        },
      });
      return;
    }

    if (mode === "interrupt") {
      emit({ method: "turn/started", params: { threadId: params.threadId, turn: { id: currentTurnId } } });
      return;
    }

    emit({
      method: "item/agentMessage/delta",
      params: { threadId: params.threadId, turnId: currentTurnId, itemId: "m_ok", delta: "OK:" + String(params.threadId) },
    });
    emit({
      method: "turn/completed",
      params: { threadId: params.threadId, turn: { id: currentTurnId, status: "completed" } },
    });
    return;
  }

  if (method === "turn/steer") {
    if (mode === "steer-settled-fallback") {
      emit({
        id,
        error: { code: -32000, message: "Turn already settled and not in progress" },
      });
      return;
    }
    emit({ id, result: { turnId: params.expectedTurnId } });
    emit({
      method: "item/agentMessage/delta",
      params: {
        threadId: params.threadId,
        turnId: params.expectedTurnId,
        itemId: "steered",
        delta: "STEERED:" + JSON.stringify(params),
      },
    });
    emit({
      method: "turn/completed",
      params: { threadId: params.threadId, turn: { id: params.expectedTurnId, status: "completed" } },
    });
    return;
  }

  if (method === "turn/interrupt") {
    emit({ id, result: {} });
    emit({
      method: "turn/completed",
      params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } },
    });
    return;
  }
}
`,
);

function makeCtx(
  overrides: Partial<DriverConnectionContext> = {},
): DriverConnectionContext {
  return createTestDriverContext("codex_app_server", {
    connectionId: "conn_codex_1",
    slug: "codex-local",
    name: "Codex Local",
    commandConfig: {
      command: process.execPath,
      args: [mockScriptPath],
      allowedWorkspaces: [allowedDir],
      defaultWorkspace: allowedDir,
      envAllowlist: ["MOCK_CODEX_MODE", "MOCK_VERSION_FAIL", "MOCK_NEEDS_AUTH"],
    },
    ...overrides,
  });
}

function makeInput(
  overrides: Partial<DriverStartInput> = {},
): DriverStartInput {
  return createTestStartInput({
    sessionId: "bgs_codex_1",
    runId: "bgr_codex_1",
    idempotencyKey: "idem_1",
    prompt: "Fix the failing tests",
    cwd: allowedDir,
    model: "gpt-5.3-codex",
    effort: "high",
    callbacks: {
      ephemeralToken: "tok_ephem_1",
      runAssertion: "assert_1",
    },
    ...overrides,
  });
}

const waitFor = waitForCondition;
const activeDrivers: CodexAppServerDriver[] = [];
const envScope = createTempEnvScope();
const setEnvTemp = (vars: Record<string, string | undefined>) =>
  envScope.set(vars);

afterEach(async () => {
  for (const d of activeDrivers.splice(0)) {
    await d.disposeConnection("conn_codex_1");
  }
  envScope.restore();
});

afterAll(() => {
  workspaceFixture.cleanup();
});

describe("CodexAppServerDriver", () => {
  test("probe detects online, needs_auth, and offline states", async () => {
    const driver = createCodexAppServerDriver();
    const online = await driver.probe(makeCtx());
    expect(online.ok).toBe(true);
    expect(online.status).toBe("online");
    expect(online.version).toBe("codex-cli 0.180.0");
    expect(online.capabilities.nativeMidTurnSteer).toBe(true);
    expect(online.capabilities.sessionFork).toBe(true);

    setEnvTemp({ MOCK_NEEDS_AUTH: "1" });
    const needsAuth = await driver.probe(makeCtx());
    expect(needsAuth.ok).toBe(false);
    expect(needsAuth.status).toBe("needs_auth");

    const offline = await driver.probe(
      makeCtx({
        commandConfig: {
          command: "/nonexistent/codex-binary-xyz",
          args: [],
        },
      }),
    );
    expect(offline.ok).toBe(false);
    expect(offline.status).toBe("offline");
  });

  test("strips server secrets, omits ANTHROPIC_API_KEY on consumer_oauth, verifies JSON-RPC-lite handshake and sandbox vs sandboxPolicy casing", async () => {
    setEnvTemp({
      MOCK_CODEX_MODE: "env-and-contract",
      DATABASE_URL: "postgres://secret@localhost/db",
      KEY_ENCRYPTION_KEY: "super-secret-enc-key",
      BETTER_AUTH_SECRET: "super-secret-auth",
      AGENT_TOOL_TOKEN: "super-secret-tool-token",
      ANTHROPIC_API_KEY: "sk-ant-must-not-leak",
      OPENAI_API_KEY: "sk-openai-oauth-omit",
      CODEX_API_KEY: "sk-codex-oauth-omit",
      CUSTOM_ALLOWED_VAR: "allowed-value-123",
    });

    const envDirect = buildCodexChildEnv({
      authMode: "consumer_oauth",
      commandConfig: {
        envAllowlist: [
          "DATABASE_URL",
          "KEY_ENCRYPTION_KEY",
          "BETTER_AUTH_SECRET",
          "AGENT_TOOL_TOKEN",
          "ANTHROPIC_API_KEY",
          "CUSTOM_ALLOWED_VAR",
        ],
      },
    });
    expect(envDirect.DATABASE_URL).toBeUndefined();
    expect(envDirect.KEY_ENCRYPTION_KEY).toBeUndefined();
    expect(envDirect.BETTER_AUTH_SECRET).toBeUndefined();
    expect(envDirect.AGENT_TOOL_TOKEN).toBeUndefined();
    expect(envDirect.ANTHROPIC_API_KEY).toBeUndefined();
    expect(envDirect.CUSTOM_ALLOWED_VAR).toBe("allowed-value-123");

    const driver = createCodexAppServerDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    const ctx = makeCtx({
      commandConfig: {
        command: process.execPath,
        args: [mockScriptPath],
        allowedWorkspaces: [allowedDir],
        envAllowlist: [
          "MOCK_CODEX_MODE",
          "CUSTOM_ALLOWED_VAR",
          "DATABASE_URL",
          "KEY_ENCRYPTION_KEY",
          "BETTER_AUTH_SECRET",
          "AGENT_TOOL_TOKEN",
          "ANTHROPIC_API_KEY",
        ],
      },
    });

    const handle = await driver.startOrResumeRun(ctx, makeInput(), (e) =>
      events.push(e),
    );
    expect(handle.externalSessionId).toBe("thr_main");
    expect(handle.externalRunId).toBe("turn_1");

    await waitFor(() => events.find((e) => e.type === "run.terminal"));

    const deltaEv = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.channel === "output",
    );
    expect(deltaEv).toBeDefined();
    const snapshot = JSON.parse(deltaEv!.delta) as Record<string, unknown>;

    expect(snapshot.argv).toEqual(["app-server", "--listen", "stdio://"]);
    expect(snapshot.initializedSeen).toBe(true);
    expect(snapshot.receivedMethods).toEqual([
      "initialize",
      "initialized",
      "thread/start",
      "turn/start",
    ]);

    // CRITICAL CODEX QUIRK: thread/start uses kebab-case `sandbox`, turn/start uses camelCase `sandboxPolicy` object!
    const threadStart = snapshot.threadStartParams as Record<string, unknown>;
    expect(threadStart.sandbox).toBe("workspace-write");
    const turnStart = snapshot.turnStartParams as Record<string, unknown>;
    expect(turnStart.sandboxPolicy).toEqual({
      type: "workspaceWrite",
      writableRoots: [expect.any(String)],
      networkAccess: false,
    });

    // Security invariants inside real spawned child process
    expect(snapshot.hasDatabaseUrl).toBe(false);
    expect(snapshot.hasEncryptionKey).toBe(false);
    expect(snapshot.hasAuthSecret).toBe(false);
    expect(snapshot.hasAgentToolToken).toBe(false);
    expect(snapshot.hasAnthropicKey).toBe(false);
    expect(snapshot.hasOpenAiKey).toBe(false);
    expect(snapshot.hasCodexKey).toBe(false);
    expect(snapshot.customAllowed).toBe("allowed-value-123");
  });

  test("maps read_only and full_auto_sandbox to read-only/readOnly and danger-full-access/dangerFullAccess", async () => {
    setEnvTemp({ MOCK_CODEX_MODE: "env-and-contract" });
    const driver = createCodexAppServerDriver();
    activeDrivers.push(driver);

    const readOnlyEvents: BgAgentEvent[] = [];
    await driver.startOrResumeRun(
      makeCtx(),
      makeInput({ permissionMode: "read_only" }),
      (e) => readOnlyEvents.push(e),
    );
    await waitFor(() => readOnlyEvents.find((e) => e.type === "run.terminal"));
    const roSnap = JSON.parse(
      (
        readOnlyEvents.find((e) => e.type === "text.delta") as Extract<
          BgAgentEvent,
          { type: "text.delta" }
        >
      ).delta,
    );
    expect(roSnap.threadStartParams.sandbox).toBe("read-only");
    expect(roSnap.turnStartParams.sandboxPolicy).toEqual({
      type: "readOnly",
      networkAccess: false,
    });
    await driver.disposeConnection("conn_codex_1");

    const fullAutoEvents: BgAgentEvent[] = [];
    await driver.startOrResumeRun(
      makeCtx(),
      makeInput({ permissionMode: "full_auto_sandbox" }),
      (e) => fullAutoEvents.push(e),
    );
    await waitFor(() => fullAutoEvents.find((e) => e.type === "run.terminal"));
    const faSnap = JSON.parse(
      (
        fullAutoEvents.find((e) => e.type === "text.delta") as Extract<
          BgAgentEvent,
          { type: "text.delta" }
        >
      ).delta,
    );
    expect(faSnap.threadStartParams.sandbox).toBe("danger-full-access");
    expect(faSnap.turnStartParams.sandboxPolicy).toEqual({
      type: "dangerFullAccess",
    });
  });

  test("enforces realpath workspace confinement including symlink escapes", async () => {
    const driver = createCodexAppServerDriver();
    activeDrivers.push(driver);

    await expect(
      driver.startOrResumeRun(
        makeCtx(),
        makeInput({ cwd: outsideDir }),
        () => {},
      ),
    ).rejects.toThrow(/outside allowedWorkspaces/);

    await expect(
      driver.startOrResumeRun(
        makeCtx(),
        makeInput({ cwd: escapeSymlink }),
        () => {},
      ),
    ).rejects.toThrow(/outside allowedWorkspaces/);
  });

  test("streams reasoning, output, commandExecution outputDelta, fileChange diff, and thread/tokenUsage/updated", async () => {
    setEnvTemp({ MOCK_CODEX_MODE: "streaming" });
    const driver = createCodexAppServerDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    await driver.startOrResumeRun(makeCtx(), makeInput(), (e) =>
      events.push(e),
    );
    const terminal = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
          e.type === "run.terminal",
      ),
    );
    expect(terminal.outcome).toBe("completed");
    expect(terminal.summary).toBe("All tests pass.");

    const thoughts = events
      .filter(
        (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
          e.type === "text.delta" && e.channel === "thought",
      )
      .map((e) => e.delta)
      .join("");
    expect(thoughts).toBe("Planning fix... Checking tests.");

    const cmdUpdated = events.find(
      (e): e is Extract<BgAgentEvent, { type: "tool.activity" }> =>
        e.type === "tool.activity" &&
        e.callId === "cmd_1" &&
        e.phase === "updated",
    );
    expect(cmdUpdated?.output).toBe("2 pass\n");

    const fileDiff = events.find(
      (e): e is Extract<BgAgentEvent, { type: "tool.activity" }> =>
        e.type === "tool.activity" &&
        e.callId === "fc_done" &&
        e.phase === "completed",
    );
    expect(fileDiff?.diff?.path).toBe("src/app.ts");
    expect(fileDiff?.diff?.unified).toContain("-a\n+b");

    const usage = events.find(
      (e): e is Extract<BgAgentEvent, { type: "usage" }> => e.type === "usage",
    );
    expect(usage).toMatchObject({
      inputTokens: 1500,
      outputTokens: 250,
      cachedTokens: 400,
      reasoningTokens: 120,
      contextWindow: 200000,
    });
  });

  test("supports thread/resume and thread/fork", async () => {
    setEnvTemp({ MOCK_CODEX_MODE: "basic" });
    const driver = createCodexAppServerDriver();
    activeDrivers.push(driver);

    const resumeEvents: BgAgentEvent[] = [];
    const resumed = await driver.startOrResumeRun(
      makeCtx(),
      makeInput({ externalSessionId: "thr_existing_99" }),
      (e) => resumeEvents.push(e),
    );
    expect(resumed.externalSessionId).toBe("thr_existing_99");
    await waitFor(() => resumeEvents.find((e) => e.type === "run.terminal"));

    const forkEvents: BgAgentEvent[] = [];
    const forked = await driver.startOrResumeRun(
      makeCtx(),
      makeInput({ forkFromExternalSessionId: "thr_existing_99" }),
      (e) => forkEvents.push(e),
    );
    expect(forked.externalSessionId).toBe("thr_forked_from_thr_existing_99");
    await waitFor(() => forkEvents.find((e) => e.type === "run.terminal"));
  });

  test("supports native mid-turn turn/steer and automatic fallback to turn/start when turn already settled", async () => {
    setEnvTemp({ MOCK_CODEX_MODE: "steer-active" });
    const driver = createCodexAppServerDriver();
    activeDrivers.push(driver);

    const steerEvents: BgAgentEvent[] = [];
    const handle = await driver.startOrResumeRun(makeCtx(), makeInput(), (e) =>
      steerEvents.push(e),
    );
    await driver.steerRun(makeCtx(), handle, "Focus on auth tests", "steer");

    await waitFor(() => steerEvents.find((e) => e.type === "run.terminal"));
    const steeredMsg = steerEvents.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.delta.startsWith("STEERED:"),
    );
    expect(steeredMsg).toBeDefined();
    const steeredPayload = JSON.parse(
      steeredMsg!.delta.slice("STEERED:".length),
    );
    expect(steeredPayload).toEqual({
      threadId: "thr_main",
      expectedTurnId: "turn_1",
      input: [{ type: "text", text: "Focus on auth tests" }],
    });
    await driver.disposeConnection("conn_codex_1");

    // Now simulate race where turn already settled and turn/steer returns settled error -> automatic fallback to turn/start
    setEnvTemp({ MOCK_CODEX_MODE: "steer-settled-fallback" });
    const fallbackEvents: BgAgentEvent[] = [];
    const h2 = await driver.startOrResumeRun(makeCtx(), makeInput(), (e) =>
      fallbackEvents.push(e),
    );
    await driver.steerRun(
      makeCtx(),
      h2,
      "Follow up after turn settled",
      "steer",
    );

    await waitFor(() => fallbackEvents.find((e) => e.type === "run.terminal"));
    const fallbackMsg = fallbackEvents.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.delta.startsWith("FALLBACK_TURN:"),
    );
    expect(fallbackMsg).toBeDefined();
    const fallbackParams = JSON.parse(
      fallbackMsg!.delta.slice("FALLBACK_TURN:".length),
    );
    expect(fallbackParams.input).toEqual([
      { type: "text", text: "Follow up after turn settled" },
    ]);
    expect(fallbackParams.sandboxPolicy).toEqual({
      type: "workspaceWrite",
      writableRoots: [expect.any(String)],
      networkAccess: false,
    });
  });

  test("handles commandExecution & fileChange approvals while preserving policyAmendment", async () => {
    setEnvTemp({ MOCK_CODEX_MODE: "approvals" });
    const driver = createCodexAppServerDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    const handle = await driver.startOrResumeRun(makeCtx(), makeInput(), (e) =>
      events.push(e),
    );

    const cmdPerm = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "permission.requested" }> =>
          e.type === "permission.requested" && e.requestId === "cmd_req_77",
      ),
    );
    expect(cmdPerm.kind).toBe("command");
    expect(cmdPerm.command).toBe("bun test --watch=false");

    await driver.resolvePermission(makeCtx(), handle, "cmd_req_77", {
      decision: "allow_always",
      policyAmendment: ["bun", "test"],
    });

    const fcPerm = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "permission.requested" }> =>
          e.type === "permission.requested" && e.requestId === "fc_req_78",
      ),
    );
    expect(fcPerm.kind).toBe("edit");
    expect(fcPerm.filePath).toBe("/repo");
    expect(fcPerm.diff).toContain("-old\n+new");

    await driver.resolvePermission(makeCtx(), handle, "fc_req_78", {
      decision: "deny",
    });

    await waitFor(() => events.find((e) => e.type === "run.terminal"));

    const cmdEcho = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.delta.startsWith("CMD_APPROVAL_ECHO:"),
    );
    expect(
      JSON.parse(cmdEcho!.delta.slice("CMD_APPROVAL_ECHO:".length)),
    ).toEqual({
      decision: {
        acceptWithExecpolicyAmendment: {
          execpolicy_amendment: ["bun", "test"],
        },
      },
    });

    const fcEcho = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.delta.startsWith("FC_APPROVAL_ECHO:"),
    );
    expect(JSON.parse(fcEcho!.delta.slice("FC_APPROVAL_ECHO:".length))).toEqual(
      {
        decision: "decline",
      },
    );
  });

  test("sends turn/interrupt on cancelRun and emits cancelled terminal event", async () => {
    setEnvTemp({ MOCK_CODEX_MODE: "interrupt" });
    const driver = createCodexAppServerDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    const handle = await driver.startOrResumeRun(makeCtx(), makeInput(), (e) =>
      events.push(e),
    );
    await driver.cancelRun(makeCtx(), handle);

    const terminal = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
          e.type === "run.terminal",
      ),
    );
    expect(terminal.outcome).toBe("cancelled");
  });

  test("preserves applyNetworkPolicyAmendment and aborts cleanly via AbortSignal", async () => {
    setEnvTemp({ MOCK_CODEX_MODE: "approvals" });
    const driver = createCodexAppServerDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    const handle = await driver.startOrResumeRun(makeCtx(), makeInput(), (e) =>
      events.push(e),
    );
    await waitFor(() =>
      events.find(
        (e) =>
          e.type === "permission.requested" && e.requestId === "cmd_req_77",
      ),
    );
    await driver.resolvePermission(makeCtx(), handle, "cmd_req_77", {
      decision: "allow_always",
      policyAmendment: {
        network_policy_amendment: { allowHosts: ["registry.npmjs.org"] },
      },
    });
    await waitFor(() =>
      events.find(
        (e) => e.type === "permission.requested" && e.requestId === "fc_req_78",
      ),
    );
    await driver.resolvePermission(makeCtx(), handle, "fc_req_78", {
      decision: "allow_once",
    });
    await waitFor(() => events.find((e) => e.type === "run.terminal"));

    const cmdEcho = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.delta.startsWith("CMD_APPROVAL_ECHO:"),
    );
    expect(
      JSON.parse(cmdEcho!.delta.slice("CMD_APPROVAL_ECHO:".length)),
    ).toEqual({
      decision: {
        applyNetworkPolicyAmendment: {
          network_policy_amendment: { allowHosts: ["registry.npmjs.org"] },
        },
      },
    });
    await driver.disposeConnection("conn_codex_1");

    // AbortSignal cancels an active turn cleanly
    setEnvTemp({ MOCK_CODEX_MODE: "interrupt" });
    const ac = new AbortController();
    const abortEvents: BgAgentEvent[] = [];
    await driver.startOrResumeRun(
      makeCtx(),
      makeInput({ signal: ac.signal }),
      (e) => abortEvents.push(e),
    );
    ac.abort();
    const abortTerm = await waitFor(() =>
      abortEvents.find(
        (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
          e.type === "run.terminal",
      ),
    );
    expect(abortTerm.outcome).toBe("cancelled");
  });

  test("enforces unified env-guard secrets, fail-closed empty allowedWorkspaces, and accurate mcpInjection=false", async () => {
    expect(CODEX_APP_SERVER_CAPABILITIES.mcpInjection).toBe(false);

    const env = buildCodexChildEnv(
      {
        authMode: "consumer_oauth",
        commandConfig: {
          envAllowlist: [
            "POSTGRES_PASSWORD",
            "DESKTOP_HOST_TOKEN",
            "REDIS_URL",
            "database_url",
            "OPENAI_API_KEY",
            "CODEX_API_KEY",
            "SAFE_CODEX_VAR",
          ],
        },
      },
      {
        PATH: "/usr/bin",
        POSTGRES_PASSWORD: "pg-secret",
        DESKTOP_HOST_TOKEN: "desktop-secret",
        REDIS_URL: "redis://secret",
        database_url: "postgres://lower",
        OPENAI_API_KEY: "sk-openai-strip",
        CODEX_API_KEY: "sk-codex-strip",
        SAFE_CODEX_VAR: "ok",
      },
    );
    expect(env.POSTGRES_PASSWORD).toBeUndefined();
    expect(env.DESKTOP_HOST_TOKEN).toBeUndefined();
    expect(env.REDIS_URL).toBeUndefined();
    expect(env.database_url).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.CODEX_API_KEY).toBeUndefined();
    expect(env.SAFE_CODEX_VAR).toBe("ok");

    const driver = createCodexAppServerDriver();
    activeDrivers.push(driver);
    await expect(
      driver.startOrResumeRun(
        makeCtx({
          commandConfig: {
            command: process.execPath,
            args: [mockScriptPath],
            allowedWorkspaces: [],
          },
        }),
        makeInput({ cwd: allowedDir }),
        () => {},
      ),
    ).rejects.toThrow(/allowedWorkspaces/i);
  });
});
