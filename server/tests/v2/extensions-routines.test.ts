import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  CancelFollowUpResponse,
  CreateCheckInResponse,
  CreateGithubEventSourceResponse,
  CreateGoalResponse,
  CreateGoalTriggerResponse,
  CreateRoutineResponse,
  DismissCheckInItemResponse,
  EnableGoalTriggerResponse,
  GetGoalTriggerSecretResponse,
  GetTaskResponse,
  ListCheckInItemsResponse,
  ListCheckInsResponse,
  ListGithubEventSourcesResponse,
  ListGoalRunsResponse,
  ListGoalsResponse,
  ListGoalTriggersResponse,
  ListRoutineRunsResponse,
  ListRoutinesResponse,
  ListTasksResponse,
  ListTaskTurnsResponse,
  PauseGoalResponse,
  PauseRoutineResponse,
  ResolveTaskResponse,
  ResumeRoutineResponse,
  RetryTaskResponse,
  RunCheckInResponse,
  RunGoalResponse,
  RunRoutineResponse,
  StartCheckInItemResponse,
  UpdateCheckInResponse,
  UpdateGoalResponse,
} from "../../../app/src/lib/api/generated/index.zod";
import { RoutineNotFoundError } from "../../src/routines/store";
import {
  ADMIN,
  assertProblem,
  createExtensionHarness,
  expectSchema,
} from "./support/extension-harness";

const T0 = new Date("2026-01-01T00:00:00.000Z");
const T1 = new Date("2026-01-02T09:00:00.000Z");

/** v1 routine store fake (createApp index 22) with runner (index 21). */
function fakeRoutines() {
  const routines = new Map<string, Record<string, unknown>>([
    [
      "routine-1",
      {
        id: "routine-1",
        agentId: "bot-1",
        instruction: "Summarise my inbox",
        title: "Inbox",
        schedule: "0 9 * * 1-5",
        timezone: "Europe/Lisbon",
        enabled: true,
        nextRunAt: T1,
        channelId: "chan-1",
        channelName: "Ada",
        channelTitle: "Mornings",
        channelDeleted: false,
        lastRun: { status: "succeeded", finishedAt: T0 },
        goalId: null,
      },
    ],
  ]);
  const notFound = (id: string) => {
    if (!routines.has(id)) throw new RoutineNotFoundError();
  };
  const store = {
    listFor: async () => [...routines.values()],
    lastSweptAt: async () => T0,
    create: async (input: Record<string, unknown>) => {
      routines.set("routine-2", {
        id: "routine-2",
        agentId: input.agentId,
        instruction: input.instruction,
        title: input.title ?? null,
        schedule: input.cron,
        timezone: input.timezone ?? "UTC",
        enabled: true,
        nextRunAt: T1,
        channelId: input.channelId,
        channelName: "Ada",
        channelTitle: null,
        channelDeleted: false,
        lastRun: null,
        goalId: null,
      });
      return { id: "routine-2" };
    },
    setEnabled: async (_owner: string, id: string, enabled: boolean) => {
      notFound(id);
      (routines.get(id) as Record<string, unknown>).enabled = enabled;
    },
    remove: async (_owner: string, id: string) => {
      notFound(id);
      routines.delete(id);
    },
    startManualRun: async (_owner: string, id: string) => {
      notFound(id);
      return { runId: "run-9" };
    },
    listRuns: async (_owner: string, id: string) => {
      notFound(id);
      return [
        {
          id: "run-1",
          status: "succeeded",
          startedAt: T0,
          finishedAt: T1,
          error: null,
          source: "run_now",
        },
      ];
    },
  };
  return { routines, store, runner: { run: async () => {} } };
}

const SETTING = {
  id: "checkin-1",
  ownerUserId: ADMIN.id,
  agentId: "bot-1",
  channelId: "chan-1",
  threadId: "thread-1",
  focus: "Releases",
  subject: "OpenBot",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 60,
  nextRunAt: T1,
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  createdAt: T0,
  updatedAt: T0,
};

const SUGGESTION = {
  id: "item-1",
  ownerUserId: ADMIN.id,
  agentId: "bot-1",
  settingId: "checkin-1",
  runId: "prun-1",
  title: "New release",
  detail: "v2 shipped",
  sourceApp: "github",
  sourceRef: null,
  sourceLink: null,
  status: "open",
  dedupeKey: "new release",
  pingId: null,
  deliveredAt: null,
  resolvedAt: null,
  createdAt: T0,
};

const TASK = {
  id: "task-1",
  agentId: "bot-1",
  channelId: "chan-task",
  threadId: null,
  title: "Ship it",
  why: null,
  origin: "check_in",
  suggestionId: "item-1",
  sourceApp: null,
  sourceLink: null,
  status: "working",
  failure: null,
  failedAt: null,
  next: null,
  resolvedAt: null,
  createdAt: T0.toISOString(),
  updatedAt: T0.toISOString(),
};

const GOAL = {
  id: "goal-1",
  ownerUserId: ADMIN.id,
  agentId: "bot-1",
  channelId: "chan-1",
  threadId: "thread-1",
  title: "Keep CI green",
  instruction: "Fix failures",
  successCriteria: "",
  subscriptions: [{ source: "github", eventType: "check_run" }],
  recurring: true,
  endsWhenMet: false,
  status: "active",
  progress: "",
  lastResult: null,
  createdAt: T0,
  updatedAt: T0,
  completedAt: null,
};

const TRIGGER = {
  id: "trigger-1",
  responsibilityId: "goal-1",
  kind: "webhook",
  config: { kind: "webhook" },
  hasSecret: true,
  enabled: true,
  createdAt: T0,
  updatedAt: T0,
};

function fakeCoworker() {
  return {
    proactive: {
      store: {
        list: async () => [SETTING],
        latestRuns: async () =>
          new Map([
            [
              "checkin-1",
              {
                outcome: "quiet",
                trigger: "schedule",
                skipReason: null,
                error: null,
                itemsRaised: 0,
                startedAt: T0,
                finishedAt: T0,
              },
            ],
          ]),
        suggestions: async () => [SUGGESTION],
        update: async (
          _o: string,
          _id: string,
          patch: Record<string, unknown>,
        ) => ({
          ...SETTING,
          ...patch,
        }),
        remove: async () => {},
      },
      engine: {
        allowed: async () => true,
        create: async (_o: string, input: Record<string, unknown>) => ({
          ...SETTING,
          agentId: input.agentId,
          channelId: input.channelId,
        }),
        runNow: async () => ({ queued: true }),
        start: async () => ({
          suggestion: { ...SUGGESTION, status: "started" },
          task: { id: "task-1", channelId: "chan-task" },
        }),
        dismiss: async () => ({ ...SUGGESTION, status: "hidden" }),
      },
    },
    tasks: {
      store: {
        list: async () => [TASK],
        get: async (_o: string, id: string) => {
          if (id !== "task-1") {
            const { TaskNotFoundError } = await import("../../src/tasks/store");
            throw new TaskNotFoundError();
          }
          return TASK;
        },
        resolve: async () => ({
          ...TASK,
          status: "done",
          resolvedAt: T1.toISOString(),
        }),
        reopen: async () => TASK,
      },
      runner: { again: async () => {} },
    },
    responsibilities: {
      store: {
        list: async () => [GOAL],
        create: async (_o: string, input: Record<string, unknown>) => ({
          ...GOAL,
          id: "goal-2",
          agentId: input.agentId,
          channelId: input.channelId,
          title: input.title,
        }),
        get: async () => GOAL,
        update: async (
          _o: string,
          _id: string,
          patch: Record<string, unknown>,
        ) => ({
          ...GOAL,
          ...patch,
        }),
        transition: async (_o: string, _id: string, status: string) => ({
          ...GOAL,
          status,
        }),
        delete: async () => {},
        listRuns: async () => [
          {
            id: "grun-1",
            responsibilityId: "goal-1",
            eventId: "ev-1",
            status: "waiting",
            replyText: null,
            error: null,
            waiting: { kind: "approval", requestId: "req-1", extra: 1 },
            continuation: null,
            startedAt: T0,
            finishedAt: null,
            createdAt: T0,
          },
        ],
      },
      engine: {
        ingest: async () => ({
          eventId: "ev-2",
          duplicate: false,
          runIds: ["grun-2"],
        }),
      },
      bindings: {
        list: async () => [
          {
            id: "gh-1",
            source: "github",
            repository: "acme/app",
            createdAt: T0,
          },
        ],
        create: async (_o: string, input: { repository: string }) => ({
          id: "gh-2",
          source: "github",
          repository: input.repository,
          createdAt: T0,
          webhookPath: "/api/events/github/gh-2",
        }),
        remove: async () => {},
      },
      triggers: {
        store: {
          list: async () => [TRIGGER],
          create: async () => ({ trigger: TRIGGER, secret: "whsec_1" }),
          update: async () => TRIGGER,
          setSecret: async () => ({ trigger: TRIGGER, secret: "whsec_2" }),
          setEnabled: async (_o: string, _id: string, enabled: boolean) => ({
            ...TRIGGER,
            enabled,
          }),
          revealSecret: async () => "whsec_1",
          remove: async () => {},
        },
        ingressRoutes: new Hono(),
      },
    },
  };
}

function harness(as: "admin" | "member" | null = "admin") {
  const routines = fakeRoutines();
  return {
    routines,
    ...createExtensionHarness({
      as,
      args: { 21: routines.runner, 22: routines.store, 34: fakeCoworker() },
    }),
  };
}

describe("API v2 Extensions — Routines", () => {
  test("GET /routines maps v1 routines into the RoutinePage envelope", async () => {
    const { call } = harness();
    const body = await expectSchema<{ routines: Record<string, unknown>[] }>(
      await call("GET", "/routines"),
      ListRoutinesResponse,
    );
    expect(body.routines[0]).toMatchObject({
      id: "routine-1",
      botId: "bot-1",
      cron: "0 9 * * 1-5",
      conversation: { id: "chan-1", title: "Mornings", gone: false },
      lastRun: { status: "succeeded" },
    });
    expect(body).toMatchObject({ nextCursor: null });
  });

  test("POST /routines creates with botId/conversationId and answers 201", async () => {
    const { call } = harness();
    const body = await expectSchema<{ routine: Record<string, unknown> }>(
      await call("POST", "/routines", {
        botId: "bot-1",
        conversationId: "chan-1",
        instruction: "Check the news",
        cron: "0 8 * * *",
      }),
      CreateRoutineResponse,
      201,
    );
    expect(body.routine).toMatchObject({
      id: "routine-2",
      botId: "bot-1",
      instruction: "Check the news",
      conversation: { id: "chan-1" },
    });
  });

  test("POST /routines without a Bot is a 400 problem", async () => {
    const { call } = harness();
    await assertProblem(
      await call("POST", "/routines", { instruction: "x", cron: "0 8 * * *" }),
      400,
    );
  });

  test("pause, resume, run and runs delegate to v1", async () => {
    const { call, routines } = harness();
    const paused = await expectSchema<{ enabled: boolean }>(
      await call("POST", "/routines/routine-1/pause"),
      PauseRoutineResponse,
    );
    expect(paused.enabled).toBe(false);
    expect(routines.routines.get("routine-1")?.enabled).toBe(false);
    const resumed = await expectSchema<{ enabled: boolean }>(
      await call("POST", "/routines/routine-1/resume"),
      ResumeRoutineResponse,
    );
    expect(resumed.enabled).toBe(true);
    const run = await expectSchema(
      await call("POST", "/routines/routine-1/run"),
      RunRoutineResponse,
      202,
    );
    expect(run).toEqual({ accepted: true, runId: "run-9" });
    const runs = await expectSchema<{ runs: Record<string, unknown>[] }>(
      await call("GET", "/routines/routine-1/runs"),
      ListRoutineRunsResponse,
    );
    expect(runs.runs[0]).toMatchObject({ id: "run-1", source: "run_now" });
  });

  test("an unknown routine is a 404 problem, delete answers 204", async () => {
    const { call } = harness();
    await assertProblem(await call("POST", "/routines/nope/pause"), 404);
    await assertProblem(await call("GET", "/routines/nope/runs"), 404);
    const deleted = await call("DELETE", "/routines/routine-1");
    expect(deleted.status).toBe(204);
  });

  test("PATCH /routines/:id is a clean 501 refusal", async () => {
    const { call } = harness();
    await assertProblem(
      await call("PATCH", "/routines/routine-1", { title: "x" }),
      501,
      "routine_update_unavailable",
    );
  });
});

describe("API v2 Extensions — Check-ins", () => {
  test("GET /check-ins maps settings with lastRun and allowed", async () => {
    const { call } = harness();
    const body = await expectSchema<{
      checkIns: Record<string, unknown>[];
      allowed: boolean;
    }>(await call("GET", "/check-ins"), ListCheckInsResponse);
    expect(body.allowed).toBe(true);
    expect(body.checkIns[0]).toMatchObject({
      id: "checkin-1",
      botId: "bot-1",
      conversationId: "chan-1",
      lastRun: { outcome: "quiet" },
    });
    expect(body.checkIns[0]).not.toHaveProperty("ownerUserId");
  });

  test("create, update and run check-ins", async () => {
    const { call } = harness();
    const created = await expectSchema<{ checkIn: Record<string, unknown> }>(
      await call("POST", "/check-ins", {
        botId: "bot-1",
        conversationId: "chan-1",
        focus: "Releases",
      }),
      CreateCheckInResponse,
      201,
    );
    expect(created.checkIn).toMatchObject({ botId: "bot-1", lastRun: null });
    const updated = await expectSchema<{ checkIn: Record<string, unknown> }>(
      await call("PATCH", "/check-ins/checkin-1", { enabled: false }),
      UpdateCheckInResponse,
    );
    expect(updated.checkIn.enabled).toBe(false);
    await expectSchema(
      await call("POST", "/check-ins/checkin-1/run"),
      RunCheckInResponse,
    );
    expect((await call("DELETE", "/check-ins/checkin-1")).status).toBe(204);
  });

  test("check-in items: list, start, dismiss", async () => {
    const { call } = harness();
    const items = await expectSchema<{
      checkInItems: Record<string, unknown>[];
    }>(await call("GET", "/check-in-items"), ListCheckInItemsResponse);
    expect(items.checkInItems[0]).toMatchObject({
      id: "item-1",
      botId: "bot-1",
      checkInId: "checkin-1",
    });
    expect(items.checkInItems[0]).not.toHaveProperty("dedupeKey");
    const started = await expectSchema<{ task: Record<string, unknown> }>(
      await call("POST", "/check-in-items/item-1/start"),
      StartCheckInItemResponse,
    );
    expect(started.task).toEqual({ id: "task-1", conversationId: "chan-task" });
    await expectSchema(
      await call("POST", "/check-in-items/item-1/dismiss"),
      DismissCheckInItemResponse,
    );
  });

  test("GET /check-in-usage is admin-only", async () => {
    const { call } = harness("member");
    await assertProblem(
      await call("GET", "/check-in-usage"),
      403,
      "admin_only",
    );
  });
});

describe("API v2 Extensions — Goals", () => {
  test("goal list, create, update and transitions", async () => {
    const { call } = harness();
    const list = await expectSchema<{ goals: Record<string, unknown>[] }>(
      await call("GET", "/goals"),
      ListGoalsResponse,
    );
    expect(list.goals[0]).toMatchObject({
      id: "goal-1",
      botId: "bot-1",
      conversationId: "chan-1",
    });
    expect(list.goals[0]).not.toHaveProperty("ownerUserId");
    const created = await expectSchema<{ goal: Record<string, unknown> }>(
      await call("POST", "/goals", {
        botId: "bot-1",
        conversationId: "chan-1",
        title: "New goal",
        instruction: "Do it",
      }),
      CreateGoalResponse,
      201,
    );
    expect(created.goal).toMatchObject({ id: "goal-2", title: "New goal" });
    await expectSchema(
      await call("PATCH", "/goals/goal-1", { title: "Renamed" }),
      UpdateGoalResponse,
    );
    const paused = await expectSchema<{ goal: { status: string } }>(
      await call("POST", "/goals/goal-1/pause"),
      PauseGoalResponse,
    );
    expect(paused.goal.status).toBe("paused");
    expect((await call("DELETE", "/goals/goal-1")).status).toBe(204);
  });

  test("goal run and runs", async () => {
    const { call } = harness();
    const run = await expectSchema(
      await call("POST", "/goals/goal-1/run"),
      RunGoalResponse,
      202,
    );
    expect(run).toEqual({
      eventId: "ev-2",
      duplicate: false,
      runIds: ["grun-2"],
    });
    const runs = await expectSchema<{ runs: Record<string, unknown>[] }>(
      await call("GET", "/goals/goal-1/runs"),
      ListGoalRunsResponse,
    );
    expect(runs.runs[0]?.waiting).toEqual({
      kind: "approval",
      requestId: "req-1",
    });
  });

  test("goal triggers and their secrets", async () => {
    const { call } = harness();
    const list = await expectSchema<{ triggers: Record<string, unknown>[] }>(
      await call("GET", "/goals/goal-1/triggers"),
      ListGoalTriggersResponse,
    );
    expect(list.triggers[0]).toMatchObject({
      id: "trigger-1",
      goalId: "goal-1",
      path: "/api/events/triggers/trigger-1",
    });
    const created = await expectSchema<{ secret: string | null }>(
      await call("POST", "/goals/goal-1/triggers", {
        config: { kind: "webhook" },
      }),
      CreateGoalTriggerResponse,
      201,
    );
    expect(created.secret).toBe("whsec_1");
    const disabled = await expectSchema<{ trigger: { enabled: boolean } }>(
      await call("POST", "/goals/goal-1/triggers/trigger-1/disable"),
      EnableGoalTriggerResponse,
    );
    expect(disabled.trigger.enabled).toBe(false);
    const secret = await expectSchema(
      await call("GET", "/goals/goal-1/triggers/trigger-1/secret"),
      GetGoalTriggerSecretResponse,
    );
    expect(secret).toEqual({ secret: "whsec_1" });
    expect(
      (await call("DELETE", "/goals/goal-1/triggers/trigger-1")).status,
    ).toBe(204);
  });

  test("GitHub event sources", async () => {
    const { call } = harness();
    const list = await expectSchema<{
      githubEventSources: Record<string, unknown>[];
    }>(
      await call("GET", "/github-event-sources"),
      ListGithubEventSourcesResponse,
    );
    expect(list.githubEventSources[0]).toMatchObject({
      id: "gh-1",
      webhookPath: "/api/events/github/gh-1",
    });
    await expectSchema(
      await call("POST", "/github-event-sources", {
        repository: "acme/web",
        secret: "s3cret",
      }),
      CreateGithubEventSourceResponse,
      201,
    );
    expect((await call("DELETE", "/github-event-sources/gh-1")).status).toBe(
      204,
    );
  });
});

describe("API v2 Extensions — Tasks", () => {
  test("list, get, resolve and retry map v1 tasks", async () => {
    const { call } = harness();
    const list = await expectSchema<{ tasks: Record<string, unknown>[] }>(
      await call("GET", "/tasks"),
      ListTasksResponse,
    );
    expect(list.tasks[0]).toMatchObject({
      id: "task-1",
      botId: "bot-1",
      conversationId: "chan-task",
      originConversationId: null,
    });
    await expectSchema(await call("GET", "/tasks/task-1"), GetTaskResponse);
    const resolved = await expectSchema<{ task: { status: string } }>(
      await call("POST", "/tasks/task-1/resolve"),
      ResolveTaskResponse,
    );
    expect(resolved.task.status).toBe("done");
    await expectSchema(
      await call("POST", "/tasks/task-1/retry"),
      RetryTaskResponse,
    );
  });

  test("turns are an empty page for a known task and a 404 problem otherwise", async () => {
    const { call } = harness();
    await expectSchema(
      await call("GET", "/tasks/task-1/turns"),
      ListTaskTurnsResponse,
    );
    await assertProblem(await call("GET", "/tasks/nope/turns"), 404);
  });

  test("stop is a clean 501 refusal", async () => {
    const { call } = harness();
    await assertProblem(
      await call("POST", "/tasks/task-1/stop"),
      501,
      "task_stop_unavailable",
    );
  });
});

describe("API v2 Extensions — routines-family fallbacks (no v1 stores)", () => {
  test("reads answer schema-valid empty pages", async () => {
    const { call } = createExtensionHarness();
    await expectSchema(await call("GET", "/routines"), ListRoutinesResponse);
    const checkIns = await expectSchema<{ allowed: boolean }>(
      await call("GET", "/check-ins"),
      ListCheckInsResponse,
    );
    expect(checkIns.allowed).toBe(false);
    await expectSchema(
      await call("GET", "/check-in-items"),
      ListCheckInItemsResponse,
    );
    await expectSchema(await call("GET", "/goals"), ListGoalsResponse);
    await expectSchema(
      await call("GET", "/github-event-sources"),
      ListGithubEventSourcesResponse,
    );
    await expectSchema(await call("GET", "/tasks"), ListTasksResponse);
    await expectSchema(
      await call("GET", "/tasks/t/turns"),
      ListTaskTurnsResponse,
    );
  });

  test("writes answer a 501 not_available problem", async () => {
    const { call } = createExtensionHarness();
    await assertProblem(
      await call("POST", "/routines", { botId: "b" }),
      501,
      "not_available",
    );
    await assertProblem(
      await call("POST", "/goals/g/run"),
      501,
      "not_available",
    );
    await assertProblem(
      await call("POST", "/bots/bot-1/follow-ups/f-1/cancel"),
      501,
      "not_available",
    );
  });

  test("signed-out callers get a 401 problem", async () => {
    const { call } = harness(null);
    await assertProblem(await call("GET", "/routines"), 401);
    await assertProblem(await call("GET", "/tasks"), 401);
  });
});

// Follow-up cancel's success envelope is a constant; checked against the schema here so the
// literal stays in step with the spec.
test("CancelFollowUpResponse literal", () => {
  expect(CancelFollowUpResponse.safeParse({ cancelled: true }).success).toBe(
    true,
  );
});
