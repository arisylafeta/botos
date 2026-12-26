import type { AgUiAbstractAgent as AbstractAgent } from "@openbot/toolkit/turn";
import { sql } from "drizzle-orm";
import type { ToolSelection } from "../agent-builder";
import { CoworkerUnavailableError } from "../agents/agent-resolver";
import { mintRunAssertion, readRunAssertion } from "../agents/callback-token";
import { wireCoordination } from "../agents/coordination-wiring";
import {
  createAgentFetch,
  createAgentWebSocketFactory,
} from "../agents/endpoint";
import { wakeUpTools } from "../agents/wake-up";
import { createArtifactEventHub, createArtifactStore } from "../artifacts";
import {
  type AuditInitiator,
  PERSON_INITIATOR,
  recordAuditEvent,
} from "../audit";
import {
  createBackgroundAgentRuntime,
  createBgCallbackIngress,
  createDefaultDriverRegistry,
  createMcpCallbackServer,
} from "../background-agents";
import { createGoalContinuationService } from "../bot-dock";
import {
  loadAttachmentForTurn,
  markAttachmentsSent,
} from "../channels/attachments";
import {
  CHANNEL_ACTIVITY_TOPIC,
  type ChannelActivityEvent,
} from "../channels/events";
import { toThreadMessages } from "../chat/pause-tools";
import { createChatStore } from "../chat/store";
import { InMemoryRunHub } from "../chat/stream-bus";
import type { DeploymentConfig } from "../config";
import { hostAccessTools } from "../host-access/tools";
import { offeredMemoryTools } from "../memory/tools";
import { appAccessTools } from "../plugins/app-access-tool";
import {
  connectedSystems,
  grantedSkills,
  grantedTools,
} from "../plugins/tools";
import { checkInOfferTools } from "../proactive/offer-tool";
import type { PiAgUiAgent } from "../runtime/pi-agent";
import { createUserInstructionsStore } from "../user-instructions";
import { createTinyFishGrantedTools } from "../web/tinyfish-tools";
import { createWorkQueue } from "../work/queue";
import type { BootBindings } from "./wire-bindings";
import type { CoreServices } from "./wire-core";
import type { GovernanceServices } from "./wire-governance";
import type { ModelMemoryServices } from "./wire-models-memory";
import type { PluginServices } from "./wire-plugins";
import { wireRoutineRunner } from "./wire-routine-runner";

export function wireTurnRuntime(
  config: DeploymentConfig,
  core: CoreServices,
  gov: GovernanceServices,
  plugins: PluginServices,
  mm: ModelMemoryServices,
  bindings: BootBindings,
) {
  const {
    database,
    agentProfileStore,
    channelStore,
    peopleStore,
    bootAuditStore,
    actorFor,
    channelSourceForRun,
    sourceForCoordinationRun,
    chooseSkills,
  } = core;
  const {
    actionCardStore,
    actionCardEvents,
    notifyPushForActionCard,
    notifyPushForTurn,
    botGoalsStore,
    botGoalController,
    approvalService,
    proactiveStore,
  } = gov;
  const { composio, sharedUseStore, pluginStore, handoffDesk } = plugins;
  const {
    hostAccessBroker,
    personalMemoryStore,
    memoryIngestion,
    teamBots,
    wakeUpStore,
  } = mm;

  const tinyfishApiKey = process.env.TINYFISH_API_KEY?.trim() || undefined;
  const tinyfishTools = tinyfishApiKey
    ? createTinyFishGrantedTools(tinyfishApiKey)
    : [];

  const loadToolsForActor =
    (actorId: string, initiator: AuditInitiator = PERSON_INITIATOR) =>
    async (botId: string) => [
      ...tinyfishTools,
      ...wakeUpTools({
        store: wakeUpStore,
        ownerUserId: actorId,
        agentId: botId,
        initiator,
      }),
      ...offeredMemoryTools(config.edition, {
        store: personalMemoryStore,
        ingestion: memoryIngestion,
        ownerUserId: actorId,
        agentId: botId,
      }),
      ...appAccessTools({
        store: pluginStore,
        botId,
        actorId,
        composioConfigured: Boolean(composio),
        ...(composio ? { directory: () => composio.broker.listApps() } : {}),
        sharedAudience: sharedUseStore.admitsPerson,
      }),
      ...checkInOfferTools({
        ownerUserId: actorId,
        agentId: botId,
        allowed: (owner) => bindings.proactiveAllowed(owner),
        list: (owner) => proactiveStore.list(owner),
      }),
      ...(await grantedTools({
        store: pluginStore,
        botId,
        actorId,
        initiator,
        credentialActorFor: teamBots.credentialActorFor(actorId, botId),
      })),
      ...hostAccessTools({
        broker: hostAccessBroker,
        botId,
        actorId,
        auditStore: bootAuditStore,
        initiator,
      }),
    ];

  const userInstructionsStore = createUserInstructionsStore(database);
  const loadInstructionsForActor = (actorId: string) => () =>
    userInstructionsStore.read(actorId);
  const loadAttachmentForActor =
    (actorId: string) => (id: string, threadId: string) =>
      loadAttachmentForTurn(database, { actorId, threadId }, id);
  const markAttachmentsSentForActor =
    (actorId: string) => (ids: readonly string[], threadId: string) =>
      markAttachmentsSent(database, { actorId, threadId }, ids);

  const signRunForActor =
    (
      actorId: string,
      initiator: AuditInitiator = PERSON_INITIATOR,
      depth?: number,
    ) =>
    (
      botId: string,
      runId: string,
      threadId?: string,
      previousAssertion?: unknown,
    ) => {
      const previous = readRunAssertion(
        previousAssertion,
        config.keyEncryptionKey,
      );
      if (previous?.handoff) {
        if (previous.botId !== botId || previous.actorId !== actorId) {
          throw new Error(
            "The delegated run identity does not match this Bot and owner.",
          );
        }
        return previousAssertion as string;
      }
      return mintRunAssertion(
        {
          botId,
          actorId,
          runId,
          threadId,
          initiator,
          ...(depth ? { depth } : {}),
        },
        config.keyEncryptionKey,
      );
    };

  const loadVendors = async () =>
    connectedSystems(await pluginStore.listServers());

  const selectionForActor = (actorId: string): ToolSelection => ({
    loadSkills: (botId) => grantedSkills({ store: pluginStore, botId }),
    choose: chooseSkills,
    record: async (botId, selection) => {
      await recordAuditEvent(bootAuditStore, {
        eventType: "mcp.tools_discovered",
        targetType: "bot",
        targetId: botId,
        actorUserId: actorId,
        payload: {
          bot: botId,
          reason: selection.reason,
          granted: selection.granted,
          offered: selection.offered.length,
          skills: selection.skills,
          ...(selection.limit === undefined ? {} : { limit: selection.limit }),
        },
      });
    },
  });

  const agentFetch = createAgentFetch({
    allowPrivateHosts: config.computer?.allowPrivateHosts === true,
    allowedHosts: config.agentEndpointAllowedHosts,
    ...(config.thisMachineHost
      ? { thisMachineHost: config.thisMachineHost }
      : {}),
    onRefusal: ({ address, reason }) => {
      void recordAuditEvent(bootAuditStore, {
        eventType: "agent.dial_refused",
        targetType: "agent_endpoint",
        targetId: address,
        payload: { address, reason },
      }).catch((error) => {
        console.error("Could not record a refused agent dial.", error);
      });
    },
  });

  const { coordination, coordinationForActor } = wireCoordination({
    handoffDesk,
    config,
    approvalService,
    agentProfileStore,
    actorFor,
    channelSourceForRun,
    database,
    pluginStore,
    bootAuditStore,
    peopleStore,
    sourceForCoordinationRun,
    channelStore,
    notify: (scope, input) => bindings.deliveryNotifications(scope, input),
  });

  const buildAgentFor = async ({
    ownerUserId,
    agentId,
    initiator,
    depth,
    subagent,
  }: {
    ownerUserId: string;
    agentId: string;
    initiator: AuditInitiator;
    depth?: number;
    subagent?: boolean;
  }) => {
    const actor = await actorFor(ownerUserId);
    let agent: AbstractAgent | undefined;
    try {
      agent = await bindings.resolveAgentForActor(actor, agentId, {
        initiator,
        depth,
        ...(subagent ? { subagent } : {}),
      });
    } catch (error) {
      if (!(error instanceof CoworkerUnavailableError)) throw error;
    }
    if (!agent) {
      const error = new Error(
        `That Bot is no longer registered, so this routine has nothing to run: ${agentId}.`,
      );
      error.name = "RoutineBotNotRegistered";
      throw error;
    }
    return agent;
  };

  const chatWorkerId = `${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const chatStore = createChatStore(database);
  const chatStreamBus = new InMemoryRunHub();
  const activeSteerableAgents = new Map<string, PiAgUiAgent>();
  bindings.readChatThreadMessages = async (params) =>
    toThreadMessages(await chatStore.listMessages(params.threadId));

  const backgroundAgentDriverRegistry = createDefaultDriverRegistry();
  const agentWebSocketFactory = createAgentWebSocketFactory({
    allowPrivateHosts: config.computer?.allowPrivateHosts === true,
    allowedHosts: config.agentEndpointAllowedHosts,
    ...(config.thisMachineHost
      ? { thisMachineHost: config.thisMachineHost }
      : {}),
    onRefusal: ({ address, reason }) => {
      void recordAuditEvent(bootAuditStore, {
        eventType: "bg_agent.dial_refused",
        targetType: "background_agent",
        targetId: address,
        payload: { address, reason },
      }).catch(() => {});
    },
  });

  let goalContinuationRef: ReturnType<
    typeof createGoalContinuationService
  > | null = null;

  const backgroundAgentRuntime = createBackgroundAgentRuntime({
    database,
    queue: createWorkQueue(database),
    driverRegistry: backgroundAgentDriverRegistry,
    encryptionKey: config.keyEncryptionKey,
    auditStore: bootAuditStore,
    actionCards: {
      store: actionCardStore,
      events: actionCardEvents,
      notifyPush: notifyPushForActionCard,
    },
    goalsStore: botGoalsStore,
    callbackBaseUrl: config.publicUrl ?? `http://127.0.0.1:${config.port}`,
    fetchFn: agentFetch,
    createWebSocket: agentWebSocketFactory,
    endpointOptions: {
      allowPrivateHosts: config.computer?.allowPrivateHosts === true,
      allowedHosts: config.agentEndpointAllowedHosts,
      ...(config.thisMachineHost
        ? { thisMachineHost: config.thisMachineHost }
        : {}),
    },
    resolveDirectThread: async (ownerUserId, botId) => {
      const actor = await actorFor(ownerUserId);
      const channel = await channelStore.direct(actor, botId);
      return channel
        ? { threadId: channel.threadId, channelId: channel.id }
        : null;
    },
    onThreadWorkChanged: (threadId) => channelStore.signalWork(threadId),
    onGoalWaitBarrierCleared: async ({
      userId,
      botId,
      threadId,
      channelId,
    }) => {
      const goal = await botGoalsStore
        .getLatestForOwner(userId, botId)
        .catch(() => null);
      if (goal?.status !== "active" || goal.wait_barrier) return;
      await goalContinuationRef?.kickoffIfIdle(userId, botId, goal, {
        threadId,
        channelId,
      });
    },
  });
  bindings.listReachableBackgroundAgents = (actor, fromBotId) =>
    backgroundAgentRuntime.listReachableAgentsForBot(actor, fromBotId);

  const goalContinuation = createGoalContinuationService({
    chatStore,
    streamBus: chatStreamBus,
    workerId: chatWorkerId,
    goalController: botGoalController,
    getChatRunnerDeps: () => bindings.getChatRunnerDeps(),
    notifyChannelActivity: async ({ channelId, userId, botId, busy }) => {
      const event: ChannelActivityEvent = {
        channelId,
        memberIds: [userId],
        lastMessage: null,
        lastMessageAt: null,
        lastMessageAgentId: botId,
        busy,
      };
      await database.execute(
        sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
      );
    },
    onTurnComplete: (event) => {
      void notifyPushForTurn(event);
    },
    hasActiveBackgroundAgents: (userId, botId) =>
      backgroundAgentRuntime.hasActiveBackgroundAgentsForBot(userId, botId),
  });
  goalContinuationRef = goalContinuation;
  bindings.publishGoalUpdated = goalContinuation.publishGoalUpdated;
  bindings.resolveGoalJudgeThreadId = goalContinuation.getLastThreadId;

  const backgroundAgentIngress = createBgCallbackIngress({
    runtime: backgroundAgentRuntime,
    isOwnerActive: async (ownerUserId) => {
      const person = await peopleStore.find(ownerUserId);
      return Boolean(person && !person.revoked);
    },
  });
  const backgroundAgentMcp = createMcpCallbackServer({
    runtime: backgroundAgentRuntime,
    ingress: backgroundAgentIngress,
    databaseUrl: config.databaseUrl,
  });
  const artifactStore = createArtifactStore(database);
  const artifactEvents = createArtifactEventHub();

  const routineRunner = wireRoutineRunner({
    core,
    gov,
    plugins,
    chatStore,
    chatStreamBus,
    chatWorkerId,
    buildAgentFor,
  });

  return {
    loadToolsForActor,
    userInstructionsStore,
    loadInstructionsForActor,
    loadAttachmentForActor,
    markAttachmentsSentForActor,
    signRunForActor,
    loadVendors,
    selectionForActor,
    agentFetch,
    coordination,
    coordinationForActor,
    buildAgentFor,
    chatWorkerId,
    chatStore,
    chatStreamBus,
    activeSteerableAgents,
    goalContinuation,
    backgroundAgentRuntime,
    backgroundAgentIngress,
    backgroundAgentMcp,
    artifactStore,
    artifactEvents,
    routineRunner,
  };
}

export type TurnRuntimeServices = ReturnType<typeof wireTurnRuntime>;
