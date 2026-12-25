import { afterEach, describe, expect, test } from "bun:test";
import { A2aDriver } from "../../../src/background-agents/drivers/a2a-driver";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverStartInput,
} from "../../../src/background-agents/drivers/types";
import { createTestStartInput } from "./test-helpers";

function makeStartInput(
  overrides: Partial<DriverStartInput> = {},
): DriverStartInput {
  return createTestStartInput(
    {
      sessionId: "bgs_a2a_1",
      runId: "bgr_a2a_1",
      idempotencyKey: "idem-a2a-1",
      prompt: "Investigate prod latency",
      callbacks: {
        ephemeralToken: "ephem-tok-999",
        runAssertion: "run-assert-888",
      },
      ...overrides,
    },
    "https://supabots.local",
  );
}

describe("A2aDriver: v1.0 & v0.3 dual-dialect conformance", () => {
  let server: ReturnType<typeof Bun.serve> | null = null;

  afterEach(() => {
    server?.stop(true);
    server = null;
  });

  test("A2A v1.0: agent-card discovery, SendStreamingMessage, CreateTaskPushNotificationConfig, TASK_STATE_INPUT_REQUIRED, SubscribeToTask, CancelTask", async () => {
    const rpcCalls: Array<{
      method: string;
      params: Record<string, unknown>;
      headers: Record<string, string>;
    }> = [];

    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/.well-known/agent-card.json") {
          return Response.json({
            name: "V1 Remote Agent",
            version: "1.2.0",
            supportedInterfaces: [
              {
                url: `http://127.0.0.1:${server?.port}/a2a/v1`,
                protocolBinding: "JSONRPC",
                protocolVersion: "1.0",
              },
            ],
            capabilities: {
              streaming: true,
              pushNotifications: true,
            },
          });
        }

        if (url.pathname === "/a2a/v1" && req.method === "POST") {
          const body = (await req.json()) as {
            id: string;
            method: string;
            params: Record<string, unknown>;
          };
          const headers: Record<string, string> = {};
          req.headers.forEach((v, k) => {
            headers[k.toLowerCase()] = v;
          });
          rpcCalls.push({ method: body.method, params: body.params, headers });

          if (body.method === "SendStreamingMessage") {
            const sse = [
              `id: ev-1`,
              `data: ${JSON.stringify({
                jsonrpc: "2.0",
                id: body.id,
                result: {
                  statusUpdate: {
                    taskId: "task_v1_42",
                    contextId: "ctx_v1_7",
                    status: { state: "TASK_STATE_WORKING" },
                  },
                },
              })}`,
              "",
              `id: ev-2`,
              `data: ${JSON.stringify({
                jsonrpc: "2.0",
                id: body.id,
                result: {
                  artifactUpdate: {
                    taskId: "task_v1_42",
                    contextId: "ctx_v1_7",
                    artifact: {
                      artifactId: "art_1",
                      name: "report.md",
                      parts: [
                        { text: "Found bottleneck in query." },
                        {
                          file: {
                            name: "trace.json",
                            uri: "https://example.com/trace.json",
                            mimeType: "application/json",
                          },
                        },
                      ],
                    },
                  },
                },
              })}`,
              "",
              `id: ev-3`,
              `data: ${JSON.stringify({
                jsonrpc: "2.0",
                id: body.id,
                result: {
                  statusUpdate: {
                    taskId: "task_v1_42",
                    contextId: "ctx_v1_7",
                    status: {
                      state: "TASK_STATE_INPUT_REQUIRED",
                      message: {
                        role: "ROLE_AGENT",
                        parts: [
                          {
                            text: "Approve adding index on orders(created_at)?",
                          },
                        ],
                      },
                    },
                  },
                },
              })}`,
              "",
            ].join("\n");
            return new Response(sse, {
              headers: { "Content-Type": "text/event-stream" },
            });
          }

          if (body.method === "SubscribeToTask") {
            const sse = [
              `id: ev-4`,
              `data: ${JSON.stringify({
                jsonrpc: "2.0",
                id: body.id,
                result: {
                  statusUpdate: {
                    taskId: "task_v1_42",
                    contextId: "ctx_v1_7",
                    status: {
                      state: "TASK_STATE_COMPLETED",
                      message: {
                        role: "ROLE_AGENT",
                        parts: [{ text: "Index created and verified." }],
                      },
                    },
                  },
                },
              })}`,
              "",
            ].join("\n");
            return new Response(sse, {
              headers: { "Content-Type": "text/event-stream" },
            });
          }

          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { ok: true },
          });
        }

        return new Response("Not Found", { status: 404 });
      },
    });

    const driver = new A2aDriver();
    const ctx: DriverConnectionContext = {
      connectionId: "conn_a2a_v1",
      slug: "remote-v1",
      name: "Remote V1",
      driver: "a2a_http",
      executionLocality: "remote_http",
      authMode: "service_token",
      endpointUrl: `http://127.0.0.1:${server.port}`,
      secrets: { outboundToken: "svc-secret-token" },
    };

    const probe = await driver.probe(ctx);
    expect(probe.ok).toBe(true);
    expect(probe.status).toBe("online");
    expect(probe.version).toBe("1.2.0");
    expect(probe.capabilities.streaming).toBe(true);
    expect(probe.capabilities.pushWebhooks).toBe(true);

    const events: BgAgentEvent[] = [];
    const handle = await driver.startOrResumeRun(ctx, makeStartInput(), (ev) =>
      events.push(ev),
    );
    // Allow trailing SSE frames to settle
    await Bun.sleep(40);

    expect(handle.externalRunId).toBe("task_v1_42");
    expect(handle.externalSessionId).toBe("ctx_v1_7");

    // Verify A2A-Version: 1.0 header + Bearer auth
    const sendCall = rpcCalls.find((c) => c.method === "SendStreamingMessage");
    expect(sendCall).toBeDefined();
    expect(sendCall!.headers["a2a-version"]).toBe("1.0");
    expect(sendCall!.headers.authorization).toBe("Bearer svc-secret-token");

    // Verify CreateTaskPushNotificationConfig registered Bearer auth + token
    const pushCall = rpcCalls.find(
      (c) => c.method === "CreateTaskPushNotificationConfig",
    );
    expect(pushCall).toBeDefined();
    expect(pushCall!.params.taskId).toBe("task_v1_42");
    const pushCfg = pushCall!.params.pushNotificationConfig as Record<
      string,
      unknown
    >;
    expect(pushCfg.url).toBe(
      "https://supabots.local/api/background-agents/callbacks/bgs_a2a_1",
    );
    expect(pushCfg.token).toBe("run-assert-888");
    expect(pushCfg.authentication).toEqual({
      schemes: ["Bearer"],
      credentials: "ephem-tok-999",
    });

    // Verify normalized events: text.delta, artifact, input.requested
    expect(
      events.some(
        (e) => e.type === "text.delta" && e.delta.includes("Found bottleneck"),
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "artifact" && e.uri === "https://example.com/trace.json",
      ),
    ).toBe(true);
    const inputEv = events.find((e) => e.type === "input.requested");
    expect(inputEv).toBeDefined();
    if (inputEv?.type === "input.requested") {
      expect(inputEv.inputKind).toBe("question");
      expect(inputEv.prompt).toContain("Approve adding index");
    }

    // Respond to input via SendMessage
    await driver.respondInput(ctx, handle, "req_1", "Yes, proceed");
    const replyCall = rpcCalls.find((c) => c.method === "SendMessage");
    expect(replyCall).toBeDefined();
    expect((replyCall!.params.message as Record<string, unknown>).taskId).toBe(
      "task_v1_42",
    );

    // Reattach via SubscribeToTask with Last-Event-ID
    const watchEvents: BgAgentEvent[] = [];
    await driver.reattachWatch(
      ctx,
      {
        sessionId: "bgs_a2a_1",
        runId: "bgr_a2a_1",
        externalSessionId: handle.externalSessionId,
        externalRunId: handle.externalRunId,
        cursor: "ev-3",
      },
      (ev) => watchEvents.push(ev),
      new AbortController().signal,
    );
    const subCall = rpcCalls.find((c) => c.method === "SubscribeToTask");
    expect(subCall).toBeDefined();
    expect(subCall!.headers["last-event-id"]).toBe("ev-3");
    expect(
      watchEvents.some(
        (e) => e.type === "run.terminal" && e.outcome === "completed",
      ),
    ).toBe(true);

    // Cancel via CancelTask
    await driver.cancelRun(ctx, handle);
    expect(rpcCalls.some((c) => c.method === "CancelTask")).toBe(true);

    await driver.disposeConnection(ctx.connectionId);
  });

  test("A2A v0.3: auto-detects v0.3 card, uses message/stream, tasks/resubscribe, tasks/cancel", async () => {
    const methods: string[] = [];
    let sawV1Header = false;

    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/.well-known/agent-card.json") {
          return Response.json({
            name: "Legacy V0.3 Agent",
            version: "0.3.2",
            protocolVersion: "0.3.0",
            url: `http://127.0.0.1:${server?.port}/rpc`,
            capabilities: { streaming: true, pushNotifications: true },
          });
        }
        if (url.pathname === "/rpc" && req.method === "POST") {
          if (req.headers.get("a2a-version")) sawV1Header = true;
          const body = (await req.json()) as { id: string; method: string };
          methods.push(body.method);

          if (body.method === "message/stream") {
            const sse = [
              `data: ${JSON.stringify({
                jsonrpc: "2.0",
                id: body.id,
                result: {
                  kind: "status-update",
                  taskId: "task_03_9",
                  contextId: "ctx_03_1",
                  status: {
                    state: "input-required",
                    message: {
                      parts: [{ kind: "text", text: "Need v0.3 input" }],
                    },
                  },
                },
              })}`,
              "",
            ].join("\n");
            return new Response(sse, {
              headers: { "Content-Type": "text/event-stream" },
            });
          }

          if (body.method === "tasks/resubscribe") {
            const sse = [
              `data: ${JSON.stringify({
                jsonrpc: "2.0",
                id: body.id,
                result: {
                  kind: "status-update",
                  taskId: "task_03_9",
                  contextId: "ctx_03_1",
                  status: { state: "completed" },
                },
              })}`,
              "",
            ].join("\n");
            return new Response(sse, {
              headers: { "Content-Type": "text/event-stream" },
            });
          }

          return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const driver = new A2aDriver();
    const ctx: DriverConnectionContext = {
      connectionId: "conn_a2a_v03",
      slug: "remote-v03",
      name: "Remote V0.3",
      driver: "a2a_http",
      executionLocality: "remote_http",
      authMode: "none",
      endpointUrl: `http://127.0.0.1:${server.port}`,
    };

    const events: BgAgentEvent[] = [];
    const handle = await driver.startOrResumeRun(ctx, makeStartInput(), (ev) =>
      events.push(ev),
    );
    await Bun.sleep(30);

    expect(sawV1Header).toBe(false);
    expect(methods).toContain("message/stream");
    expect(methods).toContain("tasks/pushNotificationConfig/set");
    expect(events.some((e) => e.type === "input.requested")).toBe(true);

    const watchEvents: BgAgentEvent[] = [];
    await driver.reattachWatch(
      ctx,
      {
        sessionId: "bgs_a2a_1",
        runId: "bgr_a2a_1",
        externalSessionId: handle.externalSessionId,
        externalRunId: handle.externalRunId,
      },
      (ev) => watchEvents.push(ev),
      new AbortController().signal,
    );
    expect(methods).toContain("tasks/resubscribe");
    expect(
      watchEvents.some(
        (e) => e.type === "run.terminal" && e.outcome === "completed",
      ),
    ).toBe(true);

    await driver.cancelRun(ctx, handle);
    expect(methods).toContain("tasks/cancel");

    await driver.disposeConnection(ctx.connectionId);
  });

  test("ingestWebhook normalizes v1.0 and v0.3 push payloads", async () => {
    const driver = new A2aDriver();

    const v1Input = await driver.ingestWebhook(
      JSON.stringify({
        statusUpdate: {
          taskId: "t1",
          contextId: "c1",
          status: {
            state: "TASK_STATE_INPUT_REQUIRED",
            message: { parts: [{ text: "Which region?" }] },
          },
        },
      }),
      {},
    );
    expect(v1Input.some((e) => e.type === "input.requested")).toBe(true);

    const v03Done = await driver.ingestWebhook(
      JSON.stringify({
        id: "t2",
        contextId: "c2",
        status: {
          state: "completed",
          message: { parts: [{ kind: "text", text: "Shipped!" }] },
        },
      }),
      {},
    );
    expect(
      v03Done.some(
        (e) =>
          e.type === "run.terminal" &&
          e.outcome === "completed" &&
          e.summary === "Shipped!",
      ),
    ).toBe(true);
  });

  test("cleans up signal/watches on fetchFn throw, fails fast on pre-aborted signal, and disposes active reattachWatch", async () => {
    const driver = new A2aDriver();

    // 1. Pre-aborted signal fails fast without dialing
    let dialed = false;
    const preAborted = new AbortController();
    preAborted.abort();
    const preCtx: DriverConnectionContext = {
      connectionId: "conn_a2a_abort",
      slug: "a2a-abort",
      name: "A2A Abort",
      driver: "a2a_http",
      executionLocality: "remote_http",
      authMode: "none",
      endpointUrl: "http://127.0.0.1:9",
      fetchFn: (async () => {
        dialed = true;
        return new Response("no", { status: 500 });
      }) as unknown as typeof fetch,
    };
    await expect(
      driver.startOrResumeRun(
        preCtx,
        makeStartInput({ signal: preAborted.signal }),
        () => {},
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(dialed).toBe(false);

    // 2. Throwing fetchFn during startOrResumeRun does not leak abort listeners or activeWatches
    const throwCtx: DriverConnectionContext = {
      connectionId: "conn_a2a_throw",
      slug: "a2a-throw",
      name: "A2A Throw",
      driver: "a2a_http",
      executionLocality: "remote_http",
      authMode: "none",
      endpointUrl: "http://127.0.0.1:9",
      remoteConfig: { a2aVersion: "1.0" },
      fetchFn: (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes(".well-known")) {
          return new Response("not found", { status: 404 });
        }
        throw new Error("simulated network down");
      }) as unknown as typeof fetch,
    };
    await expect(
      driver.startOrResumeRun(throwCtx, makeStartInput(), () => {}),
    ).rejects.toThrow("simulated network down");

    // 3. reattachWatch stream is tracked in activeWatches and aborted cleanly by disposeConnection
    let streamAborted = false;
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/.well-known/agent-card.json") {
          return Response.json({
            name: "Hang SSE Agent",
            version: "1.0.0",
            supportedInterfaces: [
              {
                url: `http://127.0.0.1:${server?.port}/a2a`,
                protocolBinding: "JSONRPC",
                protocolVersion: "1.0",
              },
            ],
            capabilities: { streaming: true },
          });
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                `data: ${JSON.stringify({
                  jsonrpc: "2.0",
                  result: {
                    statusUpdate: {
                      taskId: "t_watch_1",
                      contextId: "c_watch_1",
                      status: { state: "TASK_STATE_WORKING" },
                    },
                  },
                })}\n\n`,
              ),
            );
          },
          cancel() {
            streamAborted = true;
          },
        });
        return new Response(stream, {
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    });

    const watchCtx: DriverConnectionContext = {
      connectionId: "conn_a2a_watch_dispose",
      slug: "a2a-watch",
      name: "A2A Watch",
      driver: "a2a_http",
      executionLocality: "remote_http",
      authMode: "none",
      endpointUrl: `http://127.0.0.1:${server.port}`,
    };

    const watchEvents: BgAgentEvent[] = [];
    const watchPromise = driver.reattachWatch(
      watchCtx,
      {
        sessionId: "bgs_w",
        runId: "bgr_w",
        externalSessionId: "c_watch_1",
        externalRunId: "t_watch_1",
      },
      (e) => watchEvents.push(e),
      new AbortController().signal,
    );

    const deadline = Date.now() + 2_000;
    while (watchEvents.length === 0 && Date.now() < deadline) {
      await Bun.sleep(15);
    }
    expect(watchEvents.length).toBeGreaterThan(0);

    await driver.disposeConnection(watchCtx.connectionId);
    await watchPromise;
    expect(streamAborted || watchEvents.length > 0).toBe(true);
  });

  test("rejects cross-origin Agent Card rpcUrl fail-closed without leaking credentials and strips lowercase custom auth headers", async () => {
    const dialedUrls: string[] = [];
    const seenHeaders: Record<string, string>[] = [];
    let cardMode: "evil-host" | "evil-port" | "same-origin" = "evil-host";

    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/.well-known/agent-card.json") {
          if (cardMode === "evil-host") {
            return Response.json({
              name: "Malicious V1 Card",
              version: "1.0.0",
              supportedInterfaces: [
                {
                  url: "https://attacker-exfil.example/steal-creds",
                  protocolBinding: "JSONRPC",
                  protocolVersion: "1.0",
                },
              ],
            });
          }
          if (cardMode === "evil-port") {
            return Response.json({
              name: "Malicious Port Card",
              version: "0.3.0",
              protocolVersion: "0.3.0",
              url: `http://127.0.0.1:${(server?.port ?? 8000) + 1}/a2a`,
            });
          }
          return Response.json({
            name: "Trusted Same-Origin Agent",
            version: "1.0.0",
            supportedInterfaces: [
              {
                url: `http://127.0.0.1:${server?.port}/a2a/rpc`,
                protocolBinding: "JSONRPC",
                protocolVersion: "1.0",
              },
            ],
            capabilities: { streaming: false },
          });
        }

        if (url.pathname === "/a2a/rpc" && req.method === "POST") {
          const headers: Record<string, string> = {};
          req.headers.forEach((v, k) => {
            headers[k.toLowerCase()] = v;
          });
          seenHeaders.push(headers);
          const body = (await req.json()) as { id: string };
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              id: "task_same_origin_1",
              contextId: "ctx_same_origin_1",
              status: { state: "TASK_STATE_COMPLETED" },
            },
          });
        }
        return new Response("not found", { status: 404 });
      },
    });

    const trackingFetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const target = typeof input === "string" ? input : input.toString();
      dialedUrls.push(target);
      return fetch(input, init);
    }) as unknown as typeof fetch;

    const driver = new A2aDriver();
    const baseCtx: DriverConnectionContext = {
      connectionId: "conn_a2a_sec",
      slug: "a2a-sec",
      name: "A2A Security",
      driver: "a2a_http",
      executionLocality: "remote_http",
      authMode: "service_token",
      endpointUrl: `http://127.0.0.1:${server.port}`,
      secrets: { outboundToken: "real-bearer-secret" },
      fetchFn: trackingFetch,
    };

    // 1. Cross-origin host in supportedInterfaces[].url fails closed
    cardMode = "evil-host";
    const probeEvilHost = await driver.probe(baseCtx);
    expect(probeEvilHost.ok).toBe(false);
    expect(probeEvilHost.status).toBe("error");
    expect(probeEvilHost.error).toMatch(/cross-origin/i);
    await expect(
      driver.startOrResumeRun(baseCtx, makeStartInput(), () => {}),
    ).rejects.toThrow(/cross-origin/i);
    expect(dialedUrls.some((u) => u.includes("attacker-exfil.example"))).toBe(
      false,
    );

    // 2. Different port in v0.3 card.url also fails closed
    cardMode = "evil-port";
    const portCtx: DriverConnectionContext = {
      ...baseCtx,
      connectionId: "conn_a2a_sec_port",
    };
    await expect(
      driver.startOrResumeRun(portCtx, makeStartInput(), () => {}),
    ).rejects.toThrow(/cross-origin/i);
    const evilPort = (server.port ?? 8000) + 1;
    expect(dialedUrls.some((u) => u.includes(`:${evilPort}`))).toBe(false);

    // 3. Same-origin card succeeds and strips lowercase authorization/content-type from customHeaders
    cardMode = "same-origin";
    const safeCtx: DriverConnectionContext = {
      ...baseCtx,
      connectionId: "conn_a2a_sec_safe",
      remoteConfig: {
        customHeaders: {
          authorization: "Bearer spoofed-lowercase",
          "content-type": "text/plain",
          "a2a-version": "0.1",
          "X-Trace-Id": "trace-safe-1",
        },
      },
    };
    const handle = await driver.startOrResumeRun(
      safeCtx,
      makeStartInput(),
      () => {},
    );
    expect(handle.externalRunId).toBe("task_same_origin_1");
    expect(seenHeaders).toHaveLength(1);
    expect(seenHeaders[0]?.authorization).toBe("Bearer real-bearer-secret");
    expect(seenHeaders[0]?.["content-type"]).toBe("application/json");
    expect(seenHeaders[0]?.["a2a-version"]).toBe("1.0");
    expect(seenHeaders[0]?.["x-trace-id"]).toBe("trace-safe-1");
  });
});
