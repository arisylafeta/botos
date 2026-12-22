import { describe, expect, test } from "bun:test";
import { EventType } from "@ag-ui/client";
import { REQUEST_APP_CONNECT_TOOL } from "@openbot/shared/connect-prompt";
import { Hono, type MiddlewareHandler } from "hono";
import { lastValueFrom, toArray } from "rxjs";
import { buildAgents } from "../../src/agent-builder";
import type { AppVariables } from "../../src/auth/guards";
import {
  CHAT_PAUSE_TOOL_DEFS,
  verifyRequestAppConnectOutput,
} from "../../src/chat/pause-tools";
import { createChatRoutes } from "../../src/chat/routes";
import type { ChatStore } from "../../src/chat/store";
import { InMemoryRunHub } from "../../src/chat/stream-bus";
import {
  CHAT_CSRF_HEADER,
  CHAT_CSRF_VALUE,
  type ChannelMessageRecord,
  type ChannelRunRecord,
  PAUSE_TOOLS,
} from "../../src/chat/types";
import type { AppAccess } from "../../src/plugins/app-access";
import type { AppInspection } from "../../src/plugins/plugin-store/app-access";

function makeInspection(
  overrides: Partial<AppAccess> & { key: string; displayName: string },
): AppInspection {
  return {
    access: {
      logo: null,
      provider: "composio",
      account: "personal",
      connect: "consent",
      authScheme: "OAUTH2",
      accountMode: "personal",
      state: "ready",
      unavailable: null,
      accountHolder: "you",
      asksFirst: false,
      granted: true,
      ownerGrants: "any",
      givenByOwner: false,
      needsConnect: false,
      connectedAt: "2026-12-22T00:00:00.000Z",
      requestKind: null,
      request: null,
      ...overrides,
    },
    unavailable: overrides.unavailable ?? null,
    answeringId: overrides.key,
    rowIds: [overrides.key],
    toolkit: overrides.key.replace(/^composio-/, ""),
    entry: null,
    sharedUsable: false,
    vouched: true,
  };
}

function createRouteHarness(options: {
  inspectApp?: (input: {
    userId: string;
    agentId: string;
    app: string;
  }) => Promise<AppInspection | null>;
  toolInput?: Record<string, unknown>;
}) {
  const submittedOutputs: unknown[] = [];
  const initialMessages: ChannelMessageRecord[] = [
    {
      id: "m-assistant",
      threadId: "t-1",
      runId: "run-1",
      seq: 1,
      role: "assistant",
      parts: [
        {
          type: `tool-${REQUEST_APP_CONNECT_TOOL}`,
          toolCallId: "tc-connect-1",
          state: "input-available",
          input: options.toolInput ?? {
            app: "composio-github",
            reason: "Read your open GitHub pull requests.",
          },
        },
      ],
      createdAt: new Date("2026-12-22T00:00:00.000Z"),
    },
  ];
  const runs = new Map<string, ChannelRunRecord>();
  const streamBus = new InMemoryRunHub();

  const store: ChatStore = {
    resolveThreadAccess: async (actorId, threadId) => {
      if (actorId !== "u-1" || threadId !== "t-1") return null;
      return { channelId: "ch-1", threadId, agentIds: ["bot-1"] };
    },
    listMessages: async () => initialMessages,
    getActiveRun: async () => null,
    startRun: async () => {
      throw new Error("not used");
    },
    heartbeatRun: async () => true,
    appendMessage: async () => {
      throw new Error("not used");
    },
    finishRunCas: async () => null,
    submitToolOutputCas: async (input) => {
      submittedOutputs.push(input.output);
      const run: ChannelRunRecord = {
        id: input.runId,
        threadId: input.threadId,
        agentId: "bot-1",
        actorUserId: input.actorUserId,
        workerId: "w-1",
        heartbeatAt: new Date(),
        status: "running",
        error: null,
        startedAt: new Date(),
        finishedAt: null,
      };
      runs.set(run.id, run);
      return {
        run,
        message: initialMessages[0]!,
      };
    },
    stopRunCas: async () => null,
    sweepStaleRuns: async () => [],
  };

  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    c.set("actor", { id: "u-1", name: "Alice", role: "member" } as never);
    await next();
  };

  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/chat",
    createChatRoutes({
      requireUser,
      store,
      streamBus,
      workerId: "w-1",
      inspectApp: options.inspectApp,
      runner: {
        store,
        streamBus,
        resolveExecution: async () => ({
          kind: "chunks",
          stream: (async function* () {
            yield { type: "finish" as const };
          })(),
        }),
      },
      launchTurn: (ctx, input) => {
        streamBus.finish(ctx.threadId, input.runId, "completed");
      },
    }),
  );

  return { app, submittedOutputs };
}

describe("request_app_connect pause tool & server-authoritative verification", () => {
  test("is registered in PAUSE_TOOLS and CHAT_PAUSE_TOOL_DEFS with solo-call guidance", () => {
    expect(PAUSE_TOOLS.has(REQUEST_APP_CONNECT_TOOL)).toBe(true);
    const def = CHAT_PAUSE_TOOL_DEFS.find(
      (t) => t.name === REQUEST_APP_CONNECT_TOOL,
    );
    expect(def).toBeDefined();
    expect(def?.description.toLowerCase()).toContain("alone");
    expect(def?.description.toLowerCase()).toContain("direct chat");
  });

  test("rejects forged { connected: true } when server inspectApp reports state !== ready", async () => {
    const { app, submittedOutputs } = createRouteHarness({
      inspectApp: async () =>
        makeInspection({
          key: "composio-github",
          displayName: "GitHub",
          state: "not_connected",
        }),
    });

    const res = await app.request("/api/chat/t-1", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
      },
      body: JSON.stringify({
        toolOutput: {
          runId: "run-1",
          toolCallId: "tc-connect-1",
          output: {
            connected: true,
            status: "connected",
            app: "composio-github",
            serverId: "composio-github",
          },
        },
      }),
    });

    expect(res.status).toBe(200);
    expect(submittedOutputs).toEqual([
      {
        status: "unavailable",
        app: "composio-github",
        reason: "GitHub is not connected yet.",
      },
    ]);
  });

  test("writes all 5 explicit terminal states authoritatively from server inspectApp", async () => {
    // 1. connected (ONLY when inspectApp confirms state === "ready")
    const connected = await verifyRequestAppConnectOutput({
      rawOutput: { intent: "check", app: "composio-github" },
      toolInput: { app: "composio-github", reason: "List PRs" },
      actorUserId: "u-1",
      agentId: "bot-1",
      inspectApp: async () =>
        makeInspection({
          key: "composio-github",
          displayName: "GitHub",
          state: "ready",
        }),
    });
    expect(connected).toEqual({
      status: "connected",
      app: "composio-github",
      serverId: "composio-github",
    });

    // 2. requested (ONLY when server inspectApp confirms a pending access request exists — M2)
    const requested = await verifyRequestAppConnectOutput({
      rawOutput: { intent: "requested", app: "composio-github" },
      toolInput: { app: "composio-github", reason: "List PRs" },
      actorUserId: "u-1",
      agentId: "bot-1",
      inspectApp: async () =>
        makeInspection({
          key: "composio-github",
          displayName: "GitHub",
          state: "not_granted",
          granted: false,
          requestKind: "grant",
          request: {
            id: "req-1",
            kind: "grant",
            createdAt: "2026-12-22T00:00:00.000Z",
          },
        }),
    });
    expect(requested).toEqual({
      status: "requested",
      app: "composio-github",
    });

    // 2b. M2: forged intent: "requested" WITHOUT server-side pending request is rejected -> unavailable
    const forgedRequested = await verifyRequestAppConnectOutput({
      rawOutput: { intent: "requested", app: "composio-github" },
      toolInput: { app: "composio-github", reason: "List PRs" },
      actorUserId: "u-1",
      agentId: "bot-1",
      inspectApp: async () =>
        makeInspection({
          key: "composio-github",
          displayName: "GitHub",
          state: "not_granted",
          granted: false,
          requestKind: "grant",
          request: null,
        }),
    });
    expect(forgedRequested).toEqual({
      status: "unavailable",
      app: "composio-github",
      reason: "GitHub has not been granted to this Bot yet.",
    });

    // 3. cancelled
    const cancelled = await verifyRequestAppConnectOutput({
      rawOutput: { intent: "cancelled", app: "composio-github" },
      toolInput: { app: "composio-github", reason: "List PRs" },
      actorUserId: "u-1",
      agentId: "bot-1",
      inspectApp: async () => {
        throw new Error("should not be called on cancel");
      },
    });
    expect(cancelled).toEqual({
      status: "cancelled",
      app: "composio-github",
    });

    // 4. unknown_app
    const unknown = await verifyRequestAppConnectOutput({
      rawOutput: { intent: "check", app: "made-up-app" },
      toolInput: { app: "made-up-app", reason: "Do thing" },
      actorUserId: "u-1",
      agentId: "bot-1",
      inspectApp: async () => null,
    });
    expect(unknown).toEqual({
      status: "unknown_app",
      app: "made-up-app",
    });

    // 5. unavailable (e.g. broker unconfigured or unsupported scheme)
    const unavailable = await verifyRequestAppConnectOutput({
      rawOutput: { intent: "check", app: "composio-weird" },
      toolInput: { app: "composio-weird", reason: "Do thing" },
      actorUserId: "u-1",
      agentId: "bot-1",
      inspectApp: async () =>
        makeInspection({
          key: "composio-weird",
          displayName: "Weird App",
          state: "disabled",
          unavailable: "composio_unconfigured",
        }),
    });
    expect(unavailable).toEqual({
      status: "unavailable",
      app: "composio-weird",
      reason: "App directory broker is not configured.",
    });

    // 5b. M1: inspectApp throwing never leaks or 500s — returns sanitized unavailable
    const failedInspect = await verifyRequestAppConnectOutput({
      rawOutput: { intent: "check", app: "composio-github" },
      toolInput: { app: "composio-github", reason: "List PRs" },
      actorUserId: "u-1",
      agentId: "bot-1",
      inspectApp: async () => {
        throw new Error("DB connection refused: secret_dsn");
      },
    });
    expect(failedInspect).toEqual({
      status: "unavailable",
      app: "composio-github",
      reason: "Could not verify app status right now.",
    });
  });

  test("M1: POST /api/chat/:threadId settles cleanly when inspectApp throws instead of returning 500", async () => {
    const { app, submittedOutputs } = createRouteHarness({
      inspectApp: async () => {
        throw new Error("Unexpected upstream timeout");
      },
    });

    const res = await app.request("/api/chat/t-1", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
      },
      body: JSON.stringify({
        toolOutput: {
          runId: "run-1",
          toolCallId: "tc-connect-1",
          output: { intent: "check", app: "composio-github" },
        },
      }),
    });

    expect(res.status).toBe(200);
    expect(submittedOutputs).toEqual([
      {
        status: "unavailable",
        app: "composio-github",
        reason: "Could not verify app status right now.",
      },
    ]);
  });

  test("ignores spoofed output.app and always verifies authoritative toolInput.app", async () => {
    const inspectedApps: string[] = [];
    const { app, submittedOutputs } = createRouteHarness({
      toolInput: { app: "composio-github", reason: "Read PRs" },
      inspectApp: async ({ app: requestedApp }) => {
        inspectedApps.push(requestedApp);
        return makeInspection({
          key: "composio-github",
          displayName: "GitHub",
          state: "not_granted",
          granted: false,
        });
      },
    });

    await app.request("/api/chat/t-1", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
      },
      body: JSON.stringify({
        toolOutput: {
          runId: "run-1",
          toolCallId: "tc-connect-1",
          output: { intent: "check", app: "routines" },
        },
      }),
    });

    expect(inspectedApps).toEqual(["composio-github"]);
    expect(submittedOutputs).toEqual([
      {
        status: "unavailable",
        app: "composio-github",
        reason: "GitHub has not been granted to this Bot yet.",
      },
    ]);
  });

  test("direct-chat-only gating (M3): injects <app_connections> ONLY when request_app_connect is in input.tools", async () => {
    const prevBaseUrl = process.env.OPENAI_BASE_URL;
    const prevRuntime = process.env.SUPABOTS_RUNTIME;
    const prevProvider = process.env.SUPABOTS_PROVIDER;
    delete process.env.SUPABOTS_RUNTIME;
    delete process.env.SUPABOTS_PROVIDER;

    const systemPrompts: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          messages?: { role?: string; content?: string }[];
        };
        const sys = body.messages?.find(
          (m) => m.role === "system" || m.role === "developer",
        );
        systemPrompts.push(typeof sys?.content === "string" ? sys.content : "");
        const sse = [
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "gpt-4.1", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "gpt-4.1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        return new Response(sse, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.port}/v1`;

    try {
      const agents = await buildAgents(
        [
          {
            id: "bot-1",
            name: "Assistant",
            type: "built_in",
            systemPrompt: "Be helpful.",
          },
        ],
        { provider: "openai", defaultModel: "gpt-4.1" },
        "sk-test-key",
      );
      const agent = agents["bot-1"]!;

      // 1. Direct chat turn (offers request_app_connect in input.tools)
      const directEvents = await lastValueFrom(
        agent
          .run({
            threadId: "t-direct",
            runId: "r-direct",
            messages: [{ id: "u1", role: "user", content: "Check GitHub" }],
            tools: [
              {
                name: REQUEST_APP_CONNECT_TOOL,
                description: "Request connect",
                parameters: { type: "object", properties: {} },
              },
            ],
            context: [],
            state: {},
            forwardedProps: {},
          })
          .pipe(toArray()),
      );
      expect(directEvents.at(-1)?.type).toBe(EventType.RUN_FINISHED);

      // 2. Non-direct turn (group/routine/handoff/voice: NO request_app_connect in input.tools)
      const nonDirectEvents = await lastValueFrom(
        agent
          .run({
            threadId: "t-routine",
            runId: "r-routine",
            messages: [{ id: "u2", role: "user", content: "Check GitHub" }],
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
          })
          .pipe(toArray()),
      );
      expect(nonDirectEvents.at(-1)?.type).toBe(EventType.RUN_FINISHED);

      expect(systemPrompts[0]).toContain("<app_connections>");
      expect(systemPrompts[0]).toContain(REQUEST_APP_CONNECT_TOOL);
      expect(systemPrompts[1]).not.toContain("<app_connections>");
      expect(systemPrompts[1]).not.toContain(REQUEST_APP_CONNECT_TOOL);
    } finally {
      server.stop(true);
      if (prevBaseUrl !== undefined) process.env.OPENAI_BASE_URL = prevBaseUrl;
      else delete process.env.OPENAI_BASE_URL;
      if (prevRuntime !== undefined) process.env.SUPABOTS_RUNTIME = prevRuntime;
      else delete process.env.SUPABOTS_RUNTIME;
      if (prevProvider !== undefined)
        process.env.SUPABOTS_PROVIDER = prevProvider;
      else delete process.env.SUPABOTS_PROVIDER;
    }
  });
});
