import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { type BaseEvent, EventType } from "@ag-ui/client";
import { eq, sql } from "drizzle-orm";
import { Observable } from "rxjs";
import { type WebSocket, WebSocketServer } from "ws";
import { toThreadMessages } from "../../src/chat/pause-tools";
import { createChatStore } from "../../src/chat/store";
import type {
  ChannelMessagePart,
  ChannelMessageToolPart,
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
import {
  createPiVoiceBrainRunner,
  type LiveSidebandEvent,
  LiveSidebandSession,
} from "../../src/voice/live-sideband";
import { TEST_POOL, testDatabaseUrl } from "../support/database";

type ReceivedMessage = {
  type: string;
  delegation_id?: string;
  content?: string;
};

interface MockSidebandServer {
  url: string;
  waitForSocket: (index?: number, timeoutMs?: number) => Promise<WebSocket>;
  waitForReceived: (
    predicate: (msgs: ReceivedMessage[]) => boolean,
    timeoutMs?: number,
  ) => Promise<ReceivedMessage[]>;
  sendTo: (socket: WebSocket, payload: Record<string, unknown>) => void;
  close: () => Promise<void>;
}

async function createMockSidebandServer(): Promise<MockSidebandServer> {
  const sockets: WebSocket[] = [];
  const received: ReceivedMessage[] = [];
  const socketWaiters: Array<() => void> = [];
  const msgWaiters: Array<() => void> = [];

  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()));

  wss.on("connection", (ws) => {
    sockets.push(ws);
    for (const wake of socketWaiters.splice(0)) wake();
    ws.on("message", (data) => {
      received.push(JSON.parse(data.toString("utf8")) as ReceivedMessage);
      for (const wake of msgWaiters.splice(0)) wake();
    });
  });

  const addr = wss.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Expected numeric port from WebSocketServer");
  }

  let closed = false;
  return {
    url: `ws://127.0.0.1:${addr.port}`,
    async waitForSocket(index = 0, timeoutMs = 2_000) {
      const deadline = Date.now() + timeoutMs;
      while (sockets.length <= index) {
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for WS socket #${index}`);
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 20);
          socketWaiters.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      return sockets[index]!;
    },
    async waitForReceived(predicate, timeoutMs = 3_000) {
      const deadline = Date.now() + timeoutMs;
      while (!predicate(received)) {
        if (Date.now() > deadline) {
          throw new Error(
            `Timed out waiting for WS messages. Got: ${JSON.stringify(received)}`,
          );
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 20);
          msgWaiters.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      return received;
    },
    sendTo(socket, payload) {
      socket.send(JSON.stringify(payload));
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      for (const ws of sockets) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 250);
        wss.close(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

function parseJsonValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const chatStore = createChatStore(database);

const prefix = `voice-it-${randomUUID()}`;
const userId = `${prefix}-user`;
const botId = `${prefix}-bot`;
const channelId = `${prefix}-channel`;
const threadId = `${prefix}-thread`;
const cleanupFns: Array<() => Promise<void> | void> = [];

beforeAll(async () => {
  await database.insert(users).values({
    id: userId,
    email: `${userId}@example.test`,
    name: "Voice User",
  });
  await database.insert(agents).values({
    id: botId,
    name: "Atlas",
    type: "built_in",
    configuration: {},
  });
  await database.insert(channels).values({
    id: channelId,
    name: "Voice Thread",
    description: "Live sideband delegation integration test",
  });
  await database.insert(channelMemberships).values({ channelId, userId });
  await database.insert(channelAgents).values({ channelId, agentId: botId });
  await database
    .insert(intelligenceChannelMappings)
    .values({ userId, channelId, threadId });
});

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop();
    await fn?.();
  }
});

afterAll(async () => {
  await database
    .delete(channelMessages)
    .where(sql`${channelMessages.threadId} LIKE ${`${prefix}%`}`);
  await database
    .delete(channelRuns)
    .where(sql`${channelRuns.threadId} LIKE ${`${prefix}%`}`);
  await database.delete(channels).where(eq(channels.id, channelId));
  await database.delete(agents).where(eq(agents.id, botId));
  await database.delete(users).where(eq(users.id, userId));
  await database.$client.close();
});

describe("Flow 3: LiveSideband delegation + thread_persisted (real Postgres)", () => {
  test("persists delegated user + assistant + tool call into channel_messages, emits thread_persisted after DB write, and ignores small-talk", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    let persistedRowCountAtEmit = -1;
    let delegationCount = 0;

    // Mirrors the exact persistence contract in server/src/index.ts.
    const brainRunner = createPiVoiceBrainRunner(({ spokenUserText }) => {
      delegationCount += 1;
      const turnNumber = delegationCount;
      const userText = spokenUserText?.trim() ?? "";

      return {
        threadId,
        agent: {
          run: (runInput) =>
            new Observable<BaseEvent>((subscriber) => {
              if (turnNumber === 1) {
                subscriber.next({
                  type: EventType.TOOL_CALL_START,
                  toolCallId: "tc-voice-1",
                  toolCallName: "lookupMetrics",
                } as BaseEvent);
                subscriber.next({
                  type: EventType.TOOL_CALL_ARGS,
                  toolCallId: "tc-voice-1",
                  delta: '{"metric":"mrr"}',
                } as BaseEvent);
                subscriber.next({
                  type: EventType.TOOL_CALL_END,
                  toolCallId: "tc-voice-1",
                } as BaseEvent);
                subscriber.next({
                  type: EventType.TOOL_CALL_RESULT,
                  toolCallId: "tc-voice-1",
                  content: '{"value":42000}',
                  messageId: `tool-msg-${turnNumber}`,
                  role: "tool",
                } as BaseEvent);
              }
              const reply =
                turnNumber === 1
                  ? "Current MRR is $42,000."
                  : "That is up 12 percent from last month.";
              subscriber.next({
                type: EventType.TEXT_MESSAGE_CONTENT,
                messageId: `voice-msg-${turnNumber}`,
                delta: reply,
              } as BaseEvent);
              subscriber.next({
                type: EventType.TEXT_MESSAGE_END,
                messageId: `voice-msg-${turnNumber}`,
              } as BaseEvent);
              subscriber.next({
                type: EventType.RUN_FINISHED,
                threadId: runInput.threadId,
                runId: runInput.runId,
              } as BaseEvent);
              subscriber.complete();
            }),
        },
        onComplete: async (finalText, toolCalls) => {
          if (userText) {
            await chatStore.appendMessage({
              id: `${prefix}-voice-user-${randomUUID()}`,
              threadId,
              runId: null,
              role: "user",
              parts: [{ type: "text", text: userText, state: "done" }],
            });
          }
          const toolParts: ChannelMessageToolPart[] = toolCalls.map((tc) => ({
            type: `tool-${tc.toolCallName}`,
            toolCallId: tc.toolCallId,
            state: "output-available",
            input: parseJsonValue(tc.argsJson),
            output: parseJsonValue(tc.result),
          }));
          const assistantParts: ChannelMessagePart[] = [
            ...toolParts,
            ...(finalText.trim()
              ? [
                  {
                    type: "text" as const,
                    text: finalText,
                    state: "done" as const,
                  },
                ]
              : []),
          ];
          if (assistantParts.length > 0) {
            await chatStore.appendMessage({
              id: `${prefix}-voice-asst-${randomUUID()}`,
              threadId,
              runId: null,
              role: "assistant",
              parts: assistantParts,
            });
          }
          // Capture row count immediately after Postgres commit.
          persistedRowCountAtEmit = (await chatStore.listMessages(threadId))
            .length;
          return true;
        },
      };
    });

    const session = new LiveSidebandSession({
      callId: `call-${prefix}`,
      ownerUserId: userId,
      sessionId: `sess-${prefix}`,
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      brainRunner,
    });
    cleanupFns.push(() => session.close());

    await session.attach();
    const ws = await server.waitForSocket(0);
    const events: LiveSidebandEvent[] = [];
    session.subscribe((event) => events.push(event));

    // 1. Small-talk transcript deltas must NOT persist to Postgres or emit thread_persisted.
    server.sendTo(ws, {
      type: "session.input_transcript.delta",
      delta: "Hey Atlas, how is it going?",
    });
    server.sendTo(ws, {
      type: "session.output_transcript.delta",
      delta: "Doing great! How can I help?",
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await chatStore.listMessages(threadId)).toHaveLength(0);
    expect(events.some((e) => e.kind === "thread_persisted")).toBe(false);

    // 2. First delegation persists user + assistant (with tool call) and emits thread_persisted before final commentary.
    server.sendTo(ws, {
      type: "session.input_transcript.delta",
      delta: "What is our MRR?",
    });
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-1", transcript: "What is our MRR?" },
    });
    await server.waitForReceived((msgs) =>
      msgs.some((m) => m.content === "Current MRR is $42,000."),
    );

    expect(persistedRowCountAtEmit).toBe(2);
    const persistedAt = events.findIndex((e) => e.kind === "thread_persisted");
    const finalAt = events.findIndex(
      (e) => e.kind === "commentary" && e.final === true,
    );
    expect(persistedAt).toBeGreaterThanOrEqual(0);
    expect(persistedAt).toBeLessThan(finalAt);
    expect(events[persistedAt]).toEqual({
      kind: "thread_persisted",
      delegationId: "del-1",
      generation: 1,
    });

    // 3. Second delegation appends cleanly without duplicating small-talk or the first turn.
    server.sendTo(ws, {
      type: "session.input_transcript.delta",
      delta: "How does that compare?",
    });
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-2", transcript: "How does that compare?" },
    });
    await server.waitForReceived((msgs) =>
      msgs.some((m) => m.content === "That is up 12 percent from last month."),
    );

    const rows = await chatStore.listMessages(threadId);
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i]!.seq).toBeGreaterThan(rows[i - 1]!.seq);
    }
    expect(rows.every((r) => r.runId === null)).toBe(true);
    expect(rows[1]?.parts[0]).toEqual({
      type: "tool-lookupMetrics",
      toolCallId: "tc-voice-1",
      state: "output-available",
      input: { metric: "mrr" },
      output: { value: 42000 },
    });
    expect(events.filter((e) => e.kind === "thread_persisted")).toHaveLength(2);

    // 4. Verify chat history projection sees both voice turns cleanly.
    const history = toThreadMessages(rows);
    expect(history.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
      "assistant",
    ]);
    expect(history.messages[0]?.content).toBe("What is our MRR?");
    expect(history.messages[1]?.toolCalls?.[0]?.name).toBe("lookupMetrics");
    expect(history.messages[2]?.toolCallId).toBe("tc-voice-1");
    expect(history.messages[3]?.content).toBe("How does that compare?");
    expect(history.messages[4]?.content).toBe(
      "That is up 12 percent from last month.",
    );
  });
});
