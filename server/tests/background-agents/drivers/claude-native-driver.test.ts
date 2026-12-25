import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildClaudeChildEnv,
  buildClaudeHookSettings,
  CLAUDE_NATIVE_CAPABILITIES,
  CLAUDE_STOP_HOOK_MAX_ACTIVE,
  type ClaudeNativeDriver,
  createClaudeNativeDriver,
} from "../../../src/background-agents/drivers/claude-native-driver";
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

const workspaceFixture = createWorkspaceFixture("supabots-claude-driver-test");
const { tempDir, allowedDir, outsideDir, escapeSymlink } = workspaceFixture;

const mockScriptPath = join(tempDir, "mock-claude.ts");

writeFileSync(
  mockScriptPath,
  `
const args = process.argv.slice(2);

if (args.includes("--version")) {
  console.log("2.1.330 (Claude Code)");
  process.exit(0);
}

if (args.includes("auth") && args.includes("status")) {
  if (process.env.MOCK_CLAUDE_LOGGED_OUT === "1") {
    console.log(JSON.stringify({ loggedIn: false }));
    process.exit(0);
  }
  console.log(JSON.stringify({ loggedIn: true, email: "dev@example.com" }));
  process.exit(0);
}

const mode = process.env.MOCK_CLAUDE_MODE || "env-and-flags";
let initEmitted = false;
let interruptArrivedBeforeInit = false;

function emit(obj: Record<string, unknown>) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}

function emitInit() {
  initEmitted = true;
  emit({
    type: "system",
    subtype: "init",
    session_id: "claude_sess_real_42",
    model: "claude-sonnet-4-6",
    permissionMode: "acceptEdits",
    tools: ["Bash", "Edit", "Read"],
  });
}

const decoder = new TextDecoder();
let buf = "";
for await (const chunk of Bun.stdin.stream()) {
  buf += decoder.decode(chunk, { stream: true });
  let idx = buf.indexOf("\\n");
  while (idx !== -1) {
    const line = buf.slice(0, idx).replace(/\\r$/, "");
    buf = buf.slice(idx + 1);
    if (line.length > 0) {
      await handleMsg(JSON.parse(line));
    }
    idx = buf.indexOf("\\n");
  }
}

async function handleMsg(msg: Record<string, unknown>) {
  if (msg.type === "control_request") {
    const req = (msg.request || {}) as Record<string, unknown>;
    if (req.subtype === "interrupt") {
      if (!initEmitted) {
        interruptArrivedBeforeInit = true;
      }
      emit({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: {
            type: "text_delta",
            text: "INTERRUPT_GATE:" + JSON.stringify({ initEmitted, interruptArrivedBeforeInit }),
          },
        },
      });
      emit({
        type: "result",
        subtype: "interrupted",
        is_error: false,
        session_id: "claude_sess_real_42",
        total_cost_usd: 0.001,
      });
    }
    return;
  }

  if (msg.type === "control_response") {
    emit({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: {
          type: "text_delta",
          text: "CONTROL_RESPONSE_RAW:" + JSON.stringify(msg),
        },
      },
    });
    emit({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_bash_1", content: "cleaned dist-safe" }],
      },
    });
    emit({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: "claude_sess_real_42",
      total_cost_usd: 0.0425,
      usage: {
        input_tokens: 1200,
        output_tokens: 340,
        cache_read_input_tokens: 450,
        cache_creation_input_tokens: 50,
      },
      result: "Done cleanly.",
    });
    return;
  }

  if (msg.type === "user") {
    if (mode === "hung-init") {
      // Deliberately never emits system:init to test startup AbortSignal cleanup
      return;
    }

    if (mode === "delayed-init-interrupt") {
      setTimeout(() => {
        emitInit();
      }, 140);
      return;
    }

    if (!initEmitted) {
      emitInit();
    }

    if (mode === "steer-mid-turn") {
      const text = String(((msg.message as Record<string, unknown>) || {}).content || "");
      if (text.startsWith("STEER:")) {
        emit({
          type: "stream_event",
          event: {
            type: "content_block_delta",
            delta: { type: "text_delta", text: "STEERED_OK:" + text },
          },
        });
        emit({
          type: "result",
          subtype: "success",
          is_error: false,
          session_id: "claude_sess_real_42",
          total_cost_usd: 0.02,
          result: "Steered turn finished.",
        });
      } else {
        // Initial turn stays active waiting for interrupt -> steer
        emit({
          type: "stream_event",
          event: {
            type: "content_block_delta",
            delta: { type: "text_delta", text: "INITIAL_STREAMING" },
          },
        });
      }
      return;
    }

    if (mode === "env-and-flags") {
      const settingsIdx = args.indexOf("--settings");
      const settingsRaw = settingsIdx !== -1 ? args[settingsIdx + 1] : null;
      const snapshot = {
        argv: args,
        settings: settingsRaw ? JSON.parse(settingsRaw) : null,
        hasBare: args.includes("--bare"),
        hasAnthropicKey: "ANTHROPIC_API_KEY" in process.env,
        anthropicKey: process.env.ANTHROPIC_API_KEY ?? null,
        hasDatabaseUrl: "DATABASE_URL" in process.env,
        hasEncryptionKey: "KEY_ENCRYPTION_KEY" in process.env,
        hasAuthSecret: "BETTER_AUTH_SECRET" in process.env,
        hasAgentToolToken: "AGENT_TOOL_TOKEN" in process.env,
        hookToken: process.env.SUPABOTS_HOOK_TOKEN ?? null,
        runAssertion: process.env.SUPABOTS_RUN_ASSERTION ?? null,
        stopCap: process.env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP ?? null,
      };
      emit({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: JSON.stringify(snapshot) },
        },
      });
      emit({
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: "claude_sess_real_42",
        total_cost_usd: 0.015,
        usage: { input_tokens: 100, output_tokens: 50 },
        result: "Snapshot sent.",
      });
      return;
    }

    if (mode === "permission-and-cost") {
      emit({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "thinking_delta", thinking: "Evaluating command safety..." },
        },
      });
      emit({
        type: "stream_event",
        event: {
          type: "content_block_start",
          content_block: { id: "toolu_bash_1", type: "tool_use", name: "Bash", input: { command: "rm -rf dist" } },
        },
      });
      emit({
        type: "control_request",
        request_id: "req_can_42",
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "rm -rf dist" },
          tool_use_id: "toolu_bash_1",
          decision_reason: "Delete build directory",
        },
      });
      return;
    }
  }
}
`,
);

function makeCtx(
  overrides: Partial<DriverConnectionContext> = {},
): DriverConnectionContext {
  return createTestDriverContext("claude_native", {
    connectionId: "conn_claude_1",
    slug: "claude-local",
    name: "Claude Local",
    commandConfig: {
      command: process.execPath,
      args: [mockScriptPath],
      allowedWorkspaces: [allowedDir],
      defaultWorkspace: allowedDir,
      envAllowlist: ["MOCK_CLAUDE_MODE", "MOCK_CLAUDE_LOGGED_OUT"],
    },
    ...overrides,
  });
}

function makeInput(
  overrides: Partial<DriverStartInput> = {},
): DriverStartInput {
  return createTestStartInput({
    sessionId: "bgs_claude_1",
    runId: "bgr_claude_1",
    idempotencyKey: "idem_claude_1",
    prompt: "Clean up build artifacts",
    cwd: allowedDir,
    model: "sonnet",
    effort: "high",
    maxBudgetUsd: 2.5,
    callbacks: {
      ephemeralToken: "tok_claude_ephem_1",
      runAssertion: "assert_claude_1",
    },
    ...overrides,
  });
}

const waitFor = waitForCondition;
const activeDrivers: ClaudeNativeDriver[] = [];
const envScope = createTempEnvScope();
const setEnvTemp = (vars: Record<string, string | undefined>) =>
  envScope.set(vars);

afterEach(async () => {
  for (const d of activeDrivers.splice(0)) {
    await d.disposeConnection("conn_claude_1");
  }
  envScope.restore();
});

afterAll(() => {
  workspaceFixture.cleanup();
});

describe("ClaudeNativeDriver", () => {
  test("probe detects online, needs_auth, and offline states", async () => {
    const driver = createClaudeNativeDriver();
    const online = await driver.probe(makeCtx());
    expect(online.ok).toBe(true);
    expect(online.status).toBe("online");
    expect(online.version).toBe("2.1.330 (Claude Code)");
    expect(online.capabilities.httpPushHooks).toBe(true);
    expect(online.capabilities.costTelemetry).toBe("exact");

    setEnvTemp({ MOCK_CLAUDE_LOGGED_OUT: "1" });
    const needsAuth = await driver.probe(makeCtx());
    expect(needsAuth.ok).toBe(false);
    expect(needsAuth.status).toBe("needs_auth");

    const offline = await driver.probe(
      makeCtx({
        commandConfig: {
          command: "/nonexistent/claude-binary-xyz",
          args: [],
        },
      }),
    );
    expect(offline.ok).toBe(false);
    expect(offline.status).toBe("offline");
  });

  test("omits ANTHROPIC_API_KEY on consumer_oauth, strips server secrets, never passes --bare, and injects --settings HTTP hooks + --max-budget-usd + --resume/--fork-session", async () => {
    setEnvTemp({
      MOCK_CLAUDE_MODE: "env-and-flags",
      ANTHROPIC_API_KEY: "sk-ant-MUST-BE-STRIPPED-IN-OAUTH",
      DATABASE_URL: "postgres://secret",
      KEY_ENCRYPTION_KEY: "secret-enc",
      BETTER_AUTH_SECRET: "secret-auth",
      AGENT_TOOL_TOKEN: "secret-tool",
    });

    // Direct env helper check
    const oauthEnv = buildClaudeChildEnv({
      authMode: "consumer_oauth",
      commandConfig: {
        envAllowlist: ["ANTHROPIC_API_KEY", "DATABASE_URL"],
      },
    });
    expect("ANTHROPIC_API_KEY" in oauthEnv).toBe(false);
    expect("DATABASE_URL" in oauthEnv).toBe(false);

    const apiKeyEnv = buildClaudeChildEnv({
      authMode: "api_key",
      secrets: { outboundToken: "sk-ant-vault-key" },
    });
    expect(apiKeyEnv.ANTHROPIC_API_KEY).toBe("sk-ant-vault-key");

    const driver = createClaudeNativeDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    const ctx = makeCtx({
      authMode: "consumer_oauth",
      commandConfig: {
        command: process.execPath,
        // Even if caller passes --bare in custom args, driver MUST strip it for hooks/OAuth!
        args: [mockScriptPath, "--bare"],
        allowedWorkspaces: [allowedDir],
        envAllowlist: [
          "MOCK_CLAUDE_MODE",
          "ANTHROPIC_API_KEY",
          "DATABASE_URL",
          "KEY_ENCRYPTION_KEY",
          "BETTER_AUTH_SECRET",
          "AGENT_TOOL_TOKEN",
        ],
      },
    });

    const handle = await driver.startOrResumeRun(
      ctx,
      makeInput({ forkFromExternalSessionId: "prev_sess_77" }),
      (e) => events.push(e),
    );
    expect(handle.externalSessionId).toBe("claude_sess_real_42");

    await waitFor(() => events.find((e) => e.type === "run.terminal"));

    const delta = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.channel === "output",
    );
    const snap = JSON.parse(delta!.delta);

    // Required stream-json CLI flags
    expect(snap.argv).toContain("-p");
    expect(snap.argv).toContain("--input-format");
    expect(snap.argv).toContain("--output-format");
    expect(snap.argv).toContain("--verbose");
    expect(snap.argv).toContain("--include-partial-messages");
    expect(snap.argv).toContain("--permission-prompts");
    expect(snap.argv).toContain("host");
    expect(snap.argv).toContain("--max-budget-usd");
    expect(snap.argv).toContain("2.5");
    expect(snap.argv).toContain("--resume");
    expect(snap.argv).toContain("prev_sess_77");
    expect(snap.argv).toContain("--fork-session");
    expect(snap.hasBare).toBe(false);

    // Stripped env invariants inside actual child process
    expect(snap.hasAnthropicKey).toBe(false);
    expect(snap.hasDatabaseUrl).toBe(false);
    expect(snap.hasEncryptionKey).toBe(false);
    expect(snap.hasAuthSecret).toBe(false);
    expect(snap.hasAgentToolToken).toBe(false);
    expect(snap.hookToken).toBe("tok_claude_ephem_1");
    expect(snap.runAssertion).toBe("assert_claude_1");
    expect(snap.stopCap).toBe(String(CLAUDE_STOP_HOOK_MAX_ACTIVE));

    // Zero-mutation --settings HTTP push hooks verification
    const expectedSettings = buildClaudeHookSettings(
      "http://127.0.0.1:8787/api/background-agents/hooks/claude/bgs_claude_1",
    );
    expect(snap.settings).toEqual(expectedSettings);
    expect(snap.settings.allowedHttpHookUrls).toEqual([
      "http://127.0.0.1:8787/api/background-agents/hooks/claude/bgs_claude_1/*",
    ]);
    expect(snap.settings.hooks.Stop[0].hooks[0].headers.Authorization).toBe(
      `Bearer \${SUPABOTS_HOOK_TOKEN}`,
    );
    expect(snap.settings.hooks.Stop[0].hooks[0].allowedEnvVars).toContain(
      "SUPABOTS_HOOK_TOKEN",
    );
    expect(snap.settings.hooks.SubagentStop[0].hooks[0].type).toBe("http");
    expect(snap.settings.hooks.Notification[0].hooks[0].type).toBe("http");
    expect(snap.settings.hooks.PermissionRequest[0].hooks[0].type).toBe("http");
  });

  test("enforces realpath workspace confinement including symlink escapes", async () => {
    const driver = createClaudeNativeDriver();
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

  test("waits for system:init before emitting control_request: interrupt", async () => {
    setEnvTemp({ MOCK_CLAUDE_MODE: "delayed-init-interrupt" });
    const driver = createClaudeNativeDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    const input = makeInput();
    const startPromise = driver.startOrResumeRun(makeCtx(), input, (e) =>
      events.push(e),
    );

    // Fire cancelRun well BEFORE mock emits system:init (which takes 140ms)
    await Bun.sleep(25);
    const cancelPromise = driver.cancelRun(makeCtx(), {
      externalSessionId: input.sessionId,
      externalRunId: input.runId,
    });

    await Promise.all([startPromise, cancelPromise]);

    const terminal = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
          e.type === "run.terminal",
      ),
    );
    expect(terminal.outcome).toBe("cancelled");

    const gateDelta = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.delta.startsWith("INTERRUPT_GATE:"),
    );
    expect(gateDelta).toBeDefined();
    const gate = JSON.parse(gateDelta!.delta.slice("INTERRUPT_GATE:".length));
    expect(gate.initEmitted).toBe(true);
    expect(gate.interruptArrivedBeforeInit).toBe(false);
  });

  test("nests request_id inside control_response.response, preserves updatedInput, maps can_use_tool and result.total_cost_usd to costUsdMicros", async () => {
    setEnvTemp({ MOCK_CLAUDE_MODE: "permission-and-cost" });
    const driver = createClaudeNativeDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    const handle = await driver.startOrResumeRun(makeCtx(), makeInput(), (e) =>
      events.push(e),
    );

    const perm = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "permission.requested" }> =>
          e.type === "permission.requested" && e.requestId === "req_can_42",
      ),
    );
    expect(perm.toolName).toBe("Bash");
    expect(perm.kind).toBe("command");
    expect(perm.command).toBe("rm -rf dist");

    await driver.resolvePermission(makeCtx(), handle, "req_can_42", {
      decision: "allow_once",
      updatedInput: { command: "rm -rf ./dist-safe" },
    });

    const terminal = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
          e.type === "run.terminal",
      ),
    );
    expect(terminal.outcome).toBe("completed");
    expect(terminal.summary).toBe("Done cleanly.");

    // Verify exact nested control_response wire shape received by mock claude
    const rawDelta = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.delta.startsWith("CONTROL_RESPONSE_RAW:"),
    );
    expect(rawDelta).toBeDefined();
    const controlResp = JSON.parse(
      rawDelta!.delta.slice("CONTROL_RESPONSE_RAW:".length),
    );
    expect(controlResp.type).toBe("control_response");
    expect("request_id" in controlResp).toBe(false);
    expect(controlResp.response).toEqual({
      subtype: "success",
      request_id: "req_can_42",
      response: {
        behavior: "allow",
        updatedInput: { command: "rm -rf ./dist-safe" },
      },
    });

    // Verify total_cost_usd -> usage.costUsdMicros conversion
    const usage = events.find(
      (e): e is Extract<BgAgentEvent, { type: "usage" }> => e.type === "usage",
    );
    expect(usage).toMatchObject({
      inputTokens: 1200,
      outputTokens: 340,
      cachedTokens: 500,
      costUsdMicros: 42_500,
      model: "claude-sonnet-4-6",
    });

    const thought = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.channel === "thought",
    );
    expect(thought?.delta).toBe("Evaluating command safety...");
  });

  test("ingestWebhook honors stop_hook_active <= 3 cap and maps SubagentStop, Notification, PermissionRequest", async () => {
    const driver = createClaudeNativeDriver();

    // Stop 0 (normal stop, stop_hook_active: false)
    const stop0 = await driver.ingestWebhook(
      JSON.stringify({
        hook_event_name: "Stop",
        session_id: "sess_hook_1",
        stop_hook_active: false,
        last_assistant_message: "Initial draft done",
      }),
      {},
    );
    const t0 = stop0.find((e) => e.type === "run.terminal") as Extract<
      BgAgentEvent,
      { type: "run.terminal" }
    >;
    expect(t0.summary).toBe("Initial draft done");
    expect(t0.structuredOutput).toMatchObject({
      stopHookActiveCount: 0,
      stopHookCapExceeded: false,
      allowSteerBlock: true,
    });

    // Consecutive stop_hook_active: true calls 1, 2, 3 (all <= 3 -> allowed)
    for (let i = 1; i <= 3; i++) {
      const evs = await driver.ingestWebhook(
        JSON.stringify({
          hook_event_name: "Stop",
          session_id: "sess_hook_1",
          stop_hook_active: true,
          last_assistant_message: `Attempt ${i}`,
        }),
        {},
      );
      const term = evs.find((e) => e.type === "run.terminal") as Extract<
        BgAgentEvent,
        { type: "run.terminal" }
      >;
      expect(term.structuredOutput).toMatchObject({
        stopHookActiveCount: i,
        stopHookCapExceeded: false,
        allowSteerBlock: true,
      });
    }

    // 4th consecutive stop_hook_active: true (> 3 -> cap exceeded!)
    const capped = await driver.ingestWebhook(
      JSON.stringify({
        hook_event_name: "Stop",
        session_id: "sess_hook_1",
        stop_hook_active: true,
        last_assistant_message: "Loop 4",
      }),
      {},
    );
    const cappedTerm = capped.find((e) => e.type === "run.terminal") as Extract<
      BgAgentEvent,
      { type: "run.terminal" }
    >;
    expect(cappedTerm.structuredOutput).toMatchObject({
      stopHookActiveCount: 4,
      stopHookCapExceeded: true,
      allowSteerBlock: false,
    });

    // SubagentStop
    const subEvs = await driver.ingestWebhook(
      JSON.stringify({
        hook_event_name: "SubagentStop",
        session_id: "sess_hook_1",
        agent_id: "sub_9",
        agent_name: "explorer",
        last_assistant_message: "Found 3 matching routes",
      }),
      {},
    );
    expect(subEvs).toHaveLength(1);
    expect(subEvs[0]).toMatchObject({
      type: "tool.activity",
      callId: "sub_9",
      name: "explorer",
      phase: "completed",
      output: "Found 3 matching routes",
    });

    // Notification (idle_prompt -> waiting_input + input.requested)
    const notifyEvs = await driver.ingestWebhook(
      JSON.stringify({
        hook_event_name: "Notification",
        session_id: "sess_hook_1",
        notification_type: "idle_prompt",
        message: "Waiting for schema choice",
      }),
      {},
    );
    expect(notifyEvs.some((e) => e.type === "input.requested")).toBe(true);

    // PermissionRequest -> waiting_permission + permission.requested
    const permEvs = await driver.ingestWebhook(
      JSON.stringify({
        hook_event_name: "PermissionRequest",
        session_id: "sess_hook_1",
        tool_name: "Bash",
        tool_use_id: "toolu_hook_1",
        tool_input: { command: "git push --force" },
      }),
      {},
    );
    const permEv = permEvs.find((e) => e.type === "permission.requested") as
      | Extract<BgAgentEvent, { type: "permission.requested" }>
      | undefined;
    expect(permEv?.requestId).toBe("toolu_hook_1");
    expect(permEv?.command).toBe("git push --force");
  });

  test("supports --resume without --fork-session and deny control_response with nested request_id", async () => {
    setEnvTemp({ MOCK_CLAUDE_MODE: "env-and-flags" });
    const driver = createClaudeNativeDriver();
    activeDrivers.push(driver);
    const resumeEvents: BgAgentEvent[] = [];

    await driver.startOrResumeRun(
      makeCtx(),
      makeInput({ externalSessionId: "sess_resume_only" }),
      (e) => resumeEvents.push(e),
    );
    await waitFor(() => resumeEvents.find((e) => e.type === "run.terminal"));
    const delta = resumeEvents.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta",
    );
    const snap = JSON.parse(delta!.delta);
    expect(snap.argv).toContain("--resume");
    expect(snap.argv).toContain("sess_resume_only");
    expect(snap.argv).not.toContain("--fork-session");
    await driver.disposeConnection("conn_claude_1");

    // Verify deny response also nests request_id inside response
    setEnvTemp({ MOCK_CLAUDE_MODE: "permission-and-cost" });
    const denyEvents: BgAgentEvent[] = [];
    const h2 = await driver.startOrResumeRun(makeCtx(), makeInput(), (e) =>
      denyEvents.push(e),
    );
    await waitFor(() =>
      denyEvents.find(
        (e) =>
          e.type === "permission.requested" && e.requestId === "req_can_42",
      ),
    );
    await driver.resolvePermission(makeCtx(), h2, "req_can_42", {
      decision: "deny",
      note: "Do not delete dist",
    });
    await waitFor(() => denyEvents.find((e) => e.type === "run.terminal"));
    const rawResp = denyEvents.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.delta.startsWith("CONTROL_RESPONSE_RAW:"),
    );
    const parsed = JSON.parse(
      rawResp!.delta.slice("CONTROL_RESPONSE_RAW:".length),
    );
    expect("request_id" in parsed).toBe(false);
    expect(parsed.response).toEqual({
      subtype: "success",
      request_id: "req_can_42",
      response: {
        behavior: "deny",
        message: "Do not delete dist",
        interrupt: false,
      },
    });
  });

  test("steerRun(mode='steer') suppresses premature run.terminal:cancelled and keeps AbortSignal attached", async () => {
    setEnvTemp({ MOCK_CLAUDE_MODE: "steer-mid-turn" });
    const driver = createClaudeNativeDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];
    const ac = new AbortController();

    const handle = await driver.startOrResumeRun(
      makeCtx(),
      makeInput({ prompt: "Initial long task", signal: ac.signal }),
      (e) => events.push(e),
    );
    await waitFor(() =>
      events.find(
        (e) => e.type === "text.delta" && e.delta === "INITIAL_STREAMING",
      ),
    );

    await driver.steerRun(makeCtx(), handle, "STEER:switch to plan B", "steer");

    const terminals = await waitFor(() => {
      const list = events.filter(
        (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
          e.type === "run.terminal",
      );
      return list.length > 0 ? list : undefined;
    });

    // Must NOT emit a premature cancelled terminal during steer interrupt!
    expect(terminals).toHaveLength(1);
    expect(terminals[0]?.outcome).toBe("completed");
    expect(terminals[0]?.summary).toBe("Steered turn finished.");
    expect(
      events.some((e) => e.type === "status" && e.status === "cancelled"),
    ).toBe(false);
    expect(
      events.some(
        (e) =>
          e.type === "text.delta" &&
          e.delta === "STEERED_OK:STEER:switch to plan B",
      ),
    ).toBe(true);
  });

  test("aborts promptly on pre-system:init AbortSignal without hanging initTimeoutMs and cleans up prior runId on live reuse", async () => {
    setEnvTemp({ MOCK_CLAUDE_MODE: "hung-init" });
    const driver = createClaudeNativeDriver({ initTimeoutMs: 10_000 });
    activeDrivers.push(driver);
    const ac = new AbortController();

    const startedAt = Date.now();
    const startPromise = driver.startOrResumeRun(
      makeCtx(),
      makeInput({ signal: ac.signal }),
      () => {},
    );
    setTimeout(() => ac.abort(), 40);

    await expect(startPromise).rejects.toThrow(/aborted/i);
    // Must abort promptly (well below 10_000ms initTimeoutMs)
    expect(Date.now() - startedAt).toBeLessThan(2_000);

    // Live session reuse updates runId cleanly without pinning prior runId
    setEnvTemp({ MOCK_CLAUDE_MODE: "env-and-flags" });
    const ev1: BgAgentEvent[] = [];
    const h1 = await driver.startOrResumeRun(
      makeCtx(),
      makeInput({ runId: "bgr_run_1" }),
      (e) => ev1.push(e),
    );
    await waitFor(() => ev1.find((e) => e.type === "run.terminal"));

    const ev2: BgAgentEvent[] = [];
    const h2 = await driver.startOrResumeRun(
      makeCtx(),
      makeInput({
        runId: "bgr_run_2",
        externalSessionId: h1.externalSessionId,
      }),
      (e) => ev2.push(e),
    );
    expect(h2.externalSessionId).toBe(h1.externalSessionId);
    await waitFor(() => ev2.find((e) => e.type === "run.terminal"));
  });

  test("enforces unified env-guard secrets, fail-closed empty allowedWorkspaces, accurate mcpInjection=false, PascalCase hook URLs, and strips permission-escalation CLI flags", async () => {
    expect(CLAUDE_NATIVE_CAPABILITIES.mcpInjection).toBe(false);

    // PascalCase hook URLs match POST /hooks/claude/:sessionId/:event
    const hookSettings = buildClaudeHookSettings(
      "http://127.0.0.1:8787/api/background-agents/hooks/claude/bgs_1",
    );
    expect(hookSettings.hooks.Stop[0]?.hooks[0]?.url).toEndWith("/Stop");
    expect(hookSettings.hooks.SubagentStop[0]?.hooks[0]?.url).toEndWith(
      "/SubagentStop",
    );
    expect(hookSettings.hooks.Notification[0]?.hooks[0]?.url).toEndWith(
      "/Notification",
    );
    expect(hookSettings.hooks.PermissionRequest[0]?.hooks[0]?.url).toEndWith(
      "/PermissionRequest",
    );

    // Unified env-guard blocks POSTGRES_PASSWORD, DESKTOP_HOST_TOKEN, REDIS_URL, and lowercase database_url
    const env = buildClaudeChildEnv(
      {
        authMode: "api_key",
        commandConfig: {
          envAllowlist: [
            "POSTGRES_PASSWORD",
            "DESKTOP_HOST_TOKEN",
            "REDIS_URL",
            "database_url",
            "SAFE_CLAUDE_VAR",
          ],
        },
      },
      undefined,
      {
        PATH: "/usr/bin",
        POSTGRES_PASSWORD: "pg-secret",
        DESKTOP_HOST_TOKEN: "desktop-secret",
        REDIS_URL: "redis://secret",
        database_url: "postgres://lower",
        SAFE_CLAUDE_VAR: "ok",
      },
    );
    expect(env.POSTGRES_PASSWORD).toBeUndefined();
    expect(env.DESKTOP_HOST_TOKEN).toBeUndefined();
    expect(env.REDIS_URL).toBeUndefined();
    expect(env.database_url).toBeUndefined();
    expect(env.SAFE_CLAUDE_VAR).toBe("ok");

    // Fail-closed on empty allowedWorkspaces
    const driver = createClaudeNativeDriver();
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

    // User-supplied permission flags cannot override read_only -> plan
    setEnvTemp({ MOCK_CLAUDE_MODE: "env-and-flags" });
    const events: BgAgentEvent[] = [];
    await driver.startOrResumeRun(
      makeCtx({
        commandConfig: {
          command: process.execPath,
          args: [
            mockScriptPath,
            "--dangerously-skip-permissions",
            "--permission-mode",
            "bypassPermissions",
            "--permission-mode=bypassPermissions",
            "--permission-prompts=none",
          ],
          allowedWorkspaces: [allowedDir],
          envAllowlist: ["MOCK_CLAUDE_MODE"],
        },
      }),
      makeInput({ permissionMode: "read_only" }),
      (e) => events.push(e),
    );
    await waitFor(() => events.find((e) => e.type === "run.terminal"));
    const delta = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.channel === "output",
    );
    const snap = JSON.parse(delta!.delta) as { argv: string[] };
    expect(snap.argv).not.toContain("--dangerously-skip-permissions");
    expect(snap.argv).not.toContain("bypassPermissions");
    expect(snap.argv).not.toContain("--permission-mode=bypassPermissions");
    expect(snap.argv).not.toContain("--permission-prompts=none");
    const modeIdx = snap.argv.indexOf("--permission-mode");
    expect(modeIdx).toBeGreaterThan(-1);
    expect(snap.argv[modeIdx + 1]).toBe("plan");
    const promptsIdx = snap.argv.indexOf("--permission-prompts");
    expect(promptsIdx).toBeGreaterThan(-1);
    expect(snap.argv[promptsIdx + 1]).toBe("host");
  });
});
