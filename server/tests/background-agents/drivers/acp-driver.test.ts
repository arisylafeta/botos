import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { BUILTIN_BACKGROUND_AGENT_MANIFESTS } from "@openbot/shared/background-agents";
import {
  ACP_ERROR_SESSION_NOT_FOUND,
  AcpDriver,
  type AcpRpcError,
  createAcpRemoteDriver,
  createDesktopAcpDriver,
  KNOWN_ACP_PRESETS,
  resolveAcpCommand,
} from "../../../src/background-agents/drivers/acp-driver";
import { WorkspaceConfinementError } from "../../../src/background-agents/drivers/env-guard";
import { MCP_STDIO_BRIDGE_PATH } from "../../../src/background-agents/drivers/mcp-stdio-bridge";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverStartInput,
} from "../../../src/background-agents/drivers/types";
import { createTestStartInput, waitForCondition } from "./test-helpers";

function makeInput(
  cwd: string,
  overrides: Partial<DriverStartInput> = {},
): DriverStartInput {
  return createTestStartInput(
    {
      sessionId: "bgs_acp_1",
      runId: "bgr_acp_1",
      idempotencyKey: "idem-acp-1",
      prompt: "Fix the failing auth test",
      cwd,
      model: "gemini-4-neon",
      effort: "high",
      callbacks: {
        ephemeralToken: "ephem-tok-acp",
        runAssertion: "assert-acp-1",
      },
      ...overrides,
    },
    "http://127.0.0.1:9999",
  );
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3_000,
): Promise<void> {
  await waitForCondition(predicate, timeoutMs);
}

/**
 * Fake Bun-runnable ACP server supporting multiple test modes via `FAKE_ACP_MODE`:
 * - "antigravity": configOptions, http MCP, resume/fork, autoReview, diff, permission, cancel, -32002
 * - "gemini": NO configOptions (uses modes/models -> set_mode/set_model), NO http MCP (expects stdio bridge), loadSession replay
 * - "env_check": echoes sanitized check of forbidden env keys in initialize agentInfo.version
 */
const FAKE_ACP_SERVER_SOURCE = `
const mode = process.env.FAKE_ACP_MODE || "antigravity";
const recorded = [];
let activePromptId = null;
let waitingPerm = false;
let currentSessionId = "acp_sess_1";

function send(msg) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
}

function handleMessage(msg) {
  if (!msg.method) {
    // Handle client error reply to unsupported server-to-client RPC probe
    if (msg.id === 9002 && msg.error) {
      send({
        method: "session/update",
        params: {
          sessionId: currentSessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "UNSUPPORTED_RPC_CODE:" + msg.error.code }
          }
        }
      });
      if (activePromptId !== null) {
        const pid = activePromptId;
        activePromptId = null;
        send({ id: pid, result: { stopReason: "end_turn" } });
      }
      return;
    }

    // Client response to session/request_permission
    if (waitingPerm && msg.id === 9001) {
      waitingPerm = false;
      const outcome = msg.result?.outcome;
      if (outcome?.outcome === "cancelled") {
        if (activePromptId !== null) {
          const pid = activePromptId;
          activePromptId = null;
          send({ id: pid, result: { stopReason: "cancelled" } });
        }
        return;
      }
      send({
        method: "session/update",
        params: {
          sessionId: currentSessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "call_edit_1",
            status: "completed",
            content: [
              { type: "diff", path: "src/auth.ts", oldText: "old()", newText: "new()" }
            ],
            _meta: { antigravity: { autoReview: { decision: "auto_approved" } } }
          }
        }
      });
      send({
        method: "session/update",
        params: {
          sessionId: currentSessionId,
          update: {
            sessionUpdate: "usage_update",
            usage: { inputTokens: 1200, outputTokens: 340, cachedTokens: 100 },
            cost: { amount: 0.015 }
          }
        }
      });
      send({
        method: "session/update",
        params: {
          sessionId: currentSessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Approved with " + (outcome?.optionId || "none") }
          }
        }
      });
      if (activePromptId !== null) {
        const pid = activePromptId;
        activePromptId = null;
        send({ id: pid, result: { stopReason: "end_turn", summary: "All done" } });
      }
    }
    return;
  }

  recorded.push({ method: msg.method, params: msg.params });

  if (msg.method === "initialize") {
    const leaked = ["DATABASE_URL", "KEY_ENCRYPTION_KEY", "BETTER_AUTH_SECRET", "AGENT_TOOL_TOKEN", "ANTHROPIC_API_KEY"]
      .filter((k) => Boolean(process.env[k]));
    const hasFs = Boolean(msg.params?.clientCapabilities?.fs);

    if (mode === "gemini") {
      send({
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "gemini-cli", version: "0.9.1|fs=" + hasFs + "|leaked=" + leaked.join(",") },
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { close: {} },
            mcpCapabilities: { http: false }
          },
          authMethods: [{ id: "gemini-api-key", name: "Gemini API Key" }]
        }
      });
      return;
    }

    send({
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "Antigravity ACP Server", version: "1.5.30|fs=" + hasFs + "|leaked=" + leaked.join(",") },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { list: {}, resume: {}, fork: {}, close: {} },
          promptCapabilities: { image: true },
          mcpCapabilities: { http: true }
        },
        authMethods: [
          { id: "oauth-personal", name: "Google OAuth" },
          { id: "gemini-api-key", name: "Gemini API Key" }
        ]
      }
    });
    return;
  }

  if (msg.method === "authenticate") {
    send({ id: msg.id, result: { ok: true } });
    return;
  }

  if (msg.method === "session/resume") {
    if (msg.params?.sessionId === "ide_session_unreadable") {
      send({ id: msg.id, error: { code: -32002, message: "Session not found: ide_session_unreadable" } });
      return;
    }
    currentSessionId = msg.params.sessionId;
    send({ id: msg.id, result: { sessionId: currentSessionId, configOptions: [] } });
    return;
  }

  if (msg.method === "session/load") {
    currentSessionId = msg.params.sessionId;
    // Replay historical chunk BEFORE responding to session/load (must be suppressed!)
    send({
      method: "session/update",
      params: {
        sessionId: currentSessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "HISTORICAL_REPLAY_SHOULD_BE_SUPPRESSED" }
        }
      }
    });
    send({
      id: msg.id,
      result: {
        sessionId: currentSessionId,
        modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "auto_edit" }] },
        models: { currentModelId: "auto", availableModels: [{ modelId: "gemini-4-neon" }] }
      }
    });
    return;
  }

  if (msg.method === "session/fork") {
    if (msg.params?.sessionId === "ide_session_unreadable") {
      send({ id: msg.id, error: { code: -32002, message: "Session not found" } });
      return;
    }
    currentSessionId = "acp_forked_2";
    send({ id: msg.id, result: { sessionId: currentSessionId, configOptions: [] } });
    return;
  }

  if (msg.method === "session/new") {
    currentSessionId = "acp_sess_new";
    if (mode === "gemini") {
      send({
        id: msg.id,
        result: {
          sessionId: currentSessionId,
          modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "auto_edit" }, { id: "plan" }] },
          models: { currentModelId: "auto", availableModels: [{ modelId: "gemini-4-neon" }] }
        }
      });
      return;
    }
    send({
      id: msg.id,
      result: {
        sessionId: currentSessionId,
        configOptions: [
          { id: "mode", currentValue: "default", options: [{ value: "default" }, { value: "accept-edits" }, { value: "auto" }] },
          { id: "model", currentValue: "default-model", options: [{ value: "gemini-4-neon" }] },
          { id: "thought_level", currentValue: "Medium", options: [{ value: "Low" }, { value: "High" }] }
        ]
      }
    });
    return;
  }

  if (msg.method === "session/set_config_option" || msg.method === "session/set_mode" || msg.method === "session/set_model") {
    send({ id: msg.id, result: { ok: true } });
    return;
  }

  if (msg.method === "session/cancel") {
    if (activePromptId !== null) {
      const pid = activePromptId;
      activePromptId = null;
      waitingPerm = false;
      send({ id: pid, result: { stopReason: "cancelled" } });
    }
    return;
  }

  if (msg.method === "session/prompt") {
    const promptText = msg.params?.prompt?.[0]?.text || "";
    activePromptId = msg.id;

    // Report recorded setup calls back as a thought chunk so tests can inspect exact wire frames
    send({
      method: "session/update",
      params: {
        sessionId: currentSessionId,
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "RECORDED:" + JSON.stringify(recorded) }
        }
      }
    });

    if (promptText.includes("NEEDS_PERMISSION")) {
      send({
        method: "session/update",
        params: {
          sessionId: currentSessionId,
          update: {
            sessionUpdate: "plan",
            entries: [
              { id: "p1", content: "Inspect auth.ts", status: "completed" },
              { id: "p2", content: "Edit auth.ts", status: "in_progress" }
            ]
          }
        }
      });
      send({
        method: "session/update",
        params: {
          sessionId: currentSessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "call_read_1",
            name: "read_file",
            kind: "read",
            status: "completed",
            _meta: { antigravity: { autoReview: true } }
          }
        }
      });
      waitingPerm = true;
      send({
        id: 9001,
        method: "session/request_permission",
        params: {
          sessionId: currentSessionId,
          toolCall: {
            toolCallId: "call_edit_1",
            name: "run_command",
            title: "Run database migration",
            kind: "execute",
            rawInput: { command: "bun run db:migrate" }
          },
          options: [
            { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
            { optionId: "reject-once", name: "Deny", kind: "reject_once" }
          ]
        }
      });
      return;
    }

    if (promptText.includes("WAIT_FOR_CANCEL")) {
      waitingPerm = true;
      send({
        id: 9001,
        method: "session/request_permission",
        params: {
          sessionId: currentSessionId,
          toolCall: { toolCallId: "call_hang", name: "bash", title: "Long op", kind: "execute" },
          options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }]
        }
      });
      return;
    }

    if (promptText.includes("PROBE_UNSUPPORTED_RPC")) {
      send({
        id: 9002,
        method: "fs/read_text_file",
        params: { path: "/tmp/file.txt" }
      });
      return;
    }

    send({
      method: "session/update",
      params: {
        sessionId: currentSessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Done: " + promptText }
        }
      }
    });
    activePromptId = null;
    send({ id: msg.id, result: { stopReason: "end_turn" } });
    return;
  }
}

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
    if (line) handleMessage(JSON.parse(line));
    nl = buf.indexOf("\\n");
  }
}
`;

describe("AcpDriver: ACP v1/v2 wire conformance across all 4 transports", () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let outsideDir: string;
  let fakeAcpScript: string;
  let httpServer: ReturnType<typeof Bun.serve> | null = null;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), "bg-acp-test-"));
    workspaceDir = path.join(tmpRoot, "repo");
    outsideDir = path.join(tmpRoot, "outside");
    mkdirSync(workspaceDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    fakeAcpScript = path.join(tmpRoot, "fake-acp.ts");
    writeFileSync(fakeAcpScript, FAKE_ACP_SERVER_SOURCE, "utf8");

    for (const k of [
      "DATABASE_URL",
      "KEY_ENCRYPTION_KEY",
      "BETTER_AUTH_SECRET",
      "AGENT_TOOL_TOKEN",
      "ANTHROPIC_API_KEY",
    ]) {
      savedEnv[k] = process.env[k];
    }
    process.env.DATABASE_URL = "postgres://secret-db";
    process.env.KEY_ENCRYPTION_KEY = "secret-enc-key";
    process.env.BETTER_AUTH_SECRET = "secret-better-auth";
    process.env.AGENT_TOOL_TOKEN = "secret-agent-tool";
    process.env.ANTHROPIC_API_KEY = "sk-ant-should-be-stripped-in-oauth";
  });

  afterEach(() => {
    httpServer?.stop(true);
    httpServer = null;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("Antigravity ACP v1/v2: handshake, configOptions, autoReview, diff, permission round-trip, and env secret stripping", async () => {
    const driver = new AcpDriver("acp_stdio");
    const ctx: DriverConnectionContext = {
      connectionId: "conn_agy_1",
      slug: "antigravity",
      name: "Antigravity",
      driver: "acp_stdio",
      executionLocality: "local_host",
      authMode: "consumer_oauth",
      commandConfig: {
        command: process.execPath,
        args: [fakeAcpScript],
        allowedWorkspaces: [workspaceDir],
        envAllowlist: [
          "FAKE_ACP_MODE",
          "DATABASE_URL",
          "KEY_ENCRYPTION_KEY",
          "ANTHROPIC_API_KEY",
        ],
      },
    };

    const probe = await driver.probe(ctx);
    expect(probe.ok).toBe(true);
    expect(probe.status).toBe("online");
    expect(probe.capabilities.sessionFork).toBe(true);
    expect(probe.capabilities.sessionResume).toBe(true);
    // Verify clientCapabilities.fs was omitted AND ZERO secrets leaked (including ANTHROPIC_API_KEY in consumer_oauth!)
    expect(probe.version).toBe("1.5.30|fs=false|leaked=");

    const events: BgAgentEvent[] = [];
    const handle = await driver.startOrResumeRun(
      ctx,
      makeInput(workspaceDir, { prompt: "NEEDS_PERMISSION fix auth" }),
      (e) => events.push(e),
    );

    await waitFor(() => events.some((e) => e.type === "permission.requested"));

    const permEv = events.find((e) => e.type === "permission.requested");
    expect(permEv).toBeDefined();
    if (permEv?.type === "permission.requested") {
      expect(permEv.kind).toBe("command");
      expect(permEv.command).toBe("bun run db:migrate");
      await driver.resolvePermission(ctx, handle, permEv.requestId, {
        decision: "allow_once",
      });
    }

    await waitFor(() => events.some((e) => e.type === "run.terminal"));

    // Verify set_config_option was called for mode, model, thought_level (High matched case-insensitively!)
    const thoughtEv = events.find(
      (e) => e.type === "text.delta" && e.channel === "thought",
    );
    expect(thoughtEv).toBeDefined();
    if (thoughtEv?.type === "text.delta") {
      const recorded = JSON.parse(
        thoughtEv.delta.replace(/^RECORDED:/, ""),
      ) as Array<{ method: string; params: Record<string, unknown> }>;

      const newSessionCall = recorded.find((r) => r.method === "session/new");
      expect(newSessionCall).toBeDefined();
      const mcpServers = newSessionCall!.params.mcpServers as Array<
        Record<string, unknown>
      >;
      expect(mcpServers[0].name).toBe("supabots_callback");
      expect(mcpServers[0].type).toBe("http");

      const configCalls = recorded.filter(
        (r) => r.method === "session/set_config_option",
      );
      expect(
        configCalls.map((c) => [c.params.configId, c.params.value]),
      ).toEqual([
        ["mode", "accept-edits"],
        ["model", "gemini-4-neon"],
        ["thought_level", "High"],
      ]);
    }

    // Verify plan, autoReview, diff, usage, and terminal events
    expect(events.some((e) => e.type === "plan.updated")).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "tool.activity" &&
          e.callId === "call_read_1" &&
          e.autoReviewed === true,
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "tool.activity" &&
          e.callId === "call_edit_1" &&
          e.diff?.path === "src/auth.ts" &&
          e.autoReviewed === true,
      ),
    ).toBe(true);
    expect(
      events.some((e) => e.type === "usage" && e.costUsdMicros === 15_000),
    ).toBe(true);
    expect(
      events.some(
        (e) => e.type === "run.terminal" && e.outcome === "completed",
      ),
    ).toBe(true);

    await driver.disposeConnection(ctx.connectionId);
  });

  test("Gemini CLI fallback: omits clientCapabilities.fs, uses set_mode/set_model, injects stdio MCP bridge, suppresses session/load replay", async () => {
    const prevMode = process.env.FAKE_ACP_MODE;
    process.env.FAKE_ACP_MODE = "gemini";
    const driver = new AcpDriver("acp_stdio");

    try {
      const ctx: DriverConnectionContext = {
        connectionId: "conn_gemini_1",
        slug: "gemini-cli",
        name: "Gemini CLI",
        driver: "acp_stdio",
        executionLocality: "local_host",
        authMode: "api_key",
        commandConfig: {
          command: process.execPath,
          args: [fakeAcpScript],
          allowedWorkspaces: [workspaceDir],
          envAllowlist: ["FAKE_ACP_MODE"],
        },
        secrets: { outboundToken: "gem-api-key-123" },
      };

      const probe = await driver.probe(ctx);
      expect(probe.ok).toBe(true);
      expect(probe.version).toContain("fs=false");

      const events: BgAgentEvent[] = [];
      await driver.startOrResumeRun(
        ctx,
        makeInput(workspaceDir, {
          externalSessionId: "existing_gem_sess",
          prompt: "Summarize module",
        }),
        (e) => events.push(e),
      );
      await waitFor(() => events.some((e) => e.type === "run.terminal"));

      // Historical replay during session/load MUST be suppressed
      expect(
        events.some(
          (e) =>
            e.type === "text.delta" &&
            e.delta.includes("HISTORICAL_REPLAY_SHOULD_BE_SUPPRESSED"),
        ),
      ).toBe(false);

      const thoughtEv = events.find(
        (e) => e.type === "text.delta" && e.channel === "thought",
      );
      expect(thoughtEv).toBeDefined();
      if (thoughtEv?.type === "text.delta") {
        const recorded = JSON.parse(
          thoughtEv.delta.replace(/^RECORDED:/, ""),
        ) as Array<{ method: string; params: Record<string, unknown> }>;

        expect(recorded.some((r) => r.method === "authenticate")).toBe(true);
        expect(
          recorded.some((r) => r.method === "session/set_config_option"),
        ).toBe(false);
        expect(
          recorded.some(
            (r) =>
              r.method === "session/set_mode" &&
              r.params.modeId === "auto_edit",
          ),
        ).toBe(true);
        expect(
          recorded.some(
            (r) =>
              r.method === "session/set_model" &&
              r.params.modelId === "gemini-4-neon",
          ),
        ).toBe(true);

        const loadCall = recorded.find((r) => r.method === "session/load");
        expect(loadCall).toBeDefined();
        const mcpServers = loadCall!.params.mcpServers as Array<
          Record<string, unknown>
        >;
        // Stdio-only agent gets our bundled mcp-stdio-bridge.ts!
        expect(mcpServers[0].name).toBe("supabots_callback");
        expect(mcpServers[0].args).toEqual([MCP_STDIO_BRIDGE_PATH]);
      }

      await driver.disposeConnection(ctx.connectionId);
    } finally {
      if (prevMode === undefined) delete process.env.FAKE_ACP_MODE;
      else process.env.FAKE_ACP_MODE = prevMode;
    }
  });

  test("handles -32002 cleanly on session/resume (fallback to session/new), session/fork (typed error), cancelRun, and rejects symlink workspace escape", async () => {
    const driver = new AcpDriver("acp_stdio");
    const ctx: DriverConnectionContext = {
      connectionId: "conn_agy_32002",
      slug: "antigravity",
      name: "Antigravity",
      driver: "acp_stdio",
      executionLocality: "local_host",
      authMode: "consumer_oauth",
      commandConfig: {
        command: process.execPath,
        args: [fakeAcpScript],
        allowedWorkspaces: [workspaceDir],
      },
    };

    // 1. Symlink escape MUST fail before spawning
    const escapeLink = path.join(workspaceDir, "sym-escape");
    symlinkSync(outsideDir, escapeLink);
    await expect(
      driver.startOrResumeRun(ctx, makeInput(escapeLink), () => {}),
    ).rejects.toThrow(WorkspaceConfinementError);

    // 2. session/resume returning -32002 falls back to session/new cleanly
    const resumeEvents: BgAgentEvent[] = [];
    const handle = await driver.startOrResumeRun(
      ctx,
      makeInput(workspaceDir, {
        externalSessionId: "ide_session_unreadable",
        prompt: "Continue work",
      }),
      (e) => resumeEvents.push(e),
    );
    await waitFor(() => resumeEvents.some((e) => e.type === "run.terminal"));
    expect(handle.externalSessionId).toBe("acp_sess_new");
    expect(
      resumeEvents.some(
        (e) => e.type === "status" && e.label?.includes("-32002"),
      ),
    ).toBe(true);

    // 3. session/fork returning -32002 throws clean AcpRpcError(-32002)
    await expect(
      driver.startOrResumeRun(
        ctx,
        makeInput(workspaceDir, {
          forkFromExternalSessionId: "ide_session_unreadable",
        }),
        () => {},
      ),
    ).rejects.toMatchObject({
      name: "AcpRpcError",
      code: ACP_ERROR_SESSION_NOT_FOUND,
    } satisfies Partial<AcpRpcError>);

    // 4. cancelRun unblocks pending permission and settles with cancelled
    const cancelEvents: BgAgentEvent[] = [];
    const cancelHandle = await driver.startOrResumeRun(
      ctx,
      makeInput(workspaceDir, {
        runId: "bgr_cancel_1",
        prompt: "WAIT_FOR_CANCEL",
      }),
      (e) => cancelEvents.push(e),
    );
    await waitFor(() =>
      cancelEvents.some((e) => e.type === "permission.requested"),
    );
    await driver.cancelRun(ctx, cancelHandle);
    await waitFor(() =>
      cancelEvents.some(
        (e) => e.type === "run.terminal" && e.outcome === "cancelled",
      ),
    );

    await driver.disposeConnection(ctx.connectionId);
  });

  test("SandboxExecStdioTransport: invokes docker exec -i and rejects invalid containerId", async () => {
    const fakeDocker = path.join(tmpRoot, "fake-docker");
    const argsCaptureFile = path.join(tmpRoot, "docker-args.json");
    writeFileSync(
      fakeDocker,
      `#!${process.execPath}
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(argsCaptureFile)}, JSON.stringify(process.argv.slice(2)));
// Exec the actual inner command (after containerId)
const args = process.argv.slice(2);
const idx = args.indexOf("sandbox-ct-1");
const inner = args.slice(idx + 1);
const proc = Bun.spawn(inner, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
process.exit(await proc.exited);
`,
      "utf8",
    );
    chmodSync(fakeDocker, 0o755);

    const driver = new AcpDriver("acp_stdio", { dockerBinary: fakeDocker });

    // Rejects flag injection in containerId
    const badCtx: DriverConnectionContext = {
      connectionId: "conn_bad_sb",
      slug: "antigravity",
      name: "Bad Sandbox",
      driver: "acp_stdio",
      executionLocality: "sandbox",
      authMode: "none",
      commandConfig: {
        command: process.execPath,
        args: [fakeAcpScript],
        sandboxContainerId: "--privileged",
      },
    };
    const badProbe = await driver.probe(badCtx);
    expect(badProbe.ok).toBe(false);
    expect(badProbe.error).toContain("Invalid sandbox containerId");

    // Valid sandbox probe runs through docker exec -i
    const goodCtx: DriverConnectionContext = {
      ...badCtx,
      connectionId: "conn_good_sb",
      commandConfig: {
        command: process.execPath,
        args: [fakeAcpScript],
        sandboxContainerId: "sandbox-ct-1",
      },
    };
    const goodProbe = await driver.probe(goodCtx);
    expect(goodProbe.ok).toBe(true);

    const captured = JSON.parse(
      await Bun.file(argsCaptureFile).text(),
    ) as string[];
    expect(captured.slice(0, 2)).toEqual(["exec", "-i"]);
    expect(captured).toContain("sandbox-ct-1");
  });

  test("DesktopOutboxTransport (desktop_acp): delegates ACP frames through ctx.desktopBridge", async () => {
    const enqueuedOps: string[] = [];
    const enqueuedMethods: string[] = [];
    const results = new Map<string, { ok: boolean; result?: unknown }>();
    let seq = 1;

    const driver = createDesktopAcpDriver();
    const ctx: DriverConnectionContext = {
      connectionId: "conn_desktop_1",
      slug: "antigravity",
      name: "Desktop Agy",
      driver: "desktop_acp",
      executionLocality: "desktop_bridge",
      authMode: "consumer_oauth",
      desktopBridge: {
        async enqueueCommand(cmd) {
          enqueuedOps.push(cmd.op);
          const id = `cmd_${seq++}`;
          const rpc = cmd.payload.rpc as { id?: number; method?: string };
          if (rpc.method) enqueuedMethods.push(rpc.method);
          if (rpc.method === "initialize") {
            results.set(id, {
              ok: true,
              result: {
                response: {
                  jsonrpc: "2.0",
                  id: rpc.id,
                  result: {
                    protocolVersion: 1,
                    agentInfo: { name: "Desktop Agy", version: "1.5.30" },
                    agentCapabilities: { loadSession: true },
                  },
                },
              },
            });
          } else if (rpc.method === "session/new") {
            results.set(id, {
              ok: true,
              result: { sessionId: "desk_sess_7" },
            });
          } else if (rpc.method === "session/prompt") {
            results.set(id, {
              ok: true,
              result: {
                events: [
                  {
                    jsonrpc: "2.0",
                    method: "session/update",
                    params: {
                      sessionId: "desk_sess_7",
                      update: {
                        sessionUpdate: "agent_message_chunk",
                        content: { type: "text", text: "Hello from Desktop" },
                      },
                    },
                  },
                ],
                response: {
                  jsonrpc: "2.0",
                  id: rpc.id,
                  result: { stopReason: "end_turn" },
                },
              },
            });
          } else {
            results.set(id, { ok: true, result: {} });
          }
          return { commandId: id };
        },
        async awaitCommandResult(commandId) {
          return results.get(commandId) ?? { ok: false, error: "missing" };
        },
      },
    };

    const events: BgAgentEvent[] = [];
    const handle = await driver.startOrResumeRun(
      ctx,
      makeInput(workspaceDir),
      (e) => events.push(e),
    );
    await waitFor(() => events.some((e) => e.type === "run.terminal"));

    expect(handle.externalSessionId).toBe("desk_sess_7");
    expect(enqueuedMethods).toEqual([
      "initialize",
      "session/new",
      "session/set_model",
      "session/prompt",
    ]);
    expect(enqueuedOps).toEqual([
      "probe",
      "start_run",
      "start_run",
      "start_run",
    ]);
    expect(
      events.some(
        (e) => e.type === "text.delta" && e.delta === "Hello from Desktop",
      ),
    ).toBe(true);

    await driver.disposeConnection(ctx.connectionId);
  });

  test("AcpRemoteHttpTransport (acp_remote): Streamable HTTP JSON + live SSE + concurrent permission reply", async () => {
    const observed: { sessionHeader: string | null } = { sessionHeader: null };
    let resolvePermOnServer: ((optionId: string) => void) | null = null;

    httpServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as {
          id?: number;
          method?: string;
          result?: { outcome?: { optionId?: string } };
        };
        if (req.headers.get("acp-session-id")) {
          observed.sessionHeader = req.headers.get("acp-session-id");
        }

        if (!body.method && body.id === 777) {
          resolvePermOnServer?.(body.result?.outcome?.optionId ?? "none");
          return new Response(null, { status: 202 });
        }

        if (body.method === "initialize") {
          return Response.json(
            {
              jsonrpc: "2.0",
              id: body.id,
              result: {
                protocolVersion: 2,
                agentInfo: { name: "Remote ACP", version: "2.0.0" },
                agentCapabilities: { mcpCapabilities: { http: true } },
              },
            },
            { headers: { "Acp-Session-Id": "remote-affinity-1" } },
          );
        }

        if (body.method === "session/new") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { sessionId: "remote_sess_1" },
          });
        }

        if (body.method === "session/prompt") {
          const encoder = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              const push = (obj: unknown) =>
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify(obj)}\n\n`),
                );

              push({
                jsonrpc: "2.0",
                id: 777,
                method: "session/request_permission",
                params: {
                  sessionId: "remote_sess_1",
                  toolCall: {
                    toolCallId: "rc_1",
                    name: "edit_file",
                    title: "Edit remote file",
                    kind: "edit",
                  },
                  options: [
                    {
                      optionId: "allow-remote",
                      name: "Allow",
                      kind: "allow_once",
                    },
                  ],
                },
              });

              const chosen = await new Promise<string>((resolve) => {
                resolvePermOnServer = resolve;
              });

              push({
                jsonrpc: "2.0",
                method: "session/update",
                params: {
                  sessionId: "remote_sess_1",
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: `Remote ok: ${chosen}` },
                  },
                },
              });
              push({
                jsonrpc: "2.0",
                id: body.id,
                result: { stopReason: "end_turn" },
              });
              controller.close();
            },
          });

          return new Response(stream, {
            headers: { "Content-Type": "text/event-stream" },
          });
        }

        return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
      },
    });

    const driver = createAcpRemoteDriver();
    const ctx: DriverConnectionContext = {
      connectionId: "conn_remote_acp_1",
      slug: "remote-acp",
      name: "Remote ACP",
      driver: "acp_remote",
      executionLocality: "remote_http",
      authMode: "service_token",
      endpointUrl: `http://127.0.0.1:${httpServer.port}/acp`,
      secrets: { outboundToken: "remote-tok" },
    };

    const events: BgAgentEvent[] = [];
    const handle = await driver.startOrResumeRun(
      ctx,
      makeInput(workspaceDir),
      (e) => events.push(e),
    );
    await waitFor(() => events.some((e) => e.type === "permission.requested"));

    const perm = events.find((e) => e.type === "permission.requested");
    expect(perm?.type).toBe("permission.requested");
    if (perm?.type === "permission.requested") {
      await driver.resolvePermission(ctx, handle, perm.requestId, {
        decision: "allow_once",
      });
    }

    await waitFor(() => events.some((e) => e.type === "run.terminal"));
    expect(observed.sessionHeader).toBe("remote-affinity-1");
    expect(
      events.some(
        (e) => e.type === "text.delta" && e.delta === "Remote ok: allow-remote",
      ),
    ).toBe(true);

    await driver.disposeConnection(ctx.connectionId);
  });

  test("session/fork succeeds when supported and steerRun sends follow-up prompt cleanly", async () => {
    const driver = new AcpDriver("acp_stdio");
    const ctx: DriverConnectionContext = {
      connectionId: "conn_fork_steer",
      slug: "antigravity",
      name: "Antigravity",
      driver: "acp_stdio",
      executionLocality: "local_host",
      authMode: "consumer_oauth",
      commandConfig: {
        command: process.execPath,
        args: [fakeAcpScript],
        allowedWorkspaces: [workspaceDir],
      },
    };

    const events: BgAgentEvent[] = [];
    const handle = await driver.startOrResumeRun(
      ctx,
      makeInput(workspaceDir, {
        forkFromExternalSessionId: "source_sess_ok",
        prompt: "Initial branch work",
      }),
      (e) => events.push(e),
    );
    await waitFor(() => events.some((e) => e.type === "run.terminal"));

    expect(handle.externalSessionId).toBe("acp_forked_2");

    await driver.steerRun(ctx, handle, "Tighten edge case check", "follow_up");
    await waitFor(() =>
      events.some(
        (e) =>
          e.type === "text.delta" &&
          e.delta === "Done: Tighten edge case check",
      ),
    );

    await driver.disposeConnection(ctx.connectionId);
  });

  test("steerRun on active non-native-steer turn suppresses premature cancelled terminal, returns non-blocking, and completes steered turn with permission", async () => {
    const prevMode = process.env.FAKE_ACP_MODE;
    process.env.FAKE_ACP_MODE = "gemini";
    const driver = new AcpDriver("acp_stdio");

    try {
      const ctx: DriverConnectionContext = {
        connectionId: "conn_steer_non_native",
        slug: "gemini-cli",
        name: "Gemini CLI",
        driver: "acp_stdio",
        executionLocality: "local_host",
        authMode: "consumer_oauth",
        commandConfig: {
          command: process.execPath,
          args: [fakeAcpScript],
          allowedWorkspaces: [workspaceDir],
          envAllowlist: ["FAKE_ACP_MODE"],
        },
      };

      const events: BgAgentEvent[] = [];
      const handle = await driver.startOrResumeRun(
        ctx,
        makeInput(workspaceDir, { prompt: "WAIT_FOR_CANCEL initial turn" }),
        (e) => events.push(e),
      );
      await waitFor(() =>
        events.some((e) => e.type === "permission.requested"),
      );

      // Steer active turn with a new prompt that ALSO requests permission.
      // steerRun MUST return promptly (never block for 24h or deadlock on permission!).
      const steerStart = Date.now();
      await driver.steerRun(
        ctx,
        handle,
        "NEEDS_PERMISSION steered turn",
        "steer",
      );
      expect(Date.now() - steerStart).toBeLessThan(1_000);

      // Wait for the steered turn's second permission request (from NEEDS_PERMISSION)
      await waitFor(
        () =>
          events.filter((e) => e.type === "permission.requested").length >= 2,
      );

      // Confirm NO premature run.terminal: cancelled was emitted!
      expect(events.filter((e) => e.type === "run.terminal")).toHaveLength(0);

      const secondPerm = events
        .filter((e) => e.type === "permission.requested")
        .at(-1);
      expect(secondPerm?.type).toBe("permission.requested");
      if (secondPerm?.type === "permission.requested") {
        await driver.resolvePermission(ctx, handle, secondPerm.requestId, {
          decision: "allow_once",
        });
      }

      await waitFor(() =>
        events.some(
          (e) => e.type === "run.terminal" && e.outcome === "completed",
        ),
      );

      const terminals = events.filter((e) => e.type === "run.terminal");
      expect(terminals).toHaveLength(1);
      expect(terminals[0].type === "run.terminal" && terminals[0].outcome).toBe(
        "completed",
      );

      await driver.disposeConnection(ctx.connectionId);
    } finally {
      if (prevMode === undefined) delete process.env.FAKE_ACP_MODE;
      else process.env.FAKE_ACP_MODE = prevMode;
    }
  });

  test("pre-aborted signal fails fast without spawning, and unsupported server RPC receives -32601", async () => {
    const markerFile = path.join(tmpRoot, "should-not-spawn.txt");
    const markerScript = path.join(tmpRoot, "marker-acp.ts");
    writeFileSync(
      markerScript,
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(markerFile)}, "spawned");`,
      "utf8",
    );

    const driver = new AcpDriver("acp_stdio");
    const abortedController = new AbortController();
    abortedController.abort();

    const markerCtx: DriverConnectionContext = {
      connectionId: "conn_pre_aborted",
      slug: "antigravity",
      name: "Aborted Test",
      driver: "acp_stdio",
      executionLocality: "local_host",
      authMode: "none",
      commandConfig: {
        command: process.execPath,
        args: [markerScript],
        allowedWorkspaces: [workspaceDir],
      },
    };

    await expect(
      driver.startOrResumeRun(
        markerCtx,
        makeInput(workspaceDir, { signal: abortedController.signal }),
        () => {},
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await Bun.file(markerFile).exists()).toBe(false);

    // Verify unsupported server-to-client RPC receives -32601 instead of hanging
    const rpcCtx: DriverConnectionContext = {
      connectionId: "conn_unsupported_rpc",
      slug: "antigravity",
      name: "Unsupported RPC",
      driver: "acp_stdio",
      executionLocality: "local_host",
      authMode: "none",
      commandConfig: {
        command: process.execPath,
        args: [fakeAcpScript],
        allowedWorkspaces: [workspaceDir],
      },
    };
    const events: BgAgentEvent[] = [];
    await driver.startOrResumeRun(
      rpcCtx,
      makeInput(workspaceDir, { prompt: "PROBE_UNSUPPORTED_RPC" }),
      (e) => events.push(e),
    );
    await waitFor(() => events.some((e) => e.type === "run.terminal"));
    expect(
      events.some(
        (e) =>
          e.type === "text.delta" && e.delta === "UNSUPPORTED_RPC_CODE:-32601",
      ),
    ).toBe(true);

    await driver.disposeConnection(rpcCtx.connectionId);
  });

  test("sandbox locality always injects HTTP MCP (never host process.execPath or MCP_STDIO_BRIDGE_PATH), even when agent lacks http mcp capability", async () => {
    const fakeDocker = path.join(tmpRoot, "fake-docker-mcp");
    writeFileSync(
      fakeDocker,
      `#!${process.execPath}
const args = process.argv.slice(2);
const idx = args.indexOf("sandbox-mcp-1");
const inner = args.slice(idx + 1);
const proc = Bun.spawn(inner, {
  env: { ...process.env, FAKE_ACP_MODE: "gemini" },
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(await proc.exited);
`,
      "utf8",
    );
    chmodSync(fakeDocker, 0o755);

    const driver = new AcpDriver("acp_stdio", { dockerBinary: fakeDocker });
    const ctx: DriverConnectionContext = {
      connectionId: "conn_sandbox_http_mcp",
      slug: "gemini-cli",
      name: "Sandbox Gemini",
      driver: "acp_stdio",
      executionLocality: "sandbox",
      authMode: "none",
      commandConfig: {
        command: process.execPath,
        args: [fakeAcpScript],
        sandboxContainerId: "sandbox-mcp-1",
        allowedWorkspaces: [workspaceDir],
      },
    };

    const events: BgAgentEvent[] = [];
    await driver.startOrResumeRun(
      ctx,
      makeInput(workspaceDir, { prompt: "DUMP_RECORDED" }),
      (e) => events.push(e),
    );
    await waitFor(() => events.some((e) => e.type === "run.terminal"));

    const recordedEv = events.find(
      (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
        e.type === "text.delta" &&
        e.channel === "thought" &&
        e.delta.startsWith("RECORDED:"),
    );
    expect(recordedEv).toBeDefined();
    const recorded = JSON.parse(
      recordedEv!.delta.slice("RECORDED:".length),
    ) as Array<{
      method: string;
      params: { mcpServers?: Array<Record<string, unknown>> };
    }>;
    const sessionNew = recorded.find((r) => r.method === "session/new");
    expect(sessionNew).toBeDefined();
    expect(sessionNew?.params.mcpServers).toHaveLength(1);
    const mcp = sessionNew!.params.mcpServers![0]!;
    expect(mcp.type).toBe("http");
    expect(mcp.url).toBe(
      "http://127.0.0.1:9999/api/background-agents/mcp/bgs_acp_1",
    );
    expect(JSON.stringify(mcp)).not.toContain(MCP_STDIO_BRIDGE_PATH);
    expect(JSON.stringify(mcp)).not.toContain(process.execPath);

    await driver.disposeConnection(ctx.connectionId);
  });

  test("KNOWN_ACP_PRESETS and resolveAcpCommand are derived from BUILTIN_BACKGROUND_AGENT_MANIFESTS and remote transport strips lowercase authorization", async () => {
    // Every local-capable built-in manifest registers an ACP preset
    for (const manifest of BUILTIN_BACKGROUND_AGENT_MANIFESTS) {
      if (manifest.local || manifest.distribution?.npx) {
        expect(KNOWN_ACP_PRESETS[manifest.id]).toBeDefined();
      }
    }

    // Aliases & pinned npx versions come straight from manifests
    const claudePreset = resolveAcpCommand({
      connectionId: "c1",
      slug: "claude-code",
      name: "Claude",
      driver: "acp_stdio",
      executionLocality: "local_host",
      authMode: "consumer_oauth",
    });
    expect(claudePreset.command).toBe("npx");
    expect(claudePreset.args[0]).toBe("-y");
    const claudeManifest = BUILTIN_BACKGROUND_AGENT_MANIFESTS.find(
      (m) => m.id === "claude-code",
    );
    expect(claudePreset.args[1]).toBe(
      claudeManifest?.local?.spawn.args[1] ??
        "@agentclientprotocol/claude-agent-acp@0.12.0",
    );

    const openclawPreset = resolveAcpCommand({
      connectionId: "c2",
      slug: "openclaw",
      name: "OpenClaw",
      driver: "acp_stdio",
      executionLocality: "local_host",
      authMode: "none",
    });
    expect(openclawPreset.command).toBe("openclaw");
    expect(openclawPreset.args).toEqual(["acp"]);

    // AcpRemoteHttpTransport strips lowercase authorization from customHeaders
    const capturedHeaders: Record<string, string>[] = [];
    const srv = Bun.serve({
      port: 0,
      async fetch(req) {
        const hdrs: Record<string, string> = {};
        req.headers.forEach((v, k) => {
          hdrs[k.toLowerCase()] = v;
        });
        capturedHeaders.push(hdrs);
        const body = (await req.json()) as { id: number };
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: "Remote ACP", version: "1.0.0" },
            agentCapabilities: {},
          },
        });
      },
    });
    try {
      const remoteDriver = createAcpRemoteDriver();
      const probe = await remoteDriver.probe({
        connectionId: "conn_remote_hdrs",
        slug: "remote-acp",
        name: "Remote ACP",
        driver: "acp_remote",
        executionLocality: "remote_http",
        authMode: "service_token",
        endpointUrl: `http://127.0.0.1:${srv.port}/acp`,
        secrets: { outboundToken: "real-acp-token" },
        remoteConfig: {
          customHeaders: {
            authorization: "Bearer spoofed-lowercase",
            "content-type": "text/plain",
            "X-Safe-Header": "kept",
          },
        },
      });
      expect(probe.ok).toBe(true);
      expect(capturedHeaders[0]?.authorization).toBe("Bearer real-acp-token");
      expect(capturedHeaders[0]?.["content-type"]).toBe("application/json");
      expect(capturedHeaders[0]?.["x-safe-header"]).toBe("kept");
    } finally {
      srv.stop(true);
    }
  });
});
