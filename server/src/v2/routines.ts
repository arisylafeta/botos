import { Hono } from "hono";
import {
  emptyPage,
  isUnmounted,
  notAvailable,
  readJson,
  relay,
  requireAdmin,
  seg,
} from "./extension-kit";
import {
  delegateV1,
  toProblemResponse,
  type V2Context,
  type V2Deps,
  type V2Variables,
} from "./org";

/*
 * Routines, check-ins, follow-ups, goals and tasks under `/api/v2/organizations/:organizationId`.
 *
 * Thin adapters over the v1 domain routes:
 * - `/routines`            → `/api/routines`            (routines/routes.ts)
 * - `/check-ins*`          → `/api/proactive`           (proactive/routes.ts), usage → `/api/admin/proactive`
 * - `/goals*`              → `/api/responsibilities`    (responsibilities/routes.ts)
 * - `/github-event-sources`→ `/api/responsibilities/sources/github`
 * - `/tasks*`              → `/api/tasks`               (tasks/routes.ts)
 * - follow-up cancel       → `/api/bots/:botId/follow-ups/cancel` (agents/lifecycle-routes.ts)
 *
 * The v1 payloads name a Bot `agentId` and a conversation `channelId`; v2 names them `botId` and
 * `conversationId`. Every v1 route here is mounted only when its store is configured, so reads fall
 * back to an empty page and writes to a 501 problem when it is not — never a 404.
 */

type Row = Record<string, unknown>;

const DEFAULT_TIMESTAMP = new Date(0).toISOString();
const CRON_SHAPE = /^\S+(\s+\S+){4}$/;

const iso = (value: unknown): string | null =>
  value == null
    ? null
    : value instanceof Date
      ? value.toISOString()
      : String(value);

const emptyFallback =
  (key: string, extra: Row = {}) =>
  (c: V2Context) =>
    c.json(emptyPage(key, extra));

const unavailable = (what: string) => (c: V2Context) =>
  notAvailable(c, `${what} aren't available on this deployment.`);

/** Copies only the keys that were sent, renaming v2 field names to v1's. */
function pick(
  body: Row | undefined,
  keys: readonly string[],
  rename: Record<string, string> = {},
): Row {
  const out: Row = {};
  for (const key of keys) {
    if (body && body[key] !== undefined) out[rename[key] ?? key] = body[key];
  }
  return out;
}

function sharedApps(raw: unknown): Row {
  if (
    raw &&
    typeof raw === "object" &&
    Array.isArray((raw as Row).approved) &&
    Array.isArray((raw as Row).needsApproval)
  ) {
    return { sharedApps: raw };
  }
  return {};
}

// ── Routines ────────────────────────────────────────────────────────────────

function toRoutine(row: Row) {
  const channel = (row.channel as Row | undefined) ?? {};
  const lastRun = row.lastRun as Row | null | undefined;
  const schedule = String(row.schedule ?? "");
  return {
    id: String(row.id),
    botId: String(row.agentId ?? row.botId ?? ""),
    schedule,
    // v1 keeps the five cron fields but only answers them as `schedule` when it has no words for
    // them; anything it can describe in prose has no cron on the wire.
    cron:
      typeof row.cron === "string"
        ? row.cron
        : CRON_SHAPE.test(schedule)
          ? schedule
          : "",
    timezone: String(row.timezone ?? "UTC"),
    instruction: String(row.instruction ?? ""),
    title: (row.title as string | null | undefined) ?? null,
    conversation: {
      id: String(channel.id ?? row.channelId ?? ""),
      name: (channel.name as string | null | undefined) ?? null,
      title: (channel.title as string | null | undefined) ?? null,
      gone: Boolean(channel.gone),
    },
    enabled: Boolean(row.enabled),
    nextRunAt: iso(row.nextRunAt) ?? DEFAULT_TIMESTAMP,
    lastRun: lastRun
      ? {
          status: (lastRun.status as string | null | undefined) ?? null,
          at: iso(lastRun.at),
        }
      : null,
    goalId: (row.goalId as string | null | undefined) ?? null,
    createdAt: iso(row.createdAt) ?? DEFAULT_TIMESTAMP,
  };
}

function toRoutineRun(row: Row) {
  return {
    id: String(row.id),
    status: String(row.status ?? "running"),
    startedAt: iso(row.startedAt) ?? DEFAULT_TIMESTAMP,
    finishedAt: iso(row.finishedAt),
    error: (row.error as string | null | undefined) ?? null,
    source: (row.source as string | undefined) ?? "schedule",
  };
}

// ── Check-ins ───────────────────────────────────────────────────────────────

function toCheckIn(row: Row) {
  const {
    agentId,
    channelId,
    ownerUserId: _owner,
    threadId: _thread,
    lastRun,
    ...rest
  } = row;
  return {
    ...rest,
    botId: agentId,
    conversationId: channelId,
    lastRun: lastRun ?? null,
  };
}

function toCheckInItem(row: Row) {
  const {
    agentId,
    settingId,
    ownerUserId: _owner,
    runId: _run,
    dedupeKey: _dedupe,
    ...rest
  } = row;
  return { ...rest, botId: agentId, checkInId: settingId };
}

// ── Goals ───────────────────────────────────────────────────────────────────

function toGoal(row: Row) {
  const { agentId, channelId, ownerUserId: _owner, ...rest } = row;
  return { ...rest, botId: agentId, conversationId: channelId };
}

function toGoalRun(row: Row) {
  const waiting = row.waiting as Row | null | undefined;
  return {
    id: String(row.id),
    status: String(row.status),
    replyText: (row.replyText as string | null | undefined) ?? null,
    error: (row.error as string | null | undefined) ?? null,
    waiting: waiting
      ? {
          kind: String(waiting.kind),
          ...(typeof waiting.requestId === "string"
            ? { requestId: waiting.requestId }
            : {}),
        }
      : null,
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    createdAt: iso(row.createdAt) ?? DEFAULT_TIMESTAMP,
  };
}

function toTrigger(row: Row) {
  const { responsibilityId, ...rest } = row;
  return { ...rest, goalId: responsibilityId };
}

function toGithubSource(row: Row) {
  const id = String(row.id);
  return {
    id,
    source: "github" as const,
    repository: String(row.repository ?? ""),
    createdAt: iso(row.createdAt) ?? DEFAULT_TIMESTAMP,
    webhookPath:
      typeof row.webhookPath === "string"
        ? row.webhookPath
        : `/api/events/github/${id}`,
  };
}

// ── Tasks ───────────────────────────────────────────────────────────────────

function toTask(row: Row) {
  const { agentId, channelId, ...rest } = row;
  return {
    ...rest,
    botId: agentId,
    conversationId: channelId,
    originConversationId:
      (row.originConversationId as string | null | undefined) ?? null,
  };
}

const taskEnvelope = (data: { task: Row }) => ({ task: toTask(data.task) });

export function createV2RoutineRoutes(deps: V2Deps) {
  const routes = new Hono<{ Variables: V2Variables }>();

  // ── Routines ──────────────────────────────────────────────────────────────

  routes.get("/routines", (c) =>
    relay<{ routines?: Row[] }>(c, deps, "/api/routines", {
      map: (data) => ({
        routines: (data?.routines ?? []).map(toRoutine),
        nextCursor: null,
      }),
      fallback: emptyFallback("routines"),
    }),
  );

  routes.post("/routines", async (c) => {
    const body = await readJson<Row>(c);
    return relay<{ routine: Row }>(c, deps, "/api/routines", {
      method: "POST",
      body: pick(
        body,
        [
          "botId",
          "conversationId",
          "instruction",
          "title",
          "cron",
          "timezone",
          "goalId",
        ],
        { botId: "agentId", conversationId: "channelId" },
      ),
      map: (data) => {
        const routine = toRoutine(data.routine);
        // The v1 create answers the row's words when it can read them back; fill the rest from
        // what was sent so the 201 still carries the routine as made.
        if (!data.routine.agentId && body) {
          routine.botId = String(body.botId ?? "");
          routine.instruction = String(body.instruction ?? "");
          routine.title = (body.title as string | undefined) ?? null;
          routine.cron = String(body.cron ?? "");
          routine.schedule = routine.cron;
          routine.timezone = String(body.timezone ?? "UTC");
          routine.conversation.id = String(body.conversationId ?? "");
          routine.enabled = true;
          routine.goalId = (body.goalId as string | undefined) ?? null;
        }
        return { routine };
      },
      status: 201,
      fallback: unavailable("Routines"),
    });
  });

  // Changing a routine stays conversational in v1 (there is no edit endpoint to delegate to).
  routes.patch("/routines/:routineId", (c) =>
    notAvailable(
      c,
      "Changing a routine here isn't available yet. Ask its Bot to change it.",
      "routine_update_unavailable",
    ),
  );

  routes.delete("/routines/:routineId", (c) =>
    relay(c, deps, `/api/routines/${seg(c.req.param("routineId"))}`, {
      method: "DELETE",
      status: 204,
      fallback: unavailable("Routines"),
    }),
  );

  for (const [action, enabled] of [
    ["pause", false],
    ["resume", true],
  ] as const) {
    routes.post(`/routines/:routineId/${action}`, (c) =>
      relay<{ enabled: boolean }>(
        c,
        deps,
        `/api/routines/${seg(c.req.param("routineId"))}/enabled`,
        {
          method: "PUT",
          body: { enabled },
          map: (data) => ({ enabled: Boolean(data?.enabled ?? enabled) }),
          fallback: unavailable("Routines"),
        },
      ),
    );
  }

  routes.post("/routines/:routineId/run", (c) =>
    relay<{ runId: string }>(
      c,
      deps,
      `/api/routines/${seg(c.req.param("routineId"))}/run`,
      {
        method: "POST",
        map: (data) => ({ accepted: true, runId: String(data.runId) }),
        status: 202,
        fallback: (ctx) =>
          notAvailable(ctx, "Run now isn't available on this deployment."),
      },
    ),
  );

  routes.get("/routines/:routineId/runs", (c) =>
    relay<{ runs?: Row[] }>(
      c,
      deps,
      `/api/routines/${seg(c.req.param("routineId"))}/runs`,
      {
        map: (data) => ({
          runs: (data?.runs ?? []).map(toRoutineRun),
          nextCursor: null,
        }),
        fallback: emptyFallback("runs"),
      },
    ),
  );

  // ── Check-ins ─────────────────────────────────────────────────────────────

  routes.get("/check-ins", (c) =>
    relay<{ settings?: Row[]; allowed?: boolean }>(
      c,
      deps,
      "/api/proactive/settings",
      {
        map: (data) => ({
          checkIns: (data?.settings ?? []).map(toCheckIn),
          allowed: Boolean(data?.allowed),
          nextCursor: null,
        }),
        fallback: emptyFallback("checkIns", { allowed: false }),
      },
    ),
  );

  routes.post("/check-ins", async (c) => {
    const body = await readJson<Row>(c);
    const refuseExisting = c.req.query("refuseExisting");
    return relay<{ setting: Row }>(c, deps, "/api/proactive/settings", {
      method: "POST",
      body: pick(
        body,
        [
          "botId",
          "conversationId",
          "focus",
          "subject",
          "sourceLink",
          "intervalMinutes",
          "enabled",
        ],
        { botId: "agentId", conversationId: "channelId" },
      ),
      ...(refuseExisting ? { query: `refuseExisting=${refuseExisting}` } : {}),
      map: (data) => ({ checkIn: toCheckIn(data.setting) }),
      status: 201,
      fallback: unavailable("Check-ins"),
    });
  });

  routes.patch("/check-ins/:checkInId", async (c) => {
    const body = await readJson<Row>(c);
    return relay<{ setting: Row }>(
      c,
      deps,
      `/api/proactive/settings/${seg(c.req.param("checkInId"))}`,
      {
        method: "PATCH",
        body: pick(body, ["focus", "intervalMinutes", "enabled"]),
        map: (data) => ({ checkIn: toCheckIn(data.setting) }),
        fallback: unavailable("Check-ins"),
      },
    );
  });

  routes.delete("/check-ins/:checkInId", (c) =>
    relay(c, deps, `/api/proactive/settings/${seg(c.req.param("checkInId"))}`, {
      method: "DELETE",
      status: 204,
      fallback: unavailable("Check-ins"),
    }),
  );

  routes.post("/check-ins/:checkInId/run", (c) =>
    relay(
      c,
      deps,
      `/api/proactive/settings/${seg(c.req.param("checkInId"))}/run`,
      { method: "POST", fallback: unavailable("Check-ins") },
    ),
  );

  routes.get("/check-in-items", (c) =>
    relay<{ suggestions?: Row[] }>(c, deps, "/api/proactive/suggestions", {
      map: (data) => ({
        checkInItems: (data?.suggestions ?? []).map(toCheckInItem),
        nextCursor: null,
      }),
      fallback: emptyFallback("checkInItems"),
    }),
  );

  routes.post("/check-in-items/:checkInItemId/start", (c) =>
    relay<{ suggestion: Row; task: Row }>(
      c,
      deps,
      `/api/proactive/suggestions/${seg(c.req.param("checkInItemId"))}/start`,
      {
        method: "POST",
        map: (data) => ({
          checkInItem: toCheckInItem(data.suggestion),
          task: {
            id: String(data.task?.id ?? ""),
            conversationId: String(
              data.task?.channelId ?? data.task?.conversationId ?? "",
            ),
          },
        }),
        fallback: unavailable("Check-ins"),
      },
    ),
  );

  routes.post("/check-in-items/:checkInItemId/dismiss", (c) =>
    relay<{ suggestion: Row }>(
      c,
      deps,
      `/api/proactive/suggestions/${seg(c.req.param("checkInItemId"))}/dismiss`,
      {
        method: "POST",
        map: (data) => ({ checkInItem: toCheckInItem(data.suggestion) }),
        fallback: unavailable("Check-ins"),
      },
    ),
  );

  routes.get("/check-in-usage", (c) => {
    const denied = requireAdmin(
      c,
      "Only an admin can read how check-ins are used.",
    );
    if (denied) return denied;
    const days = c.req.query("days");
    return relay<{ bots?: Row[] } & Row>(c, deps, "/api/admin/proactive", {
      ...(days ? { query: `days=${encodeURIComponent(days)}` } : {}),
      map: (data) => ({
        ...data,
        bots: (data?.bots ?? []).map(({ agentId, ...bot }) => ({
          botId: agentId,
          ...bot,
        })),
      }),
    });
  });

  // ── Follow-ups ────────────────────────────────────────────────────────────

  routes.post("/bots/:botId/follow-ups/:followUpId/cancel", (c) =>
    relay(c, deps, `/api/bots/${seg(c.req.param("botId"))}/follow-ups/cancel`, {
      method: "POST",
      body: { id: c.req.param("followUpId") },
      map: () => ({ cancelled: true }),
      fallback: unavailable("Follow-ups"),
    }),
  );

  // ── Goals ─────────────────────────────────────────────────────────────────

  const goalPath = (c: V2Context) =>
    `/api/responsibilities/${seg(c.req.param("goalId") ?? "")}`;
  const triggerPath = (c: V2Context) =>
    `/api/responsibilities/triggers/${seg(c.req.param("goalTriggerId") ?? "")}`;
  const goalEnvelope = (data: Row) => ({
    goal: toGoal(data.responsibility as Row),
    ...sharedApps(data.sharedApps),
  });
  const triggerEnvelope = (data: Row) => ({
    trigger: toTrigger(data.trigger as Row),
    ...("secret" in data ? { secret: data.secret ?? null } : {}),
    ...sharedApps(data.sharedApps),
  });
  const goalFields = [
    "title",
    "instruction",
    "successCriteria",
    "subscriptions",
    "recurring",
    "endsWhenMet",
  ] as const;

  routes.get("/goals", (c) =>
    relay<{ responsibilities?: Row[] }>(c, deps, "/api/responsibilities", {
      map: (data) => ({
        goals: (data?.responsibilities ?? []).map(toGoal),
        nextCursor: null,
      }),
      fallback: emptyFallback("goals"),
    }),
  );

  routes.post("/goals", async (c) => {
    const body = await readJson<Row>(c);
    return relay<Row>(c, deps, "/api/responsibilities", {
      method: "POST",
      body: pick(body, ["botId", "conversationId", ...goalFields], {
        botId: "agentId",
        conversationId: "channelId",
      }),
      map: goalEnvelope,
      status: 201,
      fallback: unavailable("Goals"),
    });
  });

  routes.patch("/goals/:goalId", async (c) => {
    const body = await readJson<Row>(c);
    return relay<Row>(c, deps, goalPath(c), {
      method: "PATCH",
      body: pick(body, goalFields),
      map: goalEnvelope,
      fallback: unavailable("Goals"),
    });
  });

  routes.delete("/goals/:goalId", (c) =>
    relay(c, deps, goalPath(c), {
      method: "DELETE",
      status: 204,
      fallback: unavailable("Goals"),
    }),
  );

  for (const action of ["pause", "resume", "complete"] as const) {
    routes.post(`/goals/:goalId/${action}`, (c) =>
      relay<Row>(c, deps, `${goalPath(c)}/${action}`, {
        method: "POST",
        map: goalEnvelope,
        fallback: unavailable("Goals"),
      }),
    );
  }

  routes.post("/goals/:goalId/run", (c) =>
    relay<Row>(c, deps, `${goalPath(c)}/run`, {
      method: "POST",
      map: (data) => ({
        eventId: String(data.eventId),
        duplicate: Boolean(data.duplicate),
        runIds: Array.isArray(data.runIds) ? data.runIds : [],
      }),
      status: 202,
      fallback: unavailable("Goals"),
    }),
  );

  routes.get("/goals/:goalId/runs", (c) =>
    relay<{ runs?: Row[] }>(c, deps, `${goalPath(c)}/runs`, {
      map: (data) => ({
        runs: (data?.runs ?? []).map(toGoalRun),
        nextCursor: null,
      }),
      fallback: emptyFallback("runs"),
    }),
  );

  routes.get("/goals/:goalId/triggers", (c) =>
    relay<{ triggers?: Row[] }>(c, deps, `${goalPath(c)}/triggers`, {
      map: (data) => ({
        triggers: (data?.triggers ?? []).map(toTrigger),
        nextCursor: null,
      }),
      fallback: emptyFallback("triggers"),
    }),
  );

  routes.post("/goals/:goalId/triggers", async (c) => {
    const body = await readJson<Row>(c);
    return relay<Row>(c, deps, `${goalPath(c)}/triggers`, {
      method: "POST",
      body: pick(body, ["config", "secret"]),
      map: (data) => ({ secret: null, ...triggerEnvelope(data) }),
      status: 201,
      fallback: unavailable("Goal triggers"),
    });
  });

  routes.patch("/goals/:goalId/triggers/:goalTriggerId", async (c) => {
    const body = await readJson<Row>(c);
    return relay<Row>(c, deps, triggerPath(c), {
      method: "PATCH",
      body: pick(body, ["config"]),
      map: triggerEnvelope,
      fallback: unavailable("Goal triggers"),
    });
  });

  routes.delete("/goals/:goalId/triggers/:goalTriggerId", (c) =>
    relay(c, deps, triggerPath(c), {
      method: "DELETE",
      status: 204,
      fallback: unavailable("Goal triggers"),
    }),
  );

  for (const [action, enabled] of [
    ["enable", true],
    ["disable", false],
  ] as const) {
    routes.post(`/goals/:goalId/triggers/:goalTriggerId/${action}`, (c) =>
      relay<Row>(c, deps, `${triggerPath(c)}/enabled`, {
        method: "PUT",
        body: { enabled },
        map: triggerEnvelope,
        fallback: unavailable("Goal triggers"),
      }),
    );
  }

  routes.get("/goals/:goalId/triggers/:goalTriggerId/secret", (c) =>
    relay<{ secret?: string | null }>(c, deps, `${triggerPath(c)}/secret`, {
      map: (data) => ({ secret: data?.secret ?? null }),
      fallback: unavailable("Goal triggers"),
    }),
  );

  routes.post(
    "/goals/:goalId/triggers/:goalTriggerId/replace-secret",
    async (c) => {
      const body = await readJson<Row>(c);
      return relay<Row>(c, deps, `${triggerPath(c)}/secret`, {
        method: "POST",
        body: pick(body, ["secret"]),
        map: (data) => ({ secret: null, ...triggerEnvelope(data) }),
        fallback: unavailable("Goal triggers"),
      });
    },
  );

  routes.get("/github-event-sources", (c) =>
    relay<{ bindings?: Row[] }>(
      c,
      deps,
      "/api/responsibilities/sources/github",
      {
        map: (data) => ({
          githubEventSources: (data?.bindings ?? []).map(toGithubSource),
          nextCursor: null,
        }),
        fallback: emptyFallback("githubEventSources"),
      },
    ),
  );

  routes.post("/github-event-sources", async (c) => {
    const body = await readJson<Row>(c);
    return relay<{ binding: Row }>(
      c,
      deps,
      "/api/responsibilities/sources/github",
      {
        method: "POST",
        body: pick(body, ["repository", "secret"]),
        map: (data) => ({ githubEventSource: toGithubSource(data.binding) }),
        status: 201,
        fallback: unavailable("GitHub event sources"),
      },
    );
  });

  routes.delete("/github-event-sources/:githubEventSourceId", (c) =>
    relay(
      c,
      deps,
      `/api/responsibilities/sources/github/${seg(c.req.param("githubEventSourceId"))}`,
      {
        method: "DELETE",
        status: 204,
        fallback: unavailable("GitHub event sources"),
      },
    ),
  );

  // ── Tasks ─────────────────────────────────────────────────────────────────

  const taskPath = (c: V2Context) =>
    `/api/tasks/${seg(c.req.param("taskId") ?? "")}`;

  routes.get("/tasks", (c) =>
    relay<{ tasks?: Row[] }>(c, deps, "/api/tasks", {
      map: (data) => ({
        tasks: (data?.tasks ?? []).map(toTask),
        nextCursor: null,
      }),
      fallback: emptyFallback("tasks"),
    }),
  );

  routes.get("/tasks/:taskId", (c) =>
    relay<{ task: Row }>(c, deps, taskPath(c), {
      map: taskEnvelope,
      fallback: unavailable("Tasks"),
    }),
  );

  // v1 keeps no per-turn ledger: the task is checked (so another person's is not found) and its
  // finished turns read as none.
  routes.get("/tasks/:taskId/turns", async (c) => {
    const task = await delegateV1(c, deps, taskPath(c));
    if (isUnmounted(task)) return c.json(emptyPage("turns"));
    if (task.status >= 400) return toProblemResponse(c, task);
    return c.json(emptyPage("turns"));
  });

  routes.post("/tasks/:taskId/resolve", (c) =>
    relay<{ task: Row }>(c, deps, `${taskPath(c)}/resolve`, {
      method: "POST",
      map: taskEnvelope,
      fallback: unavailable("Tasks"),
    }),
  );

  routes.post("/tasks/:taskId/reopen", (c) =>
    relay<{ task: Row }>(c, deps, `${taskPath(c)}/reopen`, {
      method: "POST",
      map: taskEnvelope,
      fallback: unavailable("Tasks"),
    }),
  );

  routes.post("/tasks/:taskId/retry", (c) =>
    relay<{ task: Row }>(c, deps, `${taskPath(c)}/again`, {
      method: "POST",
      map: taskEnvelope,
      fallback: unavailable("Tasks"),
    }),
  );

  // Stopping a task is Stop in its conversation; v1 has no task-level route for it.
  routes.post("/tasks/:taskId/stop", (c) =>
    notAvailable(
      c,
      "Stop the task from its conversation.",
      "task_stop_unavailable",
    ),
  );

  return routes;
}
