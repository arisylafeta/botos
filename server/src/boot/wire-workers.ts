import { workOwner } from "@openbot/shared/work-owner";
import { and, eq } from "drizzle-orm";
import { createActionCardTools } from "../action-cards";
import {
  auditRoutineStore,
  guardDeliveryStore,
  guardHostAccess,
  installEnterpriseControls,
  proactiveAdmin,
} from "../admin/controls";
import { canUseComputer } from "../agents/computer-access";
import { startHandoffDelivery } from "../agents/handoff-wiring";
import { serverTurnAdmission } from "../agents/turn-admission";
import { createWakeUpRunner } from "../agents/wake-up";
import { PERSON_INITIATOR, recordAuditEvent } from "../audit";
import {
  BG_AGENT_CALLBACK_KIND,
  BG_AGENT_CONTROL_KIND,
  BG_AGENT_DISPATCH_KIND,
  BG_AGENT_WATCH_KIND,
  createBackgroundAgentRunners,
} from "../background-agents";
import { botBrowserNetwork } from "../browser/bot-browser";
import { createChatTurnRunner } from "../chat/headless-turn";
import { createHeadlessComputerTools } from "../computer/headless-tools";
import type { DeploymentConfig } from "../config";
import { intelligenceChannelMappings } from "../db/schema";
import { createDeliveryRouter } from "../delivery/router";
import { configuredDeliveryProviders } from "../delivery/routes";
import { DeliveryRefusedError } from "../delivery/types";
import { editionHasMemory } from "../edition";
import { HostAccessRefusedError } from "../host-access/broker";
import { githubCallbackRoutes } from "../identity/github-callback";
import { canonicalModelId } from "../model-catalogue";
import { createProactiveEngine } from "../proactive/engine";
import { checkInToolsFor } from "../proactive/scope";
import { useSlackChannelMembership } from "../responsibilities/slack";
import { createTaskRunner } from "../tasks/runner";
import { createTaskStore } from "../tasks/store";
import { createTaskTurn } from "../tasks/turn";
import {
  createWorkQueue,
  startWorkOfferedListener,
  type WorkOfferedListener,
} from "../work/queue";
import type { AgentResolverServices } from "./wire-agent-resolver";
import type { BootBindings } from "./wire-bindings";
import type { CoreServices } from "./wire-core";
import type { DomainEngineServices } from "./wire-engines";
import type { GovernanceServices } from "./wire-governance";
import type { ModelMemoryServices } from "./wire-models-memory";
import type { PluginServices } from "./wire-plugins";
import type { TurnRuntimeServices } from "./wire-turn-runtime";

export async function wireWorkersAndControls(
  config: DeploymentConfig,
  core: CoreServices,
  gov: GovernanceServices,
  plugins: PluginServices,
  mm: ModelMemoryServices,
  rt: TurnRuntimeServices,
  resolver: AgentResolverServices,
  engines: DomainEngineServices,
  bindings: BootBindings,
) {
  const {
    database,
    credentialStore,
    identityStore,
    agentProfileStore,
    threadIdentity,
    channelStore,
    peopleStore,
    signOutRecorders,
    personBrowserPolicy,
    computerProvider,
    bootAuditStore,
    componentCatalog,
    actorFor,
    runtimeModel,
  } = core;
  const {
    actionCardStore,
    actionCardEvents,
    channelPresence,
    deliveryStore,
    notifyPushForActionCard,
    notifyPushForTurn,
    approvalComputerTools,
    proactiveStore,
    computerGateway,
  } = gov;
  const { pluginStore, signInService, routineStore } = plugins;
  const {
    modelChoices,
    hostAccessBroker,
    personalMemoryStore,
    recorderExtension,
    checkInScope,
    deliveryScopeFor,
    authoriseDeliveryScope,
    wakeUpStore,
  } = mm;
  const {
    loadToolsForActor,
    buildAgentFor,
    chatWorkerId,
    chatStore,
    chatStreamBus,
    goalContinuation,
    backgroundAgentRuntime,
  } = rt;
  const { copilotRuntime } = resolver;
  const {
    responsibilityEngine,
    approvalContinuationRunner,
    groupConversations,
  } = engines;

  const deliveryProviders = configuredDeliveryProviders(
    config.publicUrl ??
      config.auth?.baseUrl ??
      `http://localhost:${config.port}`,
  );
  useSlackChannelMembership((input) =>
    deliveryProviders.slack
      ? deliveryProviders.slack.isMember(input)
      : Promise.resolve(false),
  );
  const deliveryTurnRunner = createChatTurnRunner({
    store: chatStore,
    streamBus: chatStreamBus,
    workerId: chatWorkerId,
    contextKind: "delivery",
    admission: serverTurnAdmission,
    components: componentCatalog,
    buildAgentFor,
    toolsForTurn: async ({ ownerUserId, agentId, initiator }) =>
      approvalComputerTools(ownerUserId, agentId, initiator),
  });
  const deliveryRouter = createDeliveryRouter({
    store: deliveryStore,
    queue: createWorkQueue(database),
    owner: workOwner("delivery"),
    providers: deliveryProviders,
    authoriseScope: authoriseDeliveryScope,
    scopeFor: deliveryScopeFor,
    notifyEvent: (event) => responsibilityEngine.ingest(event),
    runTurn: async (input) => {
      if (!(await authoriseDeliveryScope(input)))
        throw new Error(
          "The delivery owner no longer has access to this conversation.",
        );
      const actor = await actorFor(input.ownerUserId);
      await channelStore.recordActivity(
        actor,
        input.channelId,
        { text: input.text, agentId: null, at: new Date() },
        { id: `delivery-input:${input.runId}` },
      );
      await channelStore.signalBusy(input.threadId, true);
      try {
        const result = await deliveryTurnRunner({
          ownerUserId: input.ownerUserId,
          routineId: `delivery:${input.runId}`,
          runId: input.runId,
          agentId: input.agentId,
          threadId: input.threadId,
          instruction: input.text,
          userMessage: {
            id: `delivery:${input.runId}`,
            role: "user",
            content: input.text,
          },
          initiator: PERSON_INITIATOR,
          signal: input.signal,
        });
        if (result.replyText) {
          await channelStore.recordActivity(
            actor,
            input.channelId,
            { text: result.replyText, agentId: input.agentId, at: new Date() },
            { id: `delivery-reply:${input.runId}` },
          );
        }
        return result;
      } finally {
        await channelStore.signalBusy(input.threadId, false);
      }
    },
    audit: (event) =>
      recordAuditEvent(bootAuditStore, {
        actorUserId: event.ownerUserId,
        initiator: PERSON_INITIATOR,
        eventType:
          event.kind === "inbound"
            ? "delivery.received"
            : event.kind === "sms_opt_out"
              ? "delivery.opted_out"
              : event.state === "failed"
                ? "delivery.failed"
                : "delivery.sent",
        targetType: "channel",
        targetId: event.channelId,
        payload: { deliveryId: event.id, kind: event.kind, state: event.state },
      }),
  });
  bindings.deliveryNotifications = (scope, input) =>
    deliveryRouter.notify(scope, input);

  const taskStore = createTaskStore(database);
  const taskRunner = createTaskRunner({
    database,
    store: taskStore,
    channels: channelStore,
    actorFor,
    queue: createWorkQueue(database),
    owner: workOwner("tasks"),
    scopeFor: deliveryScopeFor,
    runTask: createTaskTurn({
      channels: channelStore,
      actorFor,
      runTurn: approvalContinuationRunner,
    }),
  });

  const proactiveEngine = createProactiveEngine({
    store: proactiveStore,
    ...(editionHasMemory(config.edition)
      ? { memory: personalMemoryStore }
      : {}),
    queue: createWorkQueue(database),
    owner: workOwner("proactive"),
    runTurn: createChatTurnRunner({
      store: chatStore,
      streamBus: chatStreamBus,
      workerId: chatWorkerId,
      contextKind: "proactive",
      admission: serverTurnAdmission,
      buildAgentFor,
      toolsForTurn: (input) => proactiveEngine.toolsForTurn(input),
      turnTimeoutMs: 3 * 60_000,
    }),
    resolveScope: deliveryScopeFor,
    admin: proactiveAdmin,
    attention: deliveryRouter,
    tasks: taskRunner,
    ...checkInToolsFor(
      (ownerUserId) => loadToolsForActor(ownerUserId),
      checkInScope,
    ),
    catalogue: pluginStore,
    mintThreadId: () => threadIdentity.mint(),
  });
  bindings.proactiveAllowed = (owner) => proactiveEngine.allowed(owner);

  const wakeUpRunner = createWakeUpRunner({
    queue: createWorkQueue(database),
    store: wakeUpStore,
    owner: workOwner("wake-up"),
    actorFor,
    channels: channelStore,
    runTurn: createChatTurnRunner({
      store: chatStore,
      streamBus: chatStreamBus,
      workerId: chatWorkerId,
      contextKind: "routine",
      onTurnComplete: notifyPushForTurn,
      admission: serverTurnAdmission,
      components: componentCatalog,
      buildAgentFor,
      toolsForTurn: async ({ ownerUserId, agentId, initiator }) => {
        if (!computerGateway) return [];
        const actor = await actorFor(ownerUserId);
        const profile = await agentProfileStore.get(actor, agentId);
        if (!profile)
          throw new Error("That Bot is not available to this owner.");
        if (!canUseComputer(profile, actor)) return [];
        return createHeadlessComputerTools({
          gateway: computerGateway,
          seat: await computerGateway.seatFor(agentId, actor.id),
          actor: { id: actor.id, userId: actor.id, initiator },
          auditStore: bootAuditStore,
          ...(signInService ? { signIn: signInService } : {}),
        });
      },
    }),
    notify: (scope, input) => bindings.deliveryNotifications(scope, input),
  });

  const bgCallbackTurnRunner = createChatTurnRunner({
    store: chatStore,
    streamBus: chatStreamBus,
    workerId: chatWorkerId,
    contextKind: "background_agent_callback",
    onTurnComplete: (event) => {
      if (event.ctx.groupId) {
        void notifyPushForTurn(event);
        return;
      }
      return goalContinuation.handleTurnComplete(event);
    },
    admission: serverTurnAdmission,
    components: componentCatalog,
    buildAgentFor,
    toolsForTurn: async ({ ownerUserId, agentId, threadId }) => {
      const [mappingRow] = await database
        .select({ channelId: intelligenceChannelMappings.channelId })
        .from(intelligenceChannelMappings)
        .where(
          and(
            eq(intelligenceChannelMappings.threadId, threadId),
            eq(intelligenceChannelMappings.userId, ownerUserId),
          ),
        )
        .limit(1);
      return createActionCardTools({
        store: actionCardStore,
        events: actionCardEvents,
        presence: channelPresence,
        notifyPush: notifyPushForActionCard,
        ownerUserId,
        botId: agentId,
        channelId: mappingRow?.channelId ?? null,
      });
    },
  });
  const backgroundAgentRunners = createBackgroundAgentRunners({
    runtime: backgroundAgentRuntime,
    queue: createWorkQueue(database),
    owner: workOwner("bg-agents"),
    runBotCallbackTurn: bgCallbackTurnRunner,
  });

  let workOfferedListener: WorkOfferedListener | undefined;
  if (config.handoff.maxDepth > 0 && config.handoff.maxPerRun > 0) {
    workOfferedListener = await startHandoffDelivery({
      config,
      database,
      bootAuditStore,
      actorFor,
      copilotRuntime,
      chatStore,
      chatStreamBus,
      chatWorkerId,
      threadIdentity,
      groupConversations,
      channelStore,
    });
  }

  let bgWorkOfferedListener: WorkOfferedListener | undefined;
  if (config.backgroundAgentsEnabled) {
    if (!config.publicUrl) {
      console.warn(
        `[background-agents] PUBLIC_URL is not configured; callbackBaseUrl defaults to http://127.0.0.1:${config.port}. Remote HTTP background agents will not be able to reach callbacks or MCP tools until PUBLIC_URL is set.`,
      );
    }
    try {
      bgWorkOfferedListener = await startWorkOfferedListener(
        config.databaseUrl,
        (kind) => {
          if (kind === BG_AGENT_CONTROL_KIND) {
            void backgroundAgentRunners.sweepControl().catch(() => {});
          } else if (kind === BG_AGENT_CALLBACK_KIND) {
            void backgroundAgentRunners.sweepCallbacks().catch(() => {});
          } else if (kind === BG_AGENT_DISPATCH_KIND) {
            void backgroundAgentRunners.sweepDispatch().catch(() => {});
          } else if (kind === BG_AGENT_WATCH_KIND) {
            void backgroundAgentRunners.sweepWatch().catch(() => {});
          }
        },
      );
    } catch (error) {
      console.warn(
        "[background-agents] Postgres LISTEN work listener unavailable; falling back to periodic polling sweeps:",
        error instanceof Error ? error.message : error,
      );
    }
  }

  await installEnterpriseControls({
    database,
    databaseUrl: config.databaseUrl,
    auditStore: bootAuditStore,
    personBrowserPolicy,
    duringRecording: botBrowserNetwork({
      connections: recorderExtension.connections,
      openbotUrls: [config.publicUrl, config.appUrl],
      gatewayUrl: config.runtime.intelligence.gatewayWsUrl,
    }),
    ...(computerProvider ? { provider: computerProvider } : {}),
    ...(config.computer?.token ? { computerToken: config.computer.token } : {}),
    ...(config.webBotAuth ? { webBotAuth: config.webBotAuth } : {}),
    builtInModel: `${runtimeModel.provider}/${runtimeModel.defaultModel}`,
    pickedModel: async (actorId, threadId) =>
      canonicalModelId(
        await modelChoices.forRun(actorId, threadId),
        runtimeModel.provider,
      ),
    people: peopleStore,
    initialAdminEmails: config.auth?.initialAdminEmails ?? [],
    recorders: {
      holders: () => recorderExtension.connections.holders(),
      signOut: signOutRecorders,
    },
  });
  guardDeliveryStore(
    deliveryStore,
    bootAuditStore,
    (message) => new DeliveryRefusedError(message),
  );
  guardHostAccess(
    hostAccessBroker,
    (message) => new HostAccessRefusedError(message),
  );
  auditRoutineStore(routineStore, bootAuditStore);

  const identityGithubCallback =
    config.githubApp && config.publicUrl
      ? githubCallbackRoutes({
          clientId: config.githubApp.clientId,
          clientSecret: config.githubApp.clientSecret,
          publicUrl: config.publicUrl,
          appUrl: config.appUrl,
          encryptionKey: config.keyEncryptionKey,
          personIsActive: async (userId) => {
            const person = await peopleStore.find(userId);
            return person !== undefined && !person.revoked;
          },
          credentials: credentialStore,
          identity: identityStore,
          auditStore: bootAuditStore,
        })
      : undefined;

  return {
    deliveryProviders,
    deliveryRouter,
    taskStore,
    taskRunner,
    proactiveEngine,
    wakeUpRunner,
    backgroundAgentRunners,
    workOfferedListener,
    bgWorkOfferedListener,
    identityGithubCallback,
  };
}

export type WorkerServices = Awaited<ReturnType<typeof wireWorkersAndControls>>;
