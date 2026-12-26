import { Hono } from "hono";
import { createActivityStore } from "../activity/activity";
import { enterpriseControls } from "../admin/controls";
import { createBotAvatarResolver } from "../agents/avatar-png";
import { createBotLifecycleStore } from "../agents/lifecycle";
import { createBotReset } from "../agents/lifecycle-reset";
import { loadRuleVocabulary } from "../approvals/rule-vocabulary";
import { createAuditReader } from "../audit";
import { openbotAddress } from "../browser/address";
import {
  directBrowserComputers,
  gatewayBrowserComputers,
  personBrowserPlace,
} from "../browser/host";
import { markAttachmentsSent } from "../channels/attachments";
import { pushEgressPolicy } from "../computer/policy-network";
import type { DeploymentConfig } from "../config";
import { slackCodeRedeemer } from "../identity/slack-redeem";
import { createOnboardingStore } from "../people/onboarding";
import { ownerAppsAllowed } from "../plugins/owner-grants";
import { createProviderOAuthProxy } from "../provider-oauth";
import { createSetupSources } from "../setup/checklist";
import { createComputerCheck } from "../setup/computer-check";
import { createPackageStatusReader } from "../tenant-package";
import type { AppEnv } from "../transport/factory";
import { createUserPreferencesStore } from "../user-preferences";
import { DEFAULT_ORGANIZATION_ID } from "../v2/org";
import { createVoiceSessionStore } from "../voice/sessions";
import { createVoiceSummarizer } from "../voice/summary";
import { buildCreateAppOptionsFromLegacy } from "./compat-app";
import type { LegacyAppServices } from "./compat-types";
import { mountServerModules } from "./module";
import type { AgentResolverServices } from "./wire-agent-resolver";
import type { BootBindings } from "./wire-bindings";
import { wireChatAndActionCards } from "./wire-chat-runner";
import type { CoreServices } from "./wire-core";
import type { DomainEngineServices } from "./wire-engines";
import type { GovernanceServices } from "./wire-governance";
import { createLiveVoiceWiring } from "./wire-live-voice";
import type { ModelMemoryServices } from "./wire-models-memory";
import type { PluginServices } from "./wire-plugins";
import type { TurnRuntimeServices } from "./wire-turn-runtime";
import type { WorkerServices } from "./wire-workers";

export function assembleBootApp(
  config: DeploymentConfig,
  core: CoreServices,
  gov: GovernanceServices,
  plugins: PluginServices,
  mm: ModelMemoryServices,
  rt: TurnRuntimeServices,
  resolver: AgentResolverServices,
  engines: DomainEngineServices,
  workers: WorkerServices,
  bindings: BootBindings,
): Hono<AppEnv> {
  const { actionCardWiring, chatRunnerDeps } = wireChatAndActionCards(
    core,
    gov,
    plugins,
    rt,
    resolver,
    bindings,
  );

  const services: LegacyAppServices = {
    config,
    auth: core.auth,
    roleRepository: core.roleRepository,
    auditReader: createAuditReader(core.database),
    credentialService: mm.credentialAdminService,
    packageStatusReader: createPackageStatusReader(core.database),
    copilotHandler: resolver.copilotRuntime.handler,
    computerGateway: gov.computerGateway,
    computerPolicy: core.policyStore,
    agentProfileStore: core.agentProfileStore,
    channelStore: core.channelStore,
    channelEvents: core.channelEvents,
    auditStore: core.bootAuditStore,
    componentStore: core.componentStore,
    pluginStore: plugins.pluginStore,
    threadIdentity: core.threadIdentity,
    peopleStore: core.peopleStore,
    identityProviders: core.identityProviderStore,
    intentRouter: mm.intentRouter,
    pageFrames: core.pageFrameStore,
    routineRunner: rt.routineRunner,
    routineStore: plugins.routineStore,
    onboardingStore: createOnboardingStore(core.database),
    userInstructions: rt.userInstructionsStore,
    attachmentDatabase: core.database,
    hostAccessBroker: mm.hostAccessBroker,
    desktopHostToken: process.env.SUPABOTS_DESKTOP_HOST_TOKEN,
    composio: plugins.composio ?? undefined,
    modelProviderProxy: process.env.SUPABOTS_MODEL_OAUTH_FILE?.trim()
      ? createProviderOAuthProxy(process.env.SUPABOTS_MODEL_OAUTH_FILE.trim())
      : undefined,
    userPreferences: createUserPreferencesStore(core.database),
    voiceSessions: {
      store: createVoiceSessionStore(core.database, core.channelStore),
      summarize: createVoiceSummarizer({
        model: core.runtimeModel,
        resolveApiKey: mm.resolveRuntimeModelApiKey,
      }),
      channels: core.channelStore,
    },
    identity: core.identityStore,
    identityGithubCallback: workers.identityGithubCallback,
    profileStore: core.profileStore,
    coworker: {
      mediaSettings: mm.mediaSettingsStore,
      liveVoice: createLiveVoiceWiring(core, gov, plugins, rt, resolver),
      approvals: gov.approvalService,
      artifacts: { store: rt.artifactStore, events: rt.artifactEvents },
      actionCards: {
        store: gov.actionCardStore,
        events: gov.actionCardEvents,
        onResolve: actionCardWiring.onResolve,
        dispatchSteer: actionCardWiring.dispatchSteer,
      },
      chat: {
        store: rt.chatStore,
        streamBus: rt.chatStreamBus,
        workerId: rt.chatWorkerId,
        onChannelStreamAttached: (ownerUserId, channelId) =>
          gov.channelPresence.enterChannel(ownerUserId, channelId),
        inspectApp: async ({ userId, agentId, app }) =>
          plugins.pluginStore.inspectApp({
            app,
            agentId,
            userId,
            composioConfigured: Boolean(plugins.composio),
            ...(plugins.composio
              ? {
                  directory: () =>
                    plugins.composio?.broker.listApps() ?? Promise.resolve([]),
                }
              : {}),
            sharedAudience: plugins.sharedUseStore.admitsPerson,
            ownerGrantsAllowed: await ownerAppsAllowed(userId),
          }),
        markAttachmentsSent: ({ actorId, threadId, ids }) =>
          markAttachmentsSent(core.database, { actorId, threadId }, ids),
        preemptActiveRun: (threadId, actorUserId) =>
          rt.goalContinuation.preemptAutonomousContinuation(
            threadId,
            actorUserId,
          ),
        steerActiveRun: (threadId, actorUserId, message) =>
          rt.activeSteerableAgents
            .get(`${actorUserId}:${threadId}`)
            ?.steer(message) ?? false,
        runner: chatRunnerDeps,
      },
      shared: { modes: plugins.accountModes, use: plugins.sharedUseStore },
      ...(plugins.signInService ? { passwords: plugins.signInService } : {}),
      recorder: mm.recorderExtension,
      ...(gov.computerGateway
        ? {
            botBrowser: {
              recorder: mm.recorderExtension,
              openbotUrl: openbotAddress(config),
              pushPolicy: async (seat) => {
                const policy = await enterpriseControls()?.policyForBot(
                  seat.botId,
                );
                if (!policy || !gov.computerGateway) return;
                const token = gov.computerGateway.tokenFor(seat);
                await pushEgressPolicy(
                  await gov.computerGateway.locate(seat),
                  seat.botId,
                  policy,
                  {
                    ...(token ? { token } : {}),
                    ...(config.webBotAuth
                      ? { webBotAuth: config.webBotAuth }
                      : {}),
                  },
                );
              },
              singleUser: config.singleUser,
              ...(core.recordRefused
                ? { recordRefused: core.recordRefused }
                : {}),
            },
          }
        : {}),
      ...(gov.computerGateway || config.browser
        ? {
            browser: {
              ...personBrowserPlace({
                provider: core.computerProvider,
                browserUrl: config.browser?.url,
                edition: config.edition,
                computers: () =>
                  gov.computerGateway
                    ? gatewayBrowserComputers(
                        gov.computerGateway,
                        config.browser?.url,
                      )
                    : directBrowserComputers({
                        browserUrl: (config.browser as { url: string }).url,
                        policy: core.personBrowserPolicy,
                        ...(config.browser?.token
                          ? { token: config.browser.token }
                          : {}),
                      }),
              }),
              recorder: mm.recorderExtension,
              openbotUrl: openbotAddress(config),
              singleUser: config.singleUser,
            },
          }
        : {}),
      boundaryWriter: core.writeBoundaries,
      approvalRules: { vocabulary: () => loadRuleVocabulary(core.database) },
      delivery: {
        authenticated: {
          store: gov.deliveryStore,
          router: workers.deliveryRouter,
          scopeFor: mm.deliveryScopeFor,
          listConversations: async (owner, cursor) =>
            core.channelStore.list(await core.actorFor(owner), {
              cursor,
              limit: 100,
            }),
          history: (scope) =>
            bindings.readChatThreadMessages({
              threadId: scope.threadId,
              userId: scope.ownerUserId,
            }),
          slack: workers.deliveryProviders.slack,
          twilio: workers.deliveryProviders.sms,
          pushProjectId: workers.deliveryProviders.pushProjectId,
        },
        webhooks: {
          store: gov.deliveryStore,
          router: workers.deliveryRouter,
          approvals: gov.approvalService,
          scopeFor: mm.deliveryScopeFor,
          slack: workers.deliveryProviders.slack,
          twilio: workers.deliveryProviders.sms,
          identity: slackCodeRedeemer(core.identityStore, core.bootAuditStore),
        },
      },
      memory: { store: mm.personalMemoryStore, ingestion: mm.memoryIngestion },
      proactive: { store: gov.proactiveStore, engine: workers.proactiveEngine },
      tasks: { store: workers.taskStore, runner: workers.taskRunner },
      responsibilities: {
        store: plugins.responsibilityStore,
        engine: engines.responsibilityEngine,
        bindings: plugins.responsibilityBindings,
        triggers: plugins.responsibilityTriggers,
      },
      groups: engines.groupConversations,
      teamBots: mm.teamBots,
      lifecycle: {
        lifecycle: createBotLifecycleStore(core.database),
        reset: createBotReset({
          database: core.database,
          softDeleteChannel: (actor, channelId) =>
            core.channelStore.softDelete(actor, channelId),
        }),
        activity: createActivityStore(core.database),
        wakeUps: mm.wakeUpStore,
        profiles: core.agentProfileStore,
        tasks: workers.taskRunner,
        auditStore: core.bootAuditStore,
      },
      botAvatar: { resolveAvatar: createBotAvatarResolver(core.database) },
      botDock: {
        todosStore: gov.botTodosStore,
        goalsStore: gov.botGoalsStore,
        canAccessBot: async (actor, botId) =>
          Boolean(await core.agentProfileStore.get(actor, botId)),
        resolveOrganizationId: () => DEFAULT_ORGANIZATION_ID,
        onGoalUpdated: (userId, botId, goal) =>
          rt.goalContinuation.publishGoalUpdated(userId, botId, goal),
        onGoalResumed: (userId, botId, goal) => {
          void rt.goalContinuation.kickoffIfIdle(userId, botId, goal);
        },
      },
      backgroundAgents: {
        store: core.backgroundAgentStore,
        runtime: rt.backgroundAgentRuntime,
        ingress: rt.backgroundAgentIngress,
        mcp: rt.backgroundAgentMcp,
        registryFetchOptions: {
          allowPrivateHosts: config.computer?.allowPrivateHosts === true,
          allowedHosts: config.agentEndpointAllowedHosts,
          ...(config.thisMachineHost
            ? { thisMachineHost: config.thisMachineHost }
            : {}),
        },
      },
      webProviderOAuth: mm.webProviderOAuth,
      webPush: {
        service: gov.webPushService,
        findFirstBot: async (actor) => {
          const bots = await core.agentProfileStore.list(actor);
          const first = bots[0];
          return first ? { id: first.id, name: first.name } : null;
        },
      },
      models: mm.modelCatalogue,
      modelChoices: mm.modelChoices,
      setup: createSetupSources({
        productName: core.tenantPackage.productName,
        config,
        environment: process.env,
        model: {
          provider: core.runtimeModel.provider,
          keyId: core.tenantPackage.model.credentialSecretRef,
          defaultModel: core.runtimeModel.defaultModel,
          plan: Boolean(core.runtimeModel.plan),
          check: mm.checkModelAvailability,
        },
        credentials: core.credentialStore,
        modelCheckAtBoot: mm.modelCheckAtBoot,
        computer: Boolean(config.computer),
        computerCheck: createComputerCheck({
          provider: core.computerProvider,
          controls: enterpriseControls,
          ...(config.computer?.token ? { token: config.computer.token } : {}),
          ...(config.webBotAuth ? { webBotAuth: config.webBotAuth } : {}),
        }),
        apps: {
          configured: Boolean(plugins.composio),
          provider:
            plugins.composio?.provider ?? config.brokerProvider ?? "composio",
        },
        chat: Boolean(workers.deliveryProviders.slack),
      }),
    },
  };

  const app = new Hono<AppEnv>();
  mountServerModules(
    app,
    buildCreateAppOptionsFromLegacy(services, () => app),
  );
  return app;
}
