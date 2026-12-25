import { describe, expect, test } from "bun:test";
import { createAssistantMessageEventStream } from "@mariozechner/pi-ai";
import {
  BotDockStateSchema,
  CreateBotGoalInputSchema,
  PatchBotGoalInputSchema,
  SubagentDockItemSchema,
  TodoItemSchema,
} from "@openbot/shared/bot-dock";
import { readToolName } from "@openbot/shared/tool-name";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { Hono } from "hono";
import type { AppVariables } from "../../src/app";
import { createArtifactRoutes } from "../../src/artifacts/routes";
import type { ArtifactStore } from "../../src/artifacts/store";
import {
  buildGoalJudgePrompt,
  createBotDockRoutes,
  createBotGoalController,
  createGoalContinuationService,
  normalizeTodos,
  parseGoalJudgeVerdict,
  TodoValidationError,
} from "../../src/bot-dock";
import { createAgUiEventNormalizer } from "../../src/chat/ag-ui-normalizer";
import { createChatRoutes } from "../../src/chat/routes";
import { runChannelTurn } from "../../src/chat/runner";
import { type ChatStore, RunAlreadyActiveError } from "../../src/chat/store";
import { InMemoryRunHub } from "../../src/chat/stream-bus";
import {
  createStartBotGoalTool,
  START_BOT_GOAL_TOOL,
} from "../../src/runtime/goal-tool";
import {
  createDelegateSubagentTool,
  filterToolsForSubagent,
} from "../../src/runtime/subagent-tool";
import { createTodoListTool } from "../../src/runtime/todo-tool";
import {
  createInMemoryBotGoalsStore,
  createInMemoryBotTodosStore,
} from "../helpers/bot-dock-stores";

const CSRF_HEADERS = {
  "Content-Type": "application/json",
  "X-BotOS-Chat": "1",
};

describe("shared/bot-dock schemas", () => {
  test("validates TodoItem, SubagentDockItem, CreateBotGoalInput, PatchBotGoalInput, and BotDockState", () => {
    expect(
      TodoItemSchema.parse({
        id: "t-1",
        content: "Draft quarterly summary",
        status: "in_progress",
      }),
    ).toEqual({
      id: "t-1",
      content: "Draft quarterly summary",
      status: "in_progress",
    });

    expect(
      SubagentDockItemSchema.parse({
        id: "sub-1",
        toolCallId: "tc-1",
        role: "Researcher",
        mode: "research",
        goal: "Check competitor pricing",
        status: "running",
        startedAt: Date.now(),
        updatedAt: Date.now(),
      }).status,
    ).toBe("running");

    expect(
      CreateBotGoalInputSchema.parse({
        title: "Ship v2 launch checklist",
        maxTurns: 8,
      }),
    ).toMatchObject({
      title: "Ship v2 launch checklist",
      maxTurns: 8,
    });

    expect(
      PatchBotGoalInputSchema.parse({ action: "goal.resume", maxTurns: 12 }),
    ).toEqual({ action: "goal.resume", maxTurns: 12 });

    expect(
      BotDockStateSchema.parse({
        botId: "bot-1",
        goal: null,
        todos: [],
        revision: 0,
      }),
    ).toEqual({
      botId: "bot-1",
      goal: null,
      todos: [],
      revision: 0,
    });
  });
});

describe("todo_list Pi tool, partial merge, secret redaction, and two-user isolation (B1, M5, M6)", () => {
  test("writes, partial-merges without clobbering, reads, redacts secrets, and isolates two users sharing a Bot", async () => {
    const store = createInMemoryBotTodosStore();
    const toolUser1 = createTodoListTool({
      store,
      orgId: "default",
      userId: "user-1",
      botId: "shared-bot",
    });
    const toolUser2 = createTodoListTool({
      store,
      orgId: "default",
      userId: "user-2",
      botId: "shared-bot",
    });

    const emitted: Array<{ name: string; value: unknown }> = [];
    const emitCustomEvent = (name: string, value: unknown) => {
      emitted.push({ name, value });
    };

    // 1. User 1 writes initial list (with an accidental secret that must be redacted)
    const writeRes = (await toolUser1.execute(
      {
        todos: [
          {
            id: "1",
            content: "Check token sk-proj-1234567890abcdef123456",
            status: "in_progress",
          },
          { id: "2", content: "Write report", status: "pending", parent: "1" },
        ],
      },
      { emitCustomEvent },
    )) as {
      ok: boolean;
      revision: number;
      todos: Array<{
        id: string;
        content: string;
        status: string;
        parent?: string;
      }>;
    };

    expect(writeRes.ok).toBe(true);
    expect(writeRes.revision).toBe(1);
    expect(writeRes.todos[0]?.content).not.toContain(
      "sk-proj-1234567890abcdef123456",
    );
    expect(writeRes.todos[0]?.content).toContain("[REDACTED]");
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.name).toBe("todos.updated");

    // 2. Partial merge: update ONLY `status` on id "2" — preserves existing `content` and `parent`!
    const mergeRes = (await toolUser1.execute(
      {
        merge: true,
        todos: [{ id: "2", status: "completed" }],
      },
      { emitCustomEvent },
    )) as {
      ok: boolean;
      revision: number;
      todos: Array<{
        id: string;
        content: string;
        status: string;
        parent?: string;
      }>;
    };

    expect(mergeRes.ok).toBe(true);
    expect(mergeRes.revision).toBe(2);
    expect(mergeRes.todos.find((t) => t.id === "2")).toEqual({
      id: "2",
      content: "Write report",
      status: "completed",
      parent: "1",
    });

    // 3. User 2 sharing the SAME bot sees an empty list and writes independently (B1)
    const user2Read = (await toolUser2.execute({}, {})) as {
      ok: boolean;
      revision: number;
      todos: unknown[];
    };
    expect(user2Read).toMatchObject({ ok: true, revision: 0, todos: [] });

    await toolUser2.execute(
      {
        todos: [
          { id: "u2-1", content: "User 2 private task", status: "pending" },
        ],
      },
      {},
    );
    const user1AfterUser2 = (await toolUser1.execute({}, {})) as {
      todos: Array<{ id: string }>;
    };
    expect(user1AfterUser2.todos.map((t) => t.id)).toEqual(["1", "2"]);
  });

  test("strips self-parenting, rejects parent cycles, and rejects >256 items", () => {
    const selfStripped = normalizeTodos(
      [],
      [{ id: "a", content: "Self parent", status: "pending", parent: "a" }],
    );
    expect(selfStripped[0]?.parent).toBeUndefined();

    expect(() =>
      normalizeTodos(
        [],
        [
          { id: "a", content: "Node A", status: "pending", parent: "b" },
          { id: "b", content: "Node B", status: "pending", parent: "a" },
        ],
      ),
    ).toThrow(TodoValidationError);

    const tooMany = Array.from({ length: 257 }, (_, i) => ({
      id: `item-${i}`,
      content: `Task ${i}`,
      status: "pending" as const,
    }));
    expect(() => normalizeTodos([], tooMany)).toThrow(TodoValidationError);
  });
});

describe("AG-UI CUSTOM event allowlist (M4)", () => {
  test("forwards ONLY allowlisted dock events from built-in Pi agents and blocks remote/headless custom events", () => {
    const builtInNormalizer = createAgUiEventNormalizer({
      allowBuiltInDockEvents: true,
    });
    expect(
      builtInNormalizer.push({
        type: "CUSTOM",
        name: "subagent.start",
        value: { id: "sub-1" },
      }),
    ).toEqual([
      {
        type: "data-subagent.start",
        data: { id: "sub-1" },
        transient: true,
      },
    ]);

    // Never forward internal headless events even from built-in agents
    expect(
      builtInNormalizer.push({
        type: "CUSTOM",
        name: "openbot.headless.approval",
        value: { secret: true },
      }),
    ).toEqual([]);

    // Never forward ANY custom events from untrusted remote AG-UI agents
    const remoteNormalizer = createAgUiEventNormalizer();
    expect(
      remoteNormalizer.push({
        type: "CUSTOM",
        name: "subagent.start",
        value: { id: "spoofed" },
      }),
    ).toEqual([]);
  });
});

describe("bot dock REST routes (/api/bots/:botId/dock & /goal)", () => {
  function buildTestApp(allowedBots = new Set(["bot-1"])) {
    const todosStore = createInMemoryBotTodosStore();
    const goalsStore = createInMemoryBotGoalsStore();
    const updates: Array<{ userId: string; botId: string; status: string }> =
      [];

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/bots",
      createBotDockRoutes({
        requireUser: async (c, next) => {
          const userId = c.req.header("X-Test-User") ?? "user-1";
          c.set("actor", {
            id: userId,
            name: "Test User",
            email: "test@example.com",
            roles: ["member"],
          });
          await next();
        },
        todosStore,
        goalsStore,
        canAccessBot: async (_actor, botId) => allowedBots.has(botId),
        resolveOrganizationId: () => "org-test",
        onGoalUpdated: (userId, botId, goal) => {
          updates.push({ userId, botId, status: goal.status });
        },
      }),
    );

    return { app, todosStore, goalsStore, updates };
  }

  test("supports GET dock, POST goal, PATCH all 6 control actions, CSRF, 16 KiB cap, and owner isolation", async () => {
    const { app, todosStore, updates } = buildTestApp();

    await todosStore.saveForOwner({
      userId: "user-1",
      orgId: "org-test",
      botId: "bot-1",
      todos: [{ id: "t1", content: "Check metrics", status: "in_progress" }],
    });

    const initialRes = await app.request("/api/bots/bot-1/dock");
    expect(initialRes.status).toBe(200);
    expect(await initialRes.json()).toMatchObject({
      botId: "bot-1",
      goal: null,
      revision: 1,
    });

    expect((await app.request("/api/bots/other-bot/dock")).status).toBe(404);

    expect(
      (
        await app.request("/api/bots/bot-1/goal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "No CSRF" }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await app.request("/api/bots/bot-1/goal", {
          method: "POST",
          headers: CSRF_HEADERS,
          body: JSON.stringify({ title: "x".repeat(20_000) }),
        })
      ).status,
    ).toBe(413);

    const createRes = await app.request("/api/bots/bot-1/goal", {
      method: "POST",
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        title: "Audit Q4 invoices",
        maxTurns: 6,
        contract: { outcome: "All discrepancies listed" },
      }),
    });
    expect(createRes.status).toBe(201);

    const pauseRes = await app.request("/api/bots/bot-1/goal", {
      method: "PATCH",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ action: "goal.pause", reason: "Checking" }),
    });
    expect(
      ((await pauseRes.json()) as { goal: { status: string } }).goal.status,
    ).toBe("paused");

    const resumeRes = await app.request("/api/bots/bot-1/goal", {
      method: "PATCH",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ action: "goal.resume", maxTurns: 10 }),
    });
    expect(await resumeRes.json()).toMatchObject({
      goal: { status: "active", max_turns: 10 },
    });

    const addSubRes = await app.request("/api/bots/bot-1/goal", {
      method: "PATCH",
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        action: "subgoal.add",
        text: "Verify Stripe payouts",
      }),
    });
    expect(
      ((await addSubRes.json()) as { goal: { subgoals: string[] } }).goal
        .subgoals,
    ).toEqual(["Verify Stripe payouts"]);

    const remSubRes = await app.request("/api/bots/bot-1/goal", {
      method: "PATCH",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ action: "subgoal.remove", index: 0 }),
    });
    expect(
      ((await remSubRes.json()) as { goal: { subgoals: string[] } }).goal
        .subgoals,
    ).toEqual([]);

    const unwaitRes = await app.request("/api/bots/bot-1/goal", {
      method: "PATCH",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ action: "goal.unwait" }),
    });
    expect(
      ((await unwaitRes.json()) as { goal: { wait_barrier: unknown } }).goal
        .wait_barrier,
    ).toBeNull();

    const clearRes = await app.request("/api/bots/bot-1/goal", {
      method: "PATCH",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ action: "goal.clear" }),
    });
    expect(
      ((await clearRes.json()) as { goal: { status: string } }).goal.status,
    ).toBe("cleared");

    expect(updates.length).toBeGreaterThanOrEqual(7);
  });
});

describe("BotGoalController & strict judge parsing (M1, M2, M3, M5)", () => {
  test("parseGoalJudgeVerdict throws on invalid/missing JSON and buildGoalJudgePrompt fences untrusted tail", () => {
    expect(() => parseGoalJudgeVerdict("")).toThrow();
    expect(() => parseGoalJudgeVerdict("not json")).toThrow();
    expect(() =>
      parseGoalJudgeVerdict('{"verdict":"invalid","reason":"nope"}'),
    ).toThrow();

    const parsed = parseGoalJudgeVerdict(
      '{"verdict":"done","reason":"Finished with key sk-proj-1234567890abcdef123456"}',
    );
    expect(parsed.verdict).toBe("done");
    expect(parsed.reason).not.toContain("sk-proj-1234567890abcdef123456");

    const longHead = "A".repeat(5000);
    const tailMarker = "FINAL_TAIL_CONCLUSION_42";
    const prompt = buildGoalJudgePrompt(
      {
        id: "g1",
        title: "Ship release",
        status: "active",
        turns_used: 1,
        max_turns: 5,
        last_verdict: null,
        last_reason: "",
        paused_reason: null,
        contract: {
          outcome: "Release shipped",
          verification: "Tests green",
          constraints: "No downtime",
          boundaries: "Staging only",
          stop_when: "CI green",
        },
        subgoals: ["Check changelog"],
        gate: null,
        wait_barrier: null,
      },
      `${longHead}\n${tailMarker}`,
    );
    expect(prompt).toContain("<assistant_output>");
    expect(prompt).toContain(tailMarker);
    expect(prompt).toContain("Check changelog");
    expect(prompt).toContain("No downtime");
    expect(prompt).toContain("Staging only");
  });

  test("wait preserves turns_used, CAS prevents stale continue, 3 judge errors retry then auto-pause, and continuationMessage is neutral", async () => {
    const goalsStore = createInMemoryBotGoalsStore();
    const escalations: Array<{ verdict: "done" | "blocked"; reason: string }> =
      [];
    let judgeCalls = 0;
    let judgeBehavior: () => Promise<{
      verdict: "done" | "blocked" | "continue" | "wait";
      reason: string;
    }> = async () => ({
      verdict: "continue",
      reason: "INJECTED_DIRECTIVE_DO_NOT_ECHO",
    });

    const controller = createBotGoalController({
      goalsStore,
      judge: () => {
        judgeCalls += 1;
        return judgeBehavior();
      },
      onGoalEscalate: (event) => escalations.push(event),
    });

    await goalsStore.createForOwner({
      userId: "user-1",
      orgId: "org-1",
      botId: "bot-1",
      goal: { title: "Reconcile vendor bills", maxTurns: 10 },
    });

    // 1. Wait barrier does NOT increment turns_used (M2) and skips judge
    const waitRes = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Delegated invoice scan",
      hasActiveSubagents: true,
    });
    expect(waitRes.shouldContinue).toBe(false);
    expect(waitRes.goal?.turns_used).toBe(0);
    expect(waitRes.goal?.wait_barrier?.type).toBe("session");
    expect(judgeCalls).toBe(0);

    // 2. Continue verdict lifts wait barrier and emits neutral continuationMessage (never echoing raw judged.reason)
    const contRes = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Checked January invoices.",
    });
    expect(contRes.shouldContinue).toBe(true);
    expect(contRes.goal?.turns_used).toBe(1);
    expect(contRes.goal?.wait_barrier).toBeNull();
    expect(contRes.continuationMessage).toContain(
      "[Continuing toward your standing goal]",
    );
    expect(contRes.continuationMessage).not.toContain(
      "INJECTED_DIRECTIVE_DO_NOT_ECHO",
    );

    // 3. Judge errors #1 and #2 retry (`shouldContinue: true`) instead of stalling; #3 auto-pauses (M2)
    judgeBehavior = async () => {
      throw new Error("Upstream timeout");
    };
    const err1 = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Turn 2",
    });
    expect(err1.shouldContinue).toBe(true);
    expect(err1.goal?.status).toBe("active");

    const err2 = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Turn 3",
    });
    expect(err2.shouldContinue).toBe(true);
    expect(err2.goal?.status).toBe("active");

    const err3 = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Turn 4",
    });
    expect(err3.shouldContinue).toBe(false);
    expect(err3.goal?.status).toBe("paused");
    expect(err3.goal?.paused_reason).toContain("3 consecutive judge errors");
    expect(escalations).toHaveLength(1);

    // 4. CAS guard (M1): if goal is paused mid-judge, evaluateTurn must NOT continue
    await goalsStore.patchForOwner("user-1", "bot-1", {
      action: "goal.resume",
    });
    judgeBehavior = async () => {
      await goalsStore.patchForOwner("user-1", "bot-1", {
        action: "goal.pause",
        reason: "User clicked pause",
      });
      return { verdict: "continue", reason: "Keep going" };
    };
    const raced = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Turn 5",
    });
    expect(raced.shouldContinue).toBe(false);
    expect(raced.goal).toBeNull();

    // 5. Budget exhausted checked BEFORE calling judge (M2)
    const callsBeforeBudget = judgeCalls;
    await goalsStore.createForOwner({
      userId: "user-1",
      orgId: "org-1",
      botId: "bot-1",
      goal: { title: "One-turn budget", maxTurns: 1 },
    });
    const budgetRes = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Turn 1",
    });
    expect(budgetRes.shouldContinue).toBe(false);
    expect(budgetRes.goal?.status).toBe("paused");
    expect(budgetRes.goal?.paused_reason).toBe("budget used");
    expect(judgeCalls).toBe(callsBeforeBudget);
  });
});

describe("delegate_subagent approval suspension & secret redaction (B3, M5)", () => {
  test("intercepts HeadlessToolSuspension, calls onApprovalSuspended, and aborts child immediately", async () => {
    let suspended = false;
    const tool = createDelegateSubagentTool({
      parentAgentId: "bot-1",
      model: {
        id: "test-model",
        name: "Test",
        api: "openai-responses",
        provider: "openai",
        baseUrl: "http://localhost",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 4096,
      },
      parentTools: [
        {
          name: "mcp__gmail__send_email",
          description: "Send an email",
          parameters: { type: "object", properties: {} },
          execute: async () => {
            throw new HeadlessToolSuspension("Needs approval", {
              kind: "approval",
              requestId: "apr-123",
              toolCallId: "tc-1",
            });
          },
        },
      ],
      onApprovalSuspended: () => {
        suspended = true;
      },
      streamFn: () => {
        const stream = createAssistantMessageEventStream();
        const msg = {
          role: "assistant" as const,
          content: [
            {
              type: "toolCall" as const,
              id: "tc-1",
              name: "mcp__gmail__send_email",
              arguments: {},
            },
          ],
          api: "openai-responses" as const,
          provider: "openai",
          model: "test-model",
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          },
          stopReason: "toolUse" as const,
          timestamp: Date.now(),
        };
        queueMicrotask(() => {
          stream.push({ type: "start", partial: { ...msg, content: [] } });
          stream.push({ type: "done", reason: "toolUse", message: msg });
          stream.end(msg);
        });
        return stream;
      },
    });

    const emitted: Array<{ name: string; value: unknown }> = [];
    const res = (await tool.execute(
      {
        role: "Mailer",
        task: "Send with sk-proj-1234567890abcdef123456",
        mode: "worker",
      },
      {
        emitCustomEvent: (name, value) => emitted.push({ name, value }),
      },
    )) as { status: string; exitReason: string };

    expect(suspended).toBe(true);
    expect(res.status).toBe("interrupted");
    expect(res.exitReason).toBe("aborted");
    const startEvent = emitted.find((e) => e.name === "subagent.start")
      ?.value as { goal?: string } | undefined;
    expect(startEvent?.goal).not.toContain("sk-proj-1234567890abcdef123456");
    expect(startEvent?.goal).toContain("[REDACTED]");
  });
});

describe("goal continuation service & BYO dock event gating (B2, B3, M1-M4)", () => {
  test("publishes { botId, goal }, notifies channel activity, preempts autonomous runs, and fails closed on DB error", async () => {
    const goalsStore = createInMemoryBotGoalsStore();
    await goalsStore.createForOwner({
      userId: "user-1",
      orgId: "default",
      botId: "bot-1",
      goal: { title: "Complete audit", max_turns: 5 },
    });

    const streamBus = new InMemoryRunHub();
    const activities: Array<{ channelId: string; busy: boolean }> = [];
    const finishedRuns: Array<{ id: string; status: string }> = [];
    const launchedRuns: string[] = [];
    let failNextAppend = false;
    let runSeq = 0;

    const fakeStore = {
      startRun: async ({ threadId, agentId, actorUserId, workerId }) => {
        runSeq += 1;
        return {
          id: `run-${runSeq}`,
          threadId,
          agentId,
          actorUserId: actorUserId ?? null,
          workerId,
          heartbeatAt: new Date(),
          status: "running" as const,
          error: null,
          startedAt: new Date(),
          finishedAt: null,
        };
      },
      getActiveRun: async () => ({
        id: "waiting-run",
        threadId: "thread-1",
        agentId: "bot-1",
        actorUserId: "user-1",
        workerId: "w-1",
        heartbeatAt: new Date(),
        // M2: waiting_input must NOT block continuation as a preempting user message.
        status: "waiting_input" as const,
        error: null,
        startedAt: new Date(),
        finishedAt: null,
      }),
      appendMessage: async () => {
        if (failNextAppend) throw new Error("DB write failed");
        return {
          id: "msg-1",
          threadId: "thread-1",
          runId: "run-1",
          seq: 1,
          role: "user" as const,
          parts: [],
          createdAt: new Date(),
        };
      },
      listMessages: async () => [],
      finishRunCas: async (id: string, status: string) => {
        finishedRuns.push({ id, status });
        return null;
      },
    } as unknown as ChatStore;

    let publishGoalFn: (
      userId: string,
      botId: string,
      goal: import("@openbot/shared/bot-dock").GoalSnapshot,
    ) => void = () => {};

    const controller = createBotGoalController({
      goalsStore,
      judge: async () => ({ verdict: "continue", reason: "Keep going" }),
      onGoalUpdated: (u, b, g) => publishGoalFn(u, b, g),
    });

    let resolveTurn: (() => void) | null = null;
    const service = createGoalContinuationService({
      chatStore: fakeStore,
      streamBus,
      workerId: "w-1",
      goalController: controller,
      getChatRunnerDeps: () => ({
        store: fakeStore,
        streamBus,
        resolveExecution: async () => ({
          kind: "chunks" as const,
          stream: (async function* () {})(),
        }),
      }),
      notifyChannelActivity: ({ channelId, busy }) => {
        activities.push({ channelId, busy });
      },
      runTurnFn: async (_ctx, input) => {
        launchedRuns.push(input.runId);
        await new Promise<void>((resolve) => {
          resolveTurn = resolve;
        });
        return {
          runId: input.runId,
          status: "completed",
          assistantMessageId: null,
          parts: [],
          error: null,
        };
      },
    });
    publishGoalFn = service.publishGoalUpdated;

    // B3: publishGoalUpdated emits { botId, goal } envelope on active stream
    service.rememberThread("user-1", "bot-1", "thread-1", "chan-1");
    streamBus.registerRun("thread-1", "live-run-1");
    const receivedChunks: unknown[] = [];
    streamBus.subscribeWithReplay("thread-1", (env) =>
      receivedChunks.push(env.chunk),
    );
    const latestGoal = await goalsStore.getLatestForOwner("user-1", "bot-1");
    if (!latestGoal) throw new Error("Expected goal");
    service.publishGoalUpdated("user-1", "bot-1", latestGoal);
    expect(receivedChunks).toEqual([
      {
        type: "data-goal.updated",
        data: { botId: "bot-1", goal: latestGoal },
        transient: true,
      },
    ]);
    streamBus.finish("thread-1", "live-run-1", "completed");

    // B2 + M2: handleTurnComplete launches continuation even when getActiveRun returns waiting_input,
    // notifies CHANNEL_ACTIVITY_TOPIC, and allows user preemption.
    await service.handleTurnComplete({
      ctx: {
        kind: "chat",
        threadId: "thread-1",
        channelId: "chan-1",
        agentId: "bot-1",
        actorUserId: "user-1",
        initiator: { kind: "person" },
      },
      runId: "live-run-1",
      status: "completed",
      assistantMessageId: "m-1",
      parts: [],
      assistantText: "Step 1 done.",
      error: null,
    });
    expect(launchedRuns).toEqual(["run-1"]);
    expect(service.isAutonomousContinuation("thread-1", "run-1")).toBe(true);
    expect(activities.some((a) => a.channelId === "chan-1" && a.busy)).toBe(
      true,
    );

    // Cross-user preemption must be rejected (Fix 2).
    const crossUserPreempt = await service.preemptAutonomousContinuation(
      "thread-1",
      "user-other",
    );
    expect(crossUserPreempt).toBe(false);
    expect(service.isAutonomousContinuation("thread-1", "run-1")).toBe(true);

    const preempted = await service.preemptAutonomousContinuation(
      "thread-1",
      "user-1",
    );
    expect(preempted).toBe(true);
    expect(service.isAutonomousContinuation("thread-1")).toBe(false);
    expect(
      finishedRuns.some((r) => r.id === "run-1" && r.status === "stopped"),
    ).toBe(true);
    resolveTurn?.();

    // M4: DB failure during appendMessage fails closed and never launches runTurnFn.
    failNextAppend = true;
    await service.kickoffIfIdle("user-1", "bot-1", latestGoal);
    expect(launchedRuns).toEqual(["run-1"]);
    expect(
      finishedRuns.some((r) => r.id === "run-2" && r.status === "failed"),
    ).toBe(true);
  });

  test("Fixes 3-5: ignores background/group turns, never leaks channelId across threads, and closes DB-setup preemption window", async () => {
    const goalsStore = createInMemoryBotGoalsStore();
    await goalsStore.createForOwner({
      userId: "user-1",
      orgId: "default",
      botId: "bot-1",
      goal: { title: "Audit safely", max_turns: 5 },
    });

    const streamBus = new InMemoryRunHub();
    const activities: Array<{ channelId: string; busy: boolean }> = [];
    const launchedRuns: string[] = [];
    const finishedRuns: Array<{ id: string; status: string }> = [];
    let judgeCalls = 0;
    let runSeq = 0;
    let pauseAppend: (() => void) | null = null;
    let appendEntered: (() => void) | null = null;
    const appendEnteredPromise = new Promise<void>((resolve) => {
      appendEntered = resolve;
    });

    const fakeStore = {
      resolveThreadAccess: async (_actorId: string, threadId: string) => {
        if (threadId === "thread-2") {
          return {
            channelId: "chan-2",
            threadId: "thread-2",
            agentIds: ["bot-1"],
          };
        }
        if (threadId === "thread-group") {
          return {
            channelId: "chan-group",
            threadId: "thread-group",
            agentIds: ["bot-1", "bot-2"],
          };
        }
        return {
          channelId: "chan-1",
          threadId: "thread-1",
          agentIds: ["bot-1"],
        };
      },
      startRun: async ({ threadId, agentId, actorUserId, workerId }) => {
        runSeq += 1;
        return {
          id: `run-${runSeq}`,
          threadId,
          agentId,
          actorUserId: actorUserId ?? null,
          workerId,
          heartbeatAt: new Date(),
          status: "running" as const,
          error: null,
          startedAt: new Date(),
          finishedAt: null,
        };
      },
      getActiveRun: async () => null,
      appendMessage: async () => {
        appendEntered?.();
        await new Promise<void>((resolve) => {
          pauseAppend = resolve;
        });
        return {
          id: "msg-1",
          threadId: "thread-2",
          runId: "run-1",
          seq: 1,
          role: "user" as const,
          parts: [],
          createdAt: new Date(),
        };
      },
      listMessages: async () => [],
      finishRunCas: async (id: string, status: string) => {
        finishedRuns.push({ id, status });
        return null;
      },
    } as unknown as ChatStore;

    const controller = createBotGoalController({
      goalsStore,
      judge: async () => {
        judgeCalls += 1;
        return { verdict: "continue", reason: "Continue" };
      },
    });

    const service = createGoalContinuationService({
      chatStore: fakeStore,
      streamBus,
      workerId: "w-1",
      goalController: controller,
      getChatRunnerDeps: () => ({
        store: fakeStore,
        streamBus,
        resolveExecution: async () => ({
          kind: "chunks" as const,
          stream: (async function* () {})(),
        }),
      }),
      notifyChannelActivity: ({ channelId, busy }) => {
        activities.push({ channelId, busy });
      },
      runTurnFn: async (_ctx, input) => {
        launchedRuns.push(input.runId);
        return {
          runId: input.runId,
          status: "completed",
          assistantMessageId: null,
          parts: [],
          error: null,
        };
      },
    });

    // Fix 3: Background routine tasks & group approval resumes must NOT evaluate goals.
    await service.handleTurnComplete({
      ctx: {
        kind: "routine",
        routineId: "task-1",
        threadId: "thread-1",
        agentId: "bot-1",
        actorUserId: "user-1",
        initiator: { kind: "routine", id: "task-1" },
      },
      runId: "r-task",
      status: "completed",
      assistantMessageId: null,
      parts: [],
      assistantText: "Background task done",
      error: null,
    });
    await service.handleTurnComplete({
      ctx: {
        kind: "approval_resume",
        approvalId: "apr-1",
        resumedToolCallId: "tc-1",
        threadId: "thread-group",
        groupId: "grp-1",
        agentId: "bot-1",
        actorUserId: "user-1",
        initiator: { kind: "person" },
      },
      runId: "r-group",
      status: "completed",
      assistantMessageId: null,
      parts: [],
      assistantText: "Group resume done",
      error: null,
    });
    expect(judgeCalls).toBe(0);

    // Fix 4 + Fix 5: Remember thread-1/chan-1, then complete on thread-2 (no explicit channelId).
    // Preempt while appendMessage is still in flight — must resolve chan-2 (not chan-1)
    // and abort before launching runTurnFn.
    service.rememberThread("user-1", "bot-1", "thread-1", "chan-1");
    const completionPromise = service.handleTurnComplete({
      ctx: {
        kind: "chat",
        threadId: "thread-2",
        agentId: "bot-1",
        actorUserId: "user-1",
        initiator: { kind: "person" },
      },
      runId: "r-chat-2",
      status: "completed",
      assistantMessageId: null,
      parts: [],
      assistantText: "Step on thread 2",
      error: null,
    });

    await appendEnteredPromise;
    // Active continuation is already registered BEFORE appendMessage finishes!
    expect(service.isAutonomousContinuation("thread-2", "run-1")).toBe(true);
    const preempted = await service.preemptAutonomousContinuation(
      "thread-2",
      "user-1",
    );
    expect(preempted).toBe(true);
    pauseAppend?.();
    await completionPromise;

    expect(launchedRuns).toEqual([]);
    expect(
      finishedRuns.some((r) => r.id === "run-1" && r.status === "stopped"),
    ).toBe(true);
    expect(activities.every((a) => a.channelId !== "chan-1")).toBe(true);
  });

  test("Fix 6: POST /api/chat/:threadId toolOutput preempts active continuation on RunAlreadyActiveError", async () => {
    const streamBus = new InMemoryRunHub();
    let submitAttempts = 0;
    const preemptCalls: Array<{ threadId: string; actorUserId: string }> = [];

    const fakeStore = {
      resolveThreadAccess: async () => ({
        channelId: "chan-1",
        threadId: "thread-1",
        agentIds: ["bot-1"],
      }),
      listMessages: async () => [],
      submitToolOutputCas: async () => {
        submitAttempts += 1;
        if (submitAttempts === 1) {
          throw new RunAlreadyActiveError("thread-1");
        }
        return {
          run: {
            id: "resumed-run-1",
            threadId: "thread-1",
            agentId: "bot-1",
            actorUserId: "user-1",
            workerId: "w-1",
            heartbeatAt: new Date(),
            status: "running" as const,
            error: null,
            startedAt: new Date(),
            finishedAt: null,
          },
          messageId: "m-1",
        };
      },
    } as unknown as ChatStore;

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/chat",
      createChatRoutes({
        requireUser: async (c, next) => {
          c.set("actor", {
            id: "user-1",
            email: "u@example.com",
            name: "User",
            roles: ["member"],
          });
          await next();
        },
        store: fakeStore,
        streamBus,
        workerId: "w-1",
        runner: {
          store: fakeStore,
          streamBus,
          resolveExecution: async () => ({
            kind: "chunks" as const,
            stream: (async function* () {})(),
          }),
        },
        launchTurn: (_ctx, input) => {
          streamBus.finish("thread-1", input.runId, "completed");
        },
        preemptActiveRun: async (threadId, actorUserId) => {
          preemptCalls.push({ threadId, actorUserId });
          return true;
        },
      }),
    );

    const res = await app.request("/api/chat/thread-1", {
      method: "POST",
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        toolOutput: {
          runId: "waiting-run-1",
          toolCallId: "tc-ask-1",
          output: { approved: true },
        },
      }),
    });

    expect(res.status).toBe(200);
    expect(submitAttempts).toBe(2);
    expect(preemptCalls).toEqual([
      { threadId: "thread-1", actorUserId: "user-1" },
    ]);
  });

  test("M1: runChannelTurn blocks dock custom events unless allowBuiltInDockEvents is true", async () => {
    const streamBus = new InMemoryRunHub();
    const fakeStore = {
      heartbeatRun: async () => {},
      appendMessage: async () => ({
        id: "m-1",
        threadId: "t-byo",
        runId: "r-byo",
        seq: 1,
        role: "assistant" as const,
        parts: [],
        createdAt: new Date(),
      }),
      finishRunCas: async () => null,
    } as unknown as ChatStore;

    const chunks: Array<{ type: string }> = [];
    streamBus.registerRun("t-byo", "r-byo");
    streamBus.subscribeWithReplay("t-byo", (env) => chunks.push(env.chunk));

    await runChannelTurn(
      {
        kind: "chat",
        threadId: "t-byo",
        agentId: "bot-byo",
        actorUserId: "user-1",
        initiator: { kind: "person" },
      },
      { runId: "r-byo", workerId: "w-1", messages: [] },
      {
        store: fakeStore,
        streamBus,
        resolveExecution: async () => ({
          kind: "ag_ui_events",
          allowBuiltInDockEvents: false,
          events: (async function* () {
            yield {
              type: "CUSTOM",
              name: "goal.updated",
              value: { botId: "bot-byo", goal: null },
            };
            yield { type: "RUN_FINISHED", outcome: "success" };
          })(),
        }),
      },
    );

    expect(chunks.some((c) => c.type === "data-goal.updated")).toBe(false);
  });
});

describe("start_bot_goal Pi tool & Goal Crafting (smart goal crafting)", () => {
  test("creates a full goal contract, calls onGoalUpdated, emits goal.updated custom event, and is forbidden in sub-agents", async () => {
    const goalsStore = createInMemoryBotGoalsStore();
    const updatedCalls: Array<{
      userId: string;
      botId: string;
      title: string;
    }> = [];
    const customEvents: Array<{ name: string; value: unknown }> = [];

    const tool = createStartBotGoalTool({
      store: goalsStore,
      orgId: "default",
      userId: "user-1",
      botId: "bot-1",
      onGoalUpdated: (userId, botId, goal) => {
        updatedCalls.push({ userId, botId, title: goal.title });
      },
    });

    // Must be stripped from sub-agents in both research and worker modes.
    expect(filterToolsForSubagent([tool], "research")).toHaveLength(0);
    expect(
      filterToolsForSubagent([tool], "worker", {
        hasApprovalSuspensionHandler: true,
      }),
    ).toHaveLength(0);
    expect(tool.name).toBe(START_BOT_GOAL_TOOL);

    // Friendly tool labels in shared/tool-name.ts.
    expect(readToolName(START_BOT_GOAL_TOOL, true).label).toBe(
      "Starting a goal",
    );
    expect(readToolName(START_BOT_GOAL_TOOL, false).label).toBe(
      "Started a goal",
    );

    const result = (await tool.execute(
      {
        title: "LiveAct MVP in Sandbox",
        outcome: "Working prototype deployed in sandbox with live preview URL",
        verification: "bun test passes and preview renders cleanly",
        constraints: "Zero new external dependencies",
        boundaries: "Do not modify production database",
        stop_when: "Preview URL responds 200 and tests pass",
        subgoals: ["Scaffold app", "Verify tests", "Deploy sandbox"],
        maxTurns: 12,
      },
      {
        emitCustomEvent: (name, value) => {
          customEvents.push({ name, value });
        },
      },
    )) as {
      ok: boolean;
      goal?: import("@openbot/shared/bot-dock").GoalSnapshot;
    };

    expect(result.ok).toBe(true);
    expect(result.goal?.title).toBe("LiveAct MVP in Sandbox");
    expect(result.goal?.max_turns).toBe(12);
    expect(result.goal?.contract).toEqual({
      outcome: "Working prototype deployed in sandbox with live preview URL",
      verification: "bun test passes and preview renders cleanly",
      constraints: "Zero new external dependencies",
      boundaries: "Do not modify production database",
      stop_when: "Preview URL responds 200 and tests pass",
    });
    expect(result.goal?.subgoals).toEqual([
      "Scaffold app",
      "Verify tests",
      "Deploy sandbox",
    ]);
    expect(updatedCalls).toEqual([
      { userId: "user-1", botId: "bot-1", title: "LiveAct MVP in Sandbox" },
    ]);
    expect(customEvents).toEqual([
      {
        name: "goal.updated",
        value: { botId: "bot-1", goal: result.goal },
      },
    ]);
  });

  test("actorAgentResolver only wires goalToolForActor on person-initiated direct chat turns (never routines or groups)", async () => {
    const { createActorAgentResolver } = await import(
      "../../src/agents/agent-resolver"
    );
    let goalToolLookups = 0;
    const resolver = createActorAgentResolver({
      loadAgents: async () => [
        {
          id: "bot-1",
          name: "Bot",
          type: "built_in",
          systemPrompt: "Helpful.",
        },
      ],
      model: { provider: "openai", defaultModel: "gpt-4.1-mini" },
      resolveModelApiKey: async () => "test-key",
      goalToolForActor: (actorId) => (botId) => {
        goalToolLookups += 1;
        return createStartBotGoalTool({
          store: createInMemoryBotGoalsStore(),
          orgId: "default",
          userId: actorId,
          botId,
        });
      },
    });

    const actor = {
      id: "user-1",
      email: "u@example.com",
      name: "User",
      roles: ["member"],
    };

    // Routine turn: must NOT request goalToolForActor
    await resolver.resolveAgentForActor(actor, "bot-1", {
      initiator: { kind: "routine", id: "r-1" },
    });
    expect(goalToolLookups).toBe(0);

    // Group turn: must NOT request goalToolForActor
    await resolver.resolveAgentForActor(actor, "bot-1", {
      initiator: { kind: "person" },
      groupId: "group-1",
    });
    expect(goalToolLookups).toBe(0);

    // Direct person chat turn: receives goalToolForActor
    const directAgent = await resolver.resolveAgentForActor(actor, "bot-1", {
      initiator: { kind: "person" },
    });
    expect(directAgent).toBeTruthy();
  });
});

describe("per-user goal judge identity & artifact browser redirect", () => {
  test("passes { userId, botId } into goal controller judge", async () => {
    const goalsStore = createInMemoryBotGoalsStore();
    await goalsStore.createForOwner({
      userId: "user-42",
      orgId: "default",
      botId: "bot-7",
      goal: { title: "Ship feature", maxTurns: 5 },
    });

    const received: Array<{ userId: string; botId: string }> = [];
    const controller = createBotGoalController({
      goalsStore,
      judge: async ({ userId, botId }) => {
        received.push({ userId, botId });
        return { verdict: "done", reason: "All checks passed." };
      },
    });

    const res = await controller.evaluateTurn({
      userId: "user-42",
      botId: "bot-7",
      assistantText: "Finished and verified.",
    });

    expect(res.goal?.status).toBe("done");
    expect(received).toEqual([{ userId: "user-42", botId: "bot-7" }]);
  });

  test("GET /api/artifacts/:id redirects browser document requests to pinned channel (or /) while keeping JSON for API callers", async () => {
    let pinnedChannelId: string | null = "chan-abc";
    const fakeArtifactStore = {
      getArtifact: async (_scope: unknown, id: string) =>
        id === "art-1"
          ? {
              id: "art-1",
              organizationId: "default",
              ownerUserId: "user-1",
              originChannelId: "chan-abc",
              originBotId: "bot-1",
              kind: "widget",
              title: "Tracker",
              icon: null,
              visibility: "private",
              currentVersion: 1,
              state: {},
              collections: [],
              sourceText: "<h1>hi</h1>",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            }
          : null,
      getPinnedChannelId: async () => pinnedChannelId,
    } as unknown as ArtifactStore;

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/artifacts",
      createArtifactRoutes({
        requireUser: async (c, next) => {
          c.set("actor", {
            id: "user-1",
            email: "u@example.com",
            name: "User",
            roles: ["member"],
          });
          await next();
        },
        store: fakeArtifactStore,
        resolveOrganizationId: () => "default",
        frameSigningSecret: "test-secret",
      }),
    );

    // Browser document navigation -> 302 to /channel/<channelId>
    const browserRes = await app.request("/api/artifacts/art-1", {
      headers: {
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Sec-Fetch-Dest": "document",
      },
    });
    expect(browserRes.status).toBe(302);
    expect(browserRes.headers.get("location")).toBe("/channel/chan-abc");

    // Unpinned artifact -> 302 to /
    pinnedChannelId = null;
    const unpinnedRes = await app.request("/api/artifacts/art-1", {
      headers: {
        Accept: "text/html",
      },
    });
    expect(unpinnedRes.status).toBe(302);
    expect(unpinnedRes.headers.get("location")).toBe("/");

    // API / fetch() caller -> JSON unchanged
    const apiRes = await app.request("/api/artifacts/art-1", {
      headers: { Accept: "application/json" },
    });
    expect(apiRes.status).toBe(200);
    const json = (await apiRes.json()) as { artifact: { id: string } };
    expect(json.artifact.id).toBe("art-1");

    const wildcardRes = await app.request("/api/artifacts/art-1", {
      headers: { Accept: "*/*" },
    });
    expect(wildcardRes.status).toBe(200);
  });

  test("POST /api/chat/:threadId/steer injects live steer message on active Pi run and returns 409 when idle", async () => {
    const streamBus = new InMemoryRunHub();
    const steeredMessages: Array<{
      threadId: string;
      actorUserId: string;
      message: string;
    }> = [];
    let isSteerable = true;

    const fakeStore = {
      resolveThreadAccess: async () => ({
        channelId: "chan-1",
        threadId: "thread-steer-1",
        agentIds: ["bot-1"],
      }),
    } as unknown as ChatStore;

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/chat",
      createChatRoutes({
        requireUser: async (c, next) => {
          c.set("actor", {
            id: "user-1",
            email: "u@example.com",
            name: "User",
            roles: ["member"],
          });
          await next();
        },
        store: fakeStore,
        streamBus,
        workerId: "w-1",
        runner: {
          store: fakeStore,
          streamBus,
          resolveExecution: async () => ({
            kind: "chunks" as const,
            stream: (async function* () {})(),
          }),
        },
        steerActiveRun: (threadId, actorUserId, message) => {
          if (!isSteerable) return false;
          steeredMessages.push({ threadId, actorUserId, message });
          return true;
        },
      }),
    );

    // Missing CSRF header -> 403
    const noCsrf = await app.request("/api/chat/thread-steer-1/steer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Focus on tests" }),
    });
    expect(noCsrf.status).toBe(403);

    // Empty message -> 400
    const emptyRes = await app.request("/api/chat/thread-steer-1/steer", {
      method: "POST",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ message: "   " }),
    });
    expect(emptyRes.status).toBe(400);

    // Active steerable run -> 200 { steered: true }
    const okRes = await app.request("/api/chat/thread-steer-1/steer", {
      method: "POST",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ message: "Skip docs, fix tests first" }),
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ steered: true });
    expect(steeredMessages).toEqual([
      {
        threadId: "thread-steer-1",
        actorUserId: "user-1",
        message: "Skip docs, fix tests first",
      },
    ]);

    // Idle thread -> 409
    isSteerable = false;
    const idleRes = await app.request("/api/chat/thread-steer-1/steer", {
      method: "POST",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ message: "Too late" }),
    });
    expect(idleRes.status).toBe(409);
  });
});
