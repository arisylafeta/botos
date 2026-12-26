import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AgUiAbstractAgent as AbstractAgent,
  AgUiEventType as EventType,
  type AgUiMessage as Message,
} from "@openbot/toolkit/turn";
import { eq, sql } from "drizzle-orm";
import { createChatTurnRunner } from "../../src/chat/headless-turn";
import { toThreadMessages } from "../../src/chat/pause-tools";
import { runChannelTurn } from "../../src/chat/runner";
import { createChatStore } from "../../src/chat/store";
import { InMemoryRunHub } from "../../src/chat/stream-bus";
import type { RunContext } from "../../src/chat/types";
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
import { of } from "../support/stream";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createChatStore(database);
const streamBus = new InMemoryRunHub();

const prefix = `headless-it-${randomUUID()}`;
const userId = `${prefix}-user`;
const botId = `${prefix}-bot`;
const channelId = `${prefix}-channel`;
const channelBusyId = `${prefix}-channel-busy`;
const threadRoutine = `${prefix}-routine`;
const threadBusy = `${prefix}-busy`;

class DeterministicAgent extends AbstractAgent {
  constructor(
    private readonly handler: (input: {
      threadId: string;
      runId: string;
      messages: Message[];
    }) => ReturnType<AbstractAgent["run"]>,
  ) {
    super({ agentId: botId });
  }

  run(input: { threadId: string; runId: string; messages: Message[] }) {
    return this.handler(input);
  }
}

beforeAll(async () => {
  await database.insert(users).values({
    id: userId,
    email: `${userId}@example.test`,
    name: "Routine Owner",
  });
  await database.insert(agents).values({
    id: botId,
    name: "Routine Bot",
    type: "built_in",
    configuration: {},
  });
  await database.insert(channels).values([
    {
      id: channelId,
      name: "Headless Routine Channel",
      description: "Real Postgres headless runner test",
    },
    {
      id: channelBusyId,
      name: "Headless Busy Channel",
      description: "Real Postgres busy-lock runner test",
    },
  ]);
  await database.insert(channelMemberships).values([
    { channelId, userId },
    { channelId: channelBusyId, userId },
  ]);
  await database.insert(channelAgents).values([
    { channelId, agentId: botId },
    { channelId: channelBusyId, agentId: botId },
  ]);
  await database.insert(intelligenceChannelMappings).values([
    { userId, channelId, threadId: threadRoutine },
    { userId, channelId: channelBusyId, threadId: threadBusy },
  ]);
});

afterAll(async () => {
  await database
    .delete(channelMessages)
    .where(sql`${channelMessages.threadId} LIKE ${`${prefix}%`}`);
  await database
    .delete(channelRuns)
    .where(sql`${channelRuns.threadId} LIKE ${`${prefix}%`}`);
  await database
    .delete(channels)
    .where(sql`${channels.id} IN (${channelId}, ${channelBusyId})`);
  await database.delete(agents).where(eq(agents.id, botId));
  await database.delete(users).where(eq(users.id, userId));
  await database.$client.close();
});

describe("Flow 4: Headless callers via createChatTurnRunner (real Postgres)", () => {
  test("executes routine and follow-up handoff turns, persists run lifecycle, and exposes full history via toThreadMessages", async () => {
    const capturedContexts: RunContext[] = [];
    const seenHistoryCounts: number[] = [];

    const runTurn = createChatTurnRunner({
      store,
      streamBus,
      workerId: `${prefix}-worker`,
      channelIdFor: () => channelId,
      admission: async ({ signal }) => signal ?? new AbortController().signal,
      runTurnFn: (ctx, input, deps) => {
        capturedContexts.push(ctx);
        return runChannelTurn(ctx, input, deps);
      },
      buildAgentFor: async ({ initiator }) =>
        new DeterministicAgent((input) => {
          seenHistoryCounts.push(input.messages.length);
          const msgId = `asst-${input.runId}`;
          if (initiator.kind === "routine") {
            return of(
              {
                type: EventType.RUN_STARTED,
                threadId: input.threadId,
                runId: input.runId,
              },
              {
                type: EventType.TOOL_CALL_START,
                toolCallId: "tc-digest-1",
                toolCallName: "fetchDigest",
                parentMessageId: msgId,
              },
              {
                type: EventType.TOOL_CALL_ARGS,
                toolCallId: "tc-digest-1",
                delta: '{"range":"24h"}',
              },
              {
                type: EventType.TOOL_CALL_END,
                toolCallId: "tc-digest-1",
              },
              {
                type: EventType.TOOL_CALL_RESULT,
                messageId: `tool-${input.runId}`,
                toolCallId: "tc-digest-1",
                content: '{"items":3}',
                role: "tool",
              },
              {
                type: EventType.TEXT_MESSAGE_START,
                messageId: msgId,
                role: "assistant",
              },
              {
                type: EventType.TEXT_MESSAGE_CONTENT,
                messageId: msgId,
                delta: "Morning digest ready: 3 updates.",
              },
              {
                type: EventType.TEXT_MESSAGE_END,
                messageId: msgId,
              },
              {
                type: EventType.RUN_FINISHED,
                threadId: input.threadId,
                runId: input.runId,
              },
            );
          }

          return of(
            {
              type: EventType.RUN_STARTED,
              threadId: input.threadId,
              runId: input.runId,
            },
            {
              type: EventType.TEXT_MESSAGE_START,
              messageId: msgId,
              role: "assistant",
            },
            {
              type: EventType.TEXT_MESSAGE_CONTENT,
              messageId: msgId,
              delta: "Handoff completed using prior digest.",
            },
            {
              type: EventType.TEXT_MESSAGE_END,
              messageId: msgId,
            },
            {
              type: EventType.RUN_FINISHED,
              threadId: input.threadId,
              runId: input.runId,
            },
          );
        }),
    });

    // 1. Routine turn.
    const routineRunId = randomUUID();
    const routineResult = await runTurn({
      ownerUserId: userId,
      routineId: "rt-morning-digest",
      agentId: botId,
      threadId: threadRoutine,
      runId: routineRunId,
      instruction: "Summarize updates from the last 24 hours.",
      initiator: { kind: "routine", id: "rt-morning-digest" },
    });
    expect(routineResult.replyText).toBe("Morning digest ready: 3 updates.");
    expect(capturedContexts[0]?.kind).toBe("routine");
    expect(streamBus.getActiveRunId(threadRoutine)).toBeNull();

    const [routineRunRow] = await database
      .select()
      .from(channelRuns)
      .where(eq(channelRuns.id, routineRunId));
    expect(routineRunRow?.status).toBe("completed");
    expect(routineRunRow?.finishedAt).not.toBeNull();

    // 2. Follow-up handoff turn seeds prior history directly from Postgres.
    const handoffRunId = randomUUID();
    const handoffResult = await runTurn({
      ownerUserId: userId,
      routineId: "handoff-followup",
      agentId: botId,
      threadId: threadRoutine,
      runId: handoffRunId,
      depth: 1,
      instruction: "Prepare a short executive takeaway from the digest.",
      initiator: {
        kind: "handoff",
        id: botId,
        origin: { kind: "person" },
      },
    });
    expect(handoffResult.replyText).toBe(
      "Handoff completed using prior digest.",
    );
    expect(capturedContexts[1]?.kind).toBe("handoff");
    expect(seenHistoryCounts[0]).toBe(1);
    expect(seenHistoryCounts[1]).toBeGreaterThan(seenHistoryCounts[0]!);

    const [handoffRunRow] = await database
      .select()
      .from(channelRuns)
      .where(eq(channelRuns.id, handoffRunId));
    expect(handoffRunRow?.status).toBe("completed");
    expect(handoffRunRow?.finishedAt).not.toBeNull();

    // 3. Verify channel_messages order and toThreadMessages history shape.
    const persisted = await store.listMessages(threadRoutine);
    expect(persisted.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    for (let i = 1; i < persisted.length; i += 1) {
      expect(persisted[i]!.seq).toBeGreaterThan(persisted[i - 1]!.seq);
    }

    const history = toThreadMessages(persisted);
    expect(history.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
      "assistant",
    ]);
    expect(history.messages[1]?.toolCalls?.[0]?.name).toBe("fetchDigest");
    expect(history.messages[2]?.toolCallId).toBe("tc-digest-1");
    expect(history.messages[4]?.content).toBe(
      "Handoff completed using prior digest.",
    );
  });

  test("waits on real Postgres active-run lock and completes once freed", async () => {
    const blockingRun = await store.startRun({
      threadId: threadBusy,
      agentId: botId,
      actorUserId: userId,
      workerId: `${prefix}-blocker`,
    });

    const runTurn = createChatTurnRunner({
      store,
      streamBus,
      workerId: `${prefix}-waiter`,
      busyWaitMs: 2_000,
      busyRetryFirstMs: 20,
      busyRetryMaxMs: 40,
      admission: async ({ signal }) => signal ?? new AbortController().signal,
      buildAgentFor: async () =>
        new DeterministicAgent((input) =>
          of(
            {
              type: EventType.RUN_STARTED,
              threadId: input.threadId,
              runId: input.runId,
            },
            {
              type: EventType.TEXT_MESSAGE_START,
              messageId: `m-${input.runId}`,
              role: "assistant",
            },
            {
              type: EventType.TEXT_MESSAGE_CONTENT,
              messageId: `m-${input.runId}`,
              delta: "Ran after lock cleared.",
            },
            {
              type: EventType.TEXT_MESSAGE_END,
              messageId: `m-${input.runId}`,
            },
            {
              type: EventType.RUN_FINISHED,
              threadId: input.threadId,
              runId: input.runId,
            },
          ),
        ),
    });

    const waiterPromise = runTurn({
      ownerUserId: userId,
      routineId: "rt-busy-check",
      agentId: botId,
      threadId: threadBusy,
      runId: randomUUID(),
      instruction: "Wait for active turn to finish.",
      initiator: { kind: "routine", id: "rt-busy-check" },
    });

    // Release the Postgres lock after the waiter has retried at least once.
    setTimeout(() => {
      void store.finishRunCas(blockingRun.id, "completed");
    }, 60);

    const result = await waiterPromise;
    expect(result.replyText).toBe("Ran after lock cleared.");
    expect(await store.getActiveRun(threadBusy)).toBeNull();
  });
});
