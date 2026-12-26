/**
 * Proactive check-in engine: gates, queues, and executes read-only background check-ins via the
 * shared automation runner, then hands raised items to hourly pings and started items to tasks.
 */
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import type { TurnRunner } from "@openbot/toolkit/turn-types";
import { z } from "zod";
import { recordHeadlessUsage } from "../admin/controls";
import type { AuditInitiator } from "../audit";
import { createAutomationRunner } from "../automation/runner";
import type { MemoryStore } from "../memory/store";
import type { WorkQueue } from "../work/queue";
import type {
  AttentionDelivery,
  ProactiveAdmin,
  ProactiveRunTrigger,
  RunNowResponse,
  TaskService,
} from "./contracts";
import {
  createCheckInGate,
  createCheckInPinger,
  drainLeasedWork,
  logged,
} from "./engine-pings";
import {
  assembleCheckInActions,
  catalogueOnce,
  contextOf,
  outcomeOf,
  readScopeIds,
  repeatOf,
  type ServerCatalogue,
  unreachedAppsForRun,
} from "./engine-tools";
import {
  proactiveInitiator,
  proactiveRunIdOf,
  refusalsFor,
} from "./restriction";
import type { CheckInApp } from "./scope-types";
import {
  PROACTIVE_RUN_KIND,
  type ProactiveStore,
  STOPPED_BEFORE_FINISHING,
} from "./store";
import {
  ProactiveRefusedError,
  type ProactiveSetting,
  SKIPPED_BECAUSE,
} from "./types";
import { checkInWindow, researchInstruction } from "./window";

export { PROACTIVE_RUN_KIND, repeatOf };

const RUN_LEASE_MS = 10 * 60_000;
const RUN_NOW_GAP_MS = 10 * 60_000;
const payloadSchema = z.object({
  settingId: z.string().min(1),
  runId: z.string().min(1),
  trigger: z.enum(["schedule", "run_now"]).default("schedule"),
});
/** Default per-Bot daily check-in cap when no admin setting overrides it. */
export const DEFAULT_DAILY_RUNS = 24;

export type ProactiveScope = {
  ownerUserId: string;
  channelId: string;
  agentId: string;
  threadId: string;
};

export type ProactiveEngineDeps = {
  store: ProactiveStore;
  memory?: Pick<MemoryStore, "formMemory">;
  queue: WorkQueue;
  owner: string;
  runTurn: TurnRunner;
  resolveScope(
    ownerUserId: string,
    channelId: string,
    agentId: string,
  ): Promise<ProactiveScope | null>;
  attention: AttentionDelivery;
  admin?: ProactiveAdmin;
  tasks?: Pick<TaskService, "startFromItem">;
  readableApps?(ownerUserId: string, agentId: string): Promise<CheckInApp[]>;
  catalogue: { listServers: ServerCatalogue };
  deniedToolNames?(ownerUserId: string, agentId: string): Promise<string[]>;
  mintThreadId(): string;
  now?: () => Date;
};

export function createProactiveEngine(deps: ProactiveEngineDeps) {
  const now = deps.now ?? (() => new Date());
  const allowed = (ownerUserId: string) =>
    deps.admin
      ? deps.admin.proactiveAllowed(ownerUserId)
      : Promise.resolve(true);
  const dailyRuns = (agentId: string) =>
    deps.admin
      ? deps.admin.proactiveDailyRuns(agentId)
      : Promise.resolve(DEFAULT_DAILY_RUNS);
  const automation = createAutomationRunner({ runTurn: deps.runTurn });
  const { tryPing, pingPass } = createCheckInPinger({
    store: deps.store,
    attention: deps.attention,
    allowed,
  });
  const { gateOf, skip } = createCheckInGate({
    store: deps.store,
    allowed,
    dailyRuns,
    resolveScope: deps.resolveScope,
    ...(deps.readableApps ? { readableApps: deps.readableApps } : {}),
  });

  const running = new Map<
    string,
    { setting: ProactiveSetting; reached: boolean; catalogue: ServerCatalogue }
  >();

  async function run(
    settingId: string,
    runId: string,
    trigger: ProactiveRunTrigger,
    signal: AbortSignal,
  ) {
    const setting = await deps.store.byId(settingId);
    if (!setting?.enabled) return;
    const gate = await gateOf(setting);
    if ("skip" in gate) return skip(setting, runId, trigger, gate.skip);
    const lastRead = await deps.store.windowStart(setting.id);
    const threadId = deps.mintThreadId();
    const admitted = await deps.store.beginRun({
      id: runId,
      setting,
      trigger,
      threadId,
      dailyLimit: await dailyRuns(setting.agentId),
    });
    if (admitted !== true)
      return skip(
        setting,
        runId,
        trigger,
        admitted === "capped" ? "capped" : "busy",
      );

    let closed = false;
    let recorded = false;
    let status: "succeeded" | "error" = "error";
    let lastError: string | null = STOPPED_BEFORE_FINISHING;
    try {
      await deps.store.recordRun(setting.id, "running");
      const prior = await deps.store.priorItems(
        setting.ownerUserId,
        setting.agentId,
      );
      const turn = {
        setting,
        reached: false,
        catalogue: catalogueOnce(deps.catalogue),
      };
      running.set(runId, turn);
      const instruction = researchInstruction(
        setting,
        checkInWindow(lastRead, now()),
        contextOf(prior, setting.agentId),
        trigger,
        gate.apps.map((app) => app.title),
        deps.memory !== undefined,
      );
      let thrown: unknown = null;
      try {
        const outcome = await automation.executeTurn(
          {
            initiator: "proactive",
            ownerUserId: setting.ownerUserId,
            botId: setting.agentId,
            channelId: setting.channelId,
            threadId,
            routineId: `proactive:${setting.id}`,
            runId,
            prompt: instruction,
            readOnly: true,
            auditInitiator: proactiveInitiator(runId),
            userMessage: {
              id: `check-in:${runId}`,
              role: "user",
              content: instruction,
            },
            skipPauseCheck: true,
            skipBusySignal: true,
          },
          signal,
        );
        if (outcome.status === "failed") thrown = outcome.error;
        else if (outcome.status === "skipped")
          thrown = new Error(outcome.reason);
        else if (outcome.status === "waiting")
          thrown = new Error(outcome.message);
      } finally {
        running.delete(runId);
      }
      if (turn.reached)
        await recordHeadlessUsage({
          ownerUserId: setting.ownerUserId,
          agentId: setting.agentId,
          threadId,
          runId,
        });
      const [raised, reads] = await Promise.all([
        deps.store.countSuggestions(runId),
        deps.store.readsFor(runId),
      ]);
      const { outcome, error } = outcomeOf({
        thrown,
        raised,
        reads: reads.length,
        unreached: await unreachedAppsForRun(
          reads,
          runId,
          deps.store,
          turn.catalogue,
        ),
      });
      await deps.store.finishRun(runId, {
        outcome,
        itemsRaised: raised,
        reads: reads.length,
        error,
      });
      closed = true;
      status = outcome === "failed" ? "error" : "succeeded";
      lastError = error;
      await deps.store.recordRun(setting.id, status, lastError);
      recorded = true;
      if (raised > 0)
        await tryPing(setting.ownerUserId).catch(
          logged("proactive-ping-error"),
        );
    } finally {
      const logClose = logged("proactive-run-close-error");
      if (!closed)
        await deps.store
          .finishRun(runId, {
            outcome: "failed",
            itemsRaised: await deps.store
              .countSuggestions(runId)
              .catch(() => 0),
            reads: 0,
            error: STOPPED_BEFORE_FINISHING,
          })
          .catch(logClose);
      if (!recorded)
        await deps.store
          .recordRun(setting.id, status, lastError)
          .catch(logClose);
    }
  }

  return {
    researchInstruction,
    allowed,
    async toolsForTurn(input: {
      ownerUserId: string;
      agentId: string;
      initiator: AuditInitiator;
    }): Promise<HeadlessTool[]> {
      const runId = proactiveRunIdOf(input.initiator);
      const turn = runId ? running.get(runId) : undefined;
      const setting = turn?.setting;
      if (
        !runId ||
        !turn ||
        !setting ||
        setting.ownerUserId !== input.ownerUserId ||
        setting.agentId !== input.agentId
      )
        return [];
      turn.reached = true;
      const own = assembleCheckInActions(deps, setting, runId, turn.catalogue);
      const ownNames = new Set(own.map((tool) => tool.definition.name));
      const denied = (
        (await deps.deniedToolNames?.(input.ownerUserId, input.agentId)) ?? []
      ).filter((name) => !ownNames.has(name));
      return [...own, ...refusalsFor([...new Set(denied)])];
    },
    async create(
      ownerUserId: string,
      input: unknown,
      options: { refuseExisting?: boolean } = {},
    ) {
      const ids = readScopeIds(input);
      if (
        !ids ||
        !(await deps.resolveScope(ownerUserId, ids.channelId, ids.agentId))
      )
        throw new ProactiveRefusedError(
          "Choose one of your Bots and a conversation it's in.",
        );
      return deps.store.create(
        ownerUserId,
        input,
        deps.mintThreadId(),
        options,
      );
    },
    async runNow(ownerUserId: string, id: string): Promise<RunNowResponse> {
      const setting = await deps.store.get(ownerUserId, id);
      if (!setting.enabled)
        throw new ProactiveRefusedError(
          "Turn on check-ins for this Bot first.",
        );
      const latest = await deps.store.latestRun(setting.id);
      if (latest?.outcome === "running")
        throw new ProactiveRefusedError("This Bot is checking in now.");
      const last = await deps.store.lastCheckIn(setting.id);
      const wait = last
        ? RUN_NOW_GAP_MS - (now().getTime() - last.startedAt.getTime())
        : 0;
      if (wait > 0) {
        const minutes = Math.ceil(wait / 60_000);
        throw new ProactiveRefusedError(
          `This Bot checked in less than ten minutes ago. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
        );
      }
      const runId = crypto.randomUUID();
      const gate = await gateOf(setting);
      if ("skip" in gate) {
        await skip(setting, runId, "run_now", gate.skip);
        return {
          queued: false,
          skipped: gate.skip,
          why: SKIPPED_BECAUSE[gate.skip],
        };
      }
      const payload = { settingId: setting.id, runId, trigger: "run_now" };
      const offered = await deps.queue.offer({
        kind: PROACTIVE_RUN_KIND,
        key: `${setting.id}:now:${latest?.id ?? "first"}`,
        payload,
      });
      if (offered === "already" && !(await deps.store.runQueued(setting.id)))
        await deps.queue.offer({
          kind: PROACTIVE_RUN_KIND,
          key: `${setting.id}:now:${runId}`,
          payload,
        });
      return { queued: true };
    },
    async dismiss(ownerUserId: string, suggestionId: string) {
      return deps.store.resolveSuggestion(
        ownerUserId,
        suggestionId,
        "dismissed",
      );
    },
    async start(ownerUserId: string, suggestionId: string) {
      if (!deps.tasks)
        throw new ProactiveRefusedError("Starting a task isn't available yet.");
      const suggestion = await deps.store.suggestion(ownerUserId, suggestionId);
      const setting = await deps.store.get(ownerUserId, suggestion.settingId);
      if (
        !(await deps.resolveScope(
          ownerUserId,
          setting.channelId,
          suggestion.agentId,
        ))
      )
        throw new ProactiveRefusedError(
          "This Bot or its conversation is no longer available to you.",
        );
      const started = await deps.store.resolveSuggestion(
        ownerUserId,
        suggestionId,
        "started",
      );
      const { id, agentId, title, detail, sourceApp, sourceLink } = started;
      try {
        const task = await deps.tasks.startFromItem({
          ownerUserId,
          item: { id, agentId, title, detail, sourceApp, sourceLink },
        });
        return { suggestion: started, task };
      } catch (error) {
        await deps.store.reopenSuggestion(ownerUserId, suggestionId);
        throw error;
      }
    },
    async sweep() {
      await deps.store.closeStaleRuns(RUN_LEASE_MS);
      await pingPass();
      for (const setting of await deps.store.claimDue()) {
        const runId = crypto.randomUUID();
        await deps.queue.offer({
          kind: PROACTIVE_RUN_KIND,
          key: `${setting.id}:${runId}`,
          payload: { settingId: setting.id, runId, trigger: "schedule" },
        });
      }
      await drainLeasedWork(
        { queue: deps.queue, owner: deps.owner, leaseMs: RUN_LEASE_MS },
        PROACTIVE_RUN_KIND,
        async (payload, signal) => {
          const { settingId, runId, trigger } = payloadSchema.parse(payload);
          await run(settingId, runId, trigger, signal);
        },
      );
    },
  };
}

export type ProactiveEngine = ReturnType<typeof createProactiveEngine>;
