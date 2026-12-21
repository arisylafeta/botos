import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  createChatStore,
  RunAlreadyActiveError,
  ToolOutputConflictError,
  ToolOutputExpiredError,
  ToolOutputForbiddenError,
} from "../../src/chat/store";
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

const prefix = `chat-it-${randomUUID()}`;
const userA = `${prefix}-user-a`;
const userB = `${prefix}-user-b`;
const botId = `${prefix}-bot`;
const channelId = `${prefix}-channel`;
const deletedChannelId = `${prefix}-deleted-channel`;
const threadA = `${prefix}-thread-a`;
const threadB = `${prefix}-thread-b`;
const threadDeleted = `${prefix}-thread-deleted`;

beforeAll(async () => {
  await database.insert(users).values([
    { id: userA, email: `${userA}@example.test` },
    { id: userB, email: `${userB}@example.test` },
  ]);
  await database.insert(agents).values({
    id: botId,
    name: "Chat Test Bot",
    title: "Test",
    roleDescription: "Integration test bot",
    avatarSeed: "test",
    visibility: "shared",
    type: "built_in",
    configuration: {},
  });
  await database.insert(channels).values([
    { id: channelId, name: "Active", description: "Active channel" },
    {
      id: deletedChannelId,
      name: "Deleted",
      description: "Deleted channel",
      deletedAt: new Date(),
    },
  ]);
  await database.insert(channelMemberships).values([
    { channelId, userId: userA },
    { channelId: deletedChannelId, userId: userA },
  ]);
  await database.insert(channelAgents).values({ channelId, agentId: botId });
  await database.insert(intelligenceChannelMappings).values([
    { userId: userA, channelId, threadId: threadA },
    { userId: userB, channelId, threadId: threadB },
    { userId: userA, channelId: deletedChannelId, threadId: threadDeleted },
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
    .where(sql`${channels.id} IN (${channelId}, ${deletedChannelId})`);
  await database.delete(agents).where(eq(agents.id, botId));
  await database.delete(users).where(sql`${users.id} IN (${userA}, ${userB})`);
  await database.$client.close();
});

describe("ChatStore (real Postgres)", () => {
  test("resolveThreadAccess enforces user mapping, membership, and non-deleted channel", async () => {
    const ok = await store.resolveThreadAccess(userA, threadA);
    expect(ok).toEqual({
      channelId,
      threadId: threadA,
      agentIds: [botId],
    });
    // User B has a mapping row but is not a member of channelId.
    expect(await store.resolveThreadAccess(userB, threadB)).toBeNull();
    // User A cannot access User B's thread mapping.
    expect(await store.resolveThreadAccess(userA, threadB)).toBeNull();
    // Soft-deleted channel is inaccessible.
    expect(await store.resolveThreadAccess(userA, threadDeleted)).toBeNull();
    // Absent thread returns null.
    expect(
      await store.resolveThreadAccess(userA, `${prefix}-missing`),
    ).toBeNull();
  });

  test("partial unique index rejects concurrent running runs with RunAlreadyActiveError", async () => {
    const thread = `${prefix}-lock`;
    const first = await store.startRun({
      threadId: thread,
      agentId: botId,
      actorUserId: userA,
      workerId: "w-1",
    });

    await expect(
      store.startRun({
        threadId: thread,
        agentId: botId,
        actorUserId: userA,
        workerId: "w-2",
      }),
    ).rejects.toThrow(RunAlreadyActiveError);

    // Waiting input frees the 'running' partial unique index cleanly.
    const paused = await store.finishRunCas(first.id, "waiting_input");
    expect(paused?.status).toBe("waiting_input");
    expect(paused?.finishedAt).toBeNull();

    const second = await store.startRun({
      threadId: thread,
      agentId: botId,
      actorUserId: userA,
      workerId: "w-2",
    });
    expect(second.id).not.toBe(first.id);
    await store.finishRunCas(second.id, "completed");
  });

  test("IDENTITY seq orders concurrent message appends strictly ascending", async () => {
    const thread = `${prefix}-seq`;
    const run = await store.startRun({
      threadId: thread,
      agentId: botId,
      actorUserId: userA,
      workerId: "w-1",
    });

    await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        store.appendMessage({
          id: `${prefix}-msg-${idx}`,
          threadId: thread,
          runId: run.id,
          role: idx % 2 === 0 ? "user" : "assistant",
          parts: [{ type: "text", text: `m-${idx}`, state: "done" }],
        }),
      ),
    );

    const list = await store.listMessages(thread);
    expect(list).toHaveLength(12);
    for (let i = 1; i < list.length; i += 1) {
      expect(list[i]!.seq).toBeGreaterThan(list[i - 1]!.seq);
    }
    await store.finishRunCas(run.id, "completed");
  });

  test("finishRunCas never overwrites stopped status", async () => {
    const thread = `${prefix}-cas`;
    const run = await store.startRun({
      threadId: thread,
      agentId: botId,
      actorUserId: userA,
      workerId: "w-1",
    });

    const stopped = await store.finishRunCas(run.id, "stopped");
    expect(stopped?.status).toBe("stopped");
    expect(stopped?.finishedAt).not.toBeNull();

    const late = await store.finishRunCas(run.id, "completed");
    expect(late).toBeNull();

    const [row] = await database
      .select()
      .from(channelRuns)
      .where(eq(channelRuns.id, run.id));
    expect(row?.status).toBe("stopped");
  });

  test("submitToolOutputCas is one-shot, enforces owner/requestId/expiry, and rejects double-submit", async () => {
    const thread = `${prefix}-tool-cas`;
    const run = await store.startRun({
      threadId: thread,
      agentId: botId,
      actorUserId: userA,
      workerId: "w-1",
    });
    await store.appendMessage({
      id: `${prefix}-pause-msg`,
      threadId: thread,
      runId: run.id,
      role: "assistant",
      parts: [
        {
          type: "tool-askApproval",
          toolCallId: "tc-1",
          state: "input-available",
          input: { requestId: "req-abc", action: "deploy" },
        },
      ],
    });
    await store.finishRunCas(run.id, "waiting_input");

    // Wrong owner rejected.
    await expect(
      store.submitToolOutputCas({
        threadId: thread,
        runId: run.id,
        toolCallId: "tc-1",
        output: { approved: true },
        actorUserId: userB,
        expectedRequestId: "req-abc",
      }),
    ).rejects.toThrow(ToolOutputForbiddenError);

    // Wrong requestId rejected.
    await expect(
      store.submitToolOutputCas({
        threadId: thread,
        runId: run.id,
        toolCallId: "tc-1",
        output: { approved: true },
        actorUserId: userA,
        expectedRequestId: "req-wrong",
      }),
    ).rejects.toThrow(ToolOutputConflictError);

    // Expired request rejected.
    await expect(
      store.submitToolOutputCas({
        threadId: thread,
        runId: run.id,
        toolCallId: "tc-1",
        output: { approved: true },
        actorUserId: userA,
        expectedRequestId: "req-abc",
        expiresAt: new Date(Date.now() - 1_000),
      }),
    ).rejects.toThrow(ToolOutputExpiredError);

    // Valid one-shot submit succeeds atomically.
    const resumed = await store.submitToolOutputCas({
      threadId: thread,
      runId: run.id,
      toolCallId: "tc-1",
      output: { approved: true },
      actorUserId: userA,
      workerId: "w-resume",
      expectedRequestId: "req-abc",
    });
    expect(resumed.run.status).toBe("running");
    expect(resumed.run.workerId).toBe("w-resume");
    expect(resumed.message.parts).toEqual([
      {
        type: "tool-askApproval",
        toolCallId: "tc-1",
        state: "output-available",
        input: { requestId: "req-abc", action: "deploy" },
        output: { approved: true },
      },
    ]);

    // Second submit fails cleanly with conflict.
    await expect(
      store.submitToolOutputCas({
        threadId: thread,
        runId: run.id,
        toolCallId: "tc-1",
        output: { approved: false },
        actorUserId: userA,
        expectedRequestId: "req-abc",
      }),
    ).rejects.toThrow(ToolOutputConflictError);

    await store.finishRunCas(run.id, "completed");
  });

  test("sweepStaleRuns differentiates single-node vs multi-node lease expiry", async () => {
    const freshThread = `${prefix}-sweep-fresh`;
    const staleThread = `${prefix}-sweep-stale`;
    const fresh = await store.startRun({
      threadId: freshThread,
      agentId: botId,
      actorUserId: userA,
      workerId: "w-fresh",
    });
    const stale = await store.startRun({
      threadId: staleThread,
      agentId: botId,
      actorUserId: userA,
      workerId: "w-stale",
    });

    await database
      .update(channelRuns)
      .set({ heartbeatAt: sql`now() - interval '60 seconds'` })
      .where(eq(channelRuns.id, stale.id));

    const multiSwept = await store.sweepStaleRuns({
      multiNode: true,
      staleAfterSeconds: 45,
    });
    expect(multiSwept).toContain(stale.id);
    expect(multiSwept).not.toContain(fresh.id);

    const singleSwept = await store.sweepStaleRuns({ multiNode: false });
    expect(singleSwept).toContain(fresh.id);
  });
});
