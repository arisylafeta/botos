import { eq, lte } from "drizzle-orm";
import {
  createAgentFetch,
  createAgentWebSocketFactory,
} from "../agents/endpoint";
import { recordAuditEvent } from "../audit";
import { createGoalBarrierPort } from "../bot-dock/barrier-port";
import { type CredentialSecretReader, decryptSecret } from "../credentials";
import { credentials } from "../db/schema";
import type { DriverRegistry } from "./drivers/registry";
import { createBgStreamBus } from "./events";
import { createBgPermissionPolicy } from "./permission-policy";
import { createActionCardHandlers } from "./runtime/action-cards";
import { createBudgetAndLimits } from "./runtime/budget-and-limits";
import { createDriverContextOps } from "./runtime/driver-context";
import {
  createEventProjector,
  type RecordEventInput,
  type RecordEventResult,
} from "./runtime/event-projector";
import { createSessionLifecycle } from "./runtime/session-lifecycle";
import { createSessionQueries } from "./runtime/session-queries";
import {
  type BackgroundAgentRuntimeDeps,
  isLocalHostSubprocessAllowed,
  type RuntimeCore,
} from "./runtime/types";
import { createGitWorktreeManager } from "./worktree-manager";

export {
  assertLocalHostSubprocessAllowed,
  type BackgroundAgentRuntimeDeps,
  BG_AGENT_CALLBACK_KIND,
  BG_AGENT_CONTROL_KIND,
  BG_AGENT_DISPATCH_KIND,
  BG_AGENT_REAP_KIND,
  BG_AGENT_WATCH_KIND,
  BG_REPLY_NOTIFY_CHANNEL,
  type BgMessageDto,
  type BgPendingDecisionOption,
  type BgPendingSessionDecision,
  type BgRunDto,
  type BgSessionCallbackEntry,
  type BgSessionDetailDto,
  type BgSessionStepEntry,
  type BgSessionSummaryDto,
  type BotGrantPolicy,
  buildBackgroundContextInstructions,
  type CallbackWorkPayload,
  type ControlWorkPayload,
  type CreateSessionInput,
  type DispatchFromBotInput,
  type DispatchFromBotResult,
  type DispatchWorkPayload,
  getBotGrantPolicy,
  isLocalHostSubprocessAllowed,
  mergeLimitsPreservingGrantPolicies,
  type PersistedBackgroundAgentLimits,
  parseAllowLocalHostDetect,
  parseLimits,
  readBotGrantPolicies,
  type StartRunInput,
  type WatchWorkPayload,
} from "./runtime/types";

export type { RecordEventInput, RecordEventResult };

export type BackgroundAgentRuntime = ReturnType<
  typeof createBackgroundAgentRuntime
>;

const DEFAULT_DISPOSE_TIMEOUT_MS = 5_000;

export function createBackgroundAgentRuntime(deps: BackgroundAgentRuntimeDeps) {
  const {
    database,
    queue,
    driverRegistry,
    encryptionKey,
    auditStore,
    actionCards,
    goalBarrierPort: explicitGoalBarrierPort,
    goalsStore,
    fetchFn,
    onThreadWorkChanged,
    onGoalWaitBarrierCleared,
  } = deps;

  const goalBarrierPort =
    explicitGoalBarrierPort ??
    (goalsStore ? createGoalBarrierPort(goalsStore) : undefined);

  const now = deps.now ?? (() => new Date());
  const worktreeManager = deps.worktreeManager ?? createGitWorktreeManager();
  const permissionPolicy = deps.permissionPolicy ?? createBgPermissionPolicy();
  const streamBus = deps.streamBus ?? createBgStreamBus();
  const callbackBase = deps.callbackBaseUrl.replace(/\/+$/, "");

  const recordDialRefusal = ({
    address,
    reason,
  }: {
    address: string;
    reason: string;
  }) => {
    void recordAuditEvent(auditStore, {
      eventType: "bg_agent.dial_refused",
      targetType: "background_agent",
      targetId: address,
      payload: { address, reason },
    }).catch(() => {});
  };

  // Fail-closed SSRF-hardened HTTP fetch & DNS-checked WebSocket factory injected into every
  // DriverConnectionContext across both `probe()` and live runs/watches/controls.
  const guardedFetch = (fetchFn ??
    createAgentFetch({
      allowPrivateHosts: deps.endpointOptions?.allowPrivateHosts ?? false,
      ...(deps.endpointOptions?.allowedHosts
        ? { allowedHosts: deps.endpointOptions.allowedHosts }
        : {}),
      ...(deps.endpointOptions?.thisMachineHost
        ? { thisMachineHost: deps.endpointOptions.thisMachineHost }
        : {}),
      ...(deps.endpointOptions?.fetchImpl
        ? { fetchImpl: deps.endpointOptions.fetchImpl }
        : {}),
      ...(deps.endpointOptions?.dnsLookup
        ? { dnsLookup: deps.endpointOptions.dnsLookup }
        : {}),
      onRefusal: recordDialRefusal,
    })) as typeof fetch;

  const guardedCreateWebSocket =
    deps.createWebSocket ??
    createAgentWebSocketFactory({
      allowPrivateHosts: deps.endpointOptions?.allowPrivateHosts ?? false,
      ...(deps.endpointOptions?.allowedHosts
        ? { allowedHosts: deps.endpointOptions.allowedHosts }
        : {}),
      ...(deps.endpointOptions?.thisMachineHost
        ? { thisMachineHost: deps.endpointOptions.thisMachineHost }
        : {}),
      ...(deps.endpointOptions?.fetchImpl
        ? { fetchImpl: deps.endpointOptions.fetchImpl }
        : {}),
      ...(deps.endpointOptions?.createWebSocketImpl
        ? { createWebSocketImpl: deps.endpointOptions.createWebSocketImpl }
        : {}),
      ...(deps.endpointOptions?.dnsLookup
        ? { dnsLookup: deps.endpointOptions.dnsLookup }
        : {}),
      onRefusal: recordDialRefusal,
    });

  // Per-agent in-process queue ahead of `pg_advisory_xact_lock` transactions so bursts
  // on one replica do not starve the Postgres connection pool.
  const agentLockTails = new Map<string, Promise<void>>();
  async function withLocalAgentTxQueue<T>(
    agentId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = agentLockTails.get(agentId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    agentLockTails.set(agentId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (agentLockTails.get(agentId) === tail) {
        agentLockTails.delete(agentId);
      }
    }
  }

  // Per-session causal event queue + bounded DB write concurrency (max 4) for `recordEvent`.
  const sessionEventTails = new Map<string, Promise<void>>();
  async function withSessionEventQueue<T>(
    sessionId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = sessionEventTails.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    sessionEventTails.set(sessionId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (sessionEventTails.get(sessionId) === tail) {
        sessionEventTails.delete(sessionId);
      }
    }
  }

  let activeEventWrites = 0;
  const eventWriteWaiters: Array<() => void> = [];
  const MAX_CONCURRENT_EVENT_WRITES = 4;
  async function withEventWriteSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (activeEventWrites >= MAX_CONCURRENT_EVENT_WRITES) {
      await new Promise<void>((resolve) => {
        eventWriteWaiters.push(resolve);
      });
    }
    activeEventWrites += 1;
    try {
      return await fn();
    } finally {
      activeEventWrites -= 1;
      eventWriteWaiters.shift()?.();
    }
  }

  const credentialReader: CredentialSecretReader = deps.credentialReader ?? {
    async readSecret(id: string) {
      const [row] = await database
        .select({
          encryptedValue: credentials.encryptedValue,
          revokedAt: credentials.revokedAt,
        })
        .from(credentials)
        .where(eq(credentials.id, id))
        .limit(1);
      return row ?? null;
    },
  };

  const activeConnectionIds = new Set<string>();
  const trackConnectionId = (connectionId: string) => {
    if (connectionId) activeConnectionIds.add(connectionId);
  };

  const isLocalHostAllowed = () =>
    isLocalHostSubprocessAllowed(deps.allowLocalHostSubprocess);

  const core: RuntimeCore = {
    database,
    queue,
    driverRegistry,
    encryptionKey,
    auditStore,
    credentialReader,
    worktreeManager,
    permissionPolicy,
    actionCards,
    goalBarrierPort,
    goalsStore,
    streamBus,
    callbackBase,
    guardedFetch,
    guardedCreateWebSocket,
    resolveBotNameOverride: deps.resolveBotName,
    resolveDirectThread: deps.resolveDirectThread,
    onThreadWorkChanged,
    onGoalWaitBarrierCleared,
    now,
    isLocalHostAllowed,
    trackConnectionId,
    withLocalAgentTxQueue,
    withSessionEventQueue,
    withEventWriteSlot,
  };

  const queries = createSessionQueries(core);
  const budget = createBudgetAndLimits(core);
  let projectorRef: ReturnType<typeof createEventProjector> | null = null;
  const driverCtx = createDriverContextOps(core, queries, () => {
    if (!projectorRef) {
      throw new Error("Background agent event projector not initialized.");
    }
    return projectorRef.recordEvent;
  });
  const projector = createEventProjector(core, queries, budget);
  projectorRef = projector;
  const lifecycle = createSessionLifecycle(core, queries, budget, driverCtx);
  const actionCardHandlers = createActionCardHandlers(
    core,
    queries,
    budget,
    lifecycle,
  );

  async function disposeAll(
    timeoutMs = DEFAULT_DISPOSE_TIMEOUT_MS,
  ): Promise<void> {
    streamBus.dispose();
    const ids = Array.from(activeConnectionIds);
    activeConnectionIds.clear();

    const registryWithBulkDispose = driverRegistry as DriverRegistry & {
      disposeAll?: () => Promise<void>;
    };

    const disposeTasks: Promise<unknown>[] = ids.map((id) =>
      driverRegistry.disposeConnection(id).catch(() => {}),
    );
    if (typeof registryWithBulkDispose.disposeAll === "function") {
      disposeTasks.push(registryWithBulkDispose.disposeAll().catch(() => {}));
    }
    if (disposeTasks.length === 0) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(disposeTasks),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(100, timeoutMs));
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  return {
    database,
    queue,
    driverRegistry,
    worktreeManager,
    permissionPolicy,
    streamBus,
    encryptionKey,
    auditStore,
    callbackBaseUrl: callbackBase,
    resolveDirectThread: deps.resolveDirectThread,
    now,
    isLocalHostSubprocessAllowed: isLocalHostAllowed,
    disposeAll,

    // Core session & run lifecycle
    createSession: lifecycle.createSession,
    startRun: lifecycle.startRun,
    dispatchFromBot: lifecycle.dispatchFromBot,
    replyToSession: lifecycle.replyToSession,
    steerSession: lifecycle.steerSession,
    cancelSession: lifecycle.cancelSession,
    resolvePermission: lifecycle.resolvePermission,
    respondInput: lifecycle.respondInput,
    listSessions: queries.listSessions,
    getSessionDetail: queries.getSessionDetail,
    recordEvent: projector.recordEvent,
    probeAgent: driverCtx.probeAgent,
    cleanupSessionWorktree: lifecycle.cleanupSessionWorktree,

    // Helpers for callbacks, tools, runners, and wiring
    loadAgentById: queries.loadAgentById,
    loadSessionAndAgent: queries.loadSessionAndAgent,
    listReachableAgentsForBot: queries.listReachableAgentsForBot,
    resolveBotName: queries.resolveBotName,
    resolveDriverConnectionContext: driverCtx.resolveDriverConnectionContext,
    decryptOptionalCredential: driverCtx.decryptOptionalCredential,
    buildDriverStartInput: driverCtx.buildDriverStartInput,
    decryptWorkToken: (encrypted: string) =>
      decryptSecret(encryptionKey, encrypted),
    appendMessage: budget.appendMessage,
    scheduleBotWakeupOrTripBreaker: budget.scheduleBotWakeupOrTripBreaker,
    upsertBackgroundActionCard: budget.upsertBackgroundActionCard,
    upsertProactiveBackgroundActionCard:
      budget.upsertProactiveBackgroundActionCard,
    enqueueHostCommand: driverCtx.enqueueHostCommand,
    leaseNextHostCommand: driverCtx.leaseNextHostCommand,
    recordHostEvent: driverCtx.recordHostEvent,
    findSessionForActionCard: actionCardHandlers.findSessionForActionCard,
    resolveActionCard: actionCardHandlers.resolveActionCard,
    steerFromActionCard: actionCardHandlers.steerFromActionCard,
    hasActiveBackgroundAgentsForBot: queries.hasActiveBackgroundAgentsForBot,
    clearGoalWaitBarrierIfDone: budget.clearGoalWaitBarrierIfDone,
    findStalePendingSteers: lifecycle.findStalePendingSteers,
    markSteerConsumedByHook: lifecycle.markSteerConsumedByHook,
    /** Expose `lte` check helper used by reaper. */
    _internal: { lte },
  };
}
