import { describe, expect, test } from "bun:test";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import {
  createAutomationRunner,
  enqueueAutomationTrigger,
  RESPONSIBILITY_WORK_KIND,
  ROUTINE_WORK_KIND,
} from "../../src/automation";
import { proactiveInitiator } from "../../src/proactive/initiator";
import { createTaskTurn } from "../../src/proactive/tasks/turn";
import { RESPONSIBILITY_RUN_KIND } from "../../src/responsibilities/engine";
import { createRoutineRunner } from "../../src/routines/runner";
import type { RoutineStore } from "../../src/routines/store";
import { ROUTINE_FIRE_KIND } from "../../src/routines/sweep";
import {
  type IdleReaperCallback,
  runningComputers,
} from "../../src/work/culler";

function stubRoutineStore(
  events: string[],
  overrides: Partial<RoutineStore> = {},
): RoutineStore {
  const unsupported = () => {
    throw new Error("unexpected store call");
  };
  return {
    create: unsupported,
    conversationFor: unsupported,
    listFor: unsupported,
    update: unsupported,
    remove: unsupported,
    linkGoal: unsupported,
    setEnabled: async () => {
      events.push("setEnabled:false");
    },
    startManualRun: unsupported,
    listRuns: unsupported,
    dueRoutines: unsupported,
    advanceNextRun: unsupported,
    insertRun: unsupported,
    runContext: async () => ({
      routineId: "routine-1",
      ownerUserId: "user-1",
      agentId: "bot-1",
      channelId: "chan-1",
      instruction: "Morning summary",
      enabled: true,
      source: "schedule",
    }),
    routineForFiring: unsupported,
    finishRun: async (_id, status) => {
      events.push(`finishRun:${status}`);
    },
    reapAbandonedRuns: unsupported,
    recordSweep: unsupported,
    lastSweptAt: unsupported,
    markUnschedulable: unsupported,
    consecutiveFailures: async () => 1,
    ...overrides,
  };
}

describe("A11 regression: busy-signal ordering, queue lane parity, and fail-closed proactive initiator", () => {
  test("createRoutineRunner records activity and finishes run row BEFORE signalBusy(false)", async () => {
    const events: string[] = [];
    const runner = createRoutineRunner({
      routineStore: stubRoutineStore(events),
      channelStore: {
        get: async () => ({ id: "chan-1", threadId: "thread-1" }),
        recordActivity: async () => {
          events.push("recordActivity");
        },
        signalBusy: async (_threadId, busy) => {
          events.push(`signalBusy:${busy}`);
        },
      },
      runTurn: async () => {
        events.push("runTurn");
        return { replyText: "All clear." };
      },
    });

    await runner.run("run-1");
    expect(events).toEqual([
      "signalBusy:true",
      "runTurn",
      "recordActivity",
      "finishRun:succeeded",
      "signalBusy:false",
    ]);
  });

  test("createRoutineRunner finishes failed/waiting runs BEFORE signalBusy(false)", async () => {
    const failEvents: string[] = [];
    const failRunner = createRoutineRunner({
      routineStore: stubRoutineStore(failEvents),
      channelStore: {
        get: async () => ({ id: "chan-1", threadId: "thread-1" }),
        recordActivity: async () => {
          failEvents.push("recordActivity");
        },
        signalBusy: async (_threadId, busy) => {
          failEvents.push(`signalBusy:${busy}`);
        },
      },
      runTurn: async () => {
        failEvents.push("runTurn");
        throw new Error("token expired");
      },
    });
    await failRunner.run("run-fail");
    expect(failEvents).toEqual([
      "signalBusy:true",
      "runTurn",
      "finishRun:failed",
      "recordActivity",
      "signalBusy:false",
    ]);

    const waitEvents: string[] = [];
    const waitRunner = createRoutineRunner({
      routineStore: stubRoutineStore(waitEvents),
      channelStore: {
        get: async () => ({ id: "chan-1", threadId: "thread-1" }),
        recordActivity: async () => {
          waitEvents.push("recordActivity");
        },
        signalBusy: async (_threadId, busy) => {
          waitEvents.push(`signalBusy:${busy}`);
        },
      },
      runTurn: async () => {
        waitEvents.push("runTurn");
        throw new HeadlessToolSuspension("Approve send?", {
          kind: "approval",
          approvalId: "a-1",
          toolName: "send",
          continuation: {},
        });
      },
    });
    await waitRunner.run("run-wait");
    expect(waitEvents).toEqual([
      "signalBusy:true",
      "runTurn",
      "finishRun:waiting",
      "recordActivity",
      "signalBusy:false",
    ]);
  });

  test("createTaskTurn records reply/failure activity BEFORE signalBusy(false)", async () => {
    const events: string[] = [];
    const turn = createTaskTurn({
      channels: {
        recordActivity: async (_actor, _channelId, _act, opts) => {
          events.push(`recordActivity:${opts?.id ?? ""}`);
        },
        signalBusy: async (_threadId, busy) => {
          events.push(`signalBusy:${busy}`);
        },
      },
      actorFor: async (id) => ({ id, role: "user" }),
      runTurn: async () => {
        events.push("runTurn");
        return { replyText: "Done with task." };
      },
    });

    await turn(
      {
        ownerUserId: "u1",
        channelId: "c1",
        agentId: "b1",
        threadId: "t1",
      },
      {
        runId: "task-1",
        askId: "ask-1",
        text: "Draft email",
        signal: new AbortController().signal,
        final: true,
      },
    );
    expect(events).toEqual([
      "recordActivity:ask-1:input",
      "signalBusy:true",
      "runTurn",
      "recordActivity:task-1:reply",
      "signalBusy:false",
    ]);
  });

  test("automation trigger queue lanes match canonical ROUTINE_FIRE_KIND and RESPONSIBILITY_RUN_KIND", async () => {
    expect(ROUTINE_WORK_KIND).toBe("routine.fire");
    expect(ROUTINE_WORK_KIND).toBe(ROUTINE_FIRE_KIND);
    expect(RESPONSIBILITY_WORK_KIND).toBe("responsibility.run");
    expect(RESPONSIBILITY_WORK_KIND).toBe(RESPONSIBILITY_RUN_KIND);

    const offered: {
      kind: string;
      key: string;
      payload?: Record<string, unknown>;
    }[] = [];
    const runAt = new Date("2026-12-26T09:00:00.000Z");
    const res = await enqueueAutomationTrigger(
      {
        async offer(item) {
          offered.push(item);
          return "queued";
        },
      },
      {
        kind: "cron",
        dedupeKey: "r1:2026-12-26T09:00Z",
        targetId: "r1",
        runId: "run-1",
        ownerUserId: "u1",
        botId: "b1",
        channelId: "c1",
        runAt,
      },
    );
    expect(res.workKind).toBe("routine.fire");
    expect(offered[0]?.payload?.scheduledFor).toBe("2026-12-26T09:00:00.000Z");
  });

  test("AutomationRunner forces proactive initiator when initiator === 'proactive' even if readOnly is false", async () => {
    let observedInitiator: unknown;
    const runner = createAutomationRunner({
      runTurn: async (input) => {
        observedInitiator = input.initiator;
        return { replyText: "ok" };
      },
      isBotPausedFn: async () => false,
    });

    await runner.executeTurn({
      initiator: "proactive",
      ownerUserId: "u1",
      botId: "b1",
      channelId: "c1",
      threadId: "t1",
      runId: "chk-42",
      prompt: "Check in",
      readOnly: false,
      auditInitiator: { kind: "person" },
    });
    expect(observedInitiator).toEqual(proactiveInitiator("chk-42"));
  });

  test("work/culler IdleReaperCallback operates without ComputerProvider coupling", async () => {
    const stopped: string[] = [];
    const reaper: IdleReaperCallback = {
      async list() {
        return [
          {
            key: { kind: "person", personId: "u1" },
            status: "running",
            startedAt: "2026-12-26T00:00:00.000Z",
          },
          {
            key: { kind: "person", personId: "u1" },
            status: "running",
            startedAt: "2026-12-26T01:00:00.000Z",
          },
          {
            key: { kind: "bot", botId: "b1" },
            status: "stopped",
            startedAt: "2026-12-26T00:00:00.000Z",
          },
        ];
      },
      async stop({ key }) {
        stopped.push(
          key.kind === "person" ? `person:${key.personId}` : `bot:${key.botId}`,
        );
      },
    };
    const running = runningComputers(await reaper.list());
    expect(running).toHaveLength(1);
    expect(running[0]?.computer).toBe("person:u1");
    expect(running[0]?.startedAt).toBe("2026-12-26T00:00:00.000Z");
    if (running[0]) await reaper.stop({ key: running[0].key });
    expect(stopped).toEqual(["person:u1"]);
  });
});
