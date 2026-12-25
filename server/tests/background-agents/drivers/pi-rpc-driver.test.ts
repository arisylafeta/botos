import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildPiChildEnv,
  createPiRpcDriver,
  type PiRpcDriver,
} from "../../../src/background-agents/drivers/pi-rpc-driver";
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

const workspaceFixture = createWorkspaceFixture("supabots-pi-driver-test");
const { tempDir, allowedDir, outsideDir, escapeSymlink } = workspaceFixture;

const mockScriptPath = join(tempDir, "mock-pi.ts");

writeFileSync(
  mockScriptPath,
  `
const args = process.argv.slice(2);

if (args.includes("--version")) {
  console.log("pi 1.4.2");
  process.exit(0);
}

const mode = process.env.MOCK_PI_MODE || "streaming";
let currentSessionId = "pi_sess_001";
let currentSessionFile = "/home/dev/.pi/agent/sessions/--repo--/2026-12-25_pi_sess_001.jsonl";
const commandLog: string[] = [];
const uiResponses: Array<Record<string, unknown>> = [];

function emitRaw(rawLine: string) {
  process.stdout.write(rawLine + "\\n");
}

function emit(obj: Record<string, unknown>) {
  emitRaw(JSON.stringify(obj));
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
      await handleCmd(JSON.parse(line));
    }
    idx = buf.indexOf("\\n");
  }
}

async function handleCmd(cmd: Record<string, unknown>) {
  const type = String(cmd.type || "");
  const id = cmd.id;
  commandLog.push(type);

  if (type === "extension_ui_response") {
    uiResponses.push(cmd);
    if (cmd.id === "ui_confirm_1") {
      emit({
        type: "extension_ui_request",
        id: "ui_select_2",
        method: "select",
        title: "Choose target branch",
        options: ["main", "release/v2"],
      });
    } else if (cmd.id === "ui_select_2") {
      emit({
        type: "extension_ui_request",
        id: "ui_input_3",
        method: "input",
        title: "Enter tag name",
        placeholder: "v2.0.0",
      });
    } else if (cmd.id === "ui_input_3") {
      emit({
        type: "extension_ui_request",
        id: "ui_editor_4",
        method: "editor",
        title: "Edit release notes",
        prefill: "Initial notes",
      });
    } else if (cmd.id === "ui_editor_4") {
      emit({
        type: "message_update",
        assistantMessageEvent: {
          type: "text_delta",
          delta: "UI_RESPONSES:" + JSON.stringify(uiResponses),
        },
      });
      emit({
        type: "agent_end",
        messages: [{ role: "assistant", content: [{ type: "text", text: "UI flow completed" }] }],
        willRetry: false,
      });
      emit({ type: "agent_settled" });
    }
    return;
  }

  if (type === "fork") {
    currentSessionId = "pi_sess_forked_" + String(cmd.entryId || "");
    currentSessionFile = "/home/dev/.pi/agent/sessions/--repo--/2026-12-25_" + currentSessionId + ".jsonl";
    emit({
      type: "response",
      id,
      command: "fork",
      success: true,
      data: { entryId: cmd.entryId, sessionId: currentSessionId },
    });
    return;
  }

  if (type === "get_state") {
    emit({
      type: "response",
      id,
      command: "get_state",
      success: true,
      data: {
        sessionId: currentSessionId,
        sessionFile: currentSessionFile,
        model: { provider: "anthropic", id: "claude-sonnet-4-6" },
        thinkingLevel: "high",
        isStreaming: false,
        isCompacting: false,
      },
    });
    return;
  }

  if (type === "prompt") {
    if (mode === "delayed-prompt-abort") {
      await Bun.sleep(120);
      emit({
        type: "response",
        id,
        command: "prompt",
        success: true,
        data: { disposition: "started" },
      });
      emit({ type: "agent_start" });
      return;
    }

    if (mode === "handled-disposition") {
      // Sep-2026 disposition: "handled" — deliberately DO NOT emit agent_settled!
      emit({
        type: "response",
        id,
        command: "prompt",
        success: true,
        data: { disposition: "handled", message: "Extension handled /status" },
      });
      return;
    }

    emit({
      type: "response",
      id,
      command: "prompt",
      success: true,
      data: { disposition: "started" },
    });

    if (mode === "env-and-flags") {
      const snap = {
        argv: args,
        hasDatabaseUrl: "DATABASE_URL" in process.env,
        hasEncryptionKey: "KEY_ENCRYPTION_KEY" in process.env,
        hasAuthSecret: "BETTER_AUTH_SECRET" in process.env,
        hasAgentToolToken: "AGENT_TOOL_TOKEN" in process.env,
        hasAnthropicKey: "ANTHROPIC_API_KEY" in process.env,
        hasOpenAiKey: "OPENAI_API_KEY" in process.env,
        hasGeminiKey: "GEMINI_API_KEY" in process.env,
        hasOpenRouterKey: "OPENROUTER_API_KEY" in process.env,
        hasAnthropicOAuthToken: "ANTHROPIC_OAUTH_TOKEN" in process.env,
        hasXaiKey: "XAI_API_KEY" in process.env,
        hasCopilotToken: "COPILOT_GITHUB_TOKEN" in process.env,
        hasDeepseekKey: "DEEPSEEK_API_KEY" in process.env,
        hasMistralKey: "MISTRAL_API_KEY" in process.env,
        hasGroqKey: "GROQ_API_KEY" in process.env,
        customAllowed: process.env.CUSTOM_PI_VAR ?? null,
      };
      emit({ type: "agent_start" });
      emit({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: JSON.stringify(snap) },
      });
      emit({ type: "agent_settled" });
      return;
    }

    if (mode === "lf-and-streaming") {
      emit({ type: "agent_start" });
      emit({
        type: "message_update",
        assistantMessageEvent: { type: "thinking_delta", delta: "Inspecting workspace..." },
      });
      // CRITICAL LANDMINE: emit raw literal U+2028 (Line Separator) and U+2029 (Paragraph Separator)
      // inside a single LF-terminated JSON line, split across two stdout chunks!
      const rawLineWithUnicodeSeps =
        '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"lineA\\u2028lineB\\u2029lineC"}}';
      const splitAt = Math.floor(rawLineWithUnicodeSeps.length / 2);
      process.stdout.write(rawLineWithUnicodeSeps.slice(0, splitAt));
      await Bun.sleep(10);
      process.stdout.write(rawLineWithUnicodeSeps.slice(splitAt) + "\\n");

      emit({
        type: "tool_execution_start",
        toolCallId: "tc_edit_1",
        toolName: "edit",
        args: { path: "src/index.ts", oldText: "old()", newText: "new()" },
      });
      emit({
        type: "tool_execution_update",
        toolCallId: "tc_edit_1",
        toolName: "edit",
        partialResult: "applying patch...",
      });
      emit({
        type: "tool_execution_end",
        toolCallId: "tc_edit_1",
        toolName: "edit",
        result: {
          content: [{ type: "text", text: "Edited src/index.ts" }],
          details: { diff: "@@ -1 +1 @@\\n-old()\\n+new()" },
        },
        isError: false,
      });
      emit({ type: "compaction_start", reason: "threshold" });
      emit({ type: "compaction_end", reason: "threshold", aborted: false, willRetry: false });
      emit({
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "lineA\\u2028lineB\\u2029lineC" }],
          usage: { input: 900, output: 180, cacheRead: 200, cost: { total: 0.0125 } },
        },
      });
      emit({
        type: "agent_end",
        messages: [{ role: "assistant", content: [{ type: "text", text: "lineA\\u2028lineB\\u2029lineC" }] }],
        willRetry: false,
      });
      emit({ type: "agent_settled" });
      return;
    }

    if (mode === "steer-and-cancel") {
      emit({ type: "agent_start" });
      return;
    }

    if (mode === "extension-ui") {
      emit({ type: "agent_start" });
      // Fire-and-forget notification (must NOT trigger a response on stdin)
      emit({
        type: "extension_ui_request",
        id: "ui_notify_0",
        method: "notify",
        message: "Extension loaded",
        notifyType: "info",
      });
      emit({
        type: "extension_ui_request",
        id: "ui_confirm_1",
        method: "confirm",
        title: "Deploy release?",
        message: "This updates production tags",
      });
      return;
    }

    emit({ type: "agent_start" });
    emit({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "DONE:" + currentSessionId + ":" + JSON.stringify(args) },
    });
    emit({ type: "agent_settled" });
    return;
  }

  if (type === "steer") {
    emit({
      type: "response",
      id,
      command: "steer",
      success: true,
      data: { disposition: "queued" },
    });
    emit({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "GOT_STEER:" + String(cmd.message) },
    });
    return;
  }

  if (type === "follow_up") {
    emit({
      type: "response",
      id,
      command: "follow_up",
      success: true,
      data: { disposition: "queued" },
    });
    emit({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "GOT_FOLLOW_UP:" + String(cmd.message) },
    });
    return;
  }

  if (type === "clear_queue") {
    emit({
      type: "response",
      id,
      command: "clear_queue",
      success: true,
      data: { steering: [], followUp: [] },
    });
    return;
  }

  if (type === "abort") {
    emit({
      type: "response",
      id,
      command: "abort",
      success: true,
      data: {},
    });
    emit({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "CANCEL_SEQUENCE:" + JSON.stringify(commandLog) },
    });
    emit({ type: "agent_settled" });
    return;
  }
}
`,
);

function makeCtx(
  overrides: Partial<DriverConnectionContext> = {},
): DriverConnectionContext {
  return createTestDriverContext("pi_rpc", {
    connectionId: "conn_pi_1",
    slug: "pi-local",
    name: "Pi Local",
    commandConfig: {
      command: process.execPath,
      args: [mockScriptPath],
      allowedWorkspaces: [allowedDir],
      defaultWorkspace: allowedDir,
      envAllowlist: ["MOCK_PI_MODE", "CUSTOM_PI_VAR"],
    },
    ...overrides,
  });
}

function makeInput(
  overrides: Partial<DriverStartInput> = {},
): DriverStartInput {
  return createTestStartInput({
    sessionId: "bgs_pi_1",
    runId: "bgr_pi_1",
    idempotencyKey: "idem_pi_1",
    prompt: "Refactor the parser",
    cwd: allowedDir,
    model: "anthropic/claude-sonnet-4-6",
    effort: "high",
    callbacks: {
      ephemeralToken: "tok_pi_1",
      runAssertion: "assert_pi_1",
    },
    ...overrides,
  });
}

const waitFor = waitForCondition;
const activeDrivers: PiRpcDriver[] = [];
const envScope = createTempEnvScope();
const setEnvTemp = (vars: Record<string, string | undefined>) =>
  envScope.set(vars);

afterEach(async () => {
  for (const d of activeDrivers.splice(0)) {
    await d.disposeConnection("conn_pi_1");
  }
  envScope.restore();
});

afterAll(() => {
  workspaceFixture.cleanup();
});

describe("PiRpcDriver", () => {
  test("probe detects online and offline states", async () => {
    const driver = createPiRpcDriver();
    const online = await driver.probe(makeCtx());
    expect(online.ok).toBe(true);
    expect(online.status).toBe("online");
    expect(online.version).toBe("pi 1.4.2");
    expect(online.capabilities.nativeMidTurnSteer).toBe(true);
    expect(online.capabilities.sessionFork).toBe(true);

    const offline = await driver.probe(
      makeCtx({
        commandConfig: {
          command: "/nonexistent/pi-binary-xyz",
          args: [],
        },
      }),
    );
    expect(offline.ok).toBe(false);
    expect(offline.status).toBe("offline");
  });

  test("spawns --mode rpc --no-themes with stripped env allowlist, omits ANTHROPIC_API_KEY on consumer_oauth, and enforces realpath confinement", async () => {
    setEnvTemp({
      MOCK_PI_MODE: "env-and-flags",
      DATABASE_URL: "postgres://secret",
      KEY_ENCRYPTION_KEY: "secret-enc",
      BETTER_AUTH_SECRET: "secret-auth",
      AGENT_TOOL_TOKEN: "secret-tool",
      ANTHROPIC_API_KEY: "sk-ant-strip-in-oauth",
      OPENAI_API_KEY: "sk-openai-host-secret",
      GEMINI_API_KEY: "gemini-host-secret",
      OPENROUTER_API_KEY: "openrouter-host-secret",
      ANTHROPIC_OAUTH_TOKEN: "ant-oauth-host-secret",
      XAI_API_KEY: "xai-host-secret",
      COPILOT_GITHUB_TOKEN: "gh-copilot-host-secret",
      DEEPSEEK_API_KEY: "deepseek-host-secret",
      MISTRAL_API_KEY: "mistral-host-secret",
      GROQ_API_KEY: "groq-host-secret",
      CUSTOM_PI_VAR: "pi-allowed-ok",
    });

    const directEnv = buildPiChildEnv({
      authMode: "consumer_oauth",
      commandConfig: {
        envAllowlist: ["DATABASE_URL", "ANTHROPIC_API_KEY", "CUSTOM_PI_VAR"],
      },
    });
    expect("DATABASE_URL" in directEnv).toBe(false);
    expect("ANTHROPIC_API_KEY" in directEnv).toBe(false);
    expect("OPENAI_API_KEY" in directEnv).toBe(false);
    expect("GEMINI_API_KEY" in directEnv).toBe(false);
    expect("OPENROUTER_API_KEY" in directEnv).toBe(false);
    expect("ANTHROPIC_OAUTH_TOKEN" in directEnv).toBe(false);
    expect("XAI_API_KEY" in directEnv).toBe(false);
    expect("COPILOT_GITHUB_TOKEN" in directEnv).toBe(false);
    expect("DEEPSEEK_API_KEY" in directEnv).toBe(false);
    expect("MISTRAL_API_KEY" in directEnv).toBe(false);
    expect("GROQ_API_KEY" in directEnv).toBe(false);
    expect(directEnv.CUSTOM_PI_VAR).toBe("pi-allowed-ok");

    // Non-allowlisted provider keys must also NOT leak under api_key mode unless explicitly allowlisted
    const apiModeDefaultEnv = buildPiChildEnv({
      authMode: "api_key",
      commandConfig: { envAllowlist: [] },
    });
    expect("OPENAI_API_KEY" in apiModeDefaultEnv).toBe(false);
    expect("GEMINI_API_KEY" in apiModeDefaultEnv).toBe(false);
    expect("ANTHROPIC_API_KEY" in apiModeDefaultEnv).toBe(false);

    // Explicitly allowlisted provider key passes under api_key mode
    const apiModeAllowedEnv = buildPiChildEnv({
      authMode: "api_key",
      commandConfig: { envAllowlist: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"] },
    });
    expect(apiModeAllowedEnv.OPENAI_API_KEY).toBe("sk-openai-host-secret");
    expect(apiModeAllowedEnv.ANTHROPIC_API_KEY).toBe("sk-ant-strip-in-oauth");

    const driver = createPiRpcDriver();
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

    const events: BgAgentEvent[] = [];
    const ctx = makeCtx({
      commandConfig: {
        command: process.execPath,
        args: [mockScriptPath],
        allowedWorkspaces: [allowedDir],
        envAllowlist: [
          "MOCK_PI_MODE",
          "CUSTOM_PI_VAR",
          "DATABASE_URL",
          "KEY_ENCRYPTION_KEY",
          "BETTER_AUTH_SECRET",
          "AGENT_TOOL_TOKEN",
          "ANTHROPIC_API_KEY",
        ],
      },
    });

    await driver.startOrResumeRun(ctx, makeInput(), (e) => events.push(e));
    await waitFor(() => events.find((e) => e.type === "run.terminal"));

    const delta = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.channel === "output",
    );
    const snap = JSON.parse(delta!.delta);

    expect(snap.argv).toContain("--mode");
    expect(snap.argv).toContain("rpc");
    expect(snap.argv).toContain("--no-themes");
    expect(snap.argv).toContain("--model");
    expect(snap.argv).toContain("anthropic/claude-sonnet-4-6");
    expect(snap.argv).toContain("--thinking");
    expect(snap.argv).toContain("high");
    expect(snap.hasDatabaseUrl).toBe(false);
    expect(snap.hasEncryptionKey).toBe(false);
    expect(snap.hasAuthSecret).toBe(false);
    expect(snap.hasAgentToolToken).toBe(false);
    expect(snap.hasAnthropicKey).toBe(false);
    expect(snap.hasOpenAiKey).toBe(false);
    expect(snap.hasGeminiKey).toBe(false);
    expect(snap.hasOpenRouterKey).toBe(false);
    expect(snap.hasAnthropicOAuthToken).toBe(false);
    expect(snap.hasXaiKey).toBe(false);
    expect(snap.hasCopilotToken).toBe(false);
    expect(snap.hasDeepseekKey).toBe(false);
    expect(snap.hasMistralKey).toBe(false);
    expect(snap.hasGroqKey).toBe(false);
    expect(snap.customAllowed).toBe("pi-allowed-ok");
  });

  test("preserves strict LF-only framing with \\u2028/\\u2029, captures sessionFilePath via get_state, and maps message_update / tool_execution_* / compaction_* / usage", async () => {
    setEnvTemp({ MOCK_PI_MODE: "lf-and-streaming" });
    const driver = createPiRpcDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    const handle = await driver.startOrResumeRun(makeCtx(), makeInput(), (e) =>
      events.push(e),
    );
    expect(handle.externalSessionId).toBe("pi_sess_001");

    const bound = events.find(
      (e): e is Extract<BgAgentEvent, { type: "session.bound" }> =>
        e.type === "session.bound",
    );
    expect(bound?.sessionFilePath).toBe(
      "/home/dev/.pi/agent/sessions/--repo--/2026-12-25_pi_sess_001.jsonl",
    );

    const terminal = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
          e.type === "run.terminal",
      ),
    );
    expect(terminal.outcome).toBe("completed");
    expect(terminal.summary).toBe("lineA\u2028lineB\u2029lineC");

    // Verify LF-only framing preserved literal \u2028 and \u2029 inside one JSON line
    const textDelta = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.channel === "output",
    );
    expect(textDelta?.delta).toBe("lineA\u2028lineB\u2029lineC");

    const thoughtDelta = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.channel === "thought",
    );
    expect(thoughtDelta?.delta).toBe("Inspecting workspace...");

    // Tool execution lifecycle + structured edit diff
    const toolStarted = events.find(
      (e): e is Extract<BgAgentEvent, { type: "tool.activity" }> =>
        e.type === "tool.activity" &&
        e.callId === "tc_edit_1" &&
        e.phase === "started",
    );
    const toolUpdated = events.find(
      (e): e is Extract<BgAgentEvent, { type: "tool.activity" }> =>
        e.type === "tool.activity" &&
        e.callId === "tc_edit_1" &&
        e.phase === "updated",
    );
    const toolCompleted = events.find(
      (e): e is Extract<BgAgentEvent, { type: "tool.activity" }> =>
        e.type === "tool.activity" &&
        e.callId === "tc_edit_1" &&
        e.phase === "completed",
    );
    expect(toolStarted?.name).toBe("edit");
    expect(toolUpdated?.output).toBe("applying patch...");
    expect(toolCompleted?.diff).toEqual({
      path: "src/index.ts",
      oldText: "old()",
      newText: "new()",
      unified: "@@ -1 +1 @@\n-old()\n+new()",
    });

    // Compaction events mapped cleanly
    expect(
      events.some(
        (e) => e.type === "status" && e.label === "compaction_start:threshold",
      ),
    ).toBe(true);
    expect(
      events.some((e) => e.type === "status" && e.label === "compaction_end"),
    ).toBe(true);

    // Usage + cost telemetry
    const usage = events.find(
      (e): e is Extract<BgAgentEvent, { type: "usage" }> => e.type === "usage",
    );
    expect(usage).toMatchObject({
      inputTokens: 900,
      outputTokens: 180,
      cachedTokens: 200,
      costUsdMicros: 12_500,
    });
  });

  test("emits terminal immediately without hanging when prompt returns Sep-2026 disposition: handled", async () => {
    setEnvTemp({ MOCK_PI_MODE: "handled-disposition" });
    const driver = createPiRpcDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    const handle = await driver.startOrResumeRun(
      makeCtx(),
      makeInput({ prompt: "/status" }),
      (e) => events.push(e),
    );
    expect(handle.externalSessionId).toBe("pi_sess_001");

    const terminal = events.find(
      (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
        e.type === "run.terminal",
    );
    expect(terminal).toBeDefined();
    expect(terminal?.outcome).toBe("completed");
    expect(terminal?.summary).toBe("Extension handled /status");
  });

  test("sends native steer and follow_up, and orders clear_queue BEFORE abort on cancelRun", async () => {
    setEnvTemp({ MOCK_PI_MODE: "steer-and-cancel" });
    const driver = createPiRpcDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    const handle = await driver.startOrResumeRun(makeCtx(), makeInput(), (e) =>
      events.push(e),
    );

    await driver.steerRun(makeCtx(), handle, "Change approach now", "steer");
    await driver.steerRun(
      makeCtx(),
      handle,
      "Run format after finishing",
      "follow_up",
    );

    await waitFor(() =>
      events.find(
        (e) =>
          e.type === "text.delta" &&
          e.delta === "GOT_STEER:Change approach now",
      ),
    );
    await waitFor(() =>
      events.find(
        (e) =>
          e.type === "text.delta" &&
          e.delta === "GOT_FOLLOW_UP:Run format after finishing",
      ),
    );

    await driver.cancelRun(makeCtx(), handle);

    const terminal = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
          e.type === "run.terminal",
      ),
    );
    expect(terminal.outcome).toBe("cancelled");

    const seqEv = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.delta.startsWith("CANCEL_SEQUENCE:"),
    );
    const seq = JSON.parse(
      seqEv!.delta.slice("CANCEL_SEQUENCE:".length),
    ) as string[];
    const clearIdx = seq.indexOf("clear_queue");
    const abortIdx = seq.indexOf("abort");
    expect(clearIdx).toBeGreaterThan(-1);
    expect(abortIdx).toBeGreaterThan(clearIdx);
  });

  test("forks session via forkFromExternalSessionId and captures forked sessionFilePath", async () => {
    setEnvTemp({ MOCK_PI_MODE: "fork" });
    const driver = createPiRpcDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    const handle = await driver.startOrResumeRun(
      makeCtx(),
      makeInput({
        forkFromExternalSessionId: "/tmp/original-session.jsonl#entry_42",
      }),
      (e) => events.push(e),
    );

    expect(handle.externalSessionId).toBe("pi_sess_forked_entry_42");
    const bound = events.find(
      (e): e is Extract<BgAgentEvent, { type: "session.bound" }> =>
        e.type === "session.bound",
    );
    expect(bound?.sessionFilePath).toBe(
      "/home/dev/.pi/agent/sessions/--repo--/2026-12-25_pi_sess_forked_entry_42.jsonl",
    );
    await waitFor(() => events.find((e) => e.type === "run.terminal"));
  });

  test("handles bidirectional extension_ui_request/extension_ui_response for confirm, select, input, and editor", async () => {
    setEnvTemp({ MOCK_PI_MODE: "extension-ui" });
    const driver = createPiRpcDriver();
    activeDrivers.push(driver);
    const events: BgAgentEvent[] = [];

    const handle = await driver.startOrResumeRun(makeCtx(), makeInput(), (e) =>
      events.push(e),
    );

    // 1. confirm -> permission.requested -> resolvePermission
    const confirmEv = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "permission.requested" }> =>
          e.type === "permission.requested" && e.requestId === "ui_confirm_1",
      ),
    );
    expect(confirmEv.title).toContain("Deploy release?");
    await driver.resolvePermission(makeCtx(), handle, "ui_confirm_1", {
      decision: "allow_once",
    });

    // 2. select -> input.requested (select) -> respondInput
    const selectEv = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "input.requested" }> =>
          e.type === "input.requested" && e.requestId === "ui_select_2",
      ),
    );
    expect(selectEv.inputKind).toBe("select");
    expect(selectEv.choices).toEqual(["main", "release/v2"]);
    await driver.respondInput(makeCtx(), handle, "ui_select_2", "release/v2");

    // 3. input -> input.requested (text) -> respondInput
    const inputEv = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "input.requested" }> =>
          e.type === "input.requested" && e.requestId === "ui_input_3",
      ),
    );
    expect(inputEv.inputKind).toBe("text");
    await driver.respondInput(makeCtx(), handle, "ui_input_3", "v2.1.0");

    // 4. editor -> input.requested (text) -> respondInput
    const editorEv = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "input.requested" }> =>
          e.type === "input.requested" && e.requestId === "ui_editor_4",
      ),
    );
    expect(editorEv.inputKind).toBe("text");
    await driver.respondInput(
      makeCtx(),
      handle,
      "ui_editor_4",
      "Release notes updated.",
    );

    const terminal = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
          e.type === "run.terminal",
      ),
    );
    expect(terminal.outcome).toBe("completed");

    const uiEcho = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.delta.startsWith("UI_RESPONSES:"),
    );
    expect(JSON.parse(uiEcho!.delta.slice("UI_RESPONSES:".length))).toEqual([
      { type: "extension_ui_response", id: "ui_confirm_1", confirmed: true },
      { type: "extension_ui_response", id: "ui_select_2", value: "release/v2" },
      { type: "extension_ui_response", id: "ui_input_3", value: "v2.1.0" },
      {
        type: "extension_ui_response",
        id: "ui_editor_4",
        value: "Release notes updated.",
      },
    ]);
  });

  test("AbortSignal triggers clear_queue then abort and settles as cancelled", async () => {
    setEnvTemp({ MOCK_PI_MODE: "steer-and-cancel" });
    const driver = createPiRpcDriver();
    activeDrivers.push(driver);
    const ac = new AbortController();
    const events: BgAgentEvent[] = [];

    await driver.startOrResumeRun(
      makeCtx(),
      makeInput({ signal: ac.signal }),
      (e) => events.push(e),
    );
    ac.abort();

    const terminal = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
          e.type === "run.terminal",
      ),
    );
    expect(terminal.outcome).toBe("cancelled");

    const seqEv = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.delta.startsWith("CANCEL_SEQUENCE:"),
    );
    const seq = JSON.parse(
      seqEv!.delta.slice("CANCEL_SEQUENCE:".length),
    ) as string[];
    expect(seq.indexOf("clear_queue")).toBeGreaterThan(-1);
    expect(seq.indexOf("abort")).toBeGreaterThan(seq.indexOf("clear_queue"));
  });

  test("AbortSignal firing while prompt RPC is in flight still delivers clear_queue then abort", async () => {
    setEnvTemp({ MOCK_PI_MODE: "delayed-prompt-abort" });
    const driver = createPiRpcDriver();
    activeDrivers.push(driver);
    const ac = new AbortController();
    const events: BgAgentEvent[] = [];

    const startPromise = driver.startOrResumeRun(
      makeCtx(),
      makeInput({ signal: ac.signal }),
      (e) => events.push(e),
    );

    // Wait for get_state to complete and prompt RPC to be in flight, then abort!
    await waitFor(() => events.find((e) => e.type === "session.bound"));
    await Bun.sleep(25);
    ac.abort();

    await startPromise;

    const terminal = await waitFor(() =>
      events.find(
        (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
          e.type === "run.terminal",
      ),
    );
    expect(terminal.outcome).toBe("cancelled");

    const seqEv = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" && e.delta.startsWith("CANCEL_SEQUENCE:"),
    );
    const seq = JSON.parse(
      seqEv!.delta.slice("CANCEL_SEQUENCE:".length),
    ) as string[];
    const promptIdx = seq.indexOf("prompt");
    const clearIdx = seq.indexOf("clear_queue");
    const abortIdx = seq.indexOf("abort");
    expect(promptIdx).toBeGreaterThan(-1);
    expect(clearIdx).toBeGreaterThan(promptIdx);
    expect(abortIdx).toBeGreaterThan(clearIdx);
  });

  test("enforces unified env-guard secrets and fail-closed empty allowedWorkspaces", async () => {
    const env = buildPiChildEnv(
      {
        authMode: "api_key",
        commandConfig: {
          envAllowlist: [
            "POSTGRES_PASSWORD",
            "DESKTOP_HOST_TOKEN",
            "REDIS_URL",
            "database_url",
            "SAFE_PI_VAR",
          ],
        },
      },
      {
        PATH: "/usr/bin",
        POSTGRES_PASSWORD: "pg-secret",
        DESKTOP_HOST_TOKEN: "desktop-secret",
        REDIS_URL: "redis://secret",
        database_url: "postgres://lower",
        SAFE_PI_VAR: "ok",
      },
    );
    expect(env.POSTGRES_PASSWORD).toBeUndefined();
    expect(env.DESKTOP_HOST_TOKEN).toBeUndefined();
    expect(env.REDIS_URL).toBeUndefined();
    expect(env.database_url).toBeUndefined();
    expect(env.SAFE_PI_VAR).toBe("ok");

    const driver = createPiRpcDriver();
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
