import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../../src/auth/guards";
import { toAgUiMessages, toThreadMessages } from "../../src/chat/pause-tools";
import { createChatRoutes } from "../../src/chat/routes";
import type { ResolvedAgentExecution } from "../../src/chat/runner";
import { createGenerateSandboxedUiTool } from "../../src/chat/sandboxed-ui-tool";
import { createChatStore } from "../../src/chat/store";
import { InMemoryRunHub } from "../../src/chat/stream-bus";
import {
  CHAT_CSRF_HEADER,
  CHAT_CSRF_VALUE,
  type ChannelMessageRecord,
  type ChatStreamChunk,
  type RunContext,
} from "../../src/chat/types";
import { createDatabase } from "../../src/db/client";
import { channelMessages, channelRuns } from "../../src/db/schema/chat";
import {
  agents,
  channelAgents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../../src/db/schema/core";
import { TEST_POOL, testDatabaseUrl } from "../support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createChatStore(database);

const prefix = `chat-e2e-${randomUUID()}`;
const userA = `${prefix}-user-a`;
const userB = `${prefix}-user-b`;
const botId = `${prefix}-bot`;
const threadA = `${prefix}-thread-a`;
const threadReplay = `${prefix}-thread-replay`;
const threadApproval = `${prefix}-thread-approval`;
const threadExpiry = `${prefix}-thread-expiry`;
const threadStop = `${prefix}-thread-stop`;

const threadEntries = [
  { channelId: `${prefix}-ch-a`, threadId: threadA },
  { channelId: `${prefix}-ch-replay`, threadId: threadReplay },
  { channelId: `${prefix}-ch-approval`, threadId: threadApproval },
  { channelId: `${prefix}-ch-expiry`, threadId: threadExpiry },
  { channelId: `${prefix}-ch-stop`, threadId: threadStop },
];
const allChannelIds = threadEntries.map((entry) => entry.channelId);

function authHeader(userId: string) {
  return { "x-test-user": userId };
}

function postHeaders(userId: string) {
  return {
    "content-type": "application/json",
    [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
    ...authHeader(userId),
  };
}

function parseSseData(raw: string): Array<Record<string, unknown> | "[DONE]"> {
  const out: Array<Record<string, unknown> | "[DONE]"> = [];
  for (const line of raw.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    const payload = line.slice("data: ".length).trim();
    if (!payload) continue;
    if (payload === "[DONE]") {
      out.push("[DONE]");
    } else {
      out.push(JSON.parse(payload) as Record<string, unknown>);
    }
  }
  return out;
}

function createApp(
  resolveExecution: (input: {
    ctx: RunContext;
    runId: string;
    messages: ChannelMessageRecord[];
    signal: AbortSignal;
  }) => Promise<ResolvedAgentExecution>,
) {
  const streamBus = new InMemoryRunHub();
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    c,
    next,
  ) => {
    const userId = c.req.header("x-test-user");
    if (!userId) {
      return c.json({ error: "Authentication required." }, 401);
    }
    c.set("actor", {
      id: userId,
      email: `${userId}@example.test`,
      role: "user",
    });
    await next();
  };

  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/chat",
    createChatRoutes({
      requireUser,
      store,
      streamBus,
      workerId: `${prefix}-worker`,
      keepaliveMs: 25,
      runner: {
        store,
        streamBus,
        heartbeatIntervalMs: 5_000,
        resolveExecution,
      },
    }),
  );

  return { app, streamBus };
}

beforeAll(async () => {
  await database.insert(users).values([
    { id: userA, email: `${userA}@example.test`, name: "User A" },
    { id: userB, email: `${userB}@example.test`, name: "User B" },
  ]);
  await database.insert(agents).values({
    id: botId,
    name: "E2E Chat Bot",
    type: "built_in",
    configuration: {},
  });
  await database.insert(channels).values(
    threadEntries.map((entry, idx) => ({
      id: entry.channelId,
      name: `E2E Chat Channel ${idx + 1}`,
      description: "Real Postgres chat flow verification",
    })),
  );
  await database.insert(channelMemberships).values(
    threadEntries.map((entry) => ({
      channelId: entry.channelId,
      userId: userA,
    })),
  );
  await database.insert(channelAgents).values(
    threadEntries.map((entry) => ({
      channelId: entry.channelId,
      agentId: botId,
    })),
  );
  await database.insert(intelligenceChannelMappings).values(
    threadEntries.map((entry) => ({
      userId: userA,
      channelId: entry.channelId,
      threadId: entry.threadId,
    })),
  );
});

afterAll(async () => {
  await database
    .delete(channelMessages)
    .where(sql`${channelMessages.threadId} LIKE ${`${prefix}%`}`);
  await database
    .delete(channelRuns)
    .where(sql`${channelRuns.threadId} LIKE ${`${prefix}%`}`);
  await database.delete(channels).where(inArray(channels.id, allChannelIds));
  await database.delete(agents).where(eq(agents.id, botId));
  await database.delete(users).where(sql`${users.id} IN (${userA}, ${userB})`);
  await database.$client.close();
});

describe("Flow 1: Auth -> SSE Chat + Gallery/SandboxedUI + Replay (real Postgres)", () => {
  test("streams text + showBarChart + generateSandboxedUi, persists, enforces auth/CSRF and anti-enumeration 404", async () => {
    const sandboxedTool = createGenerateSandboxedUiTool();
    const capturedContexts: RunContext[] = [];
    const { app } = createApp(async ({ ctx, signal }) => {
      capturedContexts.push(ctx);
      const uiArgs = {
        title: "Q4 Pipeline Funnel",
        html: "<div class='funnel'><strong>$120k</strong></div>",
        css: ".funnel { padding: 8px; }",
      };
      const uiOutput = await sandboxedTool.execute(uiArgs, {
        toolCallId: "tc-ui-1",
        signal,
      });
      const chartArgs = {
        title: "Revenue by Quarter",
        data: [
          { quarter: "Q3", revenue: 85 },
          { quarter: "Q4", revenue: 120 },
        ],
      };

      return {
        kind: "chunks",
        stream: (async function* (): AsyncGenerator<ChatStreamChunk> {
          yield { type: "text-start", id: "txt-1" };
          yield { type: "text-delta", id: "txt-1", delta: "Here is your " };
          yield { type: "text-delta", id: "txt-1", delta: "Q4 summary." };
          yield { type: "text-end", id: "txt-1" };
          yield {
            type: "tool-input-available",
            toolCallId: "tc-bar-1",
            toolName: "showBarChart",
            input: chartArgs,
          };
          yield {
            type: "tool-output-available",
            toolCallId: "tc-bar-1",
            output: { rendered: true },
          };
          yield {
            type: "tool-input-available",
            toolCallId: "tc-ui-1",
            toolName: "generateSandboxedUi",
            input: uiArgs,
          };
          yield {
            type: "tool-output-available",
            toolCallId: "tc-ui-1",
            output: uiOutput,
          };
        })(),
      };
    });

    // 1. Unauthenticated request -> 401.
    expect((await app.request(`/api/chat/${threadA}/messages`)).status).toBe(
      401,
    );

    // 2. Missing CSRF header -> 403.
    const csrfRes = await app.request(`/api/chat/${threadA}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(userA) },
      body: JSON.stringify({ message: { content: "blocked" } }),
    });
    expect(csrfRes.status).toBe(403);

    // 3. Anti-enumeration 404 for another user/org across all chat endpoints.
    const missingThread = `${prefix}-does-not-exist`;
    for (const target of [threadA, missingThread]) {
      expect(
        (
          await app.request(`/api/chat/${target}/messages`, {
            headers: authHeader(userB),
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await app.request(`/api/chat/${target}/stream`, {
            headers: authHeader(userB),
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await app.request(`/api/chat/${target}`, {
            method: "POST",
            headers: postHeaders(userB),
            body: JSON.stringify({ message: { content: "peek" } }),
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await app.request(`/api/chat/${target}/stop`, {
            method: "POST",
            headers: postHeaders(userB),
          })
        ).status,
      ).toBe(404);
    }

    // 4. Authenticated user starts turn and consumes SSE stream.
    const userMsgId = `${prefix}-u-msg-1`;
    const postRes = await app.request(`/api/chat/${threadA}`, {
      method: "POST",
      headers: postHeaders(userA),
      body: JSON.stringify({
        message: { id: userMsgId, content: "Show Q4 revenue and funnel" },
      }),
    });
    expect(postRes.status).toBe(200);
    expect(postRes.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    expect(postRes.headers.get("content-type")).toContain("text/event-stream");
    const runId = postRes.headers.get("x-botos-run-id");
    expect(runId).toBeTruthy();

    const sseFrames = parseSseData(await postRes.text());
    const deltas = sseFrames
      .filter((f): f is Record<string, unknown> => f !== "[DONE]")
      .filter((f) => f.type === "text-delta")
      .map((f) => String(f.delta ?? ""))
      .join("");
    expect(deltas).toBe("Here is your Q4 summary.");
    expect(
      sseFrames.some(
        (f) =>
          f !== "[DONE]" &&
          f.type === "tool-input-available" &&
          f.toolName === "showBarChart",
      ),
    ).toBe(true);
    expect(
      sseFrames.some(
        (f) =>
          f !== "[DONE]" &&
          f.type === "tool-input-available" &&
          f.toolName === "generateSandboxedUi",
      ),
    ).toBe(true);
    expect(sseFrames.at(-1)).toBe("[DONE]");
    expect(capturedContexts[0]?.kind).toBe("chat");
    expect(capturedContexts[0]?.actorUserId).toBe(userA);

    // 5. Verify Postgres persistence directly and via GET /messages.
    const [runRow] = await database
      .select()
      .from(channelRuns)
      .where(eq(channelRuns.id, runId!));
    expect(runRow?.status).toBe("completed");
    expect(runRow?.finishedAt).not.toBeNull();

    const getRes = await app.request(`/api/chat/${threadA}/messages`, {
      headers: authHeader(userA),
    });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      messages: ChannelMessageRecord[];
      activeRun: { id: string; status: string } | null;
    };
    expect(getBody.activeRun).toBeNull();
    expect(getBody.messages).toHaveLength(2);
    expect(getBody.messages[0]?.id).toBe(userMsgId);
    expect(getBody.messages[0]?.role).toBe("user");
    expect(getBody.messages[1]?.role).toBe("assistant");
    expect(getBody.messages[1]!.seq).toBeGreaterThan(getBody.messages[0]!.seq);
    expect(getBody.messages[1]?.parts).toEqual([
      { type: "text", text: "Here is your Q4 summary.", state: "done" },
      {
        type: "tool-showBarChart",
        toolCallId: "tc-bar-1",
        state: "output-available",
        input: {
          title: "Revenue by Quarter",
          data: [
            { quarter: "Q3", revenue: 85 },
            { quarter: "Q4", revenue: 120 },
          ],
        },
        output: { rendered: true },
      },
      {
        type: "tool-generateSandboxedUi",
        toolCallId: "tc-ui-1",
        state: "output-available",
        input: {
          title: "Q4 Pipeline Funnel",
          html: "<div class='funnel'><strong>$120k</strong></div>",
          css: ".funnel { padding: 8px; }",
        },
        output: "The interactive UI widget is rendered in chat.",
      },
    ]);

    // Idle stream returns 204.
    const idleRes = await app.request(`/api/chat/${threadA}/stream`, {
      headers: authHeader(userA),
    });
    expect(idleRes.status).toBe(204);
  });

  test("replays in-flight SSE chunks and live tail with zero gap or duplicate, and rejects concurrent turn with 409", async () => {
    const firstChunkPublished = Promise.withResolvers<void>();
    const releaseTail = Promise.withResolvers<void>();

    const { app } = createApp(async () => ({
      kind: "chunks",
      stream: (async function* (): AsyncGenerator<ChatStreamChunk> {
        yield { type: "text-start", id: "r-1" };
        yield { type: "text-delta", id: "r-1", delta: "Part 1. " };
        firstChunkPublished.resolve();
        await releaseTail.promise;
        yield { type: "text-delta", id: "r-1", delta: "Part 2." };
        yield { type: "text-end", id: "r-1" };
      })(),
    }));

    const primaryRes = await app.request(`/api/chat/${threadReplay}`, {
      method: "POST",
      headers: postHeaders(userA),
      body: JSON.stringify({ message: { content: "Stream slowly" } }),
    });
    expect(primaryRes.status).toBe(200);
    await firstChunkPublished.promise;

    // Concurrent turn on same thread is rejected by Postgres partial unique index -> 409.
    const conflictRes = await app.request(`/api/chat/${threadReplay}`, {
      method: "POST",
      headers: postHeaders(userA),
      body: JSON.stringify({ message: { content: "Concurrent attempt" } }),
    });
    expect(conflictRes.status).toBe(409);

    // Reconnect mid-flight via GET /stream; should replay Part 1 and receive live Part 2.
    const replayRes = await app.request(`/api/chat/${threadReplay}/stream`, {
      headers: authHeader(userA),
    });
    expect(replayRes.status).toBe(200);
    releaseTail.resolve();

    const [primaryBody, replayBody] = await Promise.all([
      primaryRes.text(),
      replayRes.text(),
    ]);
    const replayText = parseSseData(replayBody)
      .filter((f): f is Record<string, unknown> => f !== "[DONE]")
      .filter((f) => f.type === "text-delta")
      .map((f) => String(f.delta ?? ""))
      .join("");
    const primaryText = parseSseData(primaryBody)
      .filter((f): f is Record<string, unknown> => f !== "[DONE]")
      .filter((f) => f.type === "text-delta")
      .map((f) => String(f.delta ?? ""))
      .join("");

    expect(primaryText).toBe("Part 1. Part 2.");
    expect(replayText).toBe("Part 1. Part 2.");
    expect(replayBody).toContain("data: [DONE]");

    const persisted = await store.listMessages(threadReplay);
    expect(persisted.map((m) => m.role)).toEqual(["user", "assistant"]);
  });
});

describe("Flow 2: waiting_input Approval CAS 200/409/410 + Resume (real Postgres)", () => {
  test("pauses on askApproval, enforces CAS 409/410, resumes with 200 to completion, and rejects duplicate submit with 409", async () => {
    const resumedHistories: ReturnType<typeof toAgUiMessages>[] = [];
    const seenContexts: RunContext[] = [];
    const futureExpiry = new Date(Date.now() + 60_000).toISOString();
    const requestId = `req-${randomUUID()}`;

    const { app } = createApp(async ({ ctx, messages }) => {
      seenContexts.push(ctx);
      if (ctx.kind === "approval_resume") {
        resumedHistories.push(toAgUiMessages(messages));
        return {
          kind: "chunks",
          stream: (async function* (): AsyncGenerator<ChatStreamChunk> {
            yield { type: "text-start", id: "resume-1" };
            yield {
              type: "text-delta",
              id: "resume-1",
              delta: "Approved and deployed v2.",
            };
            yield { type: "text-end", id: "resume-1" };
          })(),
        };
      }
      return {
        kind: "chunks",
        stream: (async function* (): AsyncGenerator<ChatStreamChunk> {
          yield { type: "text-start", id: "pause-1" };
          yield {
            type: "text-delta",
            id: "pause-1",
            delta: "I need approval before deploying.",
          };
          yield { type: "text-end", id: "pause-1" };
          yield {
            type: "tool-input-available",
            toolCallId: "tc-approve-1",
            toolName: "askApproval",
            input: {
              requestId,
              title: "Deploy v2",
              summary: "Ship release v2 to production",
              expiresAt: futureExpiry,
            },
          };
        })(),
      };
    });

    // 1. Start turn -> pauses in waiting_input.
    const startRes = await app.request(`/api/chat/${threadApproval}`, {
      method: "POST",
      headers: postHeaders(userA),
      body: JSON.stringify({ message: { content: "Deploy v2" } }),
    });
    expect(startRes.status).toBe(200);
    const pausedRunId = startRes.headers.get("x-botos-run-id")!;
    await startRes.text();

    const stateAfterPause = (await (
      await app.request(`/api/chat/${threadApproval}/messages`, {
        headers: authHeader(userA),
      })
    ).json()) as {
      messages: ChannelMessageRecord[];
      activeRun: { id: string; status: string } | null;
    };
    expect(stateAfterPause.activeRun).toEqual({
      id: pausedRunId,
      status: "waiting_input",
    });

    const [pausedRow] = await database
      .select()
      .from(channelRuns)
      .where(eq(channelRuns.id, pausedRunId));
    expect(pausedRow?.status).toBe("waiting_input");
    expect(pausedRow?.finishedAt).toBeNull();

    // 2. Wrong requestId -> 409 Conflict.
    const badReqRes = await app.request(`/api/chat/${threadApproval}`, {
      method: "POST",
      headers: postHeaders(userA),
      body: JSON.stringify({
        toolOutput: {
          runId: pausedRunId,
          toolCallId: "tc-approve-1",
          requestId: "req-stale",
          output: { approved: true },
        },
      }),
    });
    expect(badReqRes.status).toBe(409);

    // 3. Past expiresAt -> 410 Gone.
    const expiredArgRes = await app.request(`/api/chat/${threadApproval}`, {
      method: "POST",
      headers: postHeaders(userA),
      body: JSON.stringify({
        toolOutput: {
          runId: pausedRunId,
          toolCallId: "tc-approve-1",
          requestId,
          output: { approved: true },
          expiresAt: new Date(Date.now() - 5_000).toISOString(),
        },
      }),
    });
    expect(expiredArgRes.status).toBe(410);

    // 4. First valid submission -> 200 OK & resumes turn to completion.
    const resumeRes = await app.request(`/api/chat/${threadApproval}`, {
      method: "POST",
      headers: postHeaders(userA),
      body: JSON.stringify({
        toolOutput: {
          runId: pausedRunId,
          toolCallId: "tc-approve-1",
          requestId,
          output: { approved: true, note: "ship it" },
        },
      }),
    });
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.headers.get("x-botos-run-id")).toBe(pausedRunId);
    const resumeText = parseSseData(await resumeRes.text())
      .filter((f): f is Record<string, unknown> => f !== "[DONE]")
      .filter((f) => f.type === "text-delta")
      .map((f) => String(f.delta ?? ""))
      .join("");
    expect(resumeText).toBe("Approved and deployed v2.");

    expect(seenContexts[1]?.kind).toBe("approval_resume");
    expect(
      resumedHistories[0]?.some(
        (m) => m.role === "tool" && m.toolCallId === "tc-approve-1",
      ),
    ).toBe(true);

    const [completedRow] = await database
      .select()
      .from(channelRuns)
      .where(eq(channelRuns.id, pausedRunId));
    expect(completedRow?.status).toBe("completed");
    expect(completedRow?.finishedAt).not.toBeNull();

    const history = toThreadMessages(await store.listMessages(threadApproval));
    expect(
      history.messages.some(
        (m) => m.role === "tool" && m.toolCallId === "tc-approve-1",
      ),
    ).toBe(true);

    // 5. Duplicate submission on completed run -> 409 Conflict.
    const dupRes = await app.request(`/api/chat/${threadApproval}`, {
      method: "POST",
      headers: postHeaders(userA),
      body: JSON.stringify({
        toolOutput: {
          runId: pausedRunId,
          toolCallId: "tc-approve-1",
          requestId,
          output: { approved: false },
        },
      }),
    });
    expect(dupRes.status).toBe(409);
  });

  test("returns 410 for stored past expiresAt and 409 for stopped run", async () => {
    const expiredRun = await store.startRun({
      threadId: threadExpiry,
      agentId: botId,
      actorUserId: userA,
      workerId: `${prefix}-worker`,
    });
    const expiredRequestId = `req-exp-${randomUUID()}`;
    await store.appendMessage({
      id: `${prefix}-expired-pause-msg`,
      threadId: threadExpiry,
      runId: expiredRun.id,
      role: "assistant",
      parts: [
        {
          type: "tool-askApproval",
          toolCallId: "tc-exp-1",
          state: "input-available",
          input: {
            requestId: expiredRequestId,
            title: "Expired action",
            summary: "Should reject with 410",
            expiresAt: new Date(Date.now() - 10_000).toISOString(),
          },
        },
      ],
    });
    await store.finishRunCas(expiredRun.id, "waiting_input");

    const { app } = createApp(async () => ({
      kind: "chunks",
      stream: (async function* () {})(),
    }));

    const res410 = await app.request(`/api/chat/${threadExpiry}`, {
      method: "POST",
      headers: postHeaders(userA),
      body: JSON.stringify({
        toolOutput: {
          runId: expiredRun.id,
          toolCallId: "tc-exp-1",
          requestId: expiredRequestId,
          output: { approved: true },
        },
      }),
    });
    expect(res410.status).toBe(410);

    // Cancelled/stopped run cannot accept tool output.
    const stoppedRun = await store.startRun({
      threadId: threadStop,
      agentId: botId,
      actorUserId: userA,
      workerId: `${prefix}-worker`,
    });
    await store.appendMessage({
      id: `${prefix}-stopped-pause-msg`,
      threadId: threadStop,
      runId: stoppedRun.id,
      role: "assistant",
      parts: [
        {
          type: "tool-askApproval",
          toolCallId: "tc-stop-1",
          state: "input-available",
          input: {
            requestId: "req-stop-1",
            title: "Stopped action",
            summary: "Should reject after stop",
          },
        },
      ],
    });
    const stopRes = await app.request(`/api/chat/${threadStop}/stop`, {
      method: "POST",
      headers: postHeaders(userA),
    });
    expect(stopRes.status).toBe(200);
    const stopJson = (await stopRes.json()) as {
      stopped: boolean;
      runId: string;
      status: string;
    };
    expect(stopJson).toEqual({
      stopped: true,
      runId: stoppedRun.id,
      status: "stopped",
    });

    const afterStopRes = await app.request(`/api/chat/${threadStop}`, {
      method: "POST",
      headers: postHeaders(userA),
      body: JSON.stringify({
        toolOutput: {
          runId: stoppedRun.id,
          toolCallId: "tc-stop-1",
          requestId: "req-stop-1",
          output: { approved: true },
        },
      }),
    });
    expect(afterStopRes.status).toBe(409);
  });
});
