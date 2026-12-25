import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  buildHermesMcpSnippet,
  buildHermesPromptEnvelope,
  buildHermesUrl,
  createHermesGatewayDriver,
  validateHermesProfile,
} from "../../../src/background-agents/drivers/hermes-driver";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverStartInput,
} from "../../../src/background-agents/drivers/types";
import { createTestDriverContext, createTestStartInput } from "./test-helpers";

const DEFAULT_KEY = "hermes-default-secret-key-1234567890";
const RESEARCHER_KEY = "hermes-researcher-secret-key-9876543";

interface RecordedRequest {
  method: string;
  pathname: string;
  headers: Record<string, string>;
  body: unknown;
}

describe("HermesGatewayDriver wire conformance", () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl = "";
  let recorded: RecordedRequest[] = [];
  let dropFirstSseAfterSeq1 = false;
  let emptyEofSseMode = false;
  let sseAttemptsForRun = new Map<string, number>();
  let toolsetsHaveSupabots = true;
  let runTerminalMode: "completed" | "failed" | "cancelled" = "completed";
  let rotatedSessionHeaderOnEvents: string | null = null;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        const headersObj: Record<string, string> = {};
        req.headers.forEach((v, k) => {
          headersObj[k.toLowerCase()] = v;
        });

        let parsedBody: unknown = null;
        if (req.method === "POST" || req.method === "PATCH") {
          const text = await req.text();
          if (text) {
            try {
              parsedBody = JSON.parse(text);
            } catch {
              parsedBody = text;
            }
          }
        }

        recorded.push({
          method: req.method,
          pathname: url.pathname,
          headers: headersObj,
          body: parsedBody,
        });

        // Parse optional /p/<profile> prefix
        let profile = "default";
        let routePath = url.pathname;
        const prefixMatch = url.pathname.match(/^\/p\/([^/]+)(\/.*)$/);
        if (prefixMatch) {
          profile = decodeURIComponent(prefixMatch[1]!);
          routePath = prefixMatch[2]!;
        }

        const expectedKey =
          profile === "default"
            ? DEFAULT_KEY
            : profile === "researcher"
              ? RESEARCHER_KEY
              : null;

        if (expectedKey === null) {
          return Response.json(
            { error: { message: `Profile not found: ${profile}` } },
            { status: 404 },
          );
        }

        if (headersObj.authorization !== `Bearer ${expectedKey}`) {
          return Response.json(
            {
              error: {
                message: `Unauthorized for profile ${profile}`,
              },
            },
            { status: 401 },
          );
        }

        if (req.method === "GET" && routePath === "/v1/capabilities") {
          return Response.json({
            object: "hermes.api_server.capabilities",
            platform: "hermes-agent",
            version: "2026.12.1",
            model: "nous/hermes-4",
            features: {
              run_submission: true,
              run_events_sse: true,
              run_steer: true,
              run_approval_response: true,
              session_fork: true,
            },
          });
        }

        if (req.method === "GET" && routePath === "/v1/toolsets") {
          const data = toolsetsHaveSupabots
            ? [
                {
                  name: "terminal",
                  enabled: true,
                  configured: true,
                  tools: ["terminal_exec"],
                },
                {
                  name: "mcp_supabots",
                  enabled: true,
                  configured: true,
                  tools: [
                    "mcp_supabots_report_progress",
                    "mcp_supabots_ask_bot",
                    "mcp_supabots_deliver_result",
                  ],
                },
              ]
            : [
                {
                  name: "terminal",
                  enabled: true,
                  configured: true,
                  tools: ["terminal_exec"],
                },
              ];
          return Response.json({
            object: "list",
            platform: "api_server",
            data,
          });
        }

        if (req.method === "POST" && routePath === "/v1/runs") {
          const runId = `run_${profile}_001`;
          return Response.json(
            {
              run_id: runId,
              status: "started",
              replayed: false,
            },
            {
              status: 202,
              headers: {
                "X-Hermes-Session-Id": `hsess_${profile}_rotated_1`,
                ...(headersObj["x-hermes-session-key"]
                  ? {
                      "X-Hermes-Session-Key":
                        headersObj["x-hermes-session-key"],
                    }
                  : {}),
              },
            },
          );
        }

        const eventsMatch = routePath.match(/^\/v1\/runs\/([^/]+)\/events$/);
        if (req.method === "GET" && eventsMatch) {
          const runId = decodeURIComponent(eventsMatch[1]!);
          const attempt = (sseAttemptsForRun.get(runId) ?? 0) + 1;
          sseAttemptsForRun.set(runId, attempt);

          const rawLastId = headersObj["last-event-id"];
          const lastSeq =
            rawLastId !== undefined && rawLastId !== ""
              ? Number.parseInt(rawLastId, 10)
              : -1;

          const allFrames: Array<{
            seq: number;
            payload: Record<string, unknown>;
          }> = [
            {
              seq: 0,
              payload: {
                event: "reasoning.available",
                run_id: runId,
                text: "Checking repository state",
              },
            },
            {
              seq: 1,
              payload: {
                event: "tool.started",
                run_id: runId,
                tool: "read_file",
                preview: "server/src/auth.ts",
              },
            },
            {
              seq: 2,
              payload: {
                event: "tool.completed",
                run_id: runId,
                tool: "read_file",
                duration: 0.12,
                error: false,
                preview: "read 42 lines",
              },
            },
            {
              seq: 3,
              payload: {
                event: "message.delta",
                run_id: runId,
                delta: "Working on it... ",
              },
            },
            {
              seq: 4,
              payload: {
                event: "approval.request",
                run_id: runId,
                request_id: "apr_exec_99",
                command: "git push origin feat/x",
                choices: ["once", "session", "always", "deny"],
              },
            },
            {
              seq: 5,
              payload: {
                event: "subagent.start",
                run_id: runId,
                subagent_id: "sub_42",
                goal: "Run unit test suite",
                model: "nous/hermes-4-fast",
              },
            },
            {
              seq: 6,
              payload: {
                event: "subagent.complete",
                run_id: runId,
                subagent_id: "sub_42",
                status: "completed",
                summary: "14/14 tests passed",
              },
            },
            {
              seq: 7,
              payload:
                runTerminalMode === "failed"
                  ? {
                      event: "run.failed",
                      run_id: runId,
                      error: "Exceeded iteration budget",
                    }
                  : runTerminalMode === "cancelled"
                    ? {
                        event: "run.cancelled",
                        run_id: runId,
                        error: "Stopped by user",
                      }
                    : {
                        event: "run.completed",
                        run_id: runId,
                        output: "Working on it... All tests pass.",
                        usage: {
                          input_tokens: 320,
                          output_tokens: 85,
                          cache_read_tokens: 40,
                        },
                        runtime: {
                          provider: "nous",
                          model: "nous/hermes-4",
                        },
                      },
            },
          ];

          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              const encoder = new TextEncoder();
              controller.enqueue(encoder.encode(": open\n\n"));
              if (emptyEofSseMode) {
                controller.close();
                return;
              }
              for (const frame of allFrames) {
                if (frame.seq <= lastSeq) continue;
                if (dropFirstSseAfterSeq1 && attempt === 1 && frame.seq > 1) {
                  // Simulate premature disconnect right after seq 1.
                  controller.close();
                  return;
                }
                const payload = { ...frame.payload, seq: frame.seq };
                const wire = `id: ${frame.seq}\ndata: ${JSON.stringify(payload)}\n\n`;
                controller.enqueue(encoder.encode(wire));
              }
              controller.enqueue(encoder.encode(": stream closed\n\n"));
              controller.close();
            },
          });

          const responseHeaders: Record<string, string> = {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
          };
          if (rotatedSessionHeaderOnEvents) {
            responseHeaders["X-Hermes-Session-Id"] =
              rotatedSessionHeaderOnEvents;
          }

          return new Response(stream, {
            status: 200,
            headers: responseHeaders,
          });
        }

        const runStatusMatch = routePath.match(/^\/v1\/runs\/([^/]+)$/);
        if (req.method === "GET" && runStatusMatch) {
          const runId = decodeURIComponent(runStatusMatch[1]!);
          return Response.json({
            object: "hermes.run",
            run_id: runId,
            status: "running",
          });
        }

        const steerMatch = routePath.match(/^\/v1\/runs\/([^/]+)\/steer$/);
        if (req.method === "POST" && steerMatch) {
          return Response.json({
            object: "hermes.run.steer",
            run_id: decodeURIComponent(steerMatch[1]!),
            accepted: true,
          });
        }

        const approvalMatch = routePath.match(
          /^\/v1\/runs\/([^/]+)\/approval$/,
        );
        if (req.method === "POST" && approvalMatch) {
          return Response.json({
            object: "hermes.run.approval_response",
            run_id: decodeURIComponent(approvalMatch[1]!),
            resolved: 1,
          });
        }

        const stopMatch = routePath.match(/^\/v1\/runs\/([^/]+)\/stop$/);
        if (req.method === "POST" && stopMatch) {
          return Response.json({
            run_id: decodeURIComponent(stopMatch[1]!),
            status: "stopping",
          });
        }

        return Response.json({ error: "Not found" }, { status: 404 });
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
  });

  function makeCtx(
    overrides?: Partial<DriverConnectionContext>,
  ): DriverConnectionContext {
    return createTestDriverContext("hermes_gateway", {
      connectionId: "bga_hermes_1",
      slug: "hermes-remote",
      name: "Hermes Remote",
      endpointUrl: baseUrl,
      secrets: {
        outboundToken: DEFAULT_KEY,
      },
      ...overrides,
    });
  }

  function makeStartInput(
    overrides?: Partial<DriverStartInput>,
  ): DriverStartInput {
    return createTestStartInput(
      {
        sessionId: "bgs_sess_100",
        runId: "bgr_run_100",
        idempotencyKey: "idem_key_100",
        bot: { id: "bot_chief", name: "Chief Engineer" },
        prompt: "Audit the API auth middleware and report findings.",
        callbacks: {
          ephemeralToken: "eph_secret_token",
          runAssertion: "signed_assertion",
        },
        ...overrides,
      },
      "https://supabots.test",
    );
  }

  test("validates profile strictly and rejects traversal attempts without dialing", async () => {
    expect(validateHermesProfile(undefined)).toBeUndefined();
    expect(validateHermesProfile("")).toBeUndefined();
    expect(validateHermesProfile("researcher")).toBe("researcher");
    expect(validateHermesProfile("ops_v2.prod-1")).toBe("ops_v2.prod-1");

    const invalidProfiles = [
      "../admin",
      "..",
      ".",
      "foo/bar",
      "foo\\bar",
      "prod?x=1",
      "prod#frag",
      "prod%2fadmin",
      " leading",
      "a".repeat(65),
    ];

    const driver = createHermesGatewayDriver();
    for (const bad of invalidProfiles) {
      expect(() => validateHermesProfile(bad)).toThrow();
      expect(() => buildHermesUrl(baseUrl, "/v1/runs", bad)).toThrow();

      let fetchCalled = false;
      const probeRes = await driver.probe(
        makeCtx({
          remoteConfig: { profile: bad },
          fetchFn: (async () => {
            fetchCalled = true;
            return new Response("should not dial");
          }) as unknown as typeof fetch,
        }),
      );
      expect(probeRes.ok).toBe(false);
      expect(probeRes.status).toBe("error");
      expect(fetchCalled).toBe(false);
    }
  });

  test("probe checks /v1/capabilities & /v1/toolsets on default and /p/<profile>, detects mcp_supabots_*, and surfaces 401 as needs_auth", async () => {
    recorded = [];
    toolsetsHaveSupabots = true;
    const driver = createHermesGatewayDriver();

    // 1. Short token (< 16 chars) fails locally with needs_auth
    const shortRes = await driver.probe(
      makeCtx({ secrets: { outboundToken: "too-short" } }),
    );
    expect(shortRes.ok).toBe(false);
    expect(shortRes.status).toBe("needs_auth");
    expect(recorded.length).toBe(0);

    // 2. Secondary profile with wrong (default) key -> 401 needs_auth with profile mismatch hint
    const mismatchRes = await driver.probe(
      makeCtx({
        remoteConfig: { profile: "researcher" },
        secrets: { outboundToken: DEFAULT_KEY },
      }),
    );
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.status).toBe("needs_auth");
    expect(mismatchRes.authInstructions).toContain("/p/researcher");
    expect(recorded[0]!.pathname).toBe("/p/researcher/v1/capabilities");

    // 3. Secondary profile with profile-scoped key -> online + mcpCallbackVerified: true + custom fetchFn used
    recorded = [];
    let customFetchHits = 0;
    const wrappedFetch = (async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      customFetchHits += 1;
      return fetch(input, init);
    }) as typeof fetch;

    const okRes = await driver.probe(
      makeCtx({
        remoteConfig: { profile: "researcher" },
        secrets: { outboundToken: RESEARCHER_KEY },
        fetchFn: wrappedFetch,
      }),
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.status).toBe("online");
    expect(okRes.version).toBe("2026.12.1");
    expect(okRes.mcpCallbackVerified).toBe(true);
    expect(okRes.capabilities.nativeMidTurnSteer).toBe(true);
    expect(okRes.capabilities.resumableWatchCursor).toBe(true);
    expect(customFetchHits).toBe(2);
    expect(recorded.map((r) => r.pathname)).toEqual([
      "/p/researcher/v1/capabilities",
      "/p/researcher/v1/toolsets",
    ]);

    // 4. Default profile without mcp_supabots_* -> mcpCallbackVerified: false
    recorded = [];
    toolsetsHaveSupabots = false;
    const noMcpRes = await driver.probe(makeCtx());
    expect(noMcpRes.ok).toBe(true);
    expect(noMcpRes.mcpCallbackVerified).toBe(false);
    expect(recorded.map((r) => r.pathname)).toEqual([
      "/v1/capabilities",
      "/v1/toolsets",
    ]);
  });

  test("startOrResumeRun uses /p/<profile>/v1/runs with headers, Bot identity envelope, never sends profile in body, and tracks X-Hermes-Session-Id", async () => {
    recorded = [];
    const driver = createHermesGatewayDriver();
    const events: BgAgentEvent[] = [];

    const handle = await driver.startOrResumeRun(
      makeCtx({
        remoteConfig: { profile: "researcher" },
        secrets: { outboundToken: RESEARCHER_KEY },
      }),
      makeStartInput(),
      (e) => events.push(e),
    );

    expect(handle).toEqual({
      externalSessionId: "hsess_researcher_rotated_1",
      externalRunId: "run_researcher_001",
      attachRequired: true,
    });

    expect(recorded.length).toBe(1);
    const req = recorded[0]!;
    expect(req.method).toBe("POST");
    expect(req.pathname).toBe("/p/researcher/v1/runs");
    expect(req.headers["idempotency-key"]).toBe("idem_key_100");
    expect(req.headers["x-hermes-session-key"]).toBe(
      "supabots:bot_chief:bgs_sess_100",
    );

    const body = req.body as Record<string, unknown>;
    expect(body.profile).toBeUndefined();
    expect(body.input).toBe(
      "Audit the API auth middleware and report findings.",
    );
    expect(typeof body.instructions).toBe("string");
    const instructions = body.instructions as string;
    expect(instructions).toContain("Chief Engineer");
    expect(instructions).toContain("bot_chief");
    expect(instructions).toContain("bgs_sess_100");
    expect(instructions).toContain("mcp_supabots_");
    // Ephemeral tokens must never leak into the prompt text
    expect(instructions).not.toContain("eph_secret_token");

    expect(events[0]).toMatchObject({
      type: "session.bound",
      externalSessionId: "hsess_researcher_rotated_1",
      externalRunId: "run_researcher_001",
    });
    expect(events[1]).toMatchObject({ type: "status", status: "running" });

    // Standalone envelope helper sanity check
    expect(buildHermesPromptEnvelope(makeStartInput())).toContain(
      "Chief Engineer",
    );
  });

  test("reattachWatch consumes SSE with Last-Event-ID reconnect replay, rotation tracking, approval.request, subagent.*, usage, and terminal events", async () => {
    recorded = [];
    dropFirstSseAfterSeq1 = true;
    sseAttemptsForRun = new Map();
    runTerminalMode = "completed";
    rotatedSessionHeaderOnEvents = "hsess_researcher_rotated_2";

    const driver = createHermesGatewayDriver({
      reconnectDelayMs: 10,
      maxReconnectAttempts: 3,
    });
    const events: BgAgentEvent[] = [];

    await driver.reattachWatch(
      makeCtx({
        remoteConfig: { profile: "researcher" },
        secrets: { outboundToken: RESEARCHER_KEY },
      }),
      {
        sessionId: "bgs_sess_100",
        runId: "bgr_run_100",
        externalSessionId: "hsess_researcher_rotated_1",
        externalRunId: "run_researcher_001",
      },
      (e) => events.push(e),
      new AbortController().signal,
    );

    // Verify automatic reconnect carried Last-Event-ID: 1
    const sseRequests = recorded.filter(
      (r) => r.pathname === "/p/researcher/v1/runs/run_researcher_001/events",
    );
    expect(sseRequests.length).toBe(2);
    expect(sseRequests[0]!.headers["last-event-id"]).toBeUndefined();
    expect(sseRequests[1]!.headers["last-event-id"]).toBe("1");

    // Verify compression-rotated X-Hermes-Session-Id emitted session.bound
    expect(
      events.some(
        (e) =>
          e.type === "session.bound" &&
          e.externalSessionId === "hsess_researcher_rotated_2",
      ),
    ).toBe(true);

    // Verify cursor checkpoints 0..7 with no duplicates
    const cursors = events
      .filter(
        (e): e is Extract<BgAgentEvent, { type: "cursor" }> =>
          e.type === "cursor",
      )
      .map((e) => e.cursor);
    expect(cursors).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"]);

    // Verify tool.started and tool.completed correlate to the same callId
    const readFileTools = events.filter(
      (e): e is Extract<BgAgentEvent, { type: "tool.activity" }> =>
        e.type === "tool.activity" && e.name === "read_file",
    );
    expect(readFileTools.length).toBe(2);
    expect(readFileTools[0]!.phase).toBe("started");
    expect(readFileTools[1]!.phase).toBe("completed");
    expect(readFileTools[1]!.callId).toBe(readFileTools[0]!.callId);
    expect(readFileTools[1]!.output).toBe("read 42 lines");

    // Verify thought + output deltas
    expect(
      events.some(
        (e) =>
          e.type === "text.delta" &&
          e.channel === "thought" &&
          e.delta === "Checking repository state",
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "text.delta" &&
          e.channel === "output" &&
          e.delta === "Working on it... ",
      ),
    ).toBe(true);

    // Verify approval.request -> permission.requested
    const perm = events.find(
      (e): e is Extract<BgAgentEvent, { type: "permission.requested" }> =>
        e.type === "permission.requested",
    );
    expect(perm).toBeDefined();
    expect(perm!.requestId).toBe("apr_exec_99");
    expect(perm!.command).toBe("git push origin feat/x");
    expect(perm!.options.map((o) => o.id)).toEqual([
      "once",
      "session",
      "always",
      "deny",
    ]);

    // Verify subagent.start / subagent.complete -> tool.activity
    const subEvents = events.filter(
      (e): e is Extract<BgAgentEvent, { type: "tool.activity" }> =>
        e.type === "tool.activity" && e.kind === "subagent",
    );
    expect(subEvents.length).toBe(2);
    expect(subEvents[0]).toMatchObject({
      callId: "sub_42",
      phase: "started",
      kind: "subagent",
    });
    expect(subEvents[1]).toMatchObject({
      callId: "sub_42",
      phase: "completed",
      kind: "subagent",
      output: "14/14 tests passed",
    });

    // Verify usage + run.terminal
    const usage = events.find(
      (e): e is Extract<BgAgentEvent, { type: "usage" }> => e.type === "usage",
    );
    expect(usage).toMatchObject({
      inputTokens: 320,
      outputTokens: 85,
      cachedTokens: 40,
      model: "nous/hermes-4",
    });

    const terminal = events.find(
      (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
        e.type === "run.terminal",
    );
    expect(terminal).toMatchObject({
      outcome: "completed",
      summary: "Working on it... All tests pass.",
    });

    // Also test explicit failover cursor handoff + failed/cancelled outcomes
    dropFirstSseAfterSeq1 = false;
    rotatedSessionHeaderOnEvents = null;
    for (const outcome of ["failed", "cancelled"] as const) {
      recorded = [];
      runTerminalMode = outcome;
      const failoverEvents: BgAgentEvent[] = [];
      await driver.reattachWatch(
        makeCtx(),
        {
          sessionId: "bgs_sess_100",
          runId: "bgr_run_100",
          externalSessionId: "hsess_default",
          externalRunId: `run_${outcome}`,
          cursor: "6",
        },
        (e) => failoverEvents.push(e),
        new AbortController().signal,
      );
      expect(recorded[0]!.headers["last-event-id"]).toBe("6");
      expect(failoverEvents.at(-1)).toMatchObject({
        type: "run.terminal",
        outcome,
      });
    }
  });

  test("steerRun, resolvePermission, and cancelRun call /steer, /approval, and /stop with profile prefix", async () => {
    recorded = [];
    const driver = createHermesGatewayDriver();
    const ctx = makeCtx({
      remoteConfig: { profile: "researcher" },
      secrets: { outboundToken: RESEARCHER_KEY },
    });
    const ref = {
      externalSessionId: "hsess_researcher_rotated_2",
      externalRunId: "run_researcher_001",
    };

    await driver.steerRun(ctx, ref, "Focus on token rotation edge cases.");
    await driver.resolvePermission(ctx, ref, "apr_exec_99", {
      decision: "allow_session",
    });
    await driver.resolvePermission(ctx, ref, "apr_exec_100", {
      decision: "deny",
    });
    await driver.cancelRun(ctx, ref);

    expect(recorded.map((r) => `${r.method} ${r.pathname}`)).toEqual([
      "POST /p/researcher/v1/runs/run_researcher_001/steer",
      "POST /p/researcher/v1/runs/run_researcher_001/approval",
      "POST /p/researcher/v1/runs/run_researcher_001/approval",
      "POST /p/researcher/v1/runs/run_researcher_001/stop",
    ]);
    expect(recorded[0]!.body).toEqual({
      input: "Focus on token rotation edge cases.",
    });
    expect(recorded[1]!.body).toEqual({
      choice: "session",
      request_id: "apr_exec_99",
    });
    expect(recorded[2]!.body).toEqual({
      choice: "deny",
      request_id: "apr_exec_100",
    });
  });

  test("buildHermesMcpSnippet includes X-Hermes-Profile identity_header", () => {
    const snippet = buildHermesMcpSnippet({
      mcpUrl:
        "https://supabots.example/api/background-agents/mcp/connections/bga_1",
      callbackToken: "obot_bga_test",
      profile: "researcher",
    });
    expect(snippet.yaml).toContain("profiles/researcher/config.yaml");
    expect(snippet.yaml).toContain("X-Hermes-Profile");
    expect(snippet.yaml).toContain('value_from: "profile"');
    expect(snippet.cliCommand).toContain("hermes mcp add supabots");
  });

  test("reattachWatch terminates cleanly at maxReconnectAttempts on repeated empty-EOF 200 SSE streams and strips case-insensitive custom authorization", async () => {
    recorded = [];
    dropFirstSseAfterSeq1 = false;
    emptyEofSseMode = true;
    sseAttemptsForRun = new Map();

    const driver = createHermesGatewayDriver({
      reconnectDelayMs: 5,
      maxReconnectAttempts: 2,
    });

    try {
      await expect(
        driver.reattachWatch(
          makeCtx({
            remoteConfig: {
              customHeaders: {
                authorization: "Bearer spoofed-lowercase-token",
                "X-Trace-Id": "trace-42",
              },
            },
          }),
          {
            sessionId: "bgs_eof",
            runId: "bgr_eof",
            externalSessionId: "hsess_eof",
            externalRunId: "run_empty_eof",
          },
          () => {},
          new AbortController().signal,
        ),
      ).rejects.toThrow(/without a terminal event/i);

      const sseReqs = recorded.filter(
        (r) => r.pathname === "/v1/runs/run_empty_eof/events",
      );
      // 1 initial attempt + 2 reconnect attempts = 3 total, no infinite loop
      expect(sseReqs.length).toBe(3);
      // Case-insensitive custom authorization must not override or merge with Bearer token
      expect(sseReqs[0]!.headers.authorization).toBe(`Bearer ${DEFAULT_KEY}`);
      expect(sseReqs[0]!.headers["x-trace-id"]).toBe("trace-42");
    } finally {
      emptyEofSseMode = false;
    }
  });

  test("buildHermesPromptEnvelope prevents double-wrapping when instructions already contain [SupaBots Background Context]", () => {
    const preWrapped = [
      "[SupaBots Background Context]",
      "- Run ID: bgr_run_100",
      "- Existing instructions",
    ].join("\n");

    const envelope = buildHermesPromptEnvelope(
      makeStartInput({ instructions: preWrapped }),
    );
    const matches = envelope.match(/\[SupaBots Background Context\]/g) ?? [];
    expect(matches).toHaveLength(1);
    expect(envelope).toBe(preWrapped);

    const freshEnvelope = buildHermesPromptEnvelope(makeStartInput());
    expect(
      freshEnvelope.match(/\[SupaBots Background Context\]/g),
    ).toHaveLength(1);
    expect(freshEnvelope).toContain("mcp_supabots_report_progress");
  });
});
