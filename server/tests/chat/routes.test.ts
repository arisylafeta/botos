import { describe, expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../../src/auth/guards";
import { createChatRoutes } from "../../src/chat/routes";
import {
  type ChatStore,
  RunAlreadyActiveError,
  ToolOutputConflictError,
  ToolOutputExpiredError,
} from "../../src/chat/store";
import { InMemoryRunHub } from "../../src/chat/stream-bus";
import type {
  ChannelMessageRecord,
  ChannelRunRecord,
  ChatStreamChunk,
} from "../../src/chat/types";

function createHarness(options: {
  actorId?: string | null;
  authorizedThreads?: Set<string>;
  activeRunConflict?: boolean;
  toolOutputError?: Error;
  initialMessages?: ChannelMessageRecord[];
  onSubmitToolOutput?: (output: unknown) => void;
  maxChunks?: number;
  markAttachmentsSent?: (input: {
    actorId: string;
    threadId: string;
    ids: readonly string[];
  }) => Promise<void>;
  onLaunchTurn?: () => void;
}) {
  const authorized = options.authorizedThreads ?? new Set(["t-1"]);
  const messages: ChannelMessageRecord[] = [...(options.initialMessages ?? [])];
  const runs = new Map<string, ChannelRunRecord>();
  const streamBus = new InMemoryRunHub({ maxChunks: options.maxChunks });

  const store: ChatStore = {
    resolveThreadAccess: async (actorId, threadId) => {
      if (actorId !== "u-1" || !authorized.has(threadId)) return null;
      return { channelId: "ch-1", threadId, agentIds: ["bot-1"] };
    },
    listMessages: async (threadId) =>
      messages.filter((m) => m.threadId === threadId),
    getActiveRun: async (threadId) =>
      [...runs.values()].find(
        (r) =>
          r.threadId === threadId &&
          (r.status === "running" || r.status === "waiting_input"),
      ) ?? null,
    startRun: async (input) => {
      if (options.activeRunConflict) {
        throw new RunAlreadyActiveError(input.threadId);
      }
      const existing = [...runs.values()].find(
        (r) => r.threadId === input.threadId && r.status === "running",
      );
      if (existing) throw new RunAlreadyActiveError(input.threadId);
      const run: ChannelRunRecord = {
        id: `run-${runs.size + 1}`,
        threadId: input.threadId,
        agentId: input.agentId,
        actorUserId: input.actorUserId,
        workerId: input.workerId,
        heartbeatAt: new Date(),
        status: "running",
        error: null,
        startedAt: new Date(),
        finishedAt: null,
      };
      runs.set(run.id, run);
      return run;
    },
    heartbeatRun: async () => true,
    appendMessage: async (input) => {
      const msg: ChannelMessageRecord = {
        id: input.id,
        threadId: input.threadId,
        runId: input.runId,
        seq: messages.length + 1,
        role: input.role,
        parts: input.parts,
        createdAt: new Date(),
      };
      messages.push(msg);
      return msg;
    },
    finishRunCas: async (runId, status, error) => {
      const run = runs.get(runId);
      if (run?.status !== "running") return null;
      const updated = {
        ...run,
        status,
        error: error ?? null,
        finishedAt: status === "waiting_input" ? null : new Date(),
      };
      runs.set(runId, updated);
      return updated;
    },
    submitToolOutputCas: async (input) => {
      if (options.toolOutputError) throw options.toolOutputError;
      options.onSubmitToolOutput?.(input.output);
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
        message: {
          id: "m-1",
          threadId: input.threadId,
          runId: run.id,
          seq: 1,
          role: "assistant",
          parts: [],
          createdAt: new Date(),
        },
      };
    },
    sweepStaleRuns: async () => [],
  };

  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    if (options.actorId === null) {
      return c.json({ error: "Authentication required." }, 401);
    }
    c.set("actor", {
      id: options.actorId ?? "u-1",
      email: "user@example.test",
      role: "user",
    });
    await next();
  };

  const app = new Hono<{ Variables: AppVariables }>();
  const launched: unknown[] = [];
  app.route(
    "/api/chat",
    createChatRoutes({
      requireUser,
      store,
      streamBus,
      workerId: "w-1",
      keepaliveMs: 25,
      markAttachmentsSent: options.markAttachmentsSent,
      launchTurn: options.onLaunchTurn
        ? (ctx, input) => {
            launched.push({ ctx, input });
            options.onLaunchTurn?.();
            streamBus.finish(ctx.threadId, input.runId, "completed");
          }
        : undefined,
      runner: {
        store,
        streamBus,
        resolveExecution: async () => ({
          kind: "chunks",
          stream: (async function* () {
            yield { type: "text-start", id: "m-asst" } as ChatStreamChunk;
            yield { type: "text-delta", id: "m-asst", delta: "hi back" };
            yield { type: "text-end", id: "m-asst" };
          })(),
        }),
      },
    }),
  );

  return { app, store, streamBus, runs, messages, launched };
}

describe("chat routes", () => {
  test("returns 401 when unauthenticated", async () => {
    const { app } = createHarness({ actorId: null });
    const res = await app.request("/api/chat/t-1/messages");
    expect(res.status).toBe(401);
  });

  test("returns 404 for both missing and unauthorized threads across all endpoints", async () => {
    const { app } = createHarness({ actorId: "u-2" });
    expect((await app.request("/api/chat/t-1/messages")).status).toBe(404);
    expect((await app.request("/api/chat/t-missing/messages")).status).toBe(
      404,
    );
    expect((await app.request("/api/chat/t-1/stream")).status).toBe(404);
    expect(
      (
        await app.request("/api/chat/t-1", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-botos-chat": "1",
          },
          body: JSON.stringify({ message: { content: "hi" } }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request("/api/chat/t-1/stop", {
          method: "POST",
          headers: { "x-botos-chat": "1" },
        })
      ).status,
    ).toBe(404);
  });

  test("returns 403 on POST without x-botos-chat CSRF header", async () => {
    const { app } = createHarness({});
    const res = await app.request("/api/chat/t-1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: { content: "hi" } }),
    });
    expect(res.status).toBe(403);

    const stopRes = await app.request("/api/chat/t-1/stop", { method: "POST" });
    expect(stopRes.status).toBe(403);
  });

  test("returns 204 on idle /stream", async () => {
    const { app } = createHarness({});
    const res = await app.request("/api/chat/t-1/stream");
    expect(res.status).toBe(204);
  });

  test("returns 409 on concurrent active run", async () => {
    const { app } = createHarness({ activeRunConflict: true });
    const res = await app.request("/api/chat/t-1", {
      method: "POST",
      headers: { "content-type": "application/json", "x-botos-chat": "1" },
      body: JSON.stringify({ message: { content: "hi" } }),
    });
    expect(res.status).toBe(409);
  });

  test("streams AI SDK UIMessage SSE on POST and persists user + assistant messages", async () => {
    const { app, messages } = createHarness({});
    const res = await app.request("/api/chat/t-1", {
      method: "POST",
      headers: { "content-type": "application/json", "x-botos-chat": "1" },
      body: JSON.stringify({ message: { id: "u-msg-1", content: "hello" } }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await res.text();
    expect(body).toContain("hi back");
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);

    const listRes = await app.request("/api/chat/t-1/messages");
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      messages: ChannelMessageRecord[];
      activeRun: unknown;
    };
    expect(listJson.messages).toHaveLength(2);
    expect(listJson.activeRun).toBeNull();
  });

  test("replays truncated marker and live ping on GET /stream", async () => {
    const { app, streamBus } = createHarness({ maxChunks: 2 });
    streamBus.registerRun("t-1", "run-live");
    streamBus.publish("t-1", "run-live", {
      type: "text-delta",
      id: "m1",
      delta: "1",
    });
    streamBus.publish("t-1", "run-live", {
      type: "text-delta",
      id: "m1",
      delta: "2",
    });
    streamBus.publish("t-1", "run-live", {
      type: "text-delta",
      id: "m1",
      delta: "3",
    });

    const res = await app.request("/api/chat/t-1/stream");
    expect(res.status).toBe(200);
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    setTimeout(() => streamBus.finish("t-1", "run-live", "completed"), 60);

    const decoder = new TextDecoder();
    let collected = "";
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      collected += decoder.decode(value, { stream: true });
    }
    expect(collected).toContain('"type":"data-truncated"');
    expect(collected).toContain(": ping");
    expect(collected).toContain("data: [DONE]");
  });

  test("maps toolOutput conflict and expiry errors to 409 and 410", async () => {
    const conflict = createHarness({
      toolOutputError: new ToolOutputConflictError("already answered"),
    });
    const res409 = await conflict.app.request("/api/chat/t-1", {
      method: "POST",
      headers: { "content-type": "application/json", "x-botos-chat": "1" },
      body: JSON.stringify({
        toolOutput: { runId: "r-1", toolCallId: "tc-1", output: { ok: true } },
      }),
    });
    expect(res409.status).toBe(409);

    const expired = createHarness({
      toolOutputError: new ToolOutputExpiredError("expired"),
    });
    const res410 = await expired.app.request("/api/chat/t-1", {
      method: "POST",
      headers: { "content-type": "application/json", "x-botos-chat": "1" },
      body: JSON.stringify({
        toolOutput: { runId: "r-1", toolCallId: "tc-1", output: { ok: true } },
      }),
    });
    expect(res410.status).toBe(410);
  });

  test("stops an active run cleanly via POST /stop", async () => {
    const { app, store, streamBus } = createHarness({});
    const run = await store.startRun({
      threadId: "t-1",
      agentId: "bot-1",
      actorUserId: "u-1",
      workerId: "w-1",
    });
    const controller = streamBus.registerRun("t-1", run.id);

    const res = await app.request("/api/chat/t-1/stop", {
      method: "POST",
      headers: { "x-botos-chat": "1" },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      stopped: boolean;
      runId: string;
      status: string;
    };
    expect(json).toEqual({ stopped: true, runId: run.id, status: "stopped" });
    expect(controller.signal.aborted).toBe(true);
    expect(streamBus.getActiveRunId("t-1")).toBeNull();
  });

  test("marks referenced /api/attachments/<id> parts sent before persisting and launching a turn", async () => {
    const id1 = "11111111-1111-4111-8111-111111111111";
    const id2 = "22222222-2222-4222-8222-222222222222";
    const order: string[] = [];
    const markedCalls: Array<{
      actorId: string;
      threadId: string;
      ids: readonly string[];
    }> = [];
    const { app, messages, launched } = createHarness({
      markAttachmentsSent: async (input) => {
        order.push("mark");
        markedCalls.push(input);
      },
      onLaunchTurn: () => {
        order.push("launch");
      },
    });

    const res = await app.request("/api/chat/t-1", {
      method: "POST",
      headers: { "content-type": "application/json", "x-botos-chat": "1" },
      body: JSON.stringify({
        message: {
          id: "u-attach",
          parts: [
            {
              type: "file",
              url: `/api/attachments/${id1}`,
              mediaType: "image/png",
              filename: "diagram.png",
            },
            {
              type: "file",
              url: `/api/attachments/${id1}`,
              mediaType: "image/png",
              filename: "diagram.png",
            },
            {
              type: "file",
              url: "https://example.com/public.png",
              mediaType: "image/png",
            },
            {
              type: "file",
              url: `/api/attachments/${id2}`,
              mediaType: "text/plain",
              filename: "log.txt",
            },
            { type: "text", text: "Review these", state: "done" },
          ],
        },
      }),
    });
    expect(res.status).toBe(200);
    await res.text();

    expect(markedCalls).toEqual([
      { actorId: "u-1", threadId: "t-1", ids: [id1, id2] },
    ]);
    expect(order).toEqual(["mark", "launch"]);
    expect(launched).toHaveLength(1);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.parts).toHaveLength(5);
  });

  test("rejects foreign/unowned attachment IDs on POST /api/chat/:threadId without persisting or launching", async () => {
    const foreignId = "44444444-4444-4444-8444-444444444444";
    const { app, messages, launched, store } = createHarness({
      markAttachmentsSent: async () => {
        throw new Error(
          `Your message wasn't sent because an attachment on it couldn't be saved ("${foreignId}").`,
        );
      },
      onLaunchTurn: () => {},
    });

    const res = await app.request("/api/chat/t-1", {
      method: "POST",
      headers: { "content-type": "application/json", "x-botos-chat": "1" },
      body: JSON.stringify({
        message: {
          id: "u-foreign",
          parts: [
            {
              type: "file",
              url: `/api/attachments/${foreignId}`,
              mediaType: "image/png",
              filename: "other.png",
            },
          ],
        },
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain(foreignId);
    expect(messages).toHaveLength(0);
    expect(launched).toHaveLength(0);
    expect(await store.getActiveRun("t-1")).toBeNull();
  });

  test("strips value/secret/token/password fields from vault_request_secret toolOutput", async () => {
    const receivedOutputs: unknown[] = [];
    const { app } = createHarness({
      initialMessages: [
        {
          id: "a-vault-1",
          threadId: "t-1",
          runId: "r-vault-1",
          seq: 1,
          role: "assistant",
          parts: [
            {
              type: "tool-vault_request_secret",
              toolCallId: "tc-vault-1",
              state: "input-available",
              input: {
                keyName: "RESEND_API_KEY",
                provider: "resend",
                label: "Resend API Key",
              },
            },
          ],
          createdAt: new Date(),
        },
      ],
      onSubmitToolOutput: (output) => {
        receivedOutputs.push(output);
      },
      onLaunchTurn: () => {},
    });

    const res = await app.request("/api/chat/t-1", {
      method: "POST",
      headers: { "content-type": "application/json", "x-botos-chat": "1" },
      body: JSON.stringify({
        toolOutput: {
          runId: "r-vault-1",
          toolCallId: "tc-vault-1",
          output: {
            saved: true,
            keyName: "RESEND_API_KEY",
            credentialId: "cred-abc",
            value: "re_secret_value_leak",
            secret: "re_secret_leak",
            token: "re_token_leak",
            password: "re_password_leak",
            note: "leaked re_secret_value_leak",
          },
        },
      }),
    });

    expect(res.status).toBe(200);
    await res.text();
    expect(receivedOutputs).toHaveLength(1);
    const saved = receivedOutputs[0] as Record<string, unknown>;
    expect(saved).toEqual({
      saved: true,
      keyName: "RESEND_API_KEY",
      credentialId: "cred-abc",
      note: "Saved securely in Vault. You were not given the secret value and must never ask for it in plain text.",
    });
    expect(JSON.stringify(saved)).not.toContain("leak");
  });

  test("rejects raw string toolOutput for vault_request_secret with 400", async () => {
    const receivedOutputs: unknown[] = [];
    const { app } = createHarness({
      initialMessages: [
        {
          id: "a-vault-2",
          threadId: "t-1",
          runId: "r-vault-2",
          seq: 1,
          role: "assistant",
          parts: [
            {
              type: "tool-vault_request_secret",
              toolCallId: "tc-vault-2",
              state: "input-available",
              input: { keyName: "STRIPE_API_KEY" },
            },
          ],
          createdAt: new Date(),
        },
      ],
      onSubmitToolOutput: (output) => {
        receivedOutputs.push(output);
      },
      onLaunchTurn: () => {},
    });

    const res = await app.request("/api/chat/t-1", {
      method: "POST",
      headers: { "content-type": "application/json", "x-botos-chat": "1" },
      body: JSON.stringify({
        toolOutput: {
          runId: "r-vault-2",
          toolCallId: "tc-vault-2",
          output: "sk_live_raw_secret",
        },
      }),
    });

    expect(res.status).toBe(400);
    expect(receivedOutputs).toHaveLength(0);
  });
});
