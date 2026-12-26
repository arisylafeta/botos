import { describe, expect, test } from "bun:test";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { TurnRunner } from "@openbot/toolkit/turn-types";
import {
  type ChannelLookupPort,
  createAutomationRunner,
  enqueueAutomationTrigger,
  RESPONSIBILITY_WORK_KIND,
  ROUTINE_WORK_KIND,
} from "../../src/automation";
import {
  createBotGoalController,
  createGoalBarrierPort,
} from "../../src/bot-dock";
import {
  guardProactiveCallback,
  PROACTIVE_OWN_READS,
  proactiveInitiator,
  restrictCoordinationForRun,
  restrictToolsForRun,
} from "../../src/proactive/restriction";
import { createCheckInScope } from "../../src/proactive/scope";
import { createInMemoryBotGoalsStore } from "../helpers/bot-dock-stores";

function makeInMemoryWorkQueue() {
  const items = new Map<
    string,
    {
      kind: string;
      key: string;
      payload: Record<string, unknown>;
      runAt?: Date;
    }
  >();
  return {
    items,
    async offer(input: {
      kind: string;
      key: string;
      payload?: Record<string, unknown>;
      runAt?: Date;
    }): Promise<"queued" | "already" | "refused"> {
      const composite = `${input.kind}::${input.key}`;
      if (items.has(composite)) return "already";
      items.set(composite, {
        kind: input.kind,
        key: input.key,
        payload: input.payload ?? {},
        runAt: input.runAt,
      });
      return "queued";
    },
  };
}

describe("A11 characterization: bot-dock CAS recordTurnOutcome & GoalBarrierPort isolation", () => {
  test("recordTurnOutcome enforces CAS on expectedTurnsUsed and active status", async () => {
    const store = createInMemoryBotGoalsStore();
    const created = await store.createForOwner({
      userId: "user-1",
      orgId: "org-1",
      botId: "bot-1",
      goal: { title: "Ship release", outcome: "Green CI and tag pushed" },
    });

    const first = await store.recordTurnOutcome("user-1", created.id, {
      expectedTurnsUsed: 0,
      turnsUsed: 1,
      status: "active",
      lastVerdict: "continue",
      lastReason: "Tests running",
    });
    expect(first?.turns_used).toBe(1);

    // Stale CAS attempt with outdated expectedTurnsUsed=0 must fail closed.
    const stale = await store.recordTurnOutcome("user-1", created.id, {
      expectedTurnsUsed: 0,
      turnsUsed: 1,
      status: "completed",
      lastVerdict: "done",
      lastReason: "Stale writer",
    });
    expect(stale).toBeNull();

    // Concurrent pause blocks any active-only CAS update.
    await store.patchForOwner("user-1", "bot-1", { action: "goal.pause" });
    const afterPause = await store.recordTurnOutcome("user-1", created.id, {
      expectedTurnsUsed: 1,
      turnsUsed: 2,
      status: "active",
      lastVerdict: "continue",
      lastReason: "Should not overwrite paused goal",
    });
    expect(afterPause).toBeNull();
    const latest = await store.getLatestForOwner("user-1", "bot-1");
    expect(latest?.status).toBe("paused");
    expect(latest?.turns_used).toBe(1);
  });

  test("BotGoalController wait verdict preserves turns_used and CAS blocks stale continuation", async () => {
    const store = createInMemoryBotGoalsStore();
    const created = await store.createForOwner({
      userId: "user-1",
      orgId: "org-1",
      botId: "bot-1",
      goal: { title: "Await CI", outcome: "CI passes" },
    });

    const waitController = createBotGoalController({
      goalsStore: store,
      judge: async () => ({
        verdict: "wait",
        reason: "Waiting on CI webhook",
      }),
    });
    const waitResult = await waitController.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Triggered CI.",
    });
    expect(waitResult.shouldContinue).toBe(false);
    expect(waitResult.goal?.turns_used).toBe(0);
    expect(waitResult.goal?.last_verdict).toBe("wait");

    // Race: user pauses goal while judge is evaluating -> CAS rejects stale continue.
    await store.patchForOwner("user-1", "bot-1", { action: "goal.unwait" });
    const racingController = createBotGoalController({
      goalsStore: store,
      judge: async () => {
        await store.patchForOwner("user-1", "bot-1", { action: "goal.pause" });
        return {
          verdict: "continue",
          reason: "Keep going",
        };
      },
    });
    const raced = await racingController.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Step 1 complete.",
    });
    expect(raced.shouldContinue).toBe(false);
    const persisted = await store.getLatestForOwner("user-1", "bot-1");
    expect(persisted?.id).toBe(created.id);
    expect(persisted?.status).toBe("paused");
  });

  test("GoalBarrierPort isolates wait barriers by target and user without consuming turns_used", async () => {
    const store = createInMemoryBotGoalsStore();
    const port = createGoalBarrierPort(store);

    await store.createForOwner({
      userId: "alice",
      orgId: "org-1",
      botId: "bot-shared",
      goal: { title: "Alice goal", outcome: "Done" },
    });
    await store.createForOwner({
      userId: "bob",
      orgId: "org-1",
      botId: "bot-shared",
      goal: { title: "Bob goal", outcome: "Done" },
    });

    await port.setWaitBarrier("alice", "bot-shared", {
      type: "session",
      target: "bg-session:sess-1",
      reason: "Waiting for background agent",
    });
    await port.setWaitBarrier("bob", "bot-shared", {
      type: "session",
      target: "bg-session:sess-2",
      reason: "Bob's agent",
    });

    // Clearing wrong target must NOT lift Alice's barrier.
    const wrongClear = await port.clearWaitBarrierAndReport?.(
      "alice",
      "bot-shared",
      "bg-session:sess-other",
    );
    expect(wrongClear).toBe(false);
    expect(
      (await store.getLatestForOwner("alice", "bot-shared"))?.wait_barrier
        ?.target,
    ).toBe("bg-session:sess-1");
    expect(
      (await store.getLatestForOwner("alice", "bot-shared"))?.turns_used,
    ).toBe(0);

    // Clearing Alice's exact target lifts Alice's barrier while leaving Bob's untouched.
    const matchedClear = await port.clearWaitBarrierAndReport?.(
      "alice",
      "bot-shared",
      "bg-session:sess-1",
    );
    expect(matchedClear).toBe(true);
    expect(
      (await store.getLatestForOwner("alice", "bot-shared"))?.wait_barrier,
    ).toBeNull();
    expect(
      (await store.getLatestForOwner("bob", "bot-shared"))?.wait_barrier
        ?.target,
    ).toBe("bg-session:sess-2");
  });
});

describe("A11 characterization: unified AutomationRunner & ChannelLookupPort", () => {
  test("resolves direct channel via ChannelLookupPort, sets/clears barrier, and enforces readOnly proactive initiator", async () => {
    const store = createInMemoryBotGoalsStore();
    const goalBarrier = createGoalBarrierPort(store);
    await store.createForOwner({
      userId: "u1",
      orgId: "org-1",
      botId: "bot-1",
      goal: { title: "Monitor inbox", outcome: "Triaged" },
    });

    const busySignals: boolean[] = [];
    let observedInitiator: unknown;
    let observedBarrierDuringTurn: string | undefined;

    const channelLookup: ChannelLookupPort = {
      async findDirectChannel(ownerUserId, botId) {
        return ownerUserId === "u1" && botId === "bot-1"
          ? { id: "chan-direct", threadId: "thread-direct" }
          : null;
      },
    };

    const runTurn: TurnRunner = async (input) => {
      observedInitiator = input.initiator;
      observedBarrierDuringTurn = (await store.getLatestForOwner("u1", "bot-1"))
        ?.wait_barrier?.target;
      return { replyText: "Checked inbox." };
    };

    const runner = createAutomationRunner({
      runTurn,
      channelLookup,
      channelActivity: {
        async signalBusy(_threadId, busy) {
          busySignals.push(busy);
        },
      },
      goalBarrier,
      isBotPausedFn: async () => false,
    });

    const outcome = await runner.executeTurn({
      initiator: "proactive",
      ownerUserId: "u1",
      botId: "bot-1",
      channelId: "chan-direct",
      prompt: "Check for urgent updates.",
      readOnly: true,
      barrierTarget: "automation:check-in-1",
      auditInitiator: { kind: "person" }, // Must be overridden fail-closed because readOnly=true!
    });

    expect(outcome.status).toBe("succeeded");
    if (outcome.status === "succeeded") {
      expect(outcome.replyText).toBe("Checked inbox.");
      expect(outcome.threadId).toBe("thread-direct");
    }
    expect(observedInitiator).toEqual(proactiveInitiator("bot-1"));
    expect(observedBarrierDuringTurn).toBe("automation:check-in-1");
    expect(
      (await store.getLatestForOwner("u1", "bot-1"))?.wait_barrier,
    ).toBeNull();
    expect(busySignals).toEqual([true, false]);
  });

  test("skips missing channel/paused bot and captures HeadlessToolSuspension as waiting", async () => {
    let called = false;
    const runner = createAutomationRunner({
      runTurn: async () => {
        called = true;
        throw new HeadlessToolSuspension("Waiting for approval", {
          kind: "approval",
          approvalId: "appr-1",
          toolName: "send_email",
          continuation: {},
        });
      },
      channelLookup: {
        async findDirectChannel(ownerUserId) {
          return ownerUserId === "u-present"
            ? { id: "c1", threadId: "t1" }
            : null;
        },
      },
      isBotPausedFn: async (_owner, botId) => botId === "paused-bot",
    });

    const missing = await runner.executeTurn({
      initiator: "routine",
      ownerUserId: "u-gone",
      botId: "bot-1",
      channelId: "c-gone",
      prompt: "Run",
      readOnly: false,
    });
    expect(missing).toEqual({
      status: "skipped",
      reason: "the channel is gone",
    });
    expect(called).toBe(false);

    const paused = await runner.executeTurn({
      initiator: "routine",
      ownerUserId: "u-present",
      botId: "paused-bot",
      channelId: "c1",
      prompt: "Run",
      readOnly: false,
    });
    expect(paused.status).toBe("skipped");
    expect(called).toBe(false);

    const waiting = await runner.executeTurn({
      initiator: "trigger",
      ownerUserId: "u-present",
      botId: "active-bot",
      channelId: "c1",
      prompt: "Send email",
      readOnly: false,
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status === "waiting") {
      expect(waiting.message).toBe("Waiting for approval");
      expect(waiting.suspension).toBeInstanceOf(HeadlessToolSuspension);
    }
  });
});

describe("A11 characterization: cron + webhook trigger enqueueing & proactive guardrails", () => {
  test("enqueueAutomationTrigger routes cron and webhook/github/slack/email onto work_items idempotently", async () => {
    const queue = makeInMemoryWorkQueue();

    const cronFirst = await enqueueAutomationTrigger(queue, {
      kind: "cron",
      dedupeKey: "routine_1:2026-12-26T09:00Z",
      targetId: "routine_1",
      runId: "run_cron_1",
      ownerUserId: "u1",
      botId: "bot-1",
      channelId: "chan-1",
    });
    expect(cronFirst).toEqual({
      queued: true,
      workKind: ROUTINE_WORK_KIND,
      key: "routine_1:2026-12-26T09:00Z",
    });

    // Idempotent duplicate cron stamp is deduplicated.
    const cronDup = await enqueueAutomationTrigger(queue, {
      kind: "cron",
      dedupeKey: "routine_1:2026-12-26T09:00Z",
      targetId: "routine_1",
      runId: "run_cron_1",
      ownerUserId: "u1",
      botId: "bot-1",
      channelId: "chan-1",
    });
    expect(cronDup.queued).toBe(false);

    for (const kind of ["webhook", "github", "slack", "email"] as const) {
      const res = await enqueueAutomationTrigger(queue, {
        kind,
        dedupeKey: `${kind}:evt-1`,
        targetId: "resp_1",
        runId: `run_${kind}_1`,
        ownerUserId: "u1",
        botId: "bot-1",
        channelId: "chan-1",
      });
      expect(res.queued).toBe(true);
      expect(res.workKind).toBe(RESPONSIBILITY_WORK_KIND);
    }
    expect(queue.items.size).toBe(5);
  });

  test("proactive read-only guardrails fail closed on writes, mid-run revocations, and scope errors", async () => {
    let connected = new Set(["gmail"]);
    const scope = createCheckInScope({
      catalogue: {
        async listServers() {
          return [
            {
              id: "gmail",
              title: "Gmail",
              ownCredential: true,
              tools: [
                { ref: "gmail/list_messages", labelledRead: true },
                { ref: "gmail/send_email", labelledRead: false },
              ],
            },
          ];
        },
      },
      ownConnections: async () => connected,
    });

    let writeExecuted = false;
    const rawTools: GrantedTool[] = [
      {
        ref: "gmail/list_messages",
        name: "mcp__gmail__list_messages",
        description: "List messages",
        parameters: { type: "object", properties: {} },
        execute: async () => "messages",
      },
      {
        ref: "gmail/send_email",
        name: "mcp__gmail__send_email",
        description: "Send email",
        parameters: { type: "object", properties: {} },
        execute: async () => {
          writeExecuted = true;
          return "sent";
        },
      },
    ];

    const initiator = proactiveInitiator("run-99");
    const restricted = restrictToolsForRun(
      initiator,
      "u1",
      async () => rawTools,
      scope,
    );
    const offered = await restricted("bot-1");
    expect(offered.map((t) => t.ref)).toEqual(["gmail/list_messages"]);
    expect(await offered[0]?.execute({})).toBe("messages");

    // Mid-run revocation must refuse the next call fail-closed.
    connected = new Set();
    const afterRevoke = await offered[0]?.execute({});
    expect(String(afterRevoke)).toContain("not available during a check-in");
    expect(writeExecuted).toBe(false);

    // Coordination tools are stripped for proactive runs.
    const coord = restrictCoordinationForRun(initiator, async () => ["ask"]);
    expect(await coord()).toEqual([]);

    // Callback door allows own reads, refuses writes, and fails closed if scope throws.
    for (const ownName of PROACTIVE_OWN_READS) {
      expect(
        await guardProactiveCallback(
          { name: ownName, botId: "bot-1", actorId: "u1", initiator },
          scope,
        ),
      ).toBeNull();
    }
    const refusedWrite = await guardProactiveCallback(
      { name: "gmail/send_email", botId: "bot-1", actorId: "u1", initiator },
      scope,
    );
    expect(refusedWrite?.isError).toBe(true);

    const refusedOnError = await guardProactiveCallback(
      { name: "gmail/list_messages", botId: "bot-1", actorId: "u1", initiator },
      async () => {
        throw new Error("catalogue offline");
      },
    );
    expect(refusedOnError?.isError).toBe(true);
  });
});
