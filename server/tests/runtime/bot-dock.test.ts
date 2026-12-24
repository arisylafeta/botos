import { describe, expect, test } from "bun:test";
import {
  BotDockStateSchema,
  CreateBotGoalInputSchema,
  PatchBotGoalInputSchema,
  SubagentDockItemSchema,
  TodoItemSchema,
} from "@openbot/shared/bot-dock";
import { Hono } from "hono";
import type { AppVariables } from "../../src/app-types";
import { createAgUiEventNormalizer } from "../../src/chat/remote-agent";
import {
  createBotDockRoutes,
  createBotGoalController,
  createInMemoryBotGoalsStore,
} from "../../src/runtime/bot-goals";
import {
  createInMemoryBotTodosStore,
  createTodoListTool,
  foldActiveTodosForCompaction,
  formatActiveTodosHandoff,
  normalizeTodos,
  TodoValidationError,
} from "../../src/runtime/todo-tool";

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

describe("todo_list Pi tool & compaction folding", () => {
  test("writes, merges, reads, bumps revision monotonically, and emits todos.updated", async () => {
    const store = createInMemoryBotTodosStore();
    const tool = createTodoListTool({
      store,
      userId: "user-1",
      botId: "bot-1",
    });

    const emitted: Array<{ name: string; value: unknown }> = [];
    const emitCustomEvent = (name: string, value: unknown) => {
      emitted.push({ name, value });
    };

    // 1. Replace write
    const writeRes = (await tool.execute(
      {
        todos: [
          { id: "1", content: "Gather metrics", status: "completed" },
          { id: "2", content: "Write report", status: "in_progress" },
        ],
      },
      { emitCustomEvent },
    )) as { ok: boolean; revision: number; todos: unknown[] };

    expect(writeRes.ok).toBe(true);
    expect(writeRes.revision).toBe(1);
    expect(writeRes.todos).toHaveLength(2);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.name).toBe("todos.updated");
    expect(emitted[0]?.value).toMatchObject({
      botId: "bot-1",
      revision: 1,
    });

    // 2. Merge update
    const mergeRes = (await tool.execute(
      {
        merge: true,
        todos: [
          { id: "2", content: "Write report", status: "completed" },
          { id: "3", content: "Send summary", status: "pending", parent: "2" },
        ],
      },
      { emitCustomEvent },
    )) as {
      ok: boolean;
      revision: number;
      todos: Array<{ id: string; status: string }>;
    };

    expect(mergeRes.ok).toBe(true);
    expect(mergeRes.revision).toBe(2);
    expect(mergeRes.todos.map((t) => `${t.id}:${t.status}`)).toEqual([
      "1:completed",
      "2:completed",
      "3:pending",
    ]);
    expect(emitted).toHaveLength(2);

    // 3. Read-only call does not bump revision or emit event
    const readRes = (await tool.execute({}, { emitCustomEvent })) as {
      ok: boolean;
      revision: number;
      todos: unknown[];
    };
    expect(readRes.ok).toBe(true);
    expect(readRes.revision).toBe(2);
    expect(readRes.todos).toHaveLength(3);
    expect(emitted).toHaveLength(2);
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

  test("foldActiveTodosForCompaction keeps active items + active ancestors and drops completed leaves", () => {
    const todos = normalizeTodos(
      [],
      [
        {
          id: "done-leaf",
          content: "Finished standalone",
          status: "completed",
        },
        { id: "parent", content: "Parent milestone", status: "completed" },
        {
          id: "child-active",
          content: "Active subtask",
          status: "in_progress",
          parent: "parent",
        },
        {
          id: "child-cancelled",
          content: "Dropped subtask",
          status: "cancelled",
          parent: "parent",
        },
      ],
    );

    const folded = foldActiveTodosForCompaction(todos);
    expect(folded.map((t) => t.id)).toEqual(["parent", "child-active"]);

    const handoff = formatActiveTodosHandoff(todos);
    expect(handoff).toContain("Parent milestone");
    expect(handoff).toContain("Active subtask");
    expect(handoff).not.toContain("Finished standalone");
    expect(handoff).not.toContain("Dropped subtask");

    expect(
      formatActiveTodosHandoff([
        { id: "x", content: "All done", status: "completed" },
      ]),
    ).toBe("");
  });
});

describe("AG-UI CUSTOM event normalization for transient dock updates", () => {
  test("forwards CUSTOM events as transient data-* UI message chunks", () => {
    const normalizer = createAgUiEventNormalizer();
    const chunks = normalizer.push({
      type: "CUSTOM",
      name: "subagent.start",
      value: {
        id: "sub-1",
        toolCallId: "tc-1",
        role: "Analyst",
        mode: "research",
        goal: "Inspect logs",
        status: "running",
        startedAt: 1700000000000,
      },
    });
    expect(chunks).toEqual([
      {
        type: "data-subagent.start",
        data: {
          id: "sub-1",
          toolCallId: "tc-1",
          role: "Analyst",
          mode: "research",
          goal: "Inspect logs",
          status: "running",
          startedAt: 1700000000000,
        },
        transient: true,
      },
    ]);

    const todoChunks = normalizer.push({
      type: "CUSTOM",
      name: "todos.updated",
      value: { botId: "bot-1", revision: 3, todos: [] },
    });
    expect(todoChunks).toEqual([
      {
        type: "data-todos.updated",
        data: { botId: "bot-1", revision: 3, todos: [] },
        transient: true,
      },
    ]);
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
        onGoalUpdated: (userId, botId, goal) => {
          updates.push({ userId, botId, status: goal.status });
        },
      }),
    );

    return { app, todosStore, goalsStore, updates };
  }

  test("supports GET dock, POST goal, PATCH all 6 control actions, and owner isolation", async () => {
    const { app, todosStore, updates } = buildTestApp();

    // Seed a todo item
    await todosStore.saveForOwner({
      userId: "user-1",
      orgId: "default",
      botId: "bot-1",
      todos: [{ id: "t1", content: "Check metrics", status: "in_progress" }],
    });

    // GET dock
    const initialRes = await app.request("/api/bots/bot-1/dock");
    expect(initialRes.status).toBe(200);
    const initialBody = (await initialRes.json()) as {
      botId: string;
      goal: unknown;
      todos: unknown[];
      revision: number;
    };
    expect(initialBody).toMatchObject({
      botId: "bot-1",
      goal: null,
      revision: 1,
    });
    expect(initialBody.todos).toHaveLength(1);

    // Unauthorized bot -> 404
    const forbiddenBotRes = await app.request("/api/bots/other-bot/dock");
    expect(forbiddenBotRes.status).toBe(404);

    // Missing CSRF header -> 403
    const noCsrfRes = await app.request("/api/bots/bot-1/goal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "No CSRF" }),
    });
    expect(noCsrfRes.status).toBe(403);

    // Oversized body (> 16 KiB) -> 413
    const hugeRes = await app.request("/api/bots/bot-1/goal", {
      method: "POST",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ title: "x".repeat(20_000) }),
    });
    expect(hugeRes.status).toBe(413);

    // POST create goal
    const createRes = await app.request("/api/bots/bot-1/goal", {
      method: "POST",
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        title: "Audit Q4 invoices",
        maxTurns: 6,
        contract: {
          outcome: "All discrepancies listed",
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      goal: { id: string; status: string; max_turns: number };
    };
    expect(created.goal.status).toBe("active");
    expect(created.goal.max_turns).toBe(6);

    // PATCH goal.pause
    const pauseRes = await app.request("/api/bots/bot-1/goal", {
      method: "PATCH",
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        action: "goal.pause",
        reason: "Checking manually",
      }),
    });
    expect(pauseRes.status).toBe(200);
    expect(
      ((await pauseRes.json()) as { goal: { status: string } }).goal.status,
    ).toBe("paused");

    // PATCH goal.resume (with bumped maxTurns)
    const resumeRes = await app.request("/api/bots/bot-1/goal", {
      method: "PATCH",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ action: "goal.resume", maxTurns: 10 }),
    });
    expect(resumeRes.status).toBe(200);
    const resumed = (await resumeRes.json()) as {
      goal: { status: string; max_turns: number };
    };
    expect(resumed.goal.status).toBe("active");
    expect(resumed.goal.max_turns).toBe(10);

    // PATCH subgoal.add
    const addSubRes = await app.request("/api/bots/bot-1/goal", {
      method: "PATCH",
      headers: CSRF_HEADERS,
      body: JSON.stringify({
        action: "subgoal.add",
        text: "Verify Stripe payouts",
      }),
    });
    expect(addSubRes.status).toBe(200);
    expect(
      ((await addSubRes.json()) as { goal: { subgoals: string[] } }).goal
        .subgoals,
    ).toEqual(["Verify Stripe payouts"]);

    // PATCH subgoal.remove
    const remSubRes = await app.request("/api/bots/bot-1/goal", {
      method: "PATCH",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ action: "subgoal.remove", index: 0 }),
    });
    expect(remSubRes.status).toBe(200);
    expect(
      ((await remSubRes.json()) as { goal: { subgoals: string[] } }).goal
        .subgoals,
    ).toEqual([]);

    // PATCH goal.unwait
    const unwaitRes = await app.request("/api/bots/bot-1/goal", {
      method: "PATCH",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ action: "goal.unwait" }),
    });
    expect(unwaitRes.status).toBe(200);
    expect(
      ((await unwaitRes.json()) as { goal: { wait_barrier: unknown } }).goal
        .wait_barrier,
    ).toBeNull();

    // PATCH goal.clear
    const clearRes = await app.request("/api/bots/bot-1/goal", {
      method: "PATCH",
      headers: CSRF_HEADERS,
      body: JSON.stringify({ action: "goal.clear" }),
    });
    expect(clearRes.status).toBe(200);
    expect(
      ((await clearRes.json()) as { goal: { status: string } }).goal.status,
    ).toBe("cleared");

    expect(updates.length).toBeGreaterThanOrEqual(7);
  });
});

describe("createBotGoalController (4-verdict judge, barriers, preemption, auto-pause)", () => {
  test("continues with cache-safe message, handles done/blocked escalations, wait barriers, preemption, max_turns, and 3-error auto-pause", async () => {
    const goalsStore = createInMemoryBotGoalsStore();
    const escalations: Array<{
      userId: string;
      botId: string;
      verdict: "done" | "blocked";
      reason: string;
    }> = [];
    let judgeBehavior: () => Promise<{
      verdict: "done" | "blocked" | "continue" | "wait";
      reason: string;
    }> = async () => ({ verdict: "continue", reason: "Still analyzing" });

    const controller = createBotGoalController({
      goalsStore,
      judge: () => judgeBehavior(),
      onGoalEscalate: (event) => escalations.push(event),
    });

    await goalsStore.createForOwner({
      userId: "user-1",
      orgId: "org-1",
      botId: "bot-1",
      goal: { title: "Reconcile vendor bills", maxTurns: 10 },
    });

    // 1. Wait barrier (active subagent) skips judge and parks goal
    const waitRes = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Delegated invoice scan",
      hasActiveSubagents: true,
    });
    expect(waitRes.shouldContinue).toBe(false);
    expect(waitRes.goal?.wait_barrier?.type).toBe("session");
    expect(waitRes.goal?.last_verdict).toBe("wait");

    // 2. Real user message preempts continuation
    const preemptRes = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Working...",
      hasPreemptingUserMessage: true,
    });
    expect(preemptRes.shouldContinue).toBe(false);
    expect(preemptRes.goal?.status).toBe("active");

    // 3. Continue verdict emits cache-safe continuation message
    judgeBehavior = async () => ({
      verdict: "continue",
      reason: "Finish checking February invoices",
    });
    const contRes = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Checked January invoices.",
    });
    expect(contRes.shouldContinue).toBe(true);
    expect(contRes.continuationMessage).toContain(
      "[Continuing toward your standing goal]",
    );
    expect(contRes.continuationMessage).toContain(
      "Finish checking February invoices",
    );

    // 4. 3 consecutive judge errors auto-pause and escalate
    judgeBehavior = async () => {
      throw new Error("Upstream timeout");
    };
    await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Step 4",
    });
    await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Step 5",
    });
    const thirdErr = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Step 6",
    });
    expect(thirdErr.shouldContinue).toBe(false);
    expect(thirdErr.goal?.status).toBe("paused");
    expect(thirdErr.goal?.paused_reason).toContain(
      "3 consecutive judge errors",
    );
    expect(escalations).toHaveLength(1);
    expect(escalations[0]?.verdict).toBe("blocked");

    // 5. Resume and finish with `done` verdict -> escalates `done`
    await goalsStore.patchForOwner("user-1", "bot-1", {
      action: "goal.resume",
    });
    judgeBehavior = async () => ({
      verdict: "done",
      reason: "All vendor bills reconciled.",
    });
    const doneRes = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "All reconciled!",
    });
    expect(doneRes.shouldContinue).toBe(false);
    expect(doneRes.goal?.status).toBe("done");
    expect(escalations).toHaveLength(2);
    expect(escalations[1]?.verdict).toBe("done");

    // 6. New goal hitting `max_turns` auto-pauses with `budget used`
    await goalsStore.createForOwner({
      userId: "user-1",
      orgId: "org-1",
      botId: "bot-1",
      goal: { title: "One-turn budget", maxTurns: 1 },
    });
    const budgetRes = await controller.evaluateTurn({
      userId: "user-1",
      botId: "bot-1",
      assistantText: "Done first turn",
    });
    expect(budgetRes.shouldContinue).toBe(false);
    expect(budgetRes.goal?.status).toBe("paused");
    expect(budgetRes.goal?.paused_reason).toBe("budget used");
    expect(escalations).toHaveLength(3);
  });
});
