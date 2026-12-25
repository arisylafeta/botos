import { afterEach, describe, expect, test } from "bun:test";
import {
  HttpAsyncDriver,
  type HttpAsyncRemoteConfig,
} from "../../../src/background-agents/drivers/http-async-driver";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverStartInput,
} from "../../../src/background-agents/drivers/types";
import { createTestStartInput } from "./test-helpers";

function makeInput(): DriverStartInput {
  return createTestStartInput(
    {
      sessionId: "bgs_http_1",
      runId: "bgr_http_1",
      idempotencyKey: "idem-http-1",
      bot: { id: "bot_1", name: "Builder" },
      prompt: "Refactor billing webhook handler",
      callbacks: {
        mcpSessionUrl: "https://supabots.local/mcp/bgs_http_1",
        webhookUrl: "https://supabots.local/callbacks/bgs_http_1",
        claudeHookBaseUrl: "https://supabots.local/hooks/bgs_http_1",
        ephemeralToken: "tok_http_123",
        runAssertion: "assert_http_456",
      },
    },
    "https://supabots.local",
  );
}

describe("HttpAsyncDriver", () => {
  let server: ReturnType<typeof Bun.serve> | null = null;

  afterEach(() => {
    server?.stop(true);
    server = null;
  });

  test("declarative endpoints (Cursor-Cloud style): probe, createRun, poll getRun, steerRun, cancelRun", async () => {
    let pollCount = 0;
    const captured: {
      createBody: Record<string, unknown> | null;
      steerBody: Record<string, unknown> | null;
      cancelled: boolean;
      idemKey: string | null;
    } = {
      createBody: null,
      steerBody: null,
      cancelled: false,
      idemKey: null,
    };

    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.headers.get("authorization") !== "Bearer cloud-key-7") {
          return new Response("unauthorized", { status: 401 });
        }
        if (url.pathname === "/v0/me" && req.method === "GET") {
          return Response.json({ ok: true, version: "2026.12" });
        }
        if (url.pathname === "/v0/agents" && req.method === "POST") {
          captured.idemKey = req.headers.get("idempotency-key");
          captured.createBody = (await req.json()) as Record<string, unknown>;
          return Response.json({ id: "cloud_run_88" }, { status: 202 });
        }
        if (
          url.pathname === "/v0/agents/cloud_run_88" &&
          req.method === "GET"
        ) {
          pollCount++;
          if (pollCount === 1) {
            return Response.json({
              status: "RUNNING",
              summary: "Running tests",
            });
          }
          return Response.json({
            status: "FINISHED",
            summary: "PR opened with 12 passing tests",
            target: { prUrl: "https://github.com/org/repo/pull/99" },
          });
        }
        if (
          url.pathname === "/v0/agents/cloud_run_88/followup" &&
          req.method === "POST"
        ) {
          captured.steerBody = (await req.json()) as Record<string, unknown>;
          return Response.json({ ok: true });
        }
        if (
          url.pathname === "/v0/agents/cloud_run_88" &&
          req.method === "DELETE"
        ) {
          captured.cancelled = true;
          return new Response(null, { status: 204 });
        }
        return new Response("not found", { status: 404 });
      },
    });

    const driver = new HttpAsyncDriver();
    const remoteConfig: HttpAsyncRemoteConfig = {
      pollIntervalMs: 15,
      config: { repository: "https://github.com/org/repo", ref: "main" },
      endpoints: {
        health: { method: "GET", path: "/v0/me" },
        createRun: {
          method: "POST",
          path: "/v0/agents",
          bodyTemplate: {
            prompt: { text: "{{prompt}}" },
            source: {
              repository: "{{config.repository}}",
              ref: "{{config.ref}}",
            },
            webhook: "{{webhookUrl}}",
          },
          runIdPath: "id",
        },
        getRun: {
          method: "GET",
          path: "/v0/agents/{{runId}}",
          statusPath: "status",
          statusMap: {
            CREATING: "queued",
            RUNNING: "running",
            FINISHED: "completed",
            ERROR: "failed",
          },
          prUrlPath: "target.prUrl",
          summaryPath: "summary",
        },
        steerRun: {
          method: "POST",
          path: "/v0/agents/{{runId}}/followup",
          bodyTemplate: { prompt: { text: "{{prompt}}" } },
        },
        cancelRun: { method: "DELETE", path: "/v0/agents/{{runId}}" },
      },
    };

    const ctx: DriverConnectionContext = {
      connectionId: "conn_http_1",
      slug: "cursor-cloud",
      name: "Cursor Cloud",
      driver: "http_async",
      executionLocality: "remote_http",
      authMode: "api_key",
      endpointUrl: `http://127.0.0.1:${server.port}`,
      remoteConfig,
      secrets: { outboundToken: "cloud-key-7" },
    };

    // Unauthenticated probe check
    const badProbe = await driver.probe({
      ...ctx,
      secrets: { outboundToken: "wrong" },
    });
    expect(badProbe.ok).toBe(false);
    expect(badProbe.status).toBe("needs_auth");

    const goodProbe = await driver.probe(ctx);
    expect(goodProbe.ok).toBe(true);
    expect(goodProbe.status).toBe("online");
    expect(goodProbe.version).toBe("2026.12");

    const startEvents: BgAgentEvent[] = [];
    const handle = await driver.startOrResumeRun(ctx, makeInput(), (e) =>
      startEvents.push(e),
    );
    expect(handle.externalRunId).toBe("cloud_run_88");
    expect(handle.attachRequired).toBe(false);
    expect(captured.idemKey).toBe("idem-http-1");
    expect(captured.createBody).toEqual({
      prompt: { text: "Refactor billing webhook handler" },
      source: { repository: "https://github.com/org/repo", ref: "main" },
      webhook: "https://supabots.local/callbacks/bgs_http_1",
    });

    await driver.steerRun(ctx, handle, "Also update unit tests");
    expect(captured.steerBody).toEqual({
      prompt: { text: "Also update unit tests" },
    });

    const watchEvents: BgAgentEvent[] = [];
    await driver.reattachWatch(
      ctx,
      {
        sessionId: "bgs_http_1",
        runId: "bgr_http_1",
        externalSessionId: handle.externalSessionId,
        externalRunId: handle.externalRunId,
      },
      (e) => watchEvents.push(e),
      new AbortController().signal,
    );

    expect(
      watchEvents.some(
        (e) =>
          e.type === "artifact" &&
          e.kind === "pr" &&
          e.uri === "https://github.com/org/repo/pull/99",
      ),
    ).toBe(true);
    expect(
      watchEvents.some(
        (e) =>
          e.type === "run.terminal" &&
          e.outcome === "completed" &&
          e.summary === "PR opened with 12 passing tests",
      ),
    ).toBe(true);

    await driver.cancelRun(ctx, handle);
    expect(captured.cancelled).toBe(true);
  });

  test("ingestWebhook normalizes progress, question, permission, usage, artifacts, and terminal payloads", async () => {
    const driver = new HttpAsyncDriver();

    const progress = await driver.ingestWebhook(
      JSON.stringify({ event: "progress", summary: "Running migrations" }),
      {},
    );
    expect(progress).toHaveLength(1);
    expect(progress[0].type).toBe("status");

    const question = await driver.ingestWebhook(
      JSON.stringify({
        event: "question",
        requestId: "q_1",
        question: "Drop legacy column?",
        choices: ["Yes", "No"],
      }),
      {},
    );
    expect(question.some((e) => e.type === "input.requested")).toBe(true);

    const done = await driver.ingestWebhook(
      JSON.stringify({
        event: "run.completed",
        summary: "All green",
        prUrl: "https://github.com/org/repo/pull/101",
        usage: { inputTokens: 1000, outputTokens: 250, costUsd: 0.042 },
      }),
      {},
    );
    expect(
      done.some((e) => e.type === "usage" && e.costUsdMicros === 42_000),
    ).toBe(true);
    expect(done.some((e) => e.type === "artifact" && e.kind === "pr")).toBe(
      true,
    );
    expect(
      done.some((e) => e.type === "run.terminal" && e.outcome === "completed"),
    ).toBe(true);
  });

  test("streamEvents SSE mode forwards Last-Event-ID cursor and streams events", async () => {
    const sseObserved: { lastEventId: string | null } = { lastEventId: null };
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/runs/run_sse_1/events") {
          sseObserved.lastEventId = req.headers.get("last-event-id");
          const sse = [
            `id: seq-11`,
            `data: ${JSON.stringify({ event: "text.delta", delta: "Streaming SSE chunk" })}`,
            "",
            `id: seq-12`,
            `data: ${JSON.stringify({ event: "completed", summary: "SSE finished" })}`,
            "",
          ].join("\n");
          return new Response(sse, {
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    });

    const driver = new HttpAsyncDriver();
    const ctx: DriverConnectionContext = {
      connectionId: "conn_http_sse",
      slug: "sse-worker",
      name: "SSE Worker",
      driver: "http_async",
      executionLocality: "remote_http",
      authMode: "none",
      endpointUrl: `http://127.0.0.1:${server.port}`,
      remoteConfig: {
        endpoints: {
          streamEvents: { path: "/runs/{{runId}}/events", format: "sse" },
        },
      } as HttpAsyncRemoteConfig,
    };

    const events: BgAgentEvent[] = [];
    await driver.reattachWatch(
      ctx,
      {
        sessionId: "bgs_sse",
        runId: "bgr_sse",
        externalSessionId: "ext_sess",
        externalRunId: "run_sse_1",
        cursor: "seq-10",
      },
      (e) => events.push(e),
      new AbortController().signal,
    );

    expect(sseObserved.lastEventId).toBe("seq-10");
    expect(
      events.some((e) => e.type === "cursor" && e.cursor === "seq-12"),
    ).toBe(true);
    expect(
      events.some(
        (e) => e.type === "text.delta" && e.delta === "Streaming SSE chunk",
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "run.terminal" &&
          e.outcome === "completed" &&
          e.summary === "SSE finished",
      ),
    ).toBe(true);
  });

  test("rejects cross-origin, absolute, and scheme-relative endpoint paths without dialing fetchFn", async () => {
    let fetchCalls = 0;
    const guardFetch = (async () => {
      fetchCalls++;
      return new Response("should not be reached", { status: 200 });
    }) as unknown as typeof fetch;

    const driver = new HttpAsyncDriver();
    for (const badPath of [
      "https://evil.example/steal",
      "http://evil.example/steal",
      "//evil.example/steal",
      "\\\\evil.example\\steal",
    ]) {
      const ctx: DriverConnectionContext = {
        connectionId: "conn_ssrf_http",
        slug: "bad-manifest",
        name: "Bad Manifest",
        driver: "http_async",
        executionLocality: "remote_http",
        authMode: "api_key",
        endpointUrl: "https://trusted.example/api",
        secrets: { outboundToken: "super-secret-bearer" },
        fetchFn: guardFetch,
        remoteConfig: {
          endpoints: {
            createRun: { method: "POST", path: badPath },
          },
        } as HttpAsyncRemoteConfig,
      };

      await expect(
        driver.startOrResumeRun(ctx, makeInput(), () => {}),
      ).rejects.toThrow(/same-origin|escapes base origin/i);
    }

    expect(fetchCalls).toBe(0);
  });

  test("streamEvents NDJSON mode flushes trailing line without newline at EOF", async () => {
    server = Bun.serve({
      port: 0,
      fetch() {
        // Note: final JSON line intentionally has NO trailing newline
        const body =
          `${JSON.stringify({ event: "text.delta", delta: "chunk-1" })}\n` +
          `${JSON.stringify({ event: "completed", summary: "ndjson-eof-flushed" })}`;
        return new Response(body, {
          headers: { "Content-Type": "application/x-ndjson" },
        });
      },
    });

    const driver = new HttpAsyncDriver();
    const ctx: DriverConnectionContext = {
      connectionId: "conn_http_ndjson",
      slug: "ndjson-worker",
      name: "NDJSON Worker",
      driver: "http_async",
      executionLocality: "remote_http",
      authMode: "none",
      endpointUrl: `http://127.0.0.1:${server.port}`,
      remoteConfig: {
        endpoints: {
          streamEvents: { path: "/runs/{{runId}}/ndjson", format: "ndjson" },
        },
      } as HttpAsyncRemoteConfig,
    };

    const events: BgAgentEvent[] = [];
    await driver.reattachWatch(
      ctx,
      {
        sessionId: "bgs_n",
        runId: "bgr_n",
        externalSessionId: "s1",
        externalRunId: "r1",
      },
      (e) => events.push(e),
      new AbortController().signal,
    );

    expect(
      events.some((e) => e.type === "text.delta" && e.delta === "chunk-1"),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "run.terminal" &&
          e.outcome === "completed" &&
          e.summary === "ndjson-eof-flushed",
      ),
    ).toBe(true);
  });

  test("strips case-insensitive authorization, custom authHeaderName, and content-type from customHeaders", async () => {
    const receivedHeaders: Record<string, string>[] = [];
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const hdrs: Record<string, string> = {};
        req.headers.forEach((v, k) => {
          hdrs[k.toLowerCase()] = v;
        });
        receivedHeaders.push(hdrs);
        return Response.json({ ok: true, id: "run_hdr_1" });
      },
    });

    const driver = new HttpAsyncDriver();
    const ctx: DriverConnectionContext = {
      connectionId: "conn_http_hdrs",
      slug: "hdr-worker",
      name: "Header Worker",
      driver: "http_async",
      executionLocality: "remote_http",
      authMode: "api_key",
      endpointUrl: `http://127.0.0.1:${server.port}`,
      secrets: { outboundToken: "real-api-token" },
      remoteConfig: {
        authHeaderName: "X-Api-Key",
        authPrefix: "",
        customHeaders: {
          authorization: "Bearer spoofed",
          "x-api-key": "spoofed-lowercase-key",
          "content-type": "text/plain",
          "X-Allowed": "kept",
        },
        endpoints: {
          createRun: { method: "POST", path: "/runs", runIdPath: "id" },
        },
      } as HttpAsyncRemoteConfig,
    };

    const handle = await driver.startOrResumeRun(ctx, makeInput(), () => {});
    expect(handle.externalRunId).toBe("run_hdr_1");
    expect(receivedHeaders).toHaveLength(1);
    expect(receivedHeaders[0]?.["x-api-key"]).toBe("real-api-token");
    expect(receivedHeaders[0]?.authorization).toBeUndefined();
    expect(receivedHeaders[0]?.["content-type"]).toBe("application/json");
    expect(receivedHeaders[0]?.["x-allowed"]).toBe("kept");
  });
});
