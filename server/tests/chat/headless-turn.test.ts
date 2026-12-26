import { describe, expect, test } from "bun:test";
import {
  type AgUiAbstractAgent as AbstractAgent,
  type AgUiBaseEvent as BaseEvent,
  EmptyTurnError,
  AgUiEventType as EventType,
  type AgUiMessage as Message,
  type AgUiRunInput as RunAgentInput,
} from "@openbot/toolkit/turn";
import { HeadlessToolSuspension } from "../../src/chat/headless-tools";
import { createChatTurnRunner } from "../../src/chat/headless-turn";
import { type ChatStore, RunAlreadyActiveError } from "../../src/chat/store";
import { InMemoryRunHub } from "../../src/chat/stream-bus";
import type {
  ChannelMessageRecord,
  ChannelRunRecord,
  RunContext,
} from "../../src/chat/types";
import { from } from "../support/stream";

function createFakeChatStore() {
  const messages: ChannelMessageRecord[] = [];
  const runs = new Map<string, ChannelRunRecord>();
  let seq = 0;
  let runSeq = 0;
  let failStartCount = 0;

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
      if (failStartCount > 0) {
        failStartCount -= 1;
        throw new RunAlreadyActiveError(input.threadId);
      }
      const existing = [...runs.values()].find(
        (r) => r.threadId === input.threadId && r.status === "running",
      );
      if (existing) throw new RunAlreadyActiveError(input.threadId);
      runSeq += 1;
      const record: ChannelRunRecord = {
        id: input.id ?? `run-${runSeq}`,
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
    heartbeatRun: async () => true,
    appendMessage: async (input) => {
      seq += 1;
      const record: ChannelMessageRecord = {
        id: input.id,
        threadId: input.threadId,
        runId: input.runId,
        seq,
        role: input.role,
        parts: input.parts,
        createdAt: new Date(),
      };
      messages.push(record);
      return record;
    },
    finishRunCas: async (runId, terminalStatus, error) => {
      const existing = runs.get(runId);
      if (existing?.status !== "running") return null;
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
    setBusyAttempts: (count: number) => {
      failStartCount = count;
    },
  };
}

function createMockAgent(events: BaseEvent[]) {
  let seenMessages: Message[] = [];
  let seenInput: RunAgentInput | undefined;
  let agentMessages: Message[] = [];
  let agentState: unknown = {};
  const agent = {
    agentId: "bot-1",
    threadId: "",
    get state() {
      return agentState;
    },
    get messages() {
      return agentMessages;
    },
    pendingInterrupts: [],
    setMessages(next: Message[]) {
      agentMessages = [...next];
      seenMessages = [...next];
    },
    setState(next: unknown) {
      agentState = next;
    },
    use() {},
    abortRun() {},
    run(input: RunAgentInput) {
      seenInput = input;
      return from(events);
    },
  } as unknown as AbstractAgent;

  return {
    agent,
    getSeenMessages: () => seenMessages,
    getSeenInput: () => seenInput,
  };
}

const admitAll = async ({ signal }: { signal?: AbortSignal }) =>
  signal ?? new AbortController().signal;

describe("createChatTurnRunner", () => {
  test("executes a turn through runChannelTurn and persists user + assistant messages with tool parts", async () => {
    const fake = createFakeChatStore();
    const hub = new InMemoryRunHub();
    const mock = createMockAgent([
      {
        type: EventType.RUN_STARTED,
        threadId: "t-1",
        runId: "r-1",
      } as BaseEvent,
      {
        type: EventType.TOOL_CALL_START,
        toolCallId: "tc-1",
        toolCallName: "showBarChart",
      } as BaseEvent,
      {
        type: EventType.TOOL_CALL_ARGS,
        toolCallId: "tc-1",
        delta: JSON.stringify({ title: "ARR", values: [1, 2, 3] }),
      } as BaseEvent,
      {
        type: EventType.TOOL_CALL_END,
        toolCallId: "tc-1",
      } as BaseEvent,
      {
        type: EventType.TOOL_CALL_RESULT,
        messageId: "tm-1",
        toolCallId: "tc-1",
        role: "tool",
        content: JSON.stringify({ rendered: true }),
      } as BaseEvent,
      {
        type: EventType.TEXT_MESSAGE_START,
        messageId: "m-1",
        role: "assistant",
      } as BaseEvent,
      {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "m-1",
        delta: "Revenue grew.",
      } as BaseEvent,
      {
        type: EventType.TEXT_MESSAGE_END,
        messageId: "m-1",
      } as BaseEvent,
      {
        type: EventType.RUN_FINISHED,
        threadId: "t-1",
        runId: "r-1",
      } as BaseEvent,
    ]);

    const runTurn = createChatTurnRunner({
      store: fake.store,
      streamBus: hub,
      workerId: "w-1",
      contextKind: "routine",
      admission: admitAll,
      components: {
        names: new Set(["showBarChart"]),
        toolsForTurn: async () => [],
      },
      buildAgentFor: async () => mock.agent,
    });

    const outcome = await runTurn({
      ownerUserId: "u-1",
      routineId: "rt-1",
      agentId: "bot-1",
      threadId: "t-1",
      instruction: "Show ARR growth",
    });

    expect(outcome.replyText).toBe("Revenue grew.");
    expect(outcome.components).toEqual([
      {
        name: "showBarChart",
        args: { title: "ARR", values: [1, 2, 3] },
      },
    ]);
    expect(fake.messages).toHaveLength(2);
    expect(fake.messages[0]?.role).toBe("user");
    expect(fake.messages[1]?.role).toBe("assistant");
    expect(fake.messages[1]?.parts).toEqual([
      {
        type: "tool-showBarChart",
        toolCallId: "tc-1",
        state: "output-available",
        input: { title: "ARR", values: [1, 2, 3] },
        output: { rendered: true },
      },
      {
        type: "text",
        text: "Revenue grew.",
        state: "done",
      },
    ]);
    expect([...fake.runs.values()][0]?.status).toBe("completed");
  });

  test("preserves discriminated RunContext governance fields (initiator, handoffDepth, groupId, visibility, parentRunId, origin)", async () => {
    const fake = createFakeChatStore();
    const hub = new InMemoryRunHub();
    const captured: RunContext[] = [];

    const runTurn = createChatTurnRunner({
      store: fake.store,
      streamBus: hub,
      workerId: "w-1",
      contextKind: "group",
      channelIdFor: () => "grp-chan-1",
      groupIdFor: () => "grp-1",
      visibilityFor: () => "shared",
      admission: admitAll,
      buildAgentFor: async () =>
        createMockAgent([
          {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: "m-1",
            delta: "Ack",
          } as BaseEvent,
        ]).agent,
      runTurnFn: async (ctx, input, deps) => {
        captured.push(ctx);
        await deps.store.finishRunCas(input.runId, "completed");
        return {
          runId: input.runId,
          status: "completed",
          assistantMessageId: "a-1",
          parts: [{ type: "text", text: "Ack", state: "done" }],
          error: null,
        };
      },
    });

    await runTurn({
      ownerUserId: "u-1",
      routineId: "grp-turn-1",
      agentId: "bot-2",
      threadId: "t-grp",
      instruction: "Check with team",
      depth: 2,
      initiator: {
        kind: "handoff",
        id: "bot-1",
        origin: { kind: "person" },
      },
      telemetry: {
        trigger: "followup",
        parentRunId: "parent-run-9",
      },
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      kind: "group",
      threadId: "t-grp",
      channelId: "grp-chan-1",
      groupId: "grp-1",
      visibility: "shared",
      handoffDepth: 2,
      parentRunId: "parent-run-9",
      origin: { kind: "person" },
      initiator: {
        kind: "handoff",
        id: "bot-1",
        origin: { kind: "person" },
      },
      mentionTriggered: true,
      speakerAgentIds: ["bot-2"],
    });
  });

  test("reads prior history from chatStore and avoids duplicating retried user messages", async () => {
    const fake = createFakeChatStore();
    const hub = new InMemoryRunHub();
    await fake.store.appendMessage({
      id: "prior-1",
      threadId: "t-1",
      runId: null,
      role: "user",
      parts: [{ type: "text", text: "Earlier question", state: "done" }],
    });
    await fake.store.appendMessage({
      id: "retry-user-1",
      threadId: "t-1",
      runId: null,
      role: "user",
      parts: [{ type: "text", text: "Retried prompt", state: "done" }],
    });

    const mock = createMockAgent([
      {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "m-2",
        delta: "Answer",
      } as BaseEvent,
    ]);

    const runTurn = createChatTurnRunner({
      store: fake.store,
      streamBus: hub,
      workerId: "w-1",
      contextKind: "routine",
      admission: admitAll,
      buildAgentFor: async () => mock.agent,
    });

    await runTurn({
      ownerUserId: "u-1",
      routineId: "rt-1",
      agentId: "bot-1",
      threadId: "t-1",
      instruction: "ignored",
      userMessage: {
        id: "retry-user-1",
        role: "user",
        content: "Retried prompt",
      },
    });

    expect(mock.getSeenMessages().map((m) => m.id)).toEqual([
      "prior-1",
      "retry-user-1",
    ]);
    expect(fake.messages.filter((m) => m.id === "retry-user-1")).toHaveLength(
      1,
    );
  });

  test("waits and retries on RunAlreadyActiveError, and throws when wait expires", async () => {
    const fake = createFakeChatStore();
    const hub = new InMemoryRunHub();
    fake.setBusyAttempts(2);

    const runTurn = createChatTurnRunner({
      store: fake.store,
      streamBus: hub,
      workerId: "w-1",
      admission: admitAll,
      busyWaitMs: 500,
      busyRetryFirstMs: 10,
      busyRetryMaxMs: 25,
      buildAgentFor: async () =>
        createMockAgent([
          {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: "m-1",
            delta: "Eventually ran",
          } as BaseEvent,
        ]).agent,
    });

    const res = await runTurn({
      ownerUserId: "u-1",
      routineId: "rt-1",
      agentId: "bot-1",
      threadId: "t-1",
      instruction: "Go",
    });
    expect(res.replyText).toBe("Eventually ran");

    // Exhaust wait window -> throws RunAlreadyActiveError.
    fake.setBusyAttempts(10);
    await expect(
      createChatTurnRunner({
        store: fake.store,
        streamBus: hub,
        workerId: "w-1",
        admission: admitAll,
        busyWaitMs: 30,
        busyRetryFirstMs: 10,
        busyRetryMaxMs: 15,
        buildAgentFor: async () => createMockAgent([]).agent,
      })({
        ownerUserId: "u-1",
        routineId: "rt-2",
        agentId: "bot-1",
        threadId: "t-1",
        instruction: "Blocked",
      }),
    ).rejects.toBeInstanceOf(RunAlreadyActiveError);
  });

  test("re-throws HeadlessToolSuspension and throws EmptyTurnError when silent", async () => {
    const fake = createFakeChatStore();
    const hub = new InMemoryRunHub();

    const suspending = createChatTurnRunner({
      store: fake.store,
      streamBus: hub,
      workerId: "w-1",
      admission: admitAll,
      buildAgentFor: async () =>
        createMockAgent([
          {
            type: EventType.CUSTOM,
            name: "openbot.headless.waiting",
            value: {
              kind: "approval",
              approvalId: "ap-1",
              message: "Need approval.",
            },
          } as BaseEvent,
        ]).agent,
    });

    await expect(
      suspending({
        ownerUserId: "u-1",
        routineId: "rt-1",
        agentId: "bot-1",
        threadId: "t-suspend",
        instruction: "Send it",
      }),
    ).rejects.toBeInstanceOf(HeadlessToolSuspension);
    expect(await fake.store.getActiveRun("t-suspend")).toBeNull();

    const silent = createChatTurnRunner({
      store: fake.store,
      streamBus: hub,
      workerId: "w-1",
      admission: admitAll,
      buildAgentFor: async () => createMockAgent([]).agent,
    });

    await expect(
      silent({
        ownerUserId: "u-1",
        routineId: "rt-silent",
        agentId: "bot-1",
        threadId: "t-silent",
        instruction: "Check quietly",
      }),
    ).rejects.toBeInstanceOf(EmptyTurnError);
  });
});
