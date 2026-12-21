import { describe, expect, test } from "bun:test";
import { type RunContext, runChannelTurn } from "../../src/chat/runner";
import type { ChatStore } from "../../src/chat/store";
import { InMemoryRunHub } from "../../src/chat/stream-bus";
import type {
  ChannelMessageRecord,
  ChannelRunRecord,
  ChatStreamChunk,
} from "../../src/chat/types";

function createFakeStore() {
  const messages: ChannelMessageRecord[] = [];
  const runs = new Map<string, ChannelRunRecord>();
  let heartbeats = 0;

  const store: ChatStore = {
    resolveThreadAccess: async () => ({
      channelId: "ch-1",
      threadId: "t-1",
      agentIds: ["bot-1"],
    }),
    listMessages: async (threadId) =>
      messages.filter((m) => m.threadId === threadId),
    getActiveRun: async (threadId) =>
      [...runs.values()].find(
        (r) =>
          r.threadId === threadId &&
          (r.status === "running" || r.status === "waiting_input"),
      ) ?? null,
    startRun: async (input) => {
      const record: ChannelRunRecord = {
        id: "run-1",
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
      runs.set(record.id, record);
      return record;
    },
    heartbeatRun: async () => {
      heartbeats += 1;
      return true;
    },
    appendMessage: async (input) => {
      const record: ChannelMessageRecord = {
        id: input.id,
        threadId: input.threadId,
        runId: input.runId,
        seq: messages.length + 1,
        role: input.role,
        parts: input.parts,
        createdAt: new Date(),
      };
      messages.push(record);
      return record;
    },
    finishRunCas: async (runId, terminalStatus, error) => {
      const existing = runs.get(runId);
      if (!existing || existing.status !== "running") return null;
      const updated: ChannelRunRecord = {
        ...existing,
        status: terminalStatus,
        error: error ?? null,
        finishedAt: terminalStatus === "waiting_input" ? null : new Date(),
      };
      runs.set(runId, updated);
      return updated;
    },
    submitToolOutputCas: async () => {
      throw new Error("not used");
    },
    sweepStaleRuns: async () => [],
  };

  return {
    store,
    messages,
    runs,
    getHeartbeats: () => heartbeats,
  };
}

const chatCtx: RunContext = {
  kind: "chat",
  threadId: "t-1",
  channelId: "ch-1",
  agentId: "bot-1",
  actorUserId: "u-1",
  initiator: { kind: "person" },
};

describe("runChannelTurn", () => {
  test("persists single-pass tool output + text and marks run completed", async () => {
    const fake = createFakeStore();
    await fake.store.startRun({
      threadId: "t-1",
      agentId: "bot-1",
      actorUserId: "u-1",
      workerId: "w-1",
    });
    const hub = new InMemoryRunHub();
    const published: ChatStreamChunk[] = [];
    hub.registerRun("t-1", "run-1");
    hub.subscribeWithReplay("t-1", (env) => published.push(env.chunk));

    const result = await runChannelTurn(
      chatCtx,
      { runId: "run-1", workerId: "w-1", messages: [] },
      {
        store: fake.store,
        streamBus: hub,
        generateId: () => "asst-1",
        heartbeatIntervalMs: 10_000,
        resolveExecution: async () => ({
          kind: "chunks",
          stream: (async function* () {
            yield { type: "start", messageId: "asst-1" } as ChatStreamChunk;
            yield {
              type: "tool-input-available",
              toolCallId: "tc-chart",
              toolName: "showBarChart",
              input: { title: "Q4" },
            };
            yield {
              type: "tool-output-available",
              toolCallId: "tc-chart",
              output: { rendered: true },
            };
            yield { type: "text-start", id: "txt-1" };
            yield { type: "text-delta", id: "txt-1", delta: "Here is Q4." };
            yield { type: "text-end", id: "txt-1" };
            yield { type: "finish", finishReason: "stop" };
          })(),
        }),
      },
    );

    expect(result.status).toBe("completed");
    expect(result.assistantMessageId).toBe("asst-1");
    expect(fake.messages).toHaveLength(1);
    expect(fake.messages[0]?.parts).toEqual([
      {
        type: "tool-showBarChart",
        toolCallId: "tc-chart",
        state: "output-available",
        input: { title: "Q4" },
        output: { rendered: true },
      },
      { type: "text", text: "Here is Q4.", state: "done" },
    ]);
    expect(fake.runs.get("run-1")?.status).toBe("completed");
    expect(published.some((c) => c.type === "tool-output-available")).toBe(
      true,
    );
  });

  test("transitions run to waiting_input when a pause tool has no server output", async () => {
    const fake = createFakeStore();
    await fake.store.startRun({
      threadId: "t-1",
      agentId: "bot-1",
      actorUserId: "u-1",
      workerId: "w-1",
    });
    const hub = new InMemoryRunHub();

    const result = await runChannelTurn(
      chatCtx,
      { runId: "run-1", workerId: "w-1", messages: [] },
      {
        store: fake.store,
        streamBus: hub,
        generateId: () => "asst-pause",
        resolveExecution: async () => ({
          kind: "chunks",
          stream: (async function* () {
            yield {
              type: "tool-input-available",
              toolCallId: "tc-approve",
              toolName: "askApproval",
              input: { requestId: "req-1", summary: "Send email?" },
            };
          })(),
        }),
      },
    );

    expect(result.status).toBe("waiting_input");
    expect(fake.runs.get("run-1")?.status).toBe("waiting_input");
    expect(fake.runs.get("run-1")?.finishedAt).toBeNull();
    expect(fake.messages[0]?.parts).toEqual([
      {
        type: "tool-askApproval",
        toolCallId: "tc-approve",
        state: "input-available",
        input: { requestId: "req-1", summary: "Send email?" },
      },
    ]);
  });

  test("persists partial text and preserves stopped status on cancel", async () => {
    const fake = createFakeStore();
    await fake.store.startRun({
      threadId: "t-1",
      agentId: "bot-1",
      actorUserId: "u-1",
      workerId: "w-1",
    });
    const hub = new InMemoryRunHub();
    const controller = new AbortController();

    const result = await runChannelTurn(
      chatCtx,
      {
        runId: "run-1",
        workerId: "w-1",
        messages: [],
        abortController: controller,
      },
      {
        store: fake.store,
        streamBus: hub,
        generateId: () => "asst-stop",
        resolveExecution: async () => ({
          kind: "chunks",
          stream: (async function* () {
            yield { type: "text-start", id: "t1" };
            yield { type: "text-delta", id: "t1", delta: "partial " };
            // Simulate /stop cancelling mid-stream and CAS-marking the DB row stopped.
            controller.abort(new Error("stopped"));
            await fake.store.finishRunCas("run-1", "stopped");
            yield { type: "text-delta", id: "t1", delta: "never" };
          })(),
        }),
      },
    );

    expect(result.status).toBe("stopped");
    expect(fake.runs.get("run-1")?.status).toBe("stopped");
    expect(fake.messages[0]?.parts).toEqual([
      { type: "text", text: "partial ", state: "done" },
    ]);
  });

  test("refreshes heartbeat periodically and clears the timer on exit", async () => {
    const fake = createFakeStore();
    await fake.store.startRun({
      threadId: "t-1",
      agentId: "bot-1",
      actorUserId: "u-1",
      workerId: "w-1",
    });
    const hub = new InMemoryRunHub();

    await runChannelTurn(
      chatCtx,
      { runId: "run-1", workerId: "w-1", messages: [] },
      {
        store: fake.store,
        streamBus: hub,
        heartbeatIntervalMs: 15,
        resolveExecution: async () => ({
          kind: "chunks",
          stream: (async function* () {
            await Bun.sleep(55);
            yield { type: "text-delta", id: "t1", delta: "ok" };
          })(),
        }),
      },
    );

    const beatsAtFinish = fake.getHeartbeats();
    expect(beatsAtFinish).toBeGreaterThanOrEqual(1);
    await Bun.sleep(40);
    expect(fake.getHeartbeats()).toBe(beatsAtFinish);
  });
});
