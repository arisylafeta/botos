import { join } from "node:path";
import type { AbstractAgent, Message } from "@ag-ui/client";
import { completeSimple } from "@mariozechner/pi-ai";
import { ACTION_CARD_LIMITS } from "@openbot/shared/action-card";
import { computerGuidance } from "@openbot/shared/bot-prompt";
import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import {
  type ImageProviderId,
  PROVIDER_REGISTRY,
  vaultKeyIdForProvider,
} from "@openbot/shared/provider-registry";
import { redactSecrets, sanitizeRunError } from "@openbot/shared/run-error";
import { workOwner } from "@openbot/shared/work-owner";
import {
  type HeadlessTool,
  HeadlessToolsMiddleware,
} from "@openbot/toolkit/headless-tools";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import postgres from "postgres";
import { z } from "zod";
import {
  createActionCardEmitters,
  createActionCardEventHub,
  createActionCardStore,
  createActionCardTools,
  createActionCardWiring,
  createChannelPresenceTracker,
} from "./action-cards";
import { createActivityStore } from "./activity/activity";
import {
  auditRoutineStore,
  enterpriseControls,
  guardDeliveryStore,
  guardHostAccess,
  installEnterpriseControls,
  proactiveAdmin,
  skillSharingAllowed,
} from "./admin/controls";
import { fixSettings } from "./admin/settings-store";
import {
  chooseOpenAIApi,
  normalizeModelBaseUrls,
  resolveModelForRun,
  runtimeModelForEnvironment,
  type ToolSelection,
} from "./agent-builder";
import {
  CoworkerUnavailableError,
  createActorAgentResolver,
} from "./agents/agent-resolver";
import { createBotAvatarResolver } from "./agents/avatar-png";
import {
  mintRunAssertion,
  type RunAssertion,
  readApprovedRunAssertion,
  readRunAssertion,
} from "./agents/callback-token";
import { canUseComputer } from "./agents/computer-access";
import { wireCoordination } from "./agents/coordination-wiring";
import {
  createAgentFetch,
  createAgentWebSocketFactory,
} from "./agents/endpoint";
import { createHandoffDesk } from "./agents/handoff";
import { createHandoffRunner } from "./agents/handoff-runner";
import { startHandoffDelivery } from "./agents/handoff-wiring";
import { botImageSettingsOf } from "./agents/image-settings";
import { runsIsolated } from "./agents/isolation";
import {
  configureBotLifecycle,
  createBotLifecycleStore,
} from "./agents/lifecycle";
import { createBotReset } from "./agents/lifecycle-reset";
import { createAgentProfileStore } from "./agents/profile-store";
import type { AgentActor } from "./agents/profile-types";
import { isUnattended, runModeOf } from "./agents/run-mode";
import { createRuntimeAgentLoader } from "./agents/runtime-agents";
import { toolLimitRecorder } from "./agents/tool-limit";
import { serverTurnAdmission } from "./agents/turn-admission";
import {
  createWakeUpRunner,
  createWakeUpStore,
  wakeUpTools,
} from "./agents/wake-up";
import { createApp } from "./app";
import { createApprovedActionExecutor } from "./approvals/execute";
import { createPersonResponseTick } from "./approvals/person-response-sweep";
import {
  type PersonQuestion,
  questionConversationBot,
} from "./approvals/questions";
import { waitForReplyInTranscript } from "./approvals/reply-in-transcript";
import { createApprovalResumeTick } from "./approvals/resume-sweep";
import { loadRuleVocabulary } from "./approvals/rule-vocabulary";
import { createApprovalStore } from "./approvals/store";
import { type ApprovalRecord, ApprovalRefusedError } from "./approvals/types";
import { createServerApprovalService } from "./approvals/wiring";
import {
  createArtifactEventHub,
  createArtifactStore,
  createArtifactTools,
} from "./artifacts";
import {
  type AuditInitiator,
  addAuditTap,
  auditSink,
  createAuditReader,
  createAuditStore,
  DEPLOYMENT_INITIATOR,
  PERSON_INITIATOR,
  recordAuditEvent,
} from "./audit";
import { readAuditVocabulary } from "./audit-ask";
import { startRetentionSweeps } from "./audit-retention";
import { createAuth, sessionLifetimeMs } from "./auth";
import { DEV_ACTOR, initializeDevActorUser } from "./auth/dev-actor";
import { createEntra, withEntraBearer } from "./auth/entra";
import type { AuthService } from "./auth/guards";
import { createRoleRepository } from "./auth/guards";
import { createIdentityProviderStore } from "./auth/identity-provider-store";
import { createOrganizationAuth } from "./auth/organization";
import { organizationUserStore } from "./auth/organization-store";
import {
  BG_AGENT_CALLBACK_KIND,
  BG_AGENT_CONTROL_KIND,
  BG_AGENT_DISPATCH_KIND,
  BG_AGENT_WATCH_KIND,
  createBackgroundAgentRunners,
  createBackgroundAgentRuntime,
  createBackgroundAgentToolsForRun,
  createBgAgentRegistryStore,
  createBgCallbackIngress,
  createDefaultDriverRegistry,
  createMcpCallbackServer,
  resolveAddressedBackgroundAgent,
} from "./background-agents";
import {
  buildGoalJudgePrompt,
  createBotGoalController,
  createBotGoalsStore,
  createBotTodosStore,
  createGoalContinuationService,
  parseGoalJudgeVerdict,
} from "./bot-dock";
import { openbotAddress } from "./browser/address";
import { botBrowserNetwork } from "./browser/bot-browser";
import { personBrowserEgressPolicy } from "./browser/egress";
import {
  botRecordRefusal,
  directBrowserComputers,
  gatewayBrowserComputers,
  personBrowserPlace,
  withPersonBrowsers,
} from "./browser/host";
import { personBrowserId, personBrowserInstallId } from "./browser/person";
import {
  loadAttachmentForTurn,
  markAttachmentsSent,
  markChannelAttachmentsSent,
  validateAttachmentsForHandoff,
} from "./channels/attachments";
import {
  CHANNEL_ACTIVITY_TOPIC,
  type ChannelActivityEvent,
  createChannelEventHub,
  startChannelActivityListener,
} from "./channels/events";
import {
  createGroupConversations,
  createGroupStore,
  groupSourceForRun,
} from "./channels/group";
import { createModelChoices } from "./channels/model-choice";
import { type ChannelStore, createChannelStore } from "./channels/routes";
import { createStallGuard } from "./channels/stall-guard";
import {
  forgetSettledSummaries,
  offerChannelsAwaitingSummary,
  summariseClaimedChannels,
} from "./channels/summary";
import { createThreadIdentity } from "./channels/thread-identity";
import { createChannelTitler } from "./channels/titler";
import { createChatTurnRunner } from "./chat/headless-turn";
import {
  CHAT_PAUSE_TOOL_DEFS,
  REQUEST_APP_CONNECT_TOOL,
  toAgUiMessages,
  toThreadMessages,
} from "./chat/pause-tools";
import type { ChatRunnerDeps } from "./chat/runner";
import { createGenerateSandboxedUiTool } from "./chat/sandboxed-ui-tool";
import { createChatStore } from "./chat/store";
import { InMemoryRunHub } from "./chat/stream-bus";
import {
  type ChannelMessagePart,
  type ChannelMessageToolPart,
  PAUSE_TOOLS,
} from "./chat/types";
import { headlessComponentCatalog } from "./components/headless";
import { createSandboxedStore } from "./components/sandboxed";
import { createComponentStore } from "./components/store";
import {
  botOwnership,
  createComputerSeatResolver,
} from "./computer/computer-key";
import { createComputerGateway } from "./computer/gateway";
import { createHeadlessComputerTools } from "./computer/headless-tools";
import { createPageFrameStore } from "./computer/page-frames";
import { startPolicyListener } from "./computer/policy-listener";
import {
  pushEgressPolicy,
  withPolicyPushOnWake,
} from "./computer/policy-network";
import {
  createPolicyStore,
  DEFAULT_ACTION_POLICY,
} from "./computer/policy-store";
import {
  createComputerProvider,
  describeComputerIsolation,
} from "./computer/provider";
import { createSnapshotStore } from "./computer/snapshot-store";
import { loadConfig } from "./config";
import {
  createCredentialAdminService,
  createCredentialStore,
  resolveModelApiKey,
  resolveVaultProviderApiKey,
} from "./credentials";
import { applyMigrations } from "./db/apply-migrations";
import { createDatabase } from "./db/client";
import {
  agents,
  brokeredConnections,
  channelAgents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  recorderConnections,
  users,
} from "./db/schema";
import { createDeliveryRouter, DELIVERY_WORK_KINDS } from "./delivery/router";
import { configuredDeliveryProviders } from "./delivery/routes";
import { createDeliveryScopes } from "./delivery/scope";
import { createDeliveryStore } from "./delivery/store";
import type { DeliveryScope } from "./delivery/types";
import { DeliveryRefusedError } from "./delivery/types";
import {
  buildActionCardPushPayload,
  buildTurnPushPayload,
  createWebPushService,
  createWebPushStore,
  DEFAULT_PUSH_COOLDOWN_SECONDS,
  readWebPushConfig,
} from "./delivery/web-push";
import { currentEdition, editionHasMemory, setEdition } from "./edition";
import {
  createHostAccessBroker,
  HostAccessRefusedError,
} from "./host-access/broker";
import { hostAccessTools } from "./host-access/tools";
import { startHttpServer } from "./http-server";
import { githubCallbackRoutes } from "./identity/github-callback";
import { retireIdentityLinks, retireOwnedAccounts } from "./identity/retire";
import { slackCodeRedeemer } from "./identity/slack-redeem";
import { createIdentityStore } from "./identity/store";
import { createSkillApprovalStore } from "./learning/approvals";
import { createAutoApprover } from "./learning/auto-approve";
import {
  createLearningAutoAssign,
  probeLearningContainer,
  runtimeKeyClient,
  withLearningAutoAssign,
} from "./learning/auto-assign";
import {
  cliLoginPresent,
  createLearningContainer,
  ensureLearningContainer,
  intelligenceApiOrigin,
  keyIntelligence,
  type LearningContainerCredentials,
  learningSetupInstructions,
} from "./learning/ensure-container";
import { createInspectorLearningReader } from "./learning/inspector";
import {
  createLearningModelCalls,
  learningModelEndpointFor,
} from "./learning/model-endpoint";
import { createLearningPeople } from "./learning/people";
import {
  createPersonalLearningSpaces,
  createPersonSpaceStore,
} from "./learning/personal-space";
import { learningModelUnavailable } from "./learning/routes";
import { clearLearningRevisionFallback } from "./learning/runtime";
import { learningScopes } from "./learning/scopes";
import {
  configuredLearningContainer,
  createLearningSettingsStore,
} from "./learning/settings";
import {
  createLearningSharingStore,
  createOpenSkillIndex,
} from "./learning/sharing";
import { createGenerateImageToolForTurn } from "./media/image-tool";
import {
  createDatabaseMediaSettingsStore,
  resolveTurnImageConfig,
} from "./media/media-settings";
import { createMemoryDefaults } from "./memory/defaults";
import { createMemoryIngestion } from "./memory/ingestion";
import { createMemoryRuntime } from "./memory/runtime";
import { createMemoryStore } from "./memory/store";
import { offeredMemoryTools } from "./memory/tools";
import { reportModelAvailability } from "./model-availability-check";
import { canonicalModelId, createModelCatalogue } from "./model-catalogue";
import { createSignInNotifier, createSignInResumer } from "./passwords/resume";
import { createSignInService } from "./passwords/service";
import { createPasswordStore } from "./passwords/store";
import { createOnboardingStore } from "./people/onboarding";
import { createProfileStore } from "./people/profile";
import { createPeopleStore } from "./people/store";
import { BROKERED_PROFILE } from "./plugins/access";
import { createAccountModeSwitch } from "./plugins/account-mode";
import { appAccessTools } from "./plugins/app-access-tool";
import { useArcadeClient } from "./plugins/arcade";
import { createArcadeClient } from "./plugins/arcade-adapter";
import { assertActivatable, providerDecision } from "./plugins/broker";
import { useRoutineTools } from "./plugins/builtin-routines";
import { useComposioClient } from "./plugins/composio";
import { createComposioClient } from "./plugins/composio-adapter";
import { createDiscoverAppsTool } from "./plugins/discover-apps-tool";
import { backfillBrokeredLogos } from "./plugins/logos";
import { redirectUriFor } from "./plugins/oauth";
import { ownerAppsAllowed } from "./plugins/owner-grants";
import {
  ensureAlwaysOnApp,
  ensurePersonalLearning,
  ensurePersonalSkills,
  ensurePersonalSkillsOwned,
  personalDefaultAppsMemory,
  personalDefaultsDeps,
  startPersonalDefaultApps,
  withPersonalDefaults,
} from "./plugins/personal-defaults";
import {
  arcadeVerifierNotice,
  ownsBrokerProject,
  selectProviderWiring,
  storedProvider,
} from "./plugins/provider-wiring";
import { startBrokeredRelist } from "./plugins/relist";
import {
  createSharedUseGate,
  createSharedUseStore,
} from "./plugins/shared-use-store";
import { ensureSingleUserIdentity } from "./plugins/single-user-identity";
import { createBrowseSkillMarketplaceTool } from "./plugins/skill-marketplace-tool";
import { createPluginStore } from "./plugins/store";
import {
  connectedSystems,
  grantedSkills,
  grantedTools,
  REFUSAL_MARKER,
  vendorAnswer,
} from "./plugins/tools";
import { createProactiveEngine } from "./proactive/engine";
import { checkInOfferTools } from "./proactive/offer-tool";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_TOOL_REF,
} from "./proactive/private-share";
import {
  restrictCoordinationForRun,
  restrictToolsForRun,
} from "./proactive/restriction";
import { checkInToolsFor, createCheckInScope } from "./proactive/scope";
import { createProactiveStore } from "./proactive/store";
import { createProviderOAuthProxy } from "./provider-oauth";
import { createWebProviderOAuthService } from "./provider-oauth-web";
import { createRecorderExtension } from "./recorder/wiring";
import { createRequestActor } from "./request-actor";
import { createResponsibilityBindingStore } from "./responsibilities/bindings";
import {
  useGoalTools,
  withoutGoalCopiesInGoalRun,
  withRepeatingGoalsPinned,
} from "./responsibilities/chat-tools";
import {
  createEmailTriggerRoutes,
  createSnsVerifier,
  fetchText as fetchSnsText,
  inboundEmailConfigFromEnv,
} from "./responsibilities/email";
import {
  createSlackTriggerIngest,
  slackAccessFrom,
  useSlackChannelMembership,
  useSlackTriggerIngest,
} from "./responsibilities/slack";
import { createResponsibilityStore } from "./responsibilities/store";
import { answerTurnTools } from "./responsibilities/tools";
import { createTriggerIngressRoutes } from "./responsibilities/trigger-routes";
import { useTriggerTools } from "./responsibilities/trigger-tools";
import { createTriggerStore } from "./responsibilities/triggers";
import type { Responsibility } from "./responsibilities/types";
import { createServerResponsibilityEngine } from "./responsibilities/wiring";
import { startInProcessRoutineSweep } from "./routines/in-process-sweep";
import { createRoutineRunner } from "./routines/runner";
import { createRoutineStore } from "./routines/store";
import { createIntentRouter } from "./routing/classify";
import {
  createModelCompleter,
  createSkillChooser,
  routingModelFor,
} from "./routing/model";
import { createTodoListTool } from "./runtime";
import { createStartBotGoalTool } from "./runtime/goal-tool";
import { PiAgUiAgent } from "./runtime/pi-agent";
import {
  omitDisabledThinking,
  type PiProviderId,
  resolvePiProviderAuth,
} from "./runtime/provider-auth";
import { createSelfHostBanner } from "./self-host-banner";
import { createSetupSources, modelKeyOf } from "./setup/checklist";
import { createComputerCheck } from "./setup/computer-check";
import { createTaskRunner } from "./tasks/runner";
import { createTaskStore } from "./tasks/store";
import { createTaskTurn } from "./tasks/turn";
import { createTeamBots } from "./team-bots/team-bots";
import { initLangfuseTelemetry, shutdownLangfuse } from "./telemetry/langfuse";
import { createProductTelemetry } from "./telemetry/product";
import {
  deliveryLineage,
  productHeadlessBoundary,
} from "./telemetry/product-boundaries";
import {
  createPackageStatusReader,
  deploymentNameOf,
  loadTenantPackage,
  synchronizeTenantPackage,
} from "./tenant-package";
import { createUserInstructionsStore } from "./user-instructions";
import { createUserPreferencesStore } from "./user-preferences";
import { DEFAULT_ORGANIZATION_ID } from "./v2/org";
import { createPiVoiceBrainRunner } from "./voice/live-sideband";
import { createVoiceSessionStore } from "./voice/sessions";
import { createVoiceSummarizer } from "./voice/summary";
import { createTinyFishGrantedTools } from "./web/tinyfish-tools";
import { readAuditEvent, readWhatIfVocabulary } from "./what-if";
import { repeatAfterEach } from "./work/loop";
import {
  createWorkQueue,
  startWorkOfferedListener,
  type WorkOfferedListener,
} from "./work/queue";

const config = loadConfig();
initLangfuseTelemetry();
// Before anything resolves a capability or reads an enterprise setting. See edition.ts.
setEdition(config.edition);
// One person on their own machine is shown every model their credential lists; nothing narrows it.
if (config.singleUser)
  fixSettings({ modelAllowlist: { enabled: false, models: [] } });
// The environment seeds local policy once. The SDK fallback must not reapply an old revision
// after an administrator clears a pin to follow the latest published Skills.
clearLearningRevisionFallback();
// Read with the rest of the configuration, where an empty variable is an absent one. See
// `serverPort` in config.ts for what `process.env.PORT ?? …` did with `PORT=` instead.
const port = config.port;
// Apply Drizzle migrations idempotently before opening pools or querying any tables.
{
  const migrationClient = postgres(config.databaseUrl, {
    max: 1,
    onnotice: () => {},
  });
  try {
    await applyMigrations(
      migrationClient,
      join(import.meta.dir, "..", "drizzle"),
    );
    console.info(JSON.stringify({ type: "migrations-applied", status: "ok" }));
  } finally {
    await migrationClient.end({ timeout: 5 }).catch(() => {});
  }
}
// Embedded threads / Phoenix engine removed in LIB-4 (chat runs on Postgres + SSE).
const embeddedThreads = undefined as
  | { url: string; wsUrl: string; close: () => Promise<void> }
  | undefined;
const database = createDatabase(config.databaseUrl);
const productTelemetry = await createProductTelemetry({
  privacyKey: config.keyEncryptionKey,
  deploymentId: config.deploymentId,
});
addAuditTap(productTelemetry.recordAudit);
const prepareProductRunInput = productHeadlessBoundary(productTelemetry);
const profileStore = createProfileStore(database);
// Every dispatch point asks this database whether its person paused the Bot. See agents/lifecycle.ts.
configureBotLifecycle({ database });
// The environment's container, until the boot check finds this Intelligence has no such container
// (learning/auto-assign.ts). A name left over from a setup against another Intelligence then gives
// way to automatic assignment instead of failing every new thread.
const configuredLearning = configuredLearningContainer(config.learning);
const learningSettingsStore = createLearningSettingsStore(
  database,
  configuredLearning,
);
// Its own client, like the self-host banner's: the constructor opens nothing.
const learningProbeIntelligence = runtimeKeyClient("", "");
/*
 * Who can create a Learning container here. First the runtime key itself, on an Intelligence that
 * lets a project key create one in its own project, at the address the server already uses (a
 * Service in the cluster with the bundled Intelligence). On one that does not, a service token the
 * operator configured (local evaluation installs), or a CopilotKit CLI login on this machine, which
 * is what a laptop running `bun run start` has: those two only over HTTPS, or HTTP on loopback.
 * None of them, and the log and Admin say exactly what to run instead.
 */
const learningApiUrl = config.runtime.intelligence.apiUrl.replace(/\/+$/, "");
const learningApiOrigin = (() => {
  try {
    return intelligenceApiOrigin(learningApiUrl);
  } catch {
    return undefined;
  }
})();
/** The credentials that can create a Learning container, for the `openbot` default and for each person's own space. */
const learningCredentials = (): LearningContainerCredentials => ({
  directory: process.cwd(),
  apiUrl: learningApiOrigin ?? learningApiUrl,
  nonInteractive: true,
  key: keyIntelligence(
    learningApiUrl,
    config.runtime.intelligence.apiKey,
    config.runtime.intelligence.gatewayWsUrl,
  ),
  embedded: Boolean(config.runtime.intelligence.embedded),
  cliLogin:
    !config.runtime.intelligence.embedded &&
    learningApiOrigin !== undefined &&
    cliLoginPresent(),
  ...(config.learningSetup && learningApiOrigin
    ? {
        serviceToken: {
          token: config.learningSetup.serviceToken,
          projectId: config.learningSetup.projectId,
        },
      }
    : {}),
});
const learningAutoAssign = createLearningAutoAssign({
  enabled: config.learningAutoAssign && !config.runtime.intelligence.embedded,
  configured: configuredLearning,
  store: learningSettingsStore,
  probe: (containerId) =>
    probeLearningContainer(learningProbeIntelligence, containerId),
  instructions: learningSetupInstructions(learningApiOrigin ?? learningApiUrl),
  create: () => ensureLearningContainer(learningCredentials()),
  audit: createAuditStore(database),
});
/*
 * Each person's own Learning space: every recording they make joins it, and every Bot they run uses its Skills. Made
 * with the same credential as the default container, on first need: when their browser connects, and again on a
 * capture pass if it is still missing. With no such credential a missing space cannot be made, and the Recorder says so.
 */
const personalLearningSpaces = createPersonalLearningSpaces({
  readSettings: () => learningSettingsStore.read(),
  snapshots: learningProbeIntelligence,
  store: createPersonSpaceStore(database),
  create: (container) =>
    createLearningContainer({ ...learningCredentials(), container }),
  nameFor: async (userId) =>
    (
      await database
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1)
    ).map((row) => row.name?.trim() || null)[0] ?? null,
});
const skillApprovalStore = createSkillApprovalStore(database);
const learningSharingStore = createLearningSharingStore(database);
/** What everyone opened to every Bot, in memory: runs read this, never each person's space or the table. */
const openSkillIndex = createOpenSkillIndex({
  read: () => learningSharingStore.openSources(),
});
const learningSettings = withLearningAutoAssign(
  learningSettingsStore,
  learningAutoAssign,
);
learningAutoAssign.start();
await initializeDevActorUser(database, config.singleUser);
const credentialStore = createCredentialStore(database);
const identityStore = createIdentityStore(database, credentialStore);
const agentProfileStore = createAgentProfileStore(database);
// Read here rather than beside the synchronise below, because the package names the deployment and
// the channel store needs that name before it can mint a thread id.
const tenantPackage = await loadTenantPackage(config.tenantPackageDirectory);
// The package's id unless DEPLOYMENT_ID says otherwise, and the id the deployment was set up under if
// the package has since been renamed. See `deploymentNameOf`.
const deploymentId =
  config.deploymentId ?? (await deploymentNameOf(database, tenantPackage));
const threadIdentity = createThreadIdentity(deploymentId);
const baseChannelStore = createChannelStore(
  database,
  agentProfileStore,
  threadIdentity,
);
/**
 * A person spoke in one of their conversations. Bound once memory defaults exist (memory/defaults.ts):
 * a conversation with one Bot switches on that Bot's research and memory sources for this person.
 */
let personSpoke: ((ownerUserId: string, channelId: string) => void) | undefined;
const channelStore: ChannelStore = {
  ...baseChannelStore,
  async recordActivity(actor, channelId, activity, source) {
    await baseChannelStore.recordActivity(actor, channelId, activity, source);
    if (activity.agentId === null) personSpoke?.(actor.id, channelId);
  },
};
const channelEvents = createChannelEventHub();
/**
 * Which components each Bot may answer with.
 *
 * Nothing is seeded here. The catalogue is a fact about the build; a fork that ships four components
 * of its own should start with four rows, and the only thing that can enumerate them is
 * the app that compiled them. It announces itself on load; this process learns what exists from that,
 * and owns only what may be done with it.
 */
const componentStore = createComponentStore(database);
// Its own connection is held for the life of the process; announced activity from any instance
// arrives here and is fanned out to connected members.
const channelActivityListener = await startChannelActivityListener(
  config.databaseUrl,
  channelEvents,
);
const roleRepository = createRoleRepository(database);
const loadAgentsForActor = createRuntimeAgentLoader(database);
await synchronizeTenantPackage(database, tenantPackage);
/*
 * Built before `auth`, because the deny list is consulted during sign-in and the store is what
 * holds it. It needs the administrator list too, so it can tell the screen which people the
 * deployment's configuration has already decided about.
 */
const peopleStore = createPeopleStore(
  database,
  config.auth?.initialAdminEmails ?? [],
  /*
   * Removing somebody retires what they connected: their plugin credentials and connections, and
   * their linked outside accounts (which keep resolving to them, now refused; the tokens are revoked
   * and every link needs reconnecting). Both halves run whichever fails, and the failure is rethrown
   * after (see retireOwnedAccounts).
   *
   * A closure, because `pluginStore` is built further down: this has to exist before `auth` does,
   * and that one needs the vault and the policy. `pluginStore` is read only when the closure runs —
   * an administrator or the directory removing somebody, never during module initialisation — so by
   * then the binding is there. The linked-account half writes its audit rows through a store made
   * on its own transaction, so it reads no later binding (`bootAuditStore` included).
   */
  (userId, by) =>
    retireOwnedAccounts({
      plugins: () => pluginStore.retireConnectionsFor(userId, by),
      identities: () =>
        retireIdentityLinks(
          database,
          credentialStore,
          (executor) => createAuditStore(executor),
          userId,
          by,
        ),
      // Removing somebody ends their sessions, so it ends their browsers' Recorders too.
      recorders: () => signOutRecorders(userId, "person_removed"),
    }),
);
const identityProviderStore = createIdentityProviderStore(database);
/*
 * Built before `auth` for the same reason the people store is: sign-in writes to the trail, and the
 * store that receives those rows has to exist before anything can sign in.
 */
const signInAuditStore = createAuditStore(database);
/*
 * A person's sign-in ending here ends their browsers' Recorders with it, however it ends: they sign out, their sessions
 * are ended (by them, an administrator, the directory, the identity provider), or they are removed. Retried, and when it
 * still fails the sign-in does not end either (recorder/sign-out.ts). Called only once something ends, which comes after
 * the Recorder's wiring below exists.
 */
const signOutRecorders = (userId: string, ending: string) =>
  recorderExtension.signOut(userId, ending);
// Its own const so the Recorder can re-check a stored session through `verifySessionQuietly`.
const organizationAuth = config.organizationAuthUrl
  ? createOrganizationAuth({
      authorityUrl: config.organizationAuthUrl,
      materializeUser: organizationUserStore(database),
      signOutRecorders,
    })
  : undefined;
// Its own const so the Recorder's connections can last as long as one of its sessions does.
const betterAuth =
  !organizationAuth && config.auth
    ? createAuth(
        config,
        database,
        (email) => peopleStore.isRevoked(email),
        signInAuditStore,
        {
          signOutRecorders,
          // Read when somebody signs in, by which time `entra` below exists.
          vouchesForMicrosoftToken: (token: string): boolean =>
            entra?.vouches(token) ?? false,
        },
      )
    : undefined;
/*
 * Microsoft Entra on both sides: a person's app calling OpenBot with their Entra token, and a server
 * an admin marked as reached as the signed-in person called with a token Entra issues for them.
 * Built on Better Auth's sign-in, so only where Microsoft sign-in is what this deployment runs.
 */
const entra: ReturnType<typeof createEntra> | undefined =
  betterAuth && config.auth?.microsoft
    ? createEntra({
        microsoft: config.auth.microsoft,
        authConfig: config.auth,
        auth: betterAuth,
        database,
        isRevoked: (email) => peopleStore.isRevoked(email),
      })
    : undefined;
const auth: AuthService | undefined =
  organizationAuth ??
  (betterAuth && entra ? withEntraBearer(betterAuth, entra) : betterAuth);
const { resolveRequestActor } = createRequestActor({
  singleUser: config.singleUser,
  // Answered only on the capture pass. Called per request, after the Recorder's wiring below exists.
  resolveRecorder: (request) => recorderExtension.resolve(request),
  getSession: async (headers) =>
    (await auth?.api.getSession({ headers })) ?? null,
  rolesForUser: (id) => roleRepository.rolesForUser(id),
});
// Where a person's own OpenBot browser may go: not where Bots may, but where their browser on their own laptop would
// (browser/egress.ts). On a host-side computer of people's browsers that is their own desktop, so everywhere.
const personBrowserPolicy = personBrowserEgressPolicy({
  native: config.browser !== undefined,
  allowPrivateHosts: config.computer?.allowPrivateHosts ?? false,
  openbotUrls: [config.publicUrl, config.appUrl],
  gatewayUrl: config.runtime.intelligence.gatewayWsUrl,
});
// Each computer is pushed its network policy on the way to the action that woke it, because a
// computer refuses every connection until one arrives (see `withPolicyPushOnWake`). A person's own
// browser is found where it runs (SUPABOTS_BROWSER_URL, else the same provider) and pushed theirs.
const computerProvider = config.computer
  ? withPolicyPushOnWake(
      withPersonBrowsers(
        createComputerProvider(config.computer),
        config.browser?.url,
        config.edition,
      ),
      {
        policyForBot: (botId) =>
          isPersonBrowserId(botId)
            ? Promise.resolve(personBrowserPolicy)
            : enterpriseControls()?.policyForBot(botId),
        ...(config.computer.token ? { token: config.computer.token } : {}),
        ...(config.webBotAuth ? { webBotAuth: config.webBotAuth } : {}),
      },
    )
  : undefined;

/** Why Record is refused in a Bot's browser here, or undefined where each Bot has a computer of its own, or the one
 * computer is the one person's (the personal edition). */
const recordRefused =
  botRecordRefusal(computerProvider, config.edition) ?? undefined;

if (computerProvider?.warm) {
  void computerProvider.warm();
}
// What Bots may do on their computers. Configuration supplies the deployment's default; an
// administrator can change it while running, and a restart returns to the configured one.
const policyStore = createPolicyStore(
  config.computer?.policy ?? DEFAULT_ACTION_POLICY,
  database,
);
// A boundary an administrator set is read back before the first action is decided, so a restart no
// longer silently returns to the configured default.
const policySource = await policyStore.load();
/*
 * And kept current afterwards.
 *
 * A boundary an administrator changes arrives at one server. Without this, every other server keeps
 * enforcing what it read at boot, so a new deny rule stops roughly one action in N while the screen
 * and the audit row both report success. See policy-listener.ts.
 */
const policyListener = await startPolicyListener(
  config.databaseUrl,
  policyStore,
);

/*
 * Record which boundary this process started with.
 *
 * The trail records the boundary a process starts with, so later audit reads can distinguish the
 * configured default from any administrator-updated policy that was persisted before restart.
 *
 * Not awaited and never fatal. A deployment must not fail to start because its audit trail is
 * unavailable, and the row is a note for a reader rather than something the server depends on.
 */
const bootAuditStore = createAuditStore(database);
const backgroundAgentStore = createBgAgentRegistryStore({
  database,
  credentialStore,
  encryptionKey: config.keyEncryptionKey,
  auditStore: bootAuditStore,
  endpointOptions: {
    allowPrivateHosts: config.computer?.allowPrivateHosts === true,
    allowedHosts: config.agentEndpointAllowedHosts,
  },
});
// The gallery every headless turn offers its Bot, refusals written to the same trail.
const componentCatalog = headlessComponentCatalog({
  store: componentStore,
  audit: auditSink(bootAuditStore),
});
// One store: the gateway writes through it, a route reads it, and the sweep below takes the old ones out.
const pageFrameStore = createPageFrameStore(database);
let deliveryNotifications: (
  scope: DeliveryScope,
  input: {
    id: string;
    text: string;
    kind: "reply" | "question" | "approval";
    requestId?: string;
  },
) => Promise<void> = async () => {
  throw new Error("Delivery is not initialized.");
};

/**
 * Who a routine acts as, resolved the way {@link resolveRequestActor} resolves it.
 *
 * THE ROLE IS READ, NOT ASSUMED. Which coworkers exist is decided per person and an administrator
 * sees Bots a user does not, so hardcoding `role: "user"` here would hide an administrator's own Bots
 * from their own routine — the routine would fail with "that Bot is no longer registered" for a Bot
 * sitting in front of them in chat. This asks the same repository the request path asks, so a routine
 * sees exactly the coworkers its owner sees.
 */
const actorFor = async (ownerUserId: string): Promise<AgentActor> => {
  // One person, and they are an administrator. The id stays the routine owner's rather than being
  // rewritten to DEV_ACTOR's: in this mode they are the same person, and if they ever were not,
  // silently borrowing the dev actor's identity would be worse than finding nothing.
  if (config.singleUser) return { id: ownerUserId, role: DEV_ACTOR.role };
  const roles = await roleRepository.rolesForUser(ownerUserId);
  if (!roles.includes("admin") && !roles.includes("user")) {
    throw new Error("A routine requires an authorized owner.");
  }
  return {
    id: ownerUserId,
    role: roles.includes("admin") ? "admin" : "user",
  };
};
const channelSourceForRun = async (run: RunAssertion) => {
  if (!run.threadId) return null;
  const sources = await database
    .select({ channelId: channels.id, botId: channelAgents.agentId })
    .from(intelligenceChannelMappings)
    .innerJoin(channels, eq(channels.id, intelligenceChannelMappings.channelId))
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channels.id),
        eq(channelMemberships.userId, run.actorId),
      ),
    )
    .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
    .where(
      and(
        eq(intelligenceChannelMappings.threadId, run.threadId),
        eq(intelligenceChannelMappings.userId, run.actorId),
        isNull(channels.deletedAt),
      ),
    );
  return (
    sources.find((source) => source.botId === run.botId) ??
    (run.handoff ? (sources[0] ?? null) : null)
  );
};

/*
 * A run's source conversation: a channel's own thread, or a Bot's thread in a group conversation.
 * The group lookup applies the same live-membership and own-Bot checks. See channels/group.ts.
 */
const sourceForCoordinationRun = async (run: RunAssertion) =>
  (await channelSourceForRun(run)) ?? groupSourceForRun(database, run);

const authoriseQuestion = async (question: PersonQuestion) => {
  const source = await sourceForCoordinationRun({
    ...question,
    botId: questionConversationBot(question),
    depth: 0,
  });
  if (question.channelId && source?.channelId !== question.channelId)
    throw new ApprovalRefusedError("The saved question source has changed.");
  if (!source)
    throw new ApprovalRefusedError(
      "That conversation is no longer available to this Bot and person.",
    );
  if (
    !(await agentProfileStore.get(
      await actorFor(question.actorId),
      question.botId,
    ))
  )
    throw new ApprovalRefusedError("That Bot is no longer available to you.");
};
const storedApprovals = createApprovalStore(database);
// Before anything reads the model environment: blank base URLs removed, Anthropic given its `/v1`.
normalizeModelBaseUrls();
const runtimeModel = runtimeModelForEnvironment(tenantPackage.model);
/**
 * Where local Intelligence's Learning thinks on the person's plan, with a record of what became of
 * each call so Settings can say why a run failed. Absent off a plan or without Desktop's secret.
 */
const learningModelEndpoint = learningModelEndpointFor(
  runtimeModel.plan,
  process.env.SUPABOTS_LEARNING_MODEL_TOKEN,
  createLearningModelCalls(),
);
// And before any Bot's model is resolved: behind a gateway, the API that model takes tools on (chooseOpenAIApi).
if (chooseOpenAIApi(runtimeModel) === "responses")
  console.info(
    JSON.stringify({
      type: "openai-api",
      api: "responses",
      model: runtimeModel.defaultModel,
      message: `${runtimeModel.defaultModel} takes tools only through the Responses API, so the built-in Bots call /responses at OPENAI_BASE_URL. Set COPILOTKIT_OPENAI_API=chat to call /chat/completions instead.`,
    }),
  );

/** The deployment's own model key, resolved on every call so a rotated one is used by the next. */
const resolveDeploymentModelKey = () =>
  resolveModelApiKey({
    encryptionKey: config.keyEncryptionKey,
    reader: credentialStore,
    provider: runtimeModel.provider,
    keyId: tenantPackage.model.credentialSecretRef,
    environment: process.env,
  });

/**
 * Pass one of tool selection, on the model the built-in Bots run on: their key, or their plan's
 * harness. See `createSkillChooser`. Built once rather than per request, because it holds nothing
 * about a person.
 */
const chooseSkills = createSkillChooser(
  runtimeModel,
  resolveDeploymentModelKey,
);

/**
 * The approval reviewer's model: the deployment's own, with its key or on its plan's harness (see
 * `createModelCompleter`). On a plan it threw on every call and failed closed, so Auto-review asked
 * the person about everything. It still fails closed on an error or a timeout (`reviewAction`).
 */
const reviewActions = createModelCompleter({
  model: runtimeModel,
  resolveApiKey: resolveDeploymentModelKey,
});

/**
 * Writes a boundary from an admin's description, and reads it back (computer/policy-translate.ts).
 * The deployment's own model, with longer to answer than the router: an admin pressed a button and
 * is waiting for a rule, which is a longer answer than a router's one name, and a reasoning model
 * spends seconds before it starts.
 */
const writeBoundaries = createModelCompleter({
  model: runtimeModel,
  resolveApiKey: resolveDeploymentModelKey,
  timeoutMs: 45_000,
  // Room for the thinking a current Claude model does before it answers, which counts against it.
  maxTokens: 16_000,
});

/**
 * Reads an admin's question about the audit trail as filters, and reads the filters back
 * (audit-ask.ts). The deployment's own model, given as long as a boundary's writer for the same
 * reason: an admin pressed Ask and is waiting.
 */
const askTheAuditTrail = createModelCompleter({
  model: runtimeModel,
  resolveApiKey: resolveDeploymentModelKey,
  timeoutMs: 45_000,
  maxTokens: 16_000,
});

/** Reads "what would happen if…" as one action (what-if.ts), for an admin who pressed Ask. */
const readWhatIfQuestions = createModelCompleter({
  model: runtimeModel,
  resolveApiKey: resolveDeploymentModelKey,
  timeoutMs: 45_000,
  maxTokens: 16_000,
});

/*
 * The pair a headless turn is driven through, built ONCE.
 *
 * Not the runtime's own pair: `mountCopilotRuntime` keeps its client and its runner inside
 * `CopilotRuntime` and hands neither back, and reaching into that object would be a worse seam than
 * building our own from the same three settings. Built from `config.runtime.intelligence`, which is
 * required and not optional — `RuntimeCapabilities` has exactly one mode and every Intelligence field
 * with it (`config.ts:10-22`), and `loadConfig` refuses to boot without them — so there is no
 * not-in-Intelligence-mode branch to write here. If a second mode is ever added, THIS is the line that
 * has to grow a guard, and the routine runner must then be left off `createApp` entirely.
 *
 * One runner for the process, reused across firings: it opens a socket per run and holds no idle
 * connection, but its `threads` map is per instance, and a runner per turn would fragment the
 * already-running check that keeps two turns off one thread. See `toolkit/run-turn.ts`.
 */
// Lazy over `chatStore` (assigned further down): read only when approvals, titling, or delivery run.
const readChatThreadMessages = async (params: {
  threadId: string;
  userId: string;
}) => toThreadMessages(await chatStore.listMessages(params.threadId));
const approvalComputerTools = async (
  ownerUserId: string,
  agentId: string,
  initiator: AuditInitiator,
) => {
  const actor = await actorFor(ownerUserId);
  const profile = await agentProfileStore.get(actor, agentId);
  if (!profile)
    throw new ApprovalRefusedError("That Bot is no longer available to you.");
  // A Team Bot's teammate uses the Bot, not its owner's signed-in computer.
  return computerGateway && canUseComputer(profile, actor)
    ? createHeadlessComputerTools({
        gateway: computerGateway,
        seat: await computerGateway.seatFor(agentId, actor.id),
        actor: { id: actor.id, userId: actor.id, initiator },
        auditStore: bootAuditStore,
        ...(signInService ? { signIn: signInService } : {}),
      })
    : [];
};

const actionCardStore = createActionCardStore(database);
const actionCardEvents = createActionCardEventHub();
const channelPresence = createChannelPresenceTracker();
// Assigned once `webPushService` is initialized further down.
let notifyPushForActionCard: (
  card: import("@openbot/shared/action-card").ActionCard,
  ownerUserId: string,
) => void = () => {};
const actionCardEmitters = createActionCardEmitters({
  store: actionCardStore,
  events: actionCardEvents,
  presence: channelPresence,
  notifyPush: (card, ownerUserId) => notifyPushForActionCard(card, ownerUserId),
});
const botTodosStore = createBotTodosStore(database);
const botGoalsStore = createBotGoalsStore(database);
let publishGoalUpdated: (
  userId: string,
  botId: string,
  goal: import("@openbot/shared/bot-dock").GoalSnapshot,
) => void = () => {};
let resolveGoalJudgeThreadId: (
  userId: string,
  botId: string,
) => string | undefined = () => undefined;
const botGoalController = createBotGoalController({
  goalsStore: botGoalsStore,
  judge: async ({ userId, botId, goal, assistantText }) => {
    const prompt = buildGoalJudgePrompt(goal, assistantText);
    try {
      const threadId = resolveGoalJudgeThreadId(userId, botId);
      const picked = threadId
        ? await modelChoices
            .forRun(userId, threadId, { unattended: false })
            .catch(() => null)
        : null;
      const effectiveModel = picked
        ? resolveModelForRun(runtimeModel, picked)
        : runtimeModel;
      const providerKey = await resolveProviderApiKey(
        effectiveModel.provider,
      ).catch(() => null);
      const resolved = await resolvePiProviderAuth({
        provider: effectiveModel.provider,
        model: effectiveModel.defaultModel,
        apiKey: providerKey,
        resolveWebOAuthToken: (provider) =>
          webProviderOAuth.resolveAccessToken(provider),
      });
      const message = await completeSimple(
        resolved.model,
        {
          messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
        },
        {
          apiKey: resolved.apiKey,
          maxTokens: 512,
          signal: AbortSignal.timeout(20_000),
          onPayload: omitDisabledThinking,
        },
      );
      if (message.stopReason !== "error" && message.stopReason !== "aborted") {
        const text = message.content
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("");
        if (text.trim()) {
          return parseGoalJudgeVerdict(text);
        }
      }
    } catch {
      // Fall back to deployment-level `reviewActions` when per-user/OAuth provider auth is unavailable.
    }
    const raw = await reviewActions(prompt);
    return parseGoalJudgeVerdict(raw);
  },
  onGoalUpdated: (userId, botId, goal) =>
    publishGoalUpdated(userId, botId, goal),
  onGoalEscalate: (event) => {
    // Presence-aware Action Card escalation when the user is away.
    if (channelPresence.isUserViewingChannel(event.userId, event.channelId))
      return;
    const safeTitle = redactSecrets(event.goal.title);
    const safeReason = redactSecrets(event.reason);
    void actionCardStore
      .upsertCard({
        ownerUserId: event.userId,
        botId: event.botId,
        channelId: event.channelId,
        sourceKind: "routine",
        sourceRef: `goal:${event.goal.id}:${event.verdict}`,
        topic: "Goal",
        status: event.verdict === "done" ? "ready" : "needs_you",
        stopReason: event.verdict === "done" ? "review" : "blocked",
        kind: "steps",
        headline:
          event.verdict === "done"
            ? `Goal complete: ${safeTitle}`.slice(
                0,
                ACTION_CARD_LIMITS.headlineMax,
              )
            : `Goal paused: ${safeTitle}`.slice(
                0,
                ACTION_CARD_LIMITS.headlineMax,
              ),
        summary: safeReason.slice(0, ACTION_CARD_LIMITS.summaryMax),
        rows: [],
        ctaLabel: event.verdict === "done" ? "Mark reviewed" : "Open chat",
      })
      .then(({ card, created }) => {
        actionCardEvents.publish(event.userId, {
          type: created ? "card.created" : "card.updated",
          card,
        });
        notifyPushForActionCard(card, event.userId);
      })
      .catch((error: unknown) => {
        console.error(
          JSON.stringify({
            type: "action-card-goal-escalate-failed",
            goalId: event.goal.id,
            error: sanitizeRunError(
              error instanceof Error ? error.message : String(error),
            ),
          }),
        );
      });
  },
});
// Assigned once `approvalService` and `channelStore` are constructed further down.
let syncActionCardApprovalSettled: (event: {
  ownerUserId: string;
  approvalId: string;
  status: ApprovalRecord["status"];
}) => void = () => {};

const approvalService = createServerApprovalService({
  storedApprovals,
  config,
  sourceForCoordinationRun,
  agentProfileStore,
  actorFor,
  database,
  authoriseQuestion,
  readThreadMessages: readChatThreadMessages,
  approvalComputerTools,
  review: (prompt, signal) => reviewActions(prompt, signal),
  // Assigned further down, once delivery is wired.
  notify: (scope, input) => deliveryNotifications(scope, input),
  onApprovalPending: (event) => actionCardEmitters.emitApprovalPending(event),
  onApprovalSettled: (event) => syncActionCardApprovalSettled(event),
});
// Check-ins' settings, items, run ledger and pings. See proactive/store.ts.
const proactiveStore = createProactiveStore(database);
// Housekeeping on a schedule: audit rows when asked for, screenshots and the check-in ledger always,
// one timer. See audit-retention.ts.
const retentionSweeps = startRetentionSweeps(
  config.databaseUrl,
  config.auditRetentionDays,
  pageFrameStore,
  { proactive: proactiveStore },
);
/**
 * Whose computer a Bot runs on: the person it acts for, unless the Bot is isolated and its owner
 * still holds the switch (`runsIsolated`, agents/isolation.ts). A provider that cannot make a
 * computer for one Bot (the one shared computer) gives every Bot a seat for the person instead.
 */
const computerSeats = computerProvider
  ? createComputerSeatResolver({
      runsIsolated: (botId) => runsIsolated(database, botId),
      bot: botOwnership(database),
      canIsolate: computerProvider.isolation === "per-person",
    })
  : undefined;

const computerGateway = computerProvider
  ? createComputerGateway({
      provider: computerProvider,
      ...(computerSeats ? { seats: computerSeats } : {}),
      // Who each person's computer belongs to, for the admin list.
      people: async (ids) =>
        new Map(
          (
            await database
              .select({ id: users.id, name: users.name, email: users.email })
              .from(users)
              .where(inArray(users.id, ids))
          ).map((row) => [row.id, { name: row.name, email: row.email }]),
        ),
      // Whose OpenBot browser each one is: the server minted its Recorder connection under the browser's own install id.
      browserOwners: async (computerIds) => {
        const rows = await database
          .selectDistinct({ userId: recorderConnections.userId })
          .from(recorderConnections)
          .where(
            and(
              eq(recorderConnections.via, "openbot-browser"),
              inArray(
                recorderConnections.installId,
                computerIds.map(personBrowserInstallId),
              ),
            ),
          );
        const wanted = new Set(computerIds);
        return new Map(
          rows
            .map((row) => [personBrowserId(row.userId), row.userId] as const)
            .filter(([computerId]) => wanted.has(computerId)),
        );
      },
      auditStore: bootAuditStore,
      approvalGate: approvalService.gate,
      policy: () => policyStore.get(),
      // In Postgres, so the ref a click carries resolves against the snapshot that produced it even
      // when the snapshot was taken by another server. A Map here would be blank on every replica
      // but the one that snapshotted, and the boundary would decide with no element to look at.
      snapshots: createSnapshotStore(database),
      // So wiping a profile takes the pictures of its signed-in pages with it, which is what the
      // sentence on that button already promised.
      pageFrames: pageFrameStore,
      allowPrivateHosts: config.computer?.allowPrivateHosts,
      token: config.computer?.token,
      onHelpRequested: (event) => {
        if (event.source === "manual") return;
        actionCardEmitters.emitBrowserControlRequested({
          ownerUserId: event.ownerUserId,
          botId: event.botId,
          channelId: event.channelId,
          requestId: event.requestId,
          mode: event.mode,
          reason: event.reason,
          ...(event.url ? { url: event.url } : {}),
          ...(event.site ? { site: event.site } : {}),
        });
      },
      onSecretRequested: (event) => {
        actionCardEmitters.emitBrowserControlRequested({
          ownerUserId: event.ownerUserId,
          botId: event.botId,
          channelId: event.channelId,
          requestId: event.requestId,
          mode: "secret",
          reason: event.reason,
          fieldLabel: event.fieldLabel,
          ...(event.url ? { url: event.url } : {}),
          ...(event.site ? { site: event.site } : {}),
        });
      },
      onControlSettled: (event) => {
        actionCardEmitters.syncBrowserControlSettled({
          ownerUserId: event.ownerUserId,
          requestId: event.requestId,
          outcome: event.outcome,
        });
      },
    })
  : undefined;

/**
 * What a Bot can reach beyond its own computer.
 *
 * Built here rather than beside the component store because it needs the policy, and it needs the
 * same policy the computer gateway enforces rather than one of its own. A deployment that has said
 * "this Bot may not change anything in Jira" has said one thing, and it should not matter whether
 * the change would arrive through a browser or through a tool call.
 */
const sandboxedStore = createSandboxedStore(database, bootAuditStore);

/**
 * Composio, built ONCE: the client the transport calls through and the broker behind the app
 * directory are the same client, and the store below and the routes further down share it.
 *
 * ONE CLIENT, TWO SEAMS, INSTALLED TWO DIFFERENT WAYS, because the two are reached two different
 * ways. The transport is reached as a MODULE — `transportFor` maps a kind to one, exactly as the
 * builtin routines transport above is reached — so there is no constructor to hand a client to and
 * the registry is built at IMPORT TIME, long before there is configuration to read. That is why the
 * actions seam is installed globally, from here, the one place that has the key. The broker has no
 * such problem: it is an ordinary argument, passed to the store and to `createApp`.
 *
 * A DEPLOYMENT WITH NO KEY INSTALLS NEITHER, which is the state the transport is written for rather
 * than an edge of it. The seam stays null and every Composio listing and call refuses saying the
 * connector is not configured here; the store gets no broker and the app directory says the same.
 * Installing a client built from an absent key would turn all of that into a vendor error at first
 * use, which sends an operator looking for a broken Composio instead of at their own configuration.
 */
/*
 * EXACTLY ONE PROVIDER, DECIDED ONCE. `selectProviderWiring` answers which transport client is
 * installed and which broker goes on to the store and the routes; the other client is installed as
 * an explicit `null`, so a deployment holding both keys (legal, and needed to end accounts at the
 * old vendor) never has two seams live. It refuses, rather than wiring nothing, both configurations
 * it cannot decide: a named provider whose key is unset, and both keys set with nothing named.
 */
const providerWiring = selectProviderWiring(config, {
  composio: createComposioClient,
  arcade: createArcadeClient,
});
useComposioClient(providerWiring.install.composio);
useArcadeClient(providerWiring.install.arcade);
const wiredProvider = providerWiring.provider;
const composio =
  wiredProvider && providerWiring.broker
    ? { broker: providerWiring.broker, provider: wiredProvider }
    : null;
/*
 * Activation is refused while the OTHER provider still holds connection rows. Keyed on rows, never
 * on keys: having both keys set is the expected state while the old provider's connections are ended.
 */
if (wiredProvider) {
  const [{ count: otherProviderRows }] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(brokeredConnections)
    .where(ne(brokeredConnections.provider, wiredProvider));
  assertActivatable(wiredProvider, otherProviderRows);
}
/*
 * Arcade's client checks its project's user verifier names this deployment before every consent it
 * mints, and a single-user install, which owns its project, points it here when it does not. A
 * deployment that signs people in only checks, and one that does not know its origin can do
 * neither; both say so once, at startup. See `arcadeVerifierNotice`.
 */
if (wiredProvider === "arcade") {
  const notice = arcadeVerifierNotice(config.publicUrl, {
    ownsProject: ownsBrokerProject(config),
  });
  if (notice) console.warn(notice);
}

/**
 * The private sign-in form and the Passwords vault. A Bot asks to be signed in; the person answers
 * in a form outside the conversation; the computer types the login. See passwords/service.ts.
 */
const signInService = computerGateway
  ? createSignInService({
      store: createPasswordStore(database),
      gateway: computerGateway,
      // The admin switch, read at call time; installed further down, and absent in scripts.
      passwordManagerEnabled: async (ownerUserId) =>
        (await enterpriseControls()?.capabilityFor(
          ownerUserId,
          "passwordManager",
        )) ?? true,
      encryptionKey: config.keyEncryptionKey,
      auditStore: bootAuditStore,
      notify: createSignInNotifier({
        database,
        appUrl: config.appUrl,
        notify: (scope, input) => deliveryNotifications(scope, input),
      }),
      onResolved: (request) =>
        createSignInResumer({
          database,
          resumeResponsibility: (owner, runId, result) =>
            responsibilityStore.resumeWaiting(owner, runId, result),
          continueTurn: ({ ownerUserId, botId, snapshot, result, messageId }) =>
            approvalContinuationRunner({
              ownerUserId,
              routineId: "sign-in",
              agentId: botId,
              threadId: snapshot.threadId,
              instruction: "",
              initiator: snapshot.initiator ?? PERSON_INITIATOR,
              continuation: { snapshot, result, messageId },
            }),
          recordReply: async ({
            ownerUserId,
            channelId,
            botId,
            text,
            messageId,
          }) => {
            await channelStore.recordActivity(
              await actorFor(ownerUserId),
              channelId,
              { text, agentId: botId, at: new Date() },
              { id: messageId },
            );
          },
        })(request),
    })
  : undefined;

/*
 * Whether a Bot may act through a Shared app at all, kept apart from the policy boundary above
 * because it answers a different question: not "is this action allowed" but "is this Bot's
 * audience narrow enough for what an administrator approved for the shared account." Kept in
 * module scope because the publication, assignment and grant routes below also need to reapprove
 * or refile against it when a Bot's exposure changes.
 */
/*
 * WHICH SLICE of `brokered_connections` this deployment reads, decided ONCE, at the one boundary
 * that can see both the configuration and the rows.
 *
 * THERE IS NO `?? "composio"` HERE ANY MORE, AND THAT WAS A BUG RATHER THAN A SHORTHAND.
 * Configuration names no provider for three different reasons, and the one that matters is "both
 * keys set, SUPABOTS_BROKER_PROVIDER unset" — legal, documented, and exactly what a deployment
 * migrating off Composio sits in while it ends its old accounts. Defaulting it to `composio` gave
 * the plugin store and the shared-use store a filter that excludes every Arcade row this deployment
 * holds, so live Arcade connections read as absent and the accounts behind them could not be
 * revoked. `storedProvider` takes the three causes apart and, where configuration is silent, lets
 * the rows name themselves. The shared-use store and the plugin store are both given this one
 * value, so the gate and the approvals it reads agree.
 */
const providerConfiguration = providerDecision(config);
const brokerProvider = storedProvider(
  providerConfiguration,
  (
    await database
      .selectDistinct({ provider: brokeredConnections.provider })
      .from(brokeredConnections)
  ).map((row) => row.provider),
);
if (providerConfiguration.kind === "ambiguous") {
  /*
   * Said out loud, once, at startup: this deployment has two keys and no answer, so nothing is
   * active and nothing can be connected or revoked until one is named. The rows it already holds
   * are read as their own provider's (above), which is why this is a warning and not a refusal —
   * the screens stay honest, the vendor calls stay impossible.
   */
  console.warn(
    `${providerConfiguration.configured.map((provider) => BROKERED_PROFILE[provider].envVar).join(" and ")} are both set and SUPABOTS_BROKER_PROVIDER names neither, so no broker is active: connected apps can be neither connected nor revoked until it is set. Existing connections are read as ${BROKERED_PROFILE[brokerProvider].vendor}'s.`,
  );
}
const sharedUseStore = createSharedUseStore(database, brokerProvider);

/*
 * A single-user deployment's own name at its broker, Composio or Arcade, settled before the store
 * resolves anybody's account. Every single-user deployment's person is `dev-local-user`, so without
 * this every one of them on the same broker key shared one set of grants. Connections recorded under
 * that shared name are retired here, never ended at the broker. See `ensureSingleUserIdentity`.
 */
await ensureSingleUserIdentity(database, {
  singleUser: config.singleUser,
  provider: composio?.provider ?? null,
});

// In the personal edition, every tool an app lists goes to every Bot; in every edition, Routines
// is given to every Bot. See personal-defaults.ts.
const pluginStore = withPersonalDefaults(
  createPluginStore({
    database,
    deploymentId,
    auditStore: bootAuditStore,
    credentials: credentialStore,
    encryptionKey: config.keyEncryptionKey,
    policy: () => policyStore.get(),
    approvalGate: approvalService.gate,
    sharedUse: createSharedUseGate(sharedUseStore, bootAuditStore),
    // A connector send to other people asks the owner first. See plugins/share-target.ts.
    privateShareCheck: createPrivateShareCheck({
      approvals: approvalService.store,
    }),
    /*
     * Where a vendor sends people back, for a vendor whose client this deployment registers itself.
     *
     * The same value the connect and callback routes build, from the same config field, because it has
     * to match what was registered character for character. Undefined without a public URL, which is
     * the honest state: there is nowhere for a consent flow to come back to, so there is nothing worth
     * registering.
     */
    redirectUri: config.publicUrl
      ? redirectUriFor(config.publicUrl)
      : undefined,
    /*
     * The same client the transport seam above was installed with, never a second one. Enabling an
     * app writes the row here and creates the auth config at the vendor, and a store holding a
     * different client from the one the call goes out through is two deployments' worth of state
     * behind one screen. Undefined without a key, which leaves enabling an app refused rather than
     * attempted.
     */
    broker: composio?.broker,
    brokerProvider,
    ...(entra ? { entra } : {}),
  }),
  personalDefaultsDeps(database),
);

/*
 * Personal ⇄ Shared for a brokered app. Built here because it needs the plugin store, the shared-use
 * store and the approval policy at once: making an app Shared ends people's accounts, approves each
 * Bot that holds it and adds an ask-before-write rule for its writes.
 */
const accountModes = createAccountModeSwitch({
  store: pluginStore,
  sharedUse: sharedUseStore,
  teamRules: approvalService.store.policy,
  deploymentId,
  audit: bootAuditStore,
});

// Logo metadata is optional; a vendor outage must not prevent the API from starting.
if (composio) {
  void backfillBrokeredLogos(
    database,
    composio.provider,
    composio.broker,
  ).catch(() => {
    console.warn(
      `${BROKERED_PROFILE[composio.provider].vendor} app logos could not be updated. Existing icons remain available; missing logos will be retried on the next restart.`,
    );
  });
}

/**
 * Routines, and the one moment its tools are told what to act on.
 *
 * The builtin transport is reached as a MODULE — `transportFor` maps a kind to one — so there is no
 * constructor to hand a store to and no request-time seam either: the transport registry is built at
 * import time, long before there is a database. So the store is installed here, once, from the place
 * that already owns building stores. Without this call the four tools are advertised and every one of
 * them refuses, which is the honest behaviour for a deployment that never wired it, and would be a
 * silent outage for this one.
 */
const routineStore = createRoutineStore(database);
useRoutineTools(routineStore);
// Routines is on from the start in every edition, for every Bot. See personal-defaults.ts.
await ensureAlwaysOnApp(pluginStore, personalDefaultsDeps(database));
/*
 * The personal edition gives each Bot every skill once, so the skills there are reach every Bot and
 * one switched off for a Bot stays off. A failure is a warning: a Bot is given them again the first
 * time it is listed or runs. Does nothing in the team edition.
 */
await ensurePersonalSkills(pluginStore, personalDefaultsDeps(database)).catch(
  (error: unknown) => {
    console.warn(
      `Couldn't give every Bot its skills at startup; each Bot gets them the first time it runs. ${error instanceof Error ? error.message : String(error)}`,
    );
  },
);
/*
 * The personal edition's skills the person wrote on Settings > Skills before the route gave them an
 * owner become theirs, so a Bot's "Your skills" lists them. A failure is a warning, and the next
 * start tries again. Does nothing in the team edition.
 */
await ensurePersonalSkillsOwned(database, DEV_ACTOR, bootAuditStore).catch(
  (error: unknown) => {
    console.warn(
      `Couldn't mark the skills you wrote as yours at startup; the next start tries again. ${error instanceof Error ? error.message : String(error)}`,
    );
  },
);
/*
 * Every Bot in the personal edition takes part in Automatic Learning. A failure is a warning: each
 * Bot is checked again the first time it is listed or runs. Does nothing in the team edition.
 */
await ensurePersonalLearning(
  personalDefaultsDeps(database),
  bootAuditStore,
).catch((error: unknown) => {
  console.warn(
    `Couldn't make sure every Bot takes part in Learning at startup; each Bot is checked again the first time it runs. ${error instanceof Error ? error.message : String(error)}`,
  );
});
/*
 * The personal edition turns Parallel's keyless web search on once, on its first start. Not awaited:
 * adding it asks search.parallel.ai for its tools, and an offline start must still start. It keeps
 * retrying until the tools arrive. Does nothing in the team edition.
 */
startPersonalDefaultApps(
  pluginStore,
  personalDefaultsDeps(database),
  personalDefaultAppsMemory(database),
);
/*
 * An app of the broker listed by an older build is listed again once, so an upgraded install records
 * its actions as a fresh one would (see `relistOutdatedBrokeredApps`). Not awaited, for the reason
 * above, and it keeps trying until every app is listed.
 */
startBrokeredRelist(pluginStore);
const responsibilityStore = createResponsibilityStore(database, {
  resolveTarget: async (ownerUserId, agentId, channelId) => {
    const actor = await actorFor(ownerUserId);
    const [bot, channel] = await Promise.all([
      agentProfileStore.get(actor, agentId),
      channelStore.get(actor, channelId),
    ]);
    return bot && channel?.active && channel.agentIds.includes(agentId)
      ? { threadId: channel.threadId }
      : null;
  },
});
const responsibilityBindings = createResponsibilityBindingStore(database, {
  store: credentialStore,
  reader: credentialStore,
  encryptionKey: config.keyEncryptionKey,
});
const deliveryStore = createDeliveryStore(database);
const avatarSigningSecret = config.auth?.secret ?? config.keyEncryptionKey;
const webPushService = createWebPushService({
  config: readWebPushConfig(process.env),
  store: createWebPushStore(database),
  avatarSecret: avatarSigningSecret,
});
notifyPushForActionCard = (card, ownerUserId) => {
  if (!webPushService.enabled) return;
  void (async () => {
    const [botRow] = await database
      .select({ name: agents.name })
      .from(agents)
      .where(eq(agents.id, card.botId))
      .limit(1);
    const payload = buildActionCardPushPayload({
      cardId: card.id,
      botId: card.botId,
      botName: botRow?.name ?? "Supabots",
      headline: card.headline,
      summary: card.summary,
      secret: avatarSigningSecret,
    });
    if (card.status === "needs_you" || card.status === "failed") {
      await webPushService.notifyUser(ownerUserId, payload);
      return;
    }
    const cooldownSeconds = await webPushService
      .getCooldownSeconds(ownerUserId)
      .catch(() => DEFAULT_PUSH_COOLDOWN_SECONDS);
    await webPushService.notifyUser(ownerUserId, payload, {
      cooldownKey: `card:${card.botId}`,
      cooldownMs: cooldownSeconds * 1000,
    });
  })().catch(() => {
    // Never fail or delay Action Card emission on push delivery errors.
  });
};
const notifyPushForTurn = ({
  ctx,
  runId,
  status,
  parts,
  assistantText,
  error,
}: {
  ctx: Parameters<typeof buildTurnPushPayload>[0]["ctx"];
  runId: string;
  status: Parameters<typeof buildTurnPushPayload>[0]["status"];
  parts?: ReadonlyArray<{ type: string; toolName?: string }>;
  assistantText: string;
  error: string | null;
}) => {
  if (status === "failed" && ctx.actorUserId) {
    actionCardEmitters.emitFailedRun({
      ownerUserId: ctx.actorUserId,
      botId: ctx.agentId,
      channelId: ctx.channelId ?? null,
      runId,
      rawError: error ?? "Unknown error",
    });
  }
  const proposedCardInTurn = (parts ?? []).some(
    (part) =>
      part.type === "dynamic-tool" && part.toolName === "propose_action_card",
  );
  if (!webPushService.enabled || !ctx.actorUserId) return;
  // Avoid double-pushing when the Bot already emitted an Action Card in this turn.
  if (proposedCardInTurn) return;
  if (
    status === "completed" &&
    channelPresence.isUserViewingChannel(ctx.actorUserId, ctx.channelId)
  ) {
    return;
  }
  const userId = ctx.actorUserId;
  void (async () => {
    const [botRow] = await database
      .select({ name: agents.name })
      .from(agents)
      .where(eq(agents.id, ctx.agentId))
      .limit(1);
    const payload = buildTurnPushPayload({
      ctx,
      status,
      botName: botRow?.name ?? "Supabots",
      assistantText,
      secret: avatarSigningSecret,
    });
    if (!payload) return;
    if (status === "waiting_input") {
      await webPushService.notifyUser(userId, payload);
      return;
    }
    const cooldownSeconds = await webPushService
      .getCooldownSeconds(userId)
      .catch(() => DEFAULT_PUSH_COOLDOWN_SECONDS);
    await webPushService.notifyUser(userId, payload, {
      cooldownKey: ctx.agentId,
      cooldownMs: cooldownSeconds * 1000,
    });
  })().catch(() => {
    // Never fail or delay a chat or routine turn on push delivery errors.
  });
};

/*
 * Event triggers. Every kind authenticates with its vendor's own scheme and then goes through the
 * responsibility engine's one ingest (event + run + queue in one transaction), so dispatch is the
 * same headless AG-UI path as every other responsibility run. `responsibilityEngine` is read at
 * delivery time, long after it is constructed further down.
 */
/*
 * Slack access: the owner's own linked Slack identity comes from the delivery bindings (read at call
 * time; `deliveryStore` is built further down), and channel membership from the Slack pairing via
 * `useSlackChannelMembership`. Until the pairing installs that, Slack triggers are refused.
 */
const slackAccess = slackAccessFrom(async (ownerUserId, teamId) => {
  const bindings = await deliveryStore.listBindings(ownerUserId);
  return (
    bindings.find(
      (binding) =>
        binding.transport === "slack" &&
        binding.realm === teamId &&
        binding.enabled,
    )?.identity ?? null
  );
});
const responsibilityTriggerStore = createTriggerStore(
  database,
  {
    store: credentialStore,
    reader: credentialStore,
    encryptionKey: config.keyEncryptionKey,
  },
  { slackAccess },
);
const triggerIngressDeps = {
  directory: responsibilityTriggerStore.directory,
  ingest: (event: unknown) => responsibilityEngine.ingest(event),
  auditStore: bootAuditStore,
};
const inboundEmail = inboundEmailConfigFromEnv(process.env);
const responsibilityTriggers = {
  store: responsibilityTriggerStore,
  emailDomain: inboundEmail?.domain ?? null,
  ingressRoutes: createTriggerIngressRoutes(triggerIngressDeps),
  emailRoutes: inboundEmail
    ? createEmailTriggerRoutes({
        ...triggerIngressDeps,
        config: inboundEmail,
        verify: createSnsVerifier(fetchSnsText),
        confirmSubscription: fetchSnsText,
      })
    : null,
};
// The Slack pairing calls `ingestSlackEvent` from responsibilities/slack.ts; this installs it.
useSlackTriggerIngest(
  createSlackTriggerIngest({ ...triggerIngressDeps, slackAccess }),
);
// Bots manage triggers from chat through the builtin Routines transport; keys never reach the model.
useTriggerTools({
  triggers: responsibilityTriggerStore,
  responsibilities: responsibilityStore,
  publicUrl: config.publicUrl ?? null,
  emailDomain: inboundEmail?.domain ?? null,
});
// And goals, through the same transport: asked for a goal, a Bot makes one. See chat-tools.ts.
useGoalTools({
  store: responsibilityStore,
  // Read when a goal is run, long after the engine further down is made.
  engine: { ingest: (event) => responsibilityEngine.ingest(event) },
  conversationFor: routineStore.conversationFor,
  linkRoutine: routineStore.linkGoal,
});

/**
 * Where a Bot handing work to another gets decided.
 *
 * The queue is the one #216 shipped, shared with the idle-computer culler and with routines: durable
 * work claimed by whichever replica gets to it, leased so a dead replica's work comes back. A hop is
 * that, because the Bot being addressed will very likely run on a different pod from the Bot that
 * addressed it, and a hop held in memory is lost the moment either is rescheduled.
 */
const handoffDesk = createHandoffDesk({
  queue: createWorkQueue(database),
  profiles: agentProfileStore,
  // Read per hop and never held, so revoking a grant applies to the next hop rather than after a
  // restart.
  mayAddress: async (fromBotId, toBotId) =>
    (
      await pluginStore
        .botsReachableFrom(fromBotId)
        // A grant that cannot be read is not a grant. Failing closed here costs a hop; failing open
        // would let a Bot address one nobody gave it because the database blinked.
        .catch(() => [] as string[])
    ).includes(toBotId),
  // The same grants, listed, so a name that matches no Bot is answered with the ones it may ask.
  addressable: (fromBotId) => pluginStore.botsReachableFrom(fromBotId),
  /*
   * Deferred rather than passed directly, because `actorFor` is defined further down with the rest
   * of the run-building collaborators. It is only ever called during a hop, long after this module
   * has finished loading.
   */
  actorFor: (userId) =>
    // Null rather than a throw: see the seam's own note. A role that cannot be read is not a role,
    // and the hop is refused with a sentence rather than ending the run in silence.
    actorFor(userId).catch(() => null),
  auditStore: bootAuditStore,
  caps: config.handoff,
  validateAttachments: (scope, ids) =>
    validateAttachmentsForHandoff(database, scope, ids),
  // The asking conversation, told it is now waiting on the Bot it asked. See `onOffered`.
  onOffered: (threadId) => channelStore.signalWork(threadId),
  // Cross-resolution safety net: redirect `message_bot` to `message_background_agent` when a Bot names a Background Agent.
  findBackgroundAgent: async (actor, fromBotId, target) => {
    const reachable = await backgroundAgentRuntime.listReachableAgentsForBot(
      actor,
      fromBotId,
    );
    const matched = resolveAddressedBackgroundAgent(reachable, target);
    return matched.kind === "found"
      ? { id: matched.agent.id, name: matched.agent.name }
      : null;
  },
});

void recordAuditEvent(bootAuditStore, {
  eventType: "computer.policy_loaded",
  targetType: "policy",
  initiator: DEPLOYMENT_INITIATOR,
  payload: {
    ...policyStore.get(),
    source:
      policySource === "the database"
        ? "an administrator, saved in this deployment"
        : config.computer?.policy
          ? "configuration"
          : "the built-in default",
    note:
      policySource === "the database"
        ? "Set while running and kept. A restart returns to this."
        : "The deployment default. Anything an administrator sets from here is kept.",
  },
}).catch(() => undefined);

/*
 * Record whether each Bot has a computer of its own.
 *
 * A shared provider is a fine way to run on a laptop, but the shared isolation state must be visible
 * rather than inferred.
 */
const isolation = describeComputerIsolation(computerProvider);

void recordAuditEvent(bootAuditStore, {
  eventType: "computer.isolation_loaded",
  targetType: "computer",
  initiator: DEPLOYMENT_INITIATOR,
  payload: {
    isolation: isolation.isolation,
    note: isolation.note,
  },
}).catch(() => undefined);

console.info(
  JSON.stringify({
    type: "computer-isolation",
    provider: computerProvider ? computerProvider.name : "none",
    isolation: isolation.isolation,
    ...(isolation.warning ? { warning: isolation.warning } : {}),
  }),
);
/**
 * One Bot's endpoint must not take down the platform.
 *
 * Restarting a remote agent while a run is in flight resets the socket. The rejection reaches the top
 * of the process, and Bun kills the whole server: every other person's conversation, every other Bot
 * and the admin surface go with it, because somebody redeployed their own agent.
 *
 * That blast radius is created by design the moment people can register their own endpoints,
 * so it belongs to that feature. A remote agent is untrusted infrastructure: it will restart, it will
 * time out, it will close a stream halfway through, and none of that is exceptional.
 *
 * Logged loudly rather than swallowed. A process that hides unhandled rejections is worse than one
 * that dies, so this prints the full reason and keeps serving; what it must never do is stay quiet.
 */
process.on("unhandledRejection", (reason) => {
  console.error(
    JSON.stringify({
      type: "unhandled-rejection",
      message: reason instanceof Error ? reason.message : String(reason),
      code:
        reason && typeof reason === "object" && "code" in reason
          ? String((reason as { code: unknown }).code)
          : undefined,
      note: "The server kept running. A remote agent's connection failing must not stop everyone else.",
    }),
  );
});

/**
 * The watch on Bot streams, built once and shared by every run.
 *
 * It has to outlive the request that opens a stream: the sweep that notices a silent one is still
 * running long after the run request has been answered, because in Intelligence mode that request is
 * answered in about a second and the Bot keeps writing for as long as it has something to say.
 *
 * The same audit store as everything else, so a Bot that hangs is recorded beside what Bots do.
 */
const stallGuard = createStallGuard({
  stallMs: config.agentStallTimeoutMs,
  auditStore: bootAuditStore,
});

const intentRouter = createIntentRouter({
  complete: createModelCompleter({
    model: runtimeModel,
    /*
     * Picking a Bot sits between send and the conversation opening; see `routingModelFor`. Never a
     * model the admin's allowlist leaves out: the router then stays on the deployment's own model,
     * which the allowlist already governs for every run.
     */
    fastModel: () => {
      const fast = routingModelFor(runtimeModel, process.env);
      const allowlist =
        enterpriseControls()?.snapshot()?.settings.modelAllowlist;
      return fast &&
        (!allowlist?.enabled ||
          allowlist.models.includes(`${runtimeModel.provider}/${fast}`))
        ? fast
        : undefined;
    },
    resolveApiKey: () =>
      resolveModelApiKey({
        encryptionKey: config.keyEncryptionKey,
        reader: credentialStore,
        provider: runtimeModel.provider,
        keyId: tenantPackage.model.credentialSecretRef,
        environment: process.env,
      }),
  }),
});

// Said once at boot: whether the key can call the model the Bots run on. A key without access to it
// otherwise passes every start-up check and fails at the first message, in front of whoever sent it.
// Kept, with a stamp naming the key it asked about, so the setup checklist can repeat the answer
// for that key and say "not checked yet" for any other. The checklist's "Check again" asks again
// through the same function. Never rejects: a failed read reads as not checked.
const checkModelAvailability = () =>
  reportModelAvailability({
    provider: runtimeModel.provider,
    model: runtimeModel.defaultModel,
    apiKey: () =>
      resolveModelApiKey({
        encryptionKey: config.keyEncryptionKey,
        reader: credentialStore,
        provider: runtimeModel.provider,
        keyId: tenantPackage.model.credentialSecretRef,
        environment: process.env,
      }),
  });
const modelCheckAtBoot = (async () => {
  const { stamp } = await modelKeyOf({
    plan: Boolean(runtimeModel.plan),
    provider: runtimeModel.provider,
    keyId: tenantPackage.model.credentialSecretRef,
    credentials: credentialStore,
    environment: process.env,
  });
  return { outcome: await checkModelAvailability(), stamp };
})().catch(() => undefined);

// Named collaborators are bound once in actorAgentResolver for chat, hops, and headless turns.

/**
 * Resolves a live Vault or environment API key for any connected Pi provider (`anthropic`,
 * `google`, `openai`, `openrouter`, `opencode`, `opencode-go`, `xai`, `groq`, `deepseek`,
 * `mistral`, `fireworks`, `cerebras`, `together`, `minimax`, `moonshotai`, `kimi-coding`,
 * `zai`, `huggingface`, `vercel-ai-gateway`, `amazon-bedrock`, `azure-openai-responses`,
 * `xiaomi`, `ollama`).
 */
const resolveProviderApiKey = async (
  provider: PiProviderId,
): Promise<string | null> => {
  const vaultKeyId = vaultKeyIdForProvider(provider);
  const direct = await resolveVaultProviderApiKey({
    encryptionKey: config.keyEncryptionKey,
    reader: credentialStore,
    provider,
    keyId: vaultKeyId,
  }).catch(() => null);
  if (direct) return direct;

  if (
    provider === runtimeModel.provider &&
    tenantPackage.model.credentialSecretRef !== vaultKeyId
  ) {
    const deploymentKey = await resolveVaultProviderApiKey({
      encryptionKey: config.keyEncryptionKey,
      reader: credentialStore,
      provider,
      keyId: tenantPackage.model.credentialSecretRef,
    }).catch(() => null);
    if (deploymentKey) return deploymentKey;
  }

  // B4: Never leak OPENAI_API_KEY env var to official OpenAI when OPENAI_BASE_URL points to a
  // custom/non-OpenAI endpoint and OpenAI is not the active deployment provider.
  if (provider === "openai" && runtimeModel.provider !== "openai") {
    const configuredBase = process.env.OPENAI_BASE_URL?.trim();
    if (configuredBase) {
      try {
        if (new URL(configuredBase).host !== "api.openai.com") {
          return null;
        }
      } catch {
        return null;
      }
    }
  }

  return resolveModelApiKey({
    encryptionKey: config.keyEncryptionKey,
    reader: credentialStore,
    provider,
    keyId: vaultKeyId,
    environment: process.env,
  });
};

/** The deployment's model key, resolved consistently via `resolveProviderApiKey` (Vault > env). */
const resolveRuntimeModelApiKey = () =>
  resolveProviderApiKey(runtimeModel.provider);

const mediaSettingsStore = createDatabaseMediaSettingsStore(database);

const credentialAdminService = createCredentialAdminService(
  config.keyEncryptionKey,
  credentialStore,
  createAuditStore(database),
  // The entry `resolveModelApiKey` reads, so a key added in the Vault is the one the Bots use.
  {
    provider: runtimeModel.provider,
    keyId: tenantPackage.model.credentialSecretRef,
  },
);

let refreshCatalogueOnOAuthChange: (() => void) | undefined;
const webProviderOAuth = createWebProviderOAuthService({
  encryptionKey: config.keyEncryptionKey,
  vault: credentialStore,
  credentialService: credentialAdminService,
  ...(config.publicUrl ? { publicUrl: config.publicUrl } : {}),
  ...(config.appUrl ? { appUrl: config.appUrl } : {}),
  env: process.env,
  onCredentialChanged: () => {
    refreshCatalogueOnOAuthChange?.();
  },
});

/** Looks up a live Vault secret for any image-capable provider (`google`, `xai`, `openai`, `fal`, `custom`). */
const lookupImageProviderSecret = async (
  provider: ImageProviderId,
): Promise<string | null> => {
  const keyId = PROVIDER_REGISTRY[provider].vaultKeyId;
  const direct = await resolveVaultProviderApiKey({
    encryptionKey: config.keyEncryptionKey,
    reader: credentialStore,
    provider,
    keyId,
  }).catch(() => null);
  if (direct) return direct;
  if (
    provider === "openai" &&
    tenantPackage.model.credentialSecretRef !== keyId
  ) {
    return resolveVaultProviderApiKey({
      encryptionKey: config.keyEncryptionKey,
      reader: credentialStore,
      provider: "openai",
      keyId: tenantPackage.model.credentialSecretRef,
    }).catch(() => null);
  }
  return null;
};

/**
 * The models a person may pick for a Bot's run, and how hard each can think, asked of whatever
 * serves the model: the provider, the gateway in OPENAI_BASE_URL, or a signed-in plan's own listing.
 * One person on their own machine picks from all of them; in a team, people pick among the models an
 * admin allowed (Admin, Providers), and get the default until there are any. Read now and then every
 * few hours in the background, and early when a provider refuses a model; never per message.
 */
const modelCatalogue = createModelCatalogue({
  model: runtimeModel,
  apiKey: resolveRuntimeModelApiKey,
  googleOAuthToken: () => webProviderOAuth.resolveAccessToken("google"),
  webOAuthToken: (provider) => webProviderOAuth.resolveAccessToken(provider),
  listVaultCredentials: () => credentialStore.list(),
  providerApiKey: resolveProviderApiKey,
  ...(config.singleUser
    ? {}
    : {
        allowlist: () =>
          enterpriseControls()?.snapshot()?.settings.modelAllowlist,
      }),
});
refreshCatalogueOnOAuthChange = () => {
  void modelCatalogue.invalidate();
};
modelCatalogue.start();

/** Each person's pick per conversation, saved through `/api/channels/:id/model` and read per run. */
const modelChoices = createModelChoices({
  database,
  model: runtimeModel,
  catalogue: modelCatalogue,
});

const hostAccessBroker = createHostAccessBroker(Date.now, {
  approvalGate: approvalService.gate,
  commandPolicy: (actorId) => approvalService.hostCommandPolicy(actorId),
});

// Tools run here, not in the browser. Each connector still executes through the plugin store, so the
// grant, the policy and the audit row are exactly where they were. Host-folder tools are also
// server-dispatched: the selected Bot and the signed-in owner are bound here, then the desktop worker
// receives only opaque grant ids and relative paths.
// Memory lives in OpenBot's own tables (see memory/store.ts).
const personalMemoryStore = createMemoryStore(database);
const recorderExtension = createRecorderExtension({
  config,
  database,
  organizationAuth,
  roleRepository,
  peopleStore,
  personalSpaces: personalLearningSpaces,
  auditStore: bootAuditStore,
  ...(betterAuth
    ? { sessionLifetimeMs: await sessionLifetimeMs(betterAuth) }
    : {}),
  // A connection is made or ended exactly when its row is written: both in one transaction.
  auditFor: (executor) => createAuditStore(executor),
});
/*
 * Connections whose lifetime has run out already resolve to nobody; this ends them for good, with the sealed
 * organization session any of them still held, and writes their rows. Every replica runs it, and each row is ended once.
 */
const recorderExpirySweep = repeatAfterEach(async () => {
  try {
    await recorderExtension.connections.expire();
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "recorder-expiry-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 60_000);
/*
 * The personal edition has one reviewer, who is DEV_ACTOR (it requires single-user mode, which admits every request as
 * DEV_ACTOR), so what its Bots learn is approved for them while automatic approval is on: once shortly after boot, so
 * what waited while the app was closed doesn't wait another 15 minutes, then every 15 minutes.
 */
const autoApprover = createAutoApprover({
  manage: learningProbeIntelligence.experimental.learning,
  enabled: async () =>
    currentEdition() === "personal" &&
    ((await learningSettings.read()).autoApprove ?? true),
  sources: async () =>
    learningScopes({
      edition: "personal",
      userId: DEV_ACTOR.id,
      settings: await learningSettings.read(),
    }),
  approvals: skillApprovalStore,
  userId: DEV_ACTOR.id,
  audit: bootAuditStore,
});
const sweepAutoApprovals = () =>
  void autoApprover.sweep().catch((error) =>
    console.error(
      JSON.stringify({
        type: "learning-auto-approve-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    ),
  );
const firstAutoApproveSweep =
  currentEdition() === "personal"
    ? setTimeout(sweepAutoApprovals, 10_000)
    : undefined;
firstAutoApproveSweep?.unref();
const autoApproveTimer =
  currentEdition() === "personal"
    ? setInterval(sweepAutoApprovals, 15 * 60_000)
    : undefined;
autoApproveTimer?.unref();
const memoryIngestion = createMemoryIngestion({
  store: personalMemoryStore,
  plugins: pluginStore,
  canUseBot: async (owner, bot) =>
    (await pluginStore.agentOwner(bot)) === owner ||
    (await agentProfileStore.get(await actorFor(owner), bot)) !== null,
});
/** Team Bots: published Bots, their audiences, and teammates' consent to their own accounts. */
const teamBots = createTeamBots({
  database,
  connectedServers: async (userId) =>
    new Set(
      [
        ...(await pluginStore.connectionsFor(userId)),
        ...(await pluginStore.brokeredConnectionsFor(userId)),
      ].map((connection) => connection.serverId),
    ),
});
/*
 * What a check-in may read: the apps each person connected with their own account, through the
 * tools that say they only read, and never another person's account through a Team Bot. See
 * proactive/scope.ts and proactive/restriction.ts. Read afresh per question, so a connection
 * withdrawn or a label changed applies on the next call.
 */
const checkInScope = createCheckInScope({
  catalogue: pluginStore,
  ownConnections: (userId) => pluginStore.ownConnections(userId),
  unaskedOwnAccount: (ownerUserId, agentId) =>
    teamBots.unaskedOwnAccount(ownerUserId, agentId),
});
/*
 * The person's conversation with a Bot, as delivery addresses it, and whether a scope still names one
 * they can reach: the channel's own thread, or that Bot's own thread in a group. See delivery/scope.ts.
 */
const { scopeFor: deliveryScopeFor, authorise: authoriseDeliveryScope } =
  createDeliveryScopes({
    database,
    people: peopleStore,
    actorFor,
    channels: channelStore,
    bots: agentProfileStore,
  });

/*
 * Memory sources and background research, on by default for each person and Bot, and never switched
 * back on once the person turns one down. See memory/defaults.ts.
 */
const memoryDefaults = createMemoryDefaults({
  database,
  ingestion: memoryIngestion,
  sources: config.memoryDefaults.sources,
  research: config.memoryDefaults.research,
  edition: config.edition,
  channelBots: async (ownerUserId, channelId) =>
    (await channelStore.get(await actorFor(ownerUserId), channelId))
      ?.agentIds ?? null,
  // The same rule research delivery uses, read when a person speaks (long after it is defined).
  canDeliver: async (ownerUserId, channelId, agentId) =>
    (await deliveryScopeFor(ownerUserId, channelId, agentId)) !== null,
  mintThreadId: () => threadIdentity.mint(),
  // Read when a Bot turn starts, long after `teamBots` below is defined.
  publishedByAnother: (ownerUserId, agentId) =>
    teamBots.publishedByAnother(ownerUserId, agentId),
});
personSpoke = memoryDefaults.personSpoke;
// Nothing of it in the personal edition: no memory in a turn, no sync. See memory/runtime.ts.
const memoryRuntime = createMemoryRuntime({
  edition: config.edition,
  defaults: memoryDefaults,
  ingestion: memoryIngestion,
  store: personalMemoryStore,
});
const memorySweep = repeatAfterEach(memoryRuntime.sweep, 60_000);
// Follow-ups a Bot schedules for itself, on the shared work queue. See agents/wake-up.ts.
const wakeUpStore = createWakeUpStore(database, { auditStore: bootAuditStore });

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
    /*
     * Held by every Bot, granted or not: how a Bot puts an app it cannot reach in front of the
     * person with the step that fixes it, instead of naming an administrator. A read; see the file.
     */
    ...appAccessTools({
      store: pluginStore,
      botId,
      actorId,
      composioConfigured: Boolean(composio),
      ...(composio ? { directory: () => composio.broker.listApps() } : {}),
      sharedAudience: sharedUseStore.admitsPerson,
    }),
    /*
     * Held by every Bot: offering a check-in on what the person just looked at, which the card turns
     * on only if they accept. A read; see the file. The engine is made further down, and a tool is
     * only ever built for a run, long after.
     */
    ...checkInOfferTools({
      ownerUserId: actorId,
      agentId: botId,
      allowed: (owner) => proactiveEngine.allowed(owner),
      list: (owner) => proactiveStore.list(owner),
    }),
    ...(await grantedTools({
      store: pluginStore,
      botId,
      actorId,
      initiator,
      // A Team Bot reaches its owner's accounts, and a teammate's own only with their consent.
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

/** One person's standing instructions, for both the /api/settings routes and every run they start. */
const userInstructionsStore = createUserInstructionsStore(database);

/*
 * What this person has told every built-in coworker they run.
 *
 * Per actor and read per build, for the reason every other per-person fact here is: somebody who
 * edits their instructions and sends a message expects the message to land on the new ones, and a
 * value captured at boot would serve the whole deployment whatever the first person to sign in had
 * written.
 */
const loadInstructionsForActor = (actorId: string) => () =>
  userInstructionsStore.read(actorId);

/*
 * The file behind an attachment reference, read when a turn turns out to name one.
 *
 * Read per turn rather than held, for the reason the bytes are in the database at all: a message
 * carries a `/api/attachments/<id>` URL, and a model provider is not going to go and fetch it. The
 * row is fetched here and the bytes go up inline, so the Bot sees the file the person attached
 * instead of a link it cannot follow.
 *
 * Built per actor and passed to both turn paths — the request path through `mountCopilotRuntime` and
 * a routine's turn through `buildAgentFor` — so a routine firing at three in the morning inlines
 * exactly as a person's chat turn does, on exactly the same footing.
 *
 * NARROWED BY ACTOR AND BY CONVERSATION, and not silent. The reference reaches the loader out of
 * browser-supplied message content, so a turn can name an attachment in a channel the asker was
 * never in — or in one they ARE in but which is not the channel this turn is running in.
 * `loadAttachmentForTurn` answers both with the same membership join the fetch route uses plus the
 * run's own thread, and null when there is no row this person may see here.
 * `resolveAttachmentParts` fails the turn on that null rather than letting a Bot read a file back
 * to somebody who cannot open it.
 *
 * The thread is the CLOSURE'S ARGUMENT rather than something baked in beside the actor, because one
 * of these is built per actor per request and then used for however many runs that request makes;
 * a thread captured here would be the first run's, silently, for all of them.
 *
 * A PURE READ. `attachedAt` is written by the send rather than by anything here; see
 * `markAttachmentsSentForActor` below.
 */
const loadAttachmentForActor =
  (actorId: string) => (id: string, threadId: string) =>
    loadAttachmentForTurn(database, { actorId, threadId }, id);

/**
 * That the files on a message went out in it, recorded when a turn turns out to be a send.
 *
 * Bound per actor and handed to the same two turn paths as the reader above, so a routine's send at
 * three in the morning is recorded exactly as a person's chat turn is. `inlineAttachments`
 * (copilot.ts) calls it with the ids on the message being asked about and no others: history is
 * replayed on every turn and by whoever is running it, so nothing behind that message is evidence
 * of a send.
 *
 * NARROWED BY ACTOR, and more strictly than the reader is. Reading is scoped to channel
 * membership, because members are meant to see each other's sent files; recording a send is scoped
 * to the UPLOADER, because `attachedAt` is what the sweeper, the upload cap and the withdrawal
 * route all read as "this file rode in a message somebody sent" — and a member who could write it
 * on a colleague's staged row would freeze that colleague's own withdrawal at 409 and leave the row
 * unsweepable. See `markAttachmentsSent` in channels/attachments.ts.
 *
 * AND NARROWED BY CONVERSATION, taking the thread as an argument for the reason the reader does.
 * A stamp written against a channel that never saw the file freezes the row the same way, and is
 * reached without any colleague being involved: one person, two channels of their own, a file
 * named from the wrong one.
 */
const markAttachmentsSentForActor =
  (actorId: string) => (ids: readonly string[], threadId: string) =>
    markAttachmentsSent(database, { actorId, threadId }, ids);

/*
 * What the deployment tells a remote Bot about the run it is starting.
 *
 * Signed here, where the encryption key lives, so the runtime module never holds a secret. The Bot
 * hands this back when it calls a tool, and it is where the Bot id and the person's name come
 * from: its own token proves which agent is calling, this proves who it is calling for, and
 * neither is read out of the request body any more.
 */
const signRunForActor =
  (
    actorId: string,
    initiator: AuditInitiator = PERSON_INITIATOR,
    // How deep in a Bot-to-Bot chain a headless turn already is; see createGroupConversations.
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
      if (previous.botId !== botId || previous.actorId !== actorId)
        throw new Error(
          "The delegated run identity does not match this Bot and owner.",
        );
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

/*
 * Which vendors this deployment connects to, held by a Bot or not.
 *
 * A Bot holding no grants used to be told nothing about connectors at all, so it treated a
 * connected vendor as an ordinary website and browsed to it: a Bot with no Drive grant opened
 * Google's sign-in page and asked a person to sign in to an account the deployment had already
 * connected. Naming them lets it say which one it has not been granted instead.
 *
 * Only the ones whose tools were listed: an app whose sign-in never finished is not connected, and
 * was being named to every Bot as one an administrator could grant. See `connectedSystems`.
 *
 * Read per request rather than held, because a connector added a minute ago has to count.
 * Let failures reach buildAgents, which reports the missing guidance once and keeps the run usable.
 */
const loadVendors = async () =>
  connectedSystems(await pluginStore.listServers());

/*
 * How a run's tools are narrowed to the ones it is about.
 *
 * A model picks the right tool reliably out of about ten, and a deployment of this template
 * clears that as soon as it connects a second vendor. Past it the wrong tool gets called, or
 * none does and the answer comes from memory, and neither says so. So a Bot holding more than a
 * handful is offered the tools of the skills that match the message rather than everything at
 * once. See `plugins/selection.ts`.
 *
 * This narrows the offer and nothing else. What a Bot may call is the grant, checked in
 * `callTool` with the policy and the audit row exactly as before, so every path through here can
 * be wrong without a Bot gaining anything. That is also why every failure below is silent and
 * lands on the whole catalogue: the narrowing is worth an accuracy point, never a capability.
 */
const selectionForActor = (actorId: string): ToolSelection => ({
  loadSkills: (botId) => grantedSkills({ store: pluginStore, botId }),
  // The deployment's own model and key, the same pair the intent router uses, so selection is
  // never a second thing to configure. It throws on a missing key, which reads as "could not
  // choose" and leaves the whole catalogue offered.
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
        // Set when the offer was cut to what one request may carry. See `fitToolLimit`.
        ...(selection.limit === undefined ? {} : { limit: selection.limit }),
      },
    });
  },
});

// Every run dials the stored endpoint again, so the check that was applied when it was
// registered has to be applied to wherever it redirects now.
// Absent computer configuration means nothing opted into private hosts, which is the safe
// reading and the same one `createApp` takes.
const agentFetch = createAgentFetch({
  allowPrivateHosts: config.computer?.allowPrivateHosts === true,
  // Named addresses are reachable on every hop, not only the one that was registered.
  allowedHosts: config.agentEndpointAllowedHosts,
  // An agent the person runs on their own loopback, reached from this server's container.
  ...(config.thisMachineHost
    ? { thisMachineHost: config.thisMachineHost }
    : {}),
  // The refusal is what the run already knows; this is what the deployment knows. Written here
  // rather than in `endpoint.ts` so that file keeps deciding and nothing else, the way the
  // target check it reuses does.
  onRefusal: ({ address, reason }) => {
    void recordAuditEvent(bootAuditStore, {
      eventType: "agent.dial_refused",
      targetType: "agent_endpoint",
      targetId: address,
      payload: { address, reason },
    }).catch((error) => {
      // A trail that cannot be written must not take a refusal down with it: the request is
      // already refused by the time this runs, and the alternative to a logged failure here is
      // an unhandled rejection.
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
  // Assigned further down, once delivery is wired.
  notify: (scope, input) => deliveryNotifications(scope, input),
});

/**
 * One Bot, built for a routine's turn, as its owner.
 *
 * Per turn rather than per boot, for the same reason the request path rebuilds: a Bot registered or
 * edited since the last firing has to count, and a private coworker must be absent for everybody but
 * its owner. No header and no request are involved — the owner is asserted by construction, from the
 * routine row — which is the whole point of doing it here rather than adding an impersonation path to
 * a public route.
 */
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
  /** A subagent's run: the same Bot with no coordination. See agents/subagent.ts. */
  subagent?: boolean;
}) => {
  const actor = await actorFor(ownerUserId);
  let agent: AbstractAgent | undefined;
  try {
    agent = await actorAgentResolver.resolveAgentForActor(actor, agentId, {
      initiator,
      depth,
      ...(subagent ? { subagent } : {}),
    });
  } catch (error) {
    if (!(error instanceof CoworkerUnavailableError)) throw error;
  }
  if (!agent) {
    /*
     * Named, and raised rather than swallowed. The routine's Bot was deleted, or made private by
     * somebody else, or the owner lost the role that could see it. The runner turns this into a
     * failed run row with this sentence on it, the first failure is said once in the channel, and
     * the fatigue rule switches the routine off after ten — which is exactly the right handling for
     * a routine pointed at something that is not coming back.
     */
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
let activeChatRunnerDeps: ChatRunnerDeps | null = null;
const goalContinuation = createGoalContinuationService({
  chatStore,
  streamBus: chatStreamBus,
  workerId: chatWorkerId,
  goalController: botGoalController,
  getChatRunnerDeps: () => {
    if (!activeChatRunnerDeps) {
      throw new Error("Chat runner dependencies are not initialized yet.");
    }
    return activeChatRunnerDeps;
  },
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
publishGoalUpdated = goalContinuation.publishGoalUpdated;
resolveGoalJudgeThreadId = goalContinuation.getLastThreadId;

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
  callbackBaseUrl: config.publicUrl ?? `http://127.0.0.1:${port}`,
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
  onGoalWaitBarrierCleared: async ({ userId, botId, threadId, channelId }) => {
    const goal = await botGoalsStore
      .getLatestForOwner(userId, botId)
      .catch(() => null);
    if (goal?.status !== "active" || goal.wait_barrier) return;
    await goalContinuation.kickoffIfIdle(userId, botId, goal, {
      threadId,
      channelId,
    });
  },
});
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

const routineRunner = createRoutineRunner({
  routineStore,
  channelStore,
  onRoutineCompleted: (event) => actionCardEmitters.emitRoutineCompleted(event),
  runTurn: createChatTurnRunner({
    store: chatStore,
    streamBus: chatStreamBus,
    workerId: chatWorkerId,
    contextKind: "routine",
    onTurnComplete: notifyPushForTurn,
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    components: componentCatalog,
    buildAgentFor,
    toolsForTurn: async ({ ownerUserId, agentId, initiator, threadId }) => {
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
      const actionCardTools = createActionCardTools({
        store: actionCardStore,
        events: actionCardEvents,
        presence: channelPresence,
        notifyPush: notifyPushForActionCard,
        ownerUserId,
        botId: agentId,
        channelId: mappingRow?.channelId ?? null,
      });
      if (!computerGateway) return actionCardTools;
      const actor = await actorFor(ownerUserId);
      const profile = await agentProfileStore.get(actor, agentId);
      if (!profile) throw new Error("That Bot is not available to this owner.");
      // A Team Bot's teammate uses the Bot, not its owner's signed-in computer.
      if (!canUseComputer(profile, actor)) return actionCardTools;
      return [
        ...createHeadlessComputerTools({
          gateway: computerGateway,
          seat: await computerGateway.seatFor(agentId, actor.id),
          actor: { id: actor.id, userId: actor.id, initiator },
          auditStore: bootAuditStore,
          ...(signInService ? { signIn: signInService } : {}),
        }),
        ...actionCardTools,
      ];
    },
  }),
});

// In-process routine sweeper (replaces the standalone `worker/` container/process).
const routineSweep = startInProcessRoutineSweep({
  routineStore,
  queue: createWorkQueue(database),
  dispatch: async (routineRunId) => {
    void routineRunner.run(routineRunId).catch(() => {});
  },
  owner: workOwner("routines"),
});

/**
 * The runtime, and the two things beside it a hop needs.
 *
 * `agentFor` builds the addressed Bot exactly the way a person's run builds it, and `history` reads
 * the conversation through the same client. Taken from here rather than assembled again, because a
 * Bot built by parallel wiring drifts the first time one of these arguments changes, and the drift is
 * invisible: it runs, and quietly holds different tools or a different role from the one the person
 * is talking to.
 */
const actorAgentResolver = createActorAgentResolver({
  productTelemetry,
  loadAgents: loadAgentsForActor,
  model: runtimeModel,
  resolveModelApiKey: resolveRuntimeModelApiKey,
  resolveProviderApiKey,
  resolveWebOAuthToken: (provider) =>
    webProviderOAuth.resolveAccessToken(provider),
  pickedModelForActor: (actorId, initiator) => (input) =>
    modelChoices.forRun(actorId, input.threadId, {
      unattended: isUnattended(runModeOf(initiator)),
    }),
  chooseModel: (saved) => modelCatalogue.choose(saved),
  stallGuard,
  loadToolsForActor: (actorId, initiator) =>
    restrictToolsForRun(
      initiator,
      actorId,
      // A turn the person did not send reads the goals that repeat as it begins.
      withRepeatingGoalsPinned(
        initiator,
        actorId,
        // A goal's run holds the goal's own tools; the Routines copies would be a second set.
        withoutGoalCopiesInGoalRun(
          initiator,
          loadToolsForActor(actorId, initiator),
        ),
      ),
      checkInScope,
    ),
  /*
   * Which apps each Bot can use for this person, by name and connection state, so a Bot holding
   * Gmail the person connected says so from its first message instead of finding out by searching.
   */
  loadAppsForActor: (actorId) => (botId) =>
    pluginStore.appAccessForBot({
      userId: actorId,
      agentId: botId,
      composioConfigured: Boolean(composio),
      ...(composio ? { directory: () => composio.broker.listApps() } : {}),
      sharedAudience: sharedUseStore.admitsPerson,
    }),
  signRunForActor,
  computerGuidance: config.computer ? computerGuidance : undefined,
  loadVendors,
  selectionForActor,
  agentFetch,
  // Handing work on and asking a person, offered on every run (sub-agents use built-in Pi `delegate_subagent`).
  handoffForActor: (actorId, initiator, depth) =>
    restrictCoordinationForRun(initiator, async (botId, input) => [
      ...(await coordinationForActor(actorId, initiator, depth)(botId, input)),
    ]),
  loadInstructionsForActor,
  loadNameForActor: async (actorId) => {
    const profile = await profileStore.read(actorId);
    return profile.needsName ? null : profile.name;
  },
  loadAttachmentForActor,
  markAttachmentsSentForActor,
  // The runtime owns Learning. Resolve its reader only when a turn is built, after boot wiring.
  get acquireLearnedSkills() {
    return copilotRuntime.learning?.acquire;
  },
  ...(memoryRuntime.loadForActor
    ? { loadPersonalMemoryForActor: memoryRuntime.loadForActor }
    : {}),
  recordToolLimitRefusalForActor: toolLimitRecorder(bootAuditStore),
  todoToolForActor: (actorId) => (botId) =>
    createTodoListTool({
      store: botTodosStore,
      orgId: DEFAULT_ORGANIZATION_ID,
      userId: actorId,
      botId,
    }),
  goalToolForActor: (actorId) => (botId) =>
    createStartBotGoalTool({
      store: botGoalsStore,
      orgId: DEFAULT_ORGANIZATION_ID,
      userId: actorId,
      botId,
      onGoalUpdated: (userId, targetBotId, goal) =>
        goalContinuation.publishGoalUpdated(userId, targetBotId, goal),
    }),
  backgroundAgentToolsForBot:
    (actorId, initiator, depth, scope) => async (botId, input) => {
      if (!config.backgroundAgentsEnabled) {
        return { tools: [], promptSection: null };
      }
      const actor = await actorFor(actorId);
      const [mappingRow] = await database
        .select({ channelId: intelligenceChannelMappings.channelId })
        .from(intelligenceChannelMappings)
        .where(
          and(
            eq(intelligenceChannelMappings.threadId, input.threadId),
            eq(intelligenceChannelMappings.userId, actorId),
          ),
        )
        .limit(1);
      const bgPrivateShareCheck = createPrivateShareCheck({
        approvals: approvalService.store,
      });
      const resolved = await createBackgroundAgentToolsForRun({
        runtime: backgroundAgentRuntime,
        actor,
        botId,
        threadId: input.threadId,
        channelId: mappingRow?.channelId ?? null,
        runId: input.runId,
        initiator: initiator ?? PERSON_INITIATOR,
        depth: depth ?? 0,
        maxDepth: Math.max(1, config.handoff.maxDepth || 3),
        maxPerRun: Math.max(1, config.handoff.maxPerRun || 5),
        suppressMutations: Boolean(scope?.checkIn || scope?.groupId),
        isMultiBotGroup: Boolean(scope?.groupId),
        approvalGate: approvalService.gate,
        privateShare: {
          check: bgPrivateShareCheck,
          audienceFor: async (_callerId, targetAgent) => {
            if (
              !targetAgent.ownerUserId ||
              targetAgent.ownerUserId === actorId
            ) {
              return null;
            }
            return {
              kind: "handoff",
              id: targetAgent.ownerUserId,
              recipientUserIds: [targetAgent.ownerUserId],
              label: targetAgent.name,
            };
          },
        },
        validateAttachments: (attachmentScope, ids) =>
          validateAttachmentsForHandoff(database, attachmentScope, ids),
      });
      return {
        tools: resolved.tools,
        promptSection: resolved.promptSection,
      };
    },
  asksEveryStepForActor: (actorId) => async (input) =>
    (await approvalService.store.asksEveryChange?.(actorId, input.threadId)) ===
    true,
  onSubagentApprovalSuspendedForActor:
    (actorId) => async (suspension, meta) => {
      const waiting = suspension.waiting;
      const continuation =
        waiting.continuation &&
        typeof waiting.continuation === "object" &&
        !Array.isArray(waiting.continuation)
          ? (waiting.continuation as { toolCallId?: unknown })
          : undefined;
      const candidateToolCallIds = new Set<string>();
      if (
        typeof continuation?.toolCallId === "string" &&
        continuation.toolCallId
      ) {
        candidateToolCallIds.add(continuation.toolCallId);
      }
      if (typeof waiting.toolCallId === "string" && waiting.toolCallId) {
        candidateToolCallIds.add(waiting.toolCallId);
      }
      if (meta?.toolCallId) {
        candidateToolCallIds.add(meta.toolCallId);
      }
      if (candidateToolCallIds.size === 0) return;
      await approvalService.store.policy
        ?.withdrawPending(
          actorId,
          "Sub-agent handed this action back to the parent Bot.",
          (action) => candidateToolCallIds.has(action.toolCallId),
          { resume: false },
        )
        .catch(() => {});
    },
  turnToolsForActor: (actorId) => async (botId, input) => {
    const tools = [
      createBrowseSkillMarketplaceTool(),
      createDiscoverAppsTool({
        store: pluginStore,
        botId,
        actorId,
        composioConfigured: Boolean(composio),
        ...(composio ? { directory: () => composio.broker.listApps() } : {}),
        sharedAudience: sharedUseStore.admitsPerson,
      }),
    ];
    const [mediaSettings, botRows] = await Promise.all([
      mediaSettingsStore.read().catch(() => null),
      database
        .select({ configuration: agents.configuration })
        .from(agents)
        .where(eq(agents.id, botId))
        .limit(1)
        .catch(() => []),
    ]);
    const botOverride = botImageSettingsOf(botRows[0]?.configuration);
    const resolved = await resolveTurnImageConfig({
      workspaceImage: mediaSettings?.image ?? {
        provider: null,
        model: null,
        aspectRatio: "1:1",
        resolution: "1K",
        maxImagesPerTurn: 4,
        customBaseUrl: null,
      },
      botOverride,
      env: process.env,
      lookupSecret: lookupImageProviderSecret,
    }).catch(() => null);
    if (resolved) {
      tools.push(
        createGenerateImageToolForTurn({
          db: database,
          actorId,
          threadId: input.threadId,
          provider: resolved.provider,
          maxImagesPerTurn: resolved.maxImagesPerTurn,
          defaultAspectRatio: resolved.defaultAspectRatio,
          defaultResolution: resolved.defaultResolution,
        }),
      );
    }
    return tools;
  },
});

const copilotRuntime = {
  handler: undefined,
  learning: undefined as
    | {
        acquire?: import("./learning/runtime").AcquireLearnedSkills;
        status?: () => Promise<
          import("@openbot/shared/learning").LearningDeliveryStatus
        >;
        containerSkills?: (
          id: string,
        ) => Promise<import("./learning/runtime").LearnedSkillsRead>;
        personalSkills?: (
          userId: string,
        ) => Promise<import("./learning/runtime").LearnedSkillsRead>;
      }
    | undefined,
  agentFor: async (input: {
    actor: AgentActor;
    botId: string;
    initiator?: AuditInitiator;
    depth?: number;
  }) =>
    actorAgentResolver.resolveAgentForActor(input.actor, input.botId, {
      ...(input.initiator ? { initiator: input.initiator } : {}),
      ...(input.depth !== undefined ? { depth: input.depth } : {}),
    }),
};

/** Reads one named skill from a container; throws when the runtime or the read is unavailable, null when absent. */
const skillIn = async (containerId: string, name: string) => {
  const read = await copilotRuntime.learning?.containerSkills?.(containerId);
  if (!read || "unavailable" in read) {
    throw new Error("Skills are unavailable.");
  }
  return read.skills.find((skill) => skill.name === name) ?? null;
};

const responsibilityEngine = createServerResponsibilityEngine({
  productTelemetry,
  database,
  responsibilityStore,
  chatStore,
  chatStreamBus,
  chatWorkerId,
  componentCatalog,
  buildAgentFor,
  actorFor,
  computerGateway,
  agentProfileStore,
  bootAuditStore,
  signInService,
  channelStore,
  // Assigned further down, once delivery is wired.
  notify: (scope, input) => deliveryNotifications(scope, input),
});
/**
 * A turn for a responsibility that is not one of the engine's own firings: a person answering the
 * question its run asked. Same tools, same initiator and the same run to report progress against,
 * so the Bot can carry on with the goal instead of being unable to record it.
 */
const responsibilityAnswerTurn = ({
  responsibility,
  responsibilityRunId,
}: {
  responsibility: Responsibility;
  responsibilityRunId: string | undefined;
}) => {
  const initiator: AuditInitiator = {
    kind: "responsibility",
    id: responsibility.id,
  };
  const goal = {
    store: responsibilityStore,
    engine: responsibilityEngine,
    ownerUserId: responsibility.ownerUserId,
    agentId: responsibility.agentId,
    channelId: responsibility.channelId,
  };
  return createChatTurnRunner({
    store: chatStore,
    streamBus: chatStreamBus,
    workerId: chatWorkerId,
    contextKind: "responsibility",
    channelIdFor: () => responsibility.channelId,
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    components: componentCatalog,
    buildAgentFor: (input) => buildAgentFor({ ...input, initiator }),
    toolsForTurn: async () => {
      // Before the model has any tool, so what repeats is read as this turn begins.
      const tools = await answerTurnTools({ ...goal, responsibilityRunId });
      return [
        ...(await approvalComputerTools(
          responsibility.ownerUserId,
          responsibility.agentId,
          initiator,
        )),
        ...tools.map((tool) => ({
          definition: {
            name: tool.name,
            description: tool.description,
            parameters: z.toJSONSchema(tool.parameters),
          },
          execute: (args: unknown) => tool.execute(args),
        })),
      ];
    },
  });
};
const responsibilitySweep = repeatAfterEach(async () => {
  try {
    const report = await responsibilityEngine.dispatch({
      owner: workOwner("responsibility"),
      limit: 1,
    });
    if (
      report.succeeded.length ||
      report.failed.length ||
      report.waiting.length ||
      report.busy.length
    )
      console.info(
        JSON.stringify({ type: "responsibility-dispatch", ...report }),
      );
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "responsibility-dispatch-error",
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 2_000);

const approvalQueue = createWorkQueue(database);
const approvalOwner = workOwner("approval");
const executeApprovedAction = createApprovedActionExecutor({
  sourceFor: sourceForCoordinationRun,
  gate: approvalService.gate,
  computerTools: approvalComputerTools,
  hostTools: ({ actorId, botId, initiator }) =>
    hostAccessTools({
      broker: hostAccessBroker,
      botId,
      actorId,
      initiator,
      auditStore: bootAuditStore,
    }),
  callTool: (input) => pluginStore.callTool(input),
  credentialActorFor: (actorId, botId, ref) =>
    teamBots.credentialActorFor(actorId, botId)(ref),
  coordinationCall: (input) => coordination.call(input),
  readRun: (value) => readApprovedRunAssertion(value, config.keyEncryptionKey),
  answer: vendorAnswer,
  privateShareToolRef: PRIVATE_SHARE_TOOL_REF,
  refusalMarker: REFUSAL_MARKER,
  personInitiator: PERSON_INITIATOR,
});
const approvalContinuationRunner = createChatTurnRunner({
  store: chatStore,
  streamBus: chatStreamBus,
  workerId: chatWorkerId,
  prepareRunInput: prepareProductRunInput,
  onKnownStop: productTelemetry.stopKnown,
  admission: serverTurnAdmission,
  components: componentCatalog,
  buildAgentFor,
  toolsForTurn: async ({ ownerUserId, agentId, initiator }) =>
    approvalComputerTools(ownerUserId, agentId, initiator),
  onTurnComplete: (event) => {
    // Only evaluate goals for direct-chat approval resumes (never background tasks or group resumes).
    if (
      event.ctx.kind !== "approval_resume" ||
      event.ctx.groupId ||
      event.ctx.initiator.kind !== "person"
    ) {
      return;
    }
    return goalContinuation.handleTurnComplete(event);
  },
});
/**
 * Conversations with several Bots. Each Bot turn is an ordinary headless AG-UI turn into that Bot's
 * own group thread, built exactly as a routine's is, so governance, learning and the computer tools
 * apply unchanged; Bots answering each other reuse the handoff desk's grant and caps.
 */
const groupConversations = createGroupConversations({
  store: createGroupStore(database, () => threadIdentity.mint()),
  queue: createWorkQueue(database),
  owner: workOwner("group"),
  roster: async (ownerUserId, channelId) => {
    const actor = await actorFor(ownerUserId);
    const channel = await channelStore.get(actor, channelId);
    if (!channel || channel.agentIds.length < 2) return null;
    const bots: { id: string; name: string }[] = [];
    for (const agentId of channel.agentIds) {
      const profile = await agentProfileStore.get(actor, agentId);
      if (profile) bots.push({ id: agentId, name: profile.name });
    }
    return bots;
  },
  runTurn: createChatTurnRunner({
    store: chatStore,
    streamBus: chatStreamBus,
    workerId: chatWorkerId,
    contextKind: "group",
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    components: componentCatalog,
    buildAgentFor,
    toolsForTurn: async ({ ownerUserId, agentId, initiator }) => {
      if (!computerGateway) return [];
      const actor = await actorFor(ownerUserId);
      const profile = await agentProfileStore.get(actor, agentId);
      if (!profile) throw new Error("That Bot is not available to this owner.");
      // A Team Bot's teammate uses the Bot, not its owner's signed-in computer.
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
  caps: config.handoff,
  // The handoff desk's own grant check, read per hop and failing closed.
  mayAddress: async (fromBotId, toBotId) =>
    (
      await pluginStore.botsReachableFrom(fromBotId).catch(() => [] as string[])
    ).includes(toBotId),
  auditStore: bootAuditStore,
  activity: async (turn, agentId, text, sourceId) =>
    channelStore.recordActivity(
      await actorFor(turn.ownerUserId),
      turn.channelId,
      { text, agentId, at: new Date() },
      { id: sourceId },
    ),
  busy: async (turn, busy) =>
    channelStore.signalChannelBusy(
      await actorFor(turn.ownerUserId),
      turn.channelId,
      busy,
    ),
  createChannel: async (ownerUserId, agentIds, options) =>
    channelStore.create(
      await actorFor(ownerUserId),
      agentIds,
      undefined,
      options,
    ),
  // The owner says whether a Bot's words may reach the other people in a group.
  privateShare: createPrivateShareCheck({ approvals: approvalService.store }),
  // A Team Bot's consent card raised in a group turn is drawn in the shared transcript.
  listenForConsent: (ownerUserId, agentId) =>
    teamBots.listenForConsent(ownerUserId, agentId),
  markAttachmentsSent: ({ actorId, channelId, ids }) =>
    markChannelAttachmentsSent(database, { actorId, channelId }, ids),
});

const approvalSweep = repeatAfterEach(
  createApprovalResumeTick({
    approvalQueue,
    approvalOwner,
    approvalService,
    executeApprovedAction,
    database,
    responsibilityStore,
    groupConversations,
    approvalContinuationRunner,
    channelStore,
    actorFor,
    // Assigned further down, once delivery is wired.
    notify: (scope, input) => deliveryNotifications(scope, input),
    transcriptHolds: waitForReplyInTranscript({
      read: async ({ threadId }) =>
        toAgUiMessages(await chatStore.listMessages(threadId)),
    }),
  }),
  2_000,
);
const deliveryProviders = configuredDeliveryProviders(
  config.publicUrl ?? config.auth?.baseUrl ?? `http://localhost:${config.port}`,
);
// Slack channel membership for triggers is answered by OpenTag, which holds the workspace token.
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
  prepareRunInput: prepareProductRunInput,
  onKnownStop: productTelemetry.stopKnown,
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
        telemetry: deliveryLineage(input.source, input.runId),
        signal: input.signal,
      });
      if (result.replyText)
        await channelStore.recordActivity(
          actor,
          input.channelId,
          { text: result.replyText, agentId: input.agentId, at: new Date() },
          { id: `delivery-reply:${input.runId}` },
        );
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
deliveryNotifications = (scope, input) => deliveryRouter.notify(scope, input);

/*
 * Started work: an item a check-in raised, started by the person, runs as a task in a conversation
 * of its own with the item's Bot, as the person's own turn through the approval continuation runner,
 * so every send or change meets the approval gate. See tasks/runner.ts.
 */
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
// The backstop for a task's turn a crash or a restart left behind; Start runs one at once.
const taskSweep = repeatAfterEach(async () => {
  try {
    await taskRunner.sweep();
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "task-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 60_000);

/*
 * Check-ins: a Bot reading its owner's apps quietly in the background, restricted to reads by its
 * initiator (see proactive/restriction.ts), through the same headless turn runner and work queue as
 * routines. What one raises is listed in the app at once and reaches the person in a ping, at most
 * one an hour, folding every Bot's items (proactive/ping.ts). Started items run as tasks (above).
 */
const proactiveEngine = createProactiveEngine({
  store: proactiveStore,
  // A check-in forms memories only where there is memory.
  ...(editionHasMemory(config.edition) ? { memory: personalMemoryStore } : {}),
  queue: createWorkQueue(database),
  owner: workOwner("proactive"),
  runTurn: createChatTurnRunner({
    store: chatStore,
    streamBus: chatStreamBus,
    workerId: chatWorkerId,
    contextKind: "proactive",
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    buildAgentFor,
    // Only the run's own tools and refusals: no computer, no components.
    toolsForTurn: (input) => proactiveEngine.toolsForTurn(input),
    turnTimeoutMs: 3 * 60_000,
  }),
  resolveScope: deliveryScopeFor,
  // The organization's Check-ins switch and per-Bot daily cap, read fresh on every check.
  admin: proactiveAdmin,
  // A ping: push once to each phone, one message per chat platform, the app list at once.
  attention: deliveryRouter,
  tasks: taskRunner,
  /*
   * Nothing the person connected that this Bot can read means a check-in could find nothing: it
   * never reaches the model. Otherwise these are the apps its instruction names, and every other
   * tool the Bot holds is answered with a refusal if the model calls it anyway.
   */
  ...checkInToolsFor(
    (ownerUserId) => loadToolsForActor(ownerUserId),
    checkInScope,
  ),
  catalogue: pluginStore,
  mintThreadId: () => threadIdentity.mint(),
});
const proactiveSweep = repeatAfterEach(async () => {
  try {
    await proactiveEngine.sweep();
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "proactive-sweep-error",
        error: error instanceof Error ? error.name : "UnknownError",
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 60_000);
/*
 * Follow-ups a Bot scheduled for itself: one headless turn each, through the same turn runner as a
 * routine, into the person's conversation with that Bot. See agents/wake-up.ts.
 */
const wakeUpQueue = createWorkQueue(database);
const wakeUpRunner = createWakeUpRunner({
  queue: wakeUpQueue,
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
    prepareRunInput: prepareProductRunInput,
    onKnownStop: productTelemetry.stopKnown,
    admission: serverTurnAdmission,
    components: componentCatalog,
    buildAgentFor,
    toolsForTurn: async ({ ownerUserId, agentId, initiator }) => {
      if (!computerGateway) return [];
      const actor = await actorFor(ownerUserId);
      const profile = await agentProfileStore.get(actor, agentId);
      if (!profile) throw new Error("That Bot is not available to this owner.");
      // A Team Bot's teammate uses the Bot, not its owner's signed-in computer.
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
  notify: (scope, input) => deliveryNotifications(scope, input),
});
const wakeUpSweep = repeatAfterEach(async () => {
  try {
    const report = await wakeUpRunner.sweep();
    if (report.ran.length || report.skipped.length)
      console.info(JSON.stringify({ type: "bot-follow-up", ...report }));
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "bot-follow-up-error",
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 5_000);
const wakeUpReaper = repeatAfterEach(async () => {
  await wakeUpRunner.reap().catch(() => 0);
}, 60 * 60_000);
const deliverySweeps = DELIVERY_WORK_KINDS.map((kind) =>
  repeatAfterEach(async () => {
    try {
      await deliveryRouter.sweep(kind);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "delivery-worker-error",
          kind,
          errorType: error instanceof Error ? error.name : "UnknownError",
        }),
      );
    }
  }, 2_000),
);

const personResponseOwner = workOwner("person-response");
const groupSweep = repeatAfterEach(async () => {
  try {
    while (await groupConversations.sweep()) {}
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "group-sweep-error",
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      }),
    );
  }
}, 1_000);

const personResponseSweep = repeatAfterEach(
  createPersonResponseTick({
    approvalQueue,
    personResponseOwner,
    authoriseQuestion,
    approvalContinuationRunner,
    responsibilityStore,
    responsibilityAnswerTurn,
    sourceForCoordinationRun,
    channelStore,
    actorFor,
    // Assigned further down, once delivery is wired.
    notify: (scope, input) => deliveryNotifications(scope, input),
  }),
  2_000,
);

/**
 * Delivering hops, on every replica.
 *
 * A loop rather than a schedule, because a hop is somebody waiting for an answer rather than
 * housekeeping: the culler's minute-granularity CronJob would be an unexplainable pause in a
 * conversation. Every replica sweeps, and the queue decides which of them gets which hop, so adding a
 * replica adds delivery capacity rather than contention.
 *
 * Only where the capability is switched on. A deployment with a depth cap of zero never has a hop to
 * deliver, and a loop polling for work that cannot exist is a query a second for nothing.
 */
/*
 * Both zeros switch the capability off, so both have to stop the loop.
 *
 * Gated on the depth alone, a deployment that set the fan-out cap to zero still swept every two
 * seconds for hops that can never be offered: roughly forty thousand claim transactions per replica
 * per day, for a feature it had turned off.
 */
/**
 * The queue's own wake-up, when handing work between Bots is switched on at all.
 *
 * Held at module scope so the shutdown below can give its connection back. Undefined on a
 * deployment with the capability off, which is a deployment that never started one.
 */
let workOfferedListener: WorkOfferedListener | undefined;

if (config.handoff.maxDepth > 0 && config.handoff.maxPerRun > 0) {
  workOfferedListener = await startHandoffDelivery({
    productTelemetry,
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

/*
 * And dropping the hops that are over, whether or not the capability is switched on.
 *
 * OUTSIDE THE GATE ABOVE, deliberately. A deployment that switches handing work off still has
 * whatever it made while it was on, and rows that stop being reaped are rows that stay at the head
 * of the queue: switched back on a month later, the first thing that happens is a month-old question
 * being delivered to somebody who has long since stopped waiting. Reaping is housekeeping about the
 * past rather than part of the feature.
 *
 * Every replica reaps; the statement is a delete by age, so two doing it is the same as one doing it.
 * Its own loop rather than a phase of the sweep, so an hour of failing to reap never delays an answer.
 */
const reaper = createHandoffRunner({
  queue: createWorkQueue(database),
  owner: workOwner("reaper"),
  sign: () => "",
  auditStore: bootAuditStore,
  // Never called: `reap` deletes rows by age and claims nothing.
  delivery: {
    deliver: async () => {
      throw new Error("the reaper does not deliver hops");
    },
  },
});
repeatAfterEach(
  async () => {
    try {
      const purged = await reaper.reap();
      if (purged > 0) {
        console.info(JSON.stringify({ type: "bot-handoff-reaped", purged }));
      }
    } catch (error) {
      console.warn(
        "[handoff] hops that are over could not be dropped:",
        error instanceof Error ? error.message : error,
      );
    }
  },
  60 * 60 * 1_000,
);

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
  prepareRunInput: prepareProductRunInput,
  onKnownStop: productTelemetry.stopKnown,
  admission: serverTurnAdmission,
  components: componentCatalog,
  buildAgentFor,
  // Background Agent tools are attached once via `agent-builder.ts` — NEVER duplicated here!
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

const bgAgentSweeps: Array<{ stop: () => void }> = [];
let bgWorkOfferedListener: WorkOfferedListener | undefined;

if (config.backgroundAgentsEnabled) {
  if (!config.publicUrl) {
    console.warn(
      `[background-agents] PUBLIC_URL is not configured; callbackBaseUrl defaults to http://127.0.0.1:${port}. Remote HTTP background agents will not be able to reach callbacks or MCP tools until PUBLIC_URL is set.`,
    );
  }
  const safeSweep = (label: string, fn: () => Promise<unknown>) => async () => {
    try {
      await fn();
    } catch (error) {
      console.warn(
        `[background-agents:${label}] sweep failed:`,
        error instanceof Error ? error.message : error,
      );
    }
  };
  bgAgentSweeps.push(
    repeatAfterEach(
      safeSweep("control", () => backgroundAgentRunners.sweepControl()),
      1_000,
    ),
    repeatAfterEach(
      safeSweep("callback", () => backgroundAgentRunners.sweepCallbacks()),
      1_500,
    ),
    repeatAfterEach(
      safeSweep("dispatch", () => backgroundAgentRunners.sweepDispatch()),
      1_500,
    ),
    repeatAfterEach(
      safeSweep("watch", () => backgroundAgentRunners.sweepWatch()),
      2_000,
    ),
    repeatAfterEach(
      safeSweep("reap", () => backgroundAgentRunners.sweepReap()),
      30_000,
    ),
  );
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

/*
 * Naming conversations, in the API process rather than `worker/`, which the single-image container
 * does not run. Its own loop, so a slow model never delays a hop.
 */
const channelSummaries = {
  database,
  queue: createWorkQueue(database),
  transcript: {
    getThreadMessages: readChatThreadMessages,
  },
  title: createChannelTitler({
    provider: runtimeModel.provider,
    model: runtimeModel.defaultModel,
    ...(runtimeModel.plan ? { plan: runtimeModel.plan } : {}),
    resolveApiKey: resolveRuntimeModelApiKey,
  }),
  owner: workOwner("summariser"),
};
repeatAfterEach(async () => {
  try {
    await offerChannelsAwaitingSummary(channelSummaries);
    const report = await summariseClaimedChannels(channelSummaries);
    if (report.written.length > 0) {
      console.info(
        JSON.stringify({ type: "channel-summaries", written: report.written }),
      );
    }
    // Same pass: one statement, deletes by age, and two replicas running it changes nothing.
    await forgetSettledSummaries(channelSummaries);
  } catch (error) {
    // Never fatal, and never loud enough to drown the log: a deployment with no model configured
    // reaches this on every pass, and it has not gone wrong, it simply has no titles.
    console.warn(
      "[channels] conversations could not be named:",
      error instanceof Error ? error.message : error,
    );
  }
}, 10_000);

/*
 * Enterprise controls (server/src/admin): capability switches, SSO-required, SCIM offboarding,
 * computer termination, network policy push, Action Recording, the model allowlist and the
 * OpenTelemetry/SIEM export of the audit trail. Installed before the app so the computer boundary,
 * the HTTP gate and the guarded stores below all see it from the first request.
 */
await installEnterpriseControls({
  database,
  databaseUrl: config.databaseUrl,
  auditStore: bootAuditStore,
  personBrowserPolicy,
  // While a person records in a Bot's browser, the Recorder there reaches OpenBot and the gateway; the Bot does not.
  duringRecording: botBrowserNetwork({
    connections: recorderExtension.connections,
    openbotUrls: [config.publicUrl, config.appUrl],
    gatewayUrl: config.runtime.intelligence.gatewayWsUrl,
  }),
  ...(computerProvider ? { provider: computerProvider } : {}),
  ...(config.computer?.token ? { computerToken: config.computer.token } : {}),
  ...(config.webBotAuth ? { webBotAuth: config.webBotAuth } : {}),
  builtInModel: `${runtimeModel.provider}/${runtimeModel.defaultModel}`,
  // The run gate records and judges the model a built-in run will use: the person's pick, or the
  // default the catalogue chose.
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

// Asked only whether this deployment pays for Intelligence, for the self-host banner. Its own client
// rather than the runtime's, the same as the thread reader: the constructor opens nothing.
const selfHostBannerIntelligence = runtimeKeyClient("", "");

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

const app = createApp(
  config,
  auth,
  roleRepository,
  createAuditReader(database),
  credentialAdminService,
  createPackageStatusReader(database),
  // The runtime call: the model, per-actor agent loading, and the two identity
  // functions are how a run is attributed to a person.
  copilotRuntime.handler,
  // The only path to an acting call.
  computerGateway,
  policyStore,
  // Bots as durable objects, and the channels they run in.
  agentProfileStore,
  channelStore,
  channelEvents,
  // The same store the boot row uses, so a Bot's own refusal lands in the trail beside its actions.
  bootAuditStore,
  componentStore,
  // MCP servers and packaged skills. Judged by the same policy the computer actions are, read
  // fresh on every call for the same reason: a rule added a moment ago applies to the next call.
  pluginStore,
  // Components authored in the browser. Their governance is the component store's; this owns only
  // the source, which is the part a rebuild would otherwise have owned.
  sandboxedStore,
  // How a thread that has no channel is named, so the direct Bot chat is in the same namespace.
  threadIdentity,
  // Who has signed in, and what an administrator may do about them.
  peopleStore,
  // The enterprise identity providers registered here. Read as facts about the deployment rather
  // than through Better Auth's own listing, which answers per person. See identity-provider-store.ts.
  identityProviderStore,
  // Chooses the coworker for an untagged message, on the deployment's own model and key.
  intentRouter,
  // What a browsing turn's screen looked like when it finished, so the transcript can show it later.
  pageFrameStore,
  // What a due routine actually does: a turn, run as its owner, into the thread they will open.
  routineRunner,
  // A person's own standing instructions: the list, and a switch to stop one.
  routineStore,
  // Where each person is in first-run onboarding, read by /api/me and written by the wizard.
  createOnboardingStore(database),
  // The same store every run reads through `loadInstructionsForActor`, so the screen a person edits
  // and the prompt their coworker is built from can never be two different pieces of text.
  userInstructionsStore,
  // The same database every other store here is built from, so a channel's staged and sent files
  // live behind the same connection as the messages that reference them.
  database,
  // Native host-folder sessions are session-only: grants disappear with this server process and the
  // desktop worker must authenticate with a fresh token for this run.
  hostAccessBroker,
  process.env.SUPABOTS_DESKTOP_HOST_TOKEN,
  undefined,
  // The app directory, behind the same client the plugin store and the transport already share.
  // Absent without a key, which leaves the routes reporting no broker rather than listing apps
  // nobody could connect.
  composio ?? undefined,
  process.env.SUPABOTS_MODEL_OAUTH_FILE?.trim()
    ? createProviderOAuthProxy(process.env.SUPABOTS_MODEL_OAUTH_FILE.trim())
    : undefined,
  createUserPreferencesStore(database),
  {
    store: createVoiceSessionStore(database, channelStore),
    summarize: createVoiceSummarizer({
      model: runtimeModel,
      resolveApiKey: resolveRuntimeModelApiKey,
    }),
    channels: channelStore,
  },
  {
    store: learningSettings,
    autoAssign: learningAutoAssign,
    status: copilotRuntime.learning?.status,
    // Read directly: the runtime client refuses a snapshot without dashboard links.
    inspect: copilotRuntime.learning
      ? createInspectorLearningReader(config.runtime.intelligence)
      : undefined,
    manage: learningProbeIntelligence.experimental.learning,
    modelUnavailable: learningModelUnavailable(process.env),
    skills: copilotRuntime.learning?.containerSkills,
    approvals: skillApprovalStore,
    people: createLearningPeople(database),
    personSkill: (userId, name) =>
      skillIn(personalLearningSpaces.containerFor(userId), name),
    invalidate: () => openSkillIndex.invalidate(),
    recordingTitles: recorderExtension.recordingTitles,
  },
  {
    productTelemetry,
    mediaSettings: mediaSettingsStore,
    liveVoice: (() => {
      const MAX_VOICE_THREAD_HISTORY = 20;
      const explicitVoiceBrainModel =
        process.env.SUPABOTS_VOICE_BRAIN_MODEL?.trim() || undefined;
      const voiceBrainModel =
        explicitVoiceBrainModel || runtimeModel.defaultModel;
      // Shared Voice <-> Chat Thread: the user's 1-on-1 channel with this Bot and its bounded,
      // text-only recent history read directly from `channel_messages` (never `intelligence_lite.*`).
      const parseJsonValue = (raw: string): unknown => {
        if (!raw.trim()) return {};
        try {
          return JSON.parse(raw);
        } catch {
          return raw;
        }
      };
      const directThreadHistory = async (
        actor: Parameters<typeof channelStore.direct>[0],
        botId: string,
      ) => {
        const channel = await channelStore
          .direct(actor, botId)
          .catch(() => undefined);
        const storedMessages = channel
          ? await chatStore.listMessages(channel.threadId).catch(() => [])
          : [];
        const messages: Message[] = storedMessages
          .slice(-MAX_VOICE_THREAD_HISTORY)
          .flatMap((msg): Message[] => {
            if (msg.role !== "user" && msg.role !== "assistant") return [];
            const content = msg.parts
              .map((part) => (part.type === "text" ? part.text : ""))
              .filter(Boolean)
              .join("\n");
            if (!content.trim()) return [];
            return [{ id: msg.id, role: msg.role, content }];
          });
        return { channel, messages };
      };
      return {
        brainModel: voiceBrainModel,
        // What the user and Bot were just saying in chat, for the voice model's opening instructions.
        loadRecentChat: async ({ actor, botId }) =>
          (await directThreadHistory(actor, botId)).messages.flatMap(
            (message) =>
              (message.role === "user" || message.role === "assistant") &&
              typeof message.content === "string"
                ? [{ role: message.role, text: message.content }]
                : [],
          ),
        // One runner per call (one `LiveSidebandSession`). It warms everything a delegation needs once,
        // as the call starts, so the first spoken request does not pay for resolving the Bot, seating
        // its computer, deciding its gallery and reading the thread. Each delegation then runs on its
        // own clone of the warmed agent, so a barge-in aborting one run never touches the next.
        createBrainRunner: ({ actor, botId, profile }) => {
          const abortError = () => {
            const err = new Error("Delegation aborted");
            err.name = "AbortError";
            return err;
          };
          type WarmCall = {
            agent: AbstractAgent;
            headlessTools: HeadlessTool[];
            threadId: string | undefined;
            channelId: string | undefined;
            /** Text-only recent turns, oldest first, kept current as this call completes turns. */
            inMemoryMessages: Message[];
          };
          let disposed = false;
          let warmPromise: Promise<WarmCall> | null = null;
          const warm = (): Promise<WarmCall> => {
            if (warmPromise) return warmPromise;
            const pending = (async (): Promise<WarmCall> => {
              // a) The full Bot for (actor, botId): tools, skills, memory, routines, subagents,
              //    approvals, its Pi provider/model, and the resolver's own middlewares.
              const agent = await actorAgentResolver.resolveAgentForActor(
                actor,
                botId,
                {
                  initiator: PERSON_INITIATOR,
                  ...(explicitVoiceBrainModel
                    ? { modelOverride: explicitVoiceBrainModel }
                    : {}),
                },
              );
              const [computerTools, componentTools, history] =
                await Promise.all([
                  // b) Headless computer tools, when enabled and permitted.
                  (async () =>
                    computerGateway && canUseComputer(profile, actor)
                      ? createHeadlessComputerTools({
                          gateway: computerGateway,
                          seat: await computerGateway.seatFor(botId, actor.id),
                          actor: {
                            id: actor.id,
                            userId: actor.id,
                            initiator: PERSON_INITIATOR,
                          },
                          auditStore: bootAuditStore,
                          ...(signInService ? { signIn: signInService } : {}),
                        })
                      : [])(),
                  // c) The gallery this Bot holds, decided as the browser would and refused into
                  //    the audit trail (`createHeadlessComponentTools` behind the catalogue).
                  componentCatalog.toolsForTurn({
                    agentId: botId,
                    ownerUserId: actor.id,
                    initiator: PERSON_INITIATOR,
                  }),
                  // d) Shared Voice <-> Chat Thread: the 1-on-1 channel and its bounded history.
                  directThreadHistory(actor, botId),
                ]);
              const artifactTools = createArtifactTools({
                store: artifactStore,
                events: artifactEvents,
                scope: {
                  organizationId: DEFAULT_ORGANIZATION_ID,
                  actorUserId: actor.id,
                },
                channelId: history.channel?.id ?? null,
                botId,
              });
              const actionCardTools = createActionCardTools({
                store: actionCardStore,
                events: actionCardEvents,
                presence: channelPresence,
                notifyPush: notifyPushForActionCard,
                ownerUserId: actor.id,
                botId,
                channelId: history.channel?.id ?? null,
              });
              return {
                agent,
                headlessTools: [
                  ...computerTools,
                  ...componentTools,
                  ...artifactTools,
                  ...actionCardTools,
                ],
                threadId: history.channel?.threadId,
                channelId: history.channel?.id,
                inMemoryMessages: history.messages,
              };
            })();
            warmPromise = pending;
            // The call may end before its first turn: never an unhandled rejection, and a failed warm
            // is forgotten so the next turn tries again from scratch.
            pending.catch(() => {
              if (warmPromise === pending) warmPromise = null;
            });
            return pending;
          };
          void warm();

          return createPiVoiceBrainRunner(
            async ({ signal, spokenUserText }) => {
              if (signal.aborted || disposed) throw abortError();
              const warmed = await warm();
              if (signal.aborted || disposed) throw abortError();

              const agent: AbstractAgent = warmed.agent.clone();
              if (warmed.headlessTools.length > 0) {
                agent.use(
                  new HeadlessToolsMiddleware(
                    warmed.headlessTools,
                    PERSON_INITIATOR,
                  ),
                );
              }

              return {
                agent,
                threadId: warmed.threadId,
                priorMessages: [...warmed.inMemoryMessages],
                tools: warmed.headlessTools
                  .filter((tool) => !tool.hidden)
                  .map((tool) => tool.definition),
                onComplete: async (finalText, toolCalls) => {
                  if (signal.aborted) return false;
                  const userText = spokenUserText?.trim() ?? "";
                  // The next delegation in this call sees this turn without re-reading the thread.
                  warmed.inMemoryMessages.push(
                    ...(userText
                      ? [
                          {
                            id: `voice-user-${crypto.randomUUID()}`,
                            role: "user" as const,
                            content: userText,
                          },
                        ]
                      : []),
                    {
                      id: `voice-assistant-${crypto.randomUUID()}`,
                      role: "assistant" as const,
                      content: finalText,
                    },
                  );
                  warmed.inMemoryMessages.splice(
                    0,
                    Math.max(
                      0,
                      warmed.inMemoryMessages.length - MAX_VOICE_THREAD_HISTORY,
                    ),
                  );

                  const { threadId, channelId } = warmed;
                  if (!threadId || !channelId) return false;
                  try {
                    // Persist directly into `channel_messages` (shared source of truth with AI SDK chat).
                    // Throws on failure so `live-sideband.ts` never emits `thread_persisted` for nothing.
                    if (userText) {
                      await chatStore.appendMessage({
                        id: `voice-user-${crypto.randomUUID()}`,
                        threadId,
                        runId: null,
                        role: "user",
                        parts: [
                          { type: "text", text: userText, state: "done" },
                        ],
                      });
                    }
                    const toolParts: ChannelMessageToolPart[] = toolCalls.map(
                      (tc) => ({
                        type: `tool-${tc.toolCallName}`,
                        toolCallId: tc.toolCallId,
                        state: "output-available",
                        input: parseJsonValue(tc.argsJson),
                        output: parseJsonValue(tc.result),
                      }),
                    );
                    const assistantParts: ChannelMessagePart[] = [
                      ...toolParts,
                      ...(finalText.trim()
                        ? [
                            {
                              type: "text" as const,
                              text: finalText,
                              state: "done" as const,
                            },
                          ]
                        : []),
                    ];
                    if (assistantParts.length > 0) {
                      await chatStore.appendMessage({
                        id: `voice-assistant-${crypto.randomUUID()}`,
                        threadId,
                        runId: null,
                        role: "assistant",
                        parts: assistantParts,
                      });
                    }
                    return true;
                  } finally {
                    await channelStore
                      .recordActivity(actor, channelId, {
                        text: finalText,
                        agentId: botId,
                        at: new Date(),
                      })
                      .catch(() => {});
                  }
                },
              };
            },
            {
              dispose: () => {
                disposed = true;
                warmPromise = null;
              },
            },
          );
        },
      };
    })(),
    approvals: approvalService,
    artifacts: {
      store: artifactStore,
      events: artifactEvents,
    },
    actionCards: (() => {
      const wiring = createActionCardWiring({
        store: actionCardStore,
        events: actionCardEvents,
        approvals: {
          get: (ownerUserId, approvalId) =>
            storedApprovals.get(ownerUserId, approvalId),
          decide: (ownerUserId, approvalId, decision) =>
            approvalService.decide(ownerUserId, approvalId, decision),
        },
        backgroundAgents: {
          findSessionForCard: (input) =>
            backgroundAgentRuntime.findSessionForActionCard(input),
          resolveCardAction: (input) =>
            backgroundAgentRuntime.resolveActionCard(input),
          steerRunningSession: (input) =>
            backgroundAgentRuntime.steerFromActionCard(input),
        },
        ...(computerGateway
          ? {
              computerControl: {
                cancelHelpRequest: async ({
                  ownerUserId,
                  botId,
                  requestId,
                }) => {
                  const actor = await actorFor(ownerUserId);
                  const seat = await computerGateway.seatFor(
                    botId,
                    ownerUserId,
                  );
                  await computerGateway.cancelControl(
                    seat,
                    {
                      id: actor.id,
                      userId: ownerUserId,
                      initiator: PERSON_INITIATOR,
                    },
                    requestId,
                  );
                },
              },
            }
          : {}),
        resolveSteerThread: async (ownerUserId, card) => {
          const actor = await actorFor(ownerUserId);
          const channel = card.channelId
            ? await channelStore.get(actor, card.channelId)
            : null;
          return channel?.threadId ?? threadIdentity.mint();
        },
        runSteerTurn: async (turnInput, card) => {
          const steerTurn = createChatTurnRunner({
            store: chatStore,
            streamBus: chatStreamBus,
            workerId: chatWorkerId,
            prepareRunInput: prepareProductRunInput,
            onKnownStop: productTelemetry.stopKnown,
            admission: serverTurnAdmission,
            components: componentCatalog,
            buildAgentFor,
            toolsForTurn: async ({
              ownerUserId: turnOwner,
              agentId: turnBotId,
            }) =>
              createActionCardTools({
                store: actionCardStore,
                events: actionCardEvents,
                ownerUserId: turnOwner,
                botId: turnBotId,
                channelId: card.channelId,
              }),
          });
          return steerTurn(turnInput);
        },
      });
      syncActionCardApprovalSettled = wiring.syncApprovalSettled;
      return {
        store: actionCardStore,
        events: actionCardEvents,
        onResolve: wiring.onResolve,
        dispatchSteer: wiring.dispatchSteer,
      };
    })(),
    chat: (() => {
      const multiNode = Boolean(process.env.REDIS_URL?.trim());
      void chatStore
        .sweepStaleRuns({ multiNode })
        .then((swept) => {
          if (swept.length > 0) {
            console.info(
              JSON.stringify({
                type: "chat-stale-runs-swept",
                count: swept.length,
                multiNode,
              }),
            );
          }
        })
        .catch((error: unknown) => {
          console.warn(
            JSON.stringify({
              type: "chat-stale-runs-sweep-failed",
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        });
      return {
        store: chatStore,
        streamBus: chatStreamBus,
        workerId: chatWorkerId,
        onChannelStreamAttached: (ownerUserId: string, channelId: string) =>
          channelPresence.enterChannel(ownerUserId, channelId),
        inspectApp: async ({ userId, agentId, app }) =>
          pluginStore.inspectApp({
            app,
            agentId,
            userId,
            composioConfigured: Boolean(composio),
            ...(composio
              ? { directory: () => composio.broker.listApps() }
              : {}),
            sharedAudience: sharedUseStore.admitsPerson,
            ownerGrantsAllowed: await ownerAppsAllowed(userId),
          }),
        markAttachmentsSent: ({ actorId, threadId, ids }) =>
          markAttachmentsSent(database, { actorId, threadId }, ids),
        preemptActiveRun: (threadId: string, actorUserId: string) =>
          goalContinuation.preemptAutonomousContinuation(threadId, actorUserId),
        steerActiveRun: (
          threadId: string,
          actorUserId: string,
          message: string,
        ) =>
          activeSteerableAgents
            .get(`${actorUserId}:${threadId}`)
            ?.steer(message) ?? false,
        runner: (() => {
          const chatRunnerDeps: ChatRunnerDeps = {
            store: chatStore,
            streamBus: chatStreamBus,
            onTurnComplete: (event) => {
              if (event.ctx.groupId) {
                return;
              }
              return goalContinuation.handleTurnComplete(event);
            },
            resolveExecution: async ({ ctx, runId, messages, signal }) => {
              if (!ctx.actorUserId) {
                throw new Error("A chat run requires an actorUserId.");
              }
              const actor = await actorFor(ctx.actorUserId);
              const [agent, profile, componentTools] = await Promise.all([
                actorAgentResolver.resolveAgentForActor(actor, ctx.agentId, {
                  initiator: ctx.initiator,
                  ...(ctx.groupId ? { groupId: ctx.groupId } : {}),
                  ...(ctx.handoffDepth !== undefined
                    ? { depth: ctx.handoffDepth }
                    : {}),
                  ...(ctx.modelOverride
                    ? { modelOverride: ctx.modelOverride }
                    : {}),
                  ...(ctx.effort ? { effortOverride: ctx.effort } : {}),
                }),
                agentProfileStore.get(actor, ctx.agentId).catch(() => null),
                componentCatalog
                  .toolsForTurn({
                    agentId: ctx.agentId,
                    ownerUserId: actor.id,
                    initiator: ctx.initiator,
                  })
                  .catch(() => []),
              ]);
              let computerTools: HeadlessTool[] = [];
              if (
                computerGateway &&
                profile &&
                canUseComputer(profile, actor)
              ) {
                try {
                  const seat = await computerGateway.seatFor(
                    ctx.agentId,
                    actor.id,
                  );
                  computerTools = createHeadlessComputerTools({
                    gateway: computerGateway,
                    seat,
                    actor: {
                      id: actor.id,
                      userId: actor.id,
                      initiator: ctx.initiator,
                    },
                    auditStore: bootAuditStore,
                    ...(signInService ? { signIn: signInService } : {}),
                  });
                } catch {
                  computerTools = [];
                }
              }
              // Standard computer actions + the 9 native gallery cards + generateSandboxedUi run server-side in a single pass.
              // Pause tools (askApproval, askChoice, askForm, computer_request_*) stay client-owned so
              // Pi pauses with `state: "input-available"` and `runChannelTurn` marks `waiting_input`.
              const artifactTools = createArtifactTools({
                store: artifactStore,
                events: artifactEvents,
                scope: {
                  organizationId: DEFAULT_ORGANIZATION_ID,
                  actorUserId: actor.id,
                },
                channelId: ctx.channelId ?? null,
                botId: ctx.agentId,
              });
              const actionCardTools = createActionCardTools({
                store: actionCardStore,
                events: actionCardEvents,
                presence: channelPresence,
                notifyPush: notifyPushForActionCard,
                ownerUserId: actor.id,
                botId: ctx.agentId,
                channelId: ctx.channelId ?? null,
              });
              const serverHeadlessTools = [
                ...computerTools.filter(
                  (tool) => !PAUSE_TOOLS.has(tool.definition.name),
                ),
                ...componentTools,
                createGenerateSandboxedUiTool(),
                ...artifactTools,
                ...actionCardTools,
              ];
              if (serverHeadlessTools.length > 0) {
                agent.use(
                  new HeadlessToolsMiddleware(
                    serverHeadlessTools,
                    ctx.initiator,
                  ),
                );
              }
              if (agent instanceof PiAgUiAgent && computerTools.length > 0) {
                const readOnlyComputerTools = new Set([
                  "computer_read",
                  "computer_snapshot",
                  "computer_screenshot",
                  "computer_scroll",
                  "computer_list_files",
                  "computer_read_file",
                ]);
                agent.setExtraSubagentTools(
                  computerTools
                    .filter(
                      (tool) =>
                        !PAUSE_TOOLS.has(tool.definition.name) && !tool.hidden,
                    )
                    .map((tool) => ({
                      name: tool.definition.name,
                      description: tool.definition.description,
                      parameters: tool.definition.parameters,
                      ...(readOnlyComputerTools.has(tool.definition.name)
                        ? { reads: true }
                        : {}),
                      execute: (args, execCtx) =>
                        tool.execute(args, {
                          toolCallId:
                            execCtx?.toolCallId ?? crypto.randomUUID(),
                          signal:
                            execCtx?.abortSignal ??
                            new AbortController().signal,
                        }),
                    })),
                );
              }
              const isDirectChat =
                ctx.kind === "chat" || ctx.kind === "approval_resume";
              const basePauseTools =
                computerTools.length > 0
                  ? [...CHAT_PAUSE_TOOL_DEFS]
                  : CHAT_PAUSE_TOOL_DEFS.filter(
                      (tool) => !tool.name.startsWith("computer_"),
                    );
              const pauseTools = isDirectChat
                ? basePauseTools
                : basePauseTools.filter(
                    (tool) => tool.name !== REQUEST_APP_CONNECT_TOOL,
                  );
              const seenToolNames = new Set<string>();
              const tools = [
                ...serverHeadlessTools
                  .filter((tool) => !tool.hidden)
                  .map((tool) => tool.definition),
                ...pauseTools,
              ].filter((tool) => {
                if (seenToolNames.has(tool.name)) return false;
                seenToolNames.add(tool.name);
                return true;
              });
              const agUiMessages = toAgUiMessages(messages);
              agent.threadId = ctx.threadId;
              agent.setMessages?.(agUiMessages);
              const steerKey = `${actor.id}:${ctx.threadId}`;
              if (agent instanceof PiAgUiAgent) {
                activeSteerableAgents.set(steerKey, agent);
              }
              const events = {
                async *[Symbol.asyncIterator]() {
                  const queue: Array<
                    Record<string, unknown> & { type?: unknown }
                  > = [];
                  let done = false;
                  let failure: unknown = null;
                  let notify: (() => void) | null = null;
                  const wake = () => {
                    const fn = notify;
                    notify = null;
                    fn?.();
                  };
                  const onAbort = () => {
                    try {
                      agent.abortRun();
                    } catch {
                      // Ignore abort errors so the loop exits cleanly.
                    }
                    done = true;
                    wake();
                  };
                  signal.addEventListener("abort", onAbort, { once: true });
                  void agent
                    .runAgent(
                      {
                        runId,
                        tools,
                        context: [],
                        forwardedProps: {},
                      },
                      {
                        onEvent({ event }) {
                          queue.push(
                            event as unknown as Record<string, unknown> & {
                              type?: unknown;
                            },
                          );
                          wake();
                        },
                      },
                    )
                    .then(
                      () => {
                        done = true;
                        wake();
                      },
                      (err) => {
                        failure = err;
                        done = true;
                        wake();
                      },
                    );
                  try {
                    while (true) {
                      while (queue.length > 0) {
                        const next = queue.shift();
                        if (next) yield next;
                      }
                      if (failure !== null) throw failure;
                      if (done) break;
                      await new Promise<void>((resolve) => {
                        notify = resolve;
                      });
                    }
                  } finally {
                    signal.removeEventListener("abort", onAbort);
                    if (activeSteerableAgents.get(steerKey) === agent) {
                      activeSteerableAgents.delete(steerKey);
                    }
                  }
                },
              };
              const modelInfo =
                "getModelInfo" in agent &&
                typeof (agent as { getModelInfo?: unknown }).getModelInfo ===
                  "function"
                  ? (
                      agent as {
                        getModelInfo: () => {
                          provider?: string;
                          model?: string;
                        };
                      }
                    ).getModelInfo()
                  : undefined;
              return {
                kind: "ag_ui_events" as const,
                events,
                allowBuiltInDockEvents: agent instanceof PiAgUiAgent,
                ...(modelInfo?.provider
                  ? { provider: modelInfo.provider }
                  : {}),
                ...(modelInfo?.model ? { model: modelInfo.model } : {}),
              };
            },
          };
          activeChatRunnerDeps = chatRunnerDeps;
          return chatRunnerDeps;
        })(),
      };
    })(),
    shared: { modes: accountModes, use: sharedUseStore },
    ...(signInService ? { passwords: signInService } : {}),
    recorder: recorderExtension,
    // A Bot's browser, worked by the person holding its wheel: its bar and Record, wherever Bots have computers.
    ...(computerGateway
      ? {
          botBrowser: {
            recorder: recorderExtension,
            openbotUrl: openbotAddress(config),
            // The Bot's policy, which `botBrowserNetwork` widens while a recording runs, to the computer of the seat
            // the recording is on: the person's own, or the isolated Bot's. Under that computer's own token.
            pushPolicy: async (seat) => {
              const policy = await enterpriseControls()?.policyForBot(
                seat.botId,
              );
              if (!policy) return;
              const token = computerGateway.tokenFor(seat);
              await pushEgressPolicy(
                await computerGateway.locate(seat),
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
            // Where every Bot shares one computer, Record is refused in all their browsers (browser/host.ts).
            ...(recordRefused ? { recordRefused } : {}),
          },
        }
      : {}),
    // Only where a person's browser can run: a host-side computer of people's browsers, computers Bots run on that give
    // each its own, or the personal edition's one computer. Where every Bot shares one, the routes have no computers and
    // say why (browser/host.ts).
    ...(computerGateway || config.browser
      ? {
          browser: {
            ...personBrowserPlace({
              provider: computerProvider,
              browserUrl: config.browser?.url,
              edition: config.edition,
              computers: () =>
                computerGateway
                  ? gatewayBrowserComputers(
                      computerGateway,
                      config.browser?.url,
                    )
                  : directBrowserComputers({
                      browserUrl: (config.browser as { url: string }).url,
                      policy: personBrowserPolicy,
                      ...(config.browser?.token
                        ? { token: config.browser.token }
                        : {}),
                    }),
            }),
            recorder: recorderExtension,
            openbotUrl: openbotAddress(config),
            // On a single-user OpenBot the person is its admin: a setup failure is theirs to see to.
            singleUser: config.singleUser,
          },
        }
      : {}),
    learningModel: learningModelEndpoint,
    boundaryWriter: writeBoundaries,
    approvalRules: { vocabulary: () => loadRuleVocabulary(database) },
    auditQuestions: {
      complete: askTheAuditTrail,
      vocabulary: () => readAuditVocabulary(database, () => policyStore.get()),
    },
    // The stores the live path decides from: the same boundary, controls snapshot, grants and gate.
    whatIf: {
      complete: readWhatIfQuestions,
      vocabulary: () => readWhatIfVocabulary(database),
      readers: {
        policy: () => policyStore.get(),
        enterprise: () => {
          const controls = enterpriseControls();
          return controls ? { snapshot: controls.snapshot() } : null;
        },
        grant: (ref, botId) => pluginStore.decide("mcp", ref, botId),
        ...(approvalService.store.policy
          ? {
              approvals: {
                policy: approvalService.store.policy,
                rules: (owner: string) => approvalService.store.rules(owner),
              },
            }
          : {}),
      },
      event: (id) => readAuditEvent(database, id),
    },
    personalLearning: {
      store: learningSharingStore,
      ...(learningModelEndpoint?.calls
        ? { modelCalls: learningModelEndpoint.calls }
        : {}),
      approvals: skillApprovalStore,
      autoApprover,
      skillsOf: (userId) =>
        copilotRuntime.learning?.personalSkills?.(userId) ??
        Promise.resolve({ unavailable: "unavailable" as const }),
      skillOf: (userId, name) =>
        skillIn(personalLearningSpaces.containerFor(userId), name),
      containerSkills: (id) =>
        copilotRuntime.learning?.containerSkills?.(id) ??
        Promise.resolve({ unavailable: "unavailable" as const }),
      invalidate: () => openSkillIndex.invalidate(),
      sharingAllowed: skillSharingAllowed,
      manage: learningProbeIntelligence.experimental.learning,
      modelUnavailable: learningModelUnavailable(process.env),
      recordingTitles: recorderExtension.recordingTitles,
      settings: learningSettings,
      scopesFor: async (actor) =>
        learningScopes({
          edition: currentEdition(),
          userId: actor.id,
          settings: await learningSettings.read(),
        }),
    },
    delivery: {
      authenticated: {
        store: deliveryStore,
        router: deliveryRouter,
        scopeFor: deliveryScopeFor,
        listConversations: async (owner, cursor) =>
          channelStore.list(await actorFor(owner), { cursor, limit: 100 }),
        history: (scope) =>
          readChatThreadMessages({
            threadId: scope.threadId,
            userId: scope.ownerUserId,
          }),
        slack: deliveryProviders.slack,
        twilio: deliveryProviders.sms,
        pushProjectId: deliveryProviders.pushProjectId,
      },
      webhooks: {
        store: deliveryStore,
        router: deliveryRouter,
        approvals: approvalService,
        scopeFor: deliveryScopeFor,
        slack: deliveryProviders.slack,
        twilio: deliveryProviders.sms,
        identity: slackCodeRedeemer(identityStore, bootAuditStore),
      },
    },
    memory: { store: personalMemoryStore, ingestion: memoryIngestion },
    proactive: { store: proactiveStore, engine: proactiveEngine },
    tasks: { store: taskStore, runner: taskRunner },
    responsibilities: {
      store: responsibilityStore,
      engine: responsibilityEngine,
      bindings: responsibilityBindings,
      triggers: responsibilityTriggers,
    },
    groups: groupConversations,
    teamBots,
    lifecycle: {
      lifecycle: createBotLifecycleStore(database),
      reset: createBotReset({
        database,
        softDeleteChannel: (actor, channelId) =>
          channelStore.softDelete(actor, channelId),
      }),
      activity: createActivityStore(database),
      wakeUps: wakeUpStore,
      profiles: agentProfileStore,
      tasks: taskRunner,
      auditStore: bootAuditStore,
    },
    botAvatar: {
      resolveAvatar: createBotAvatarResolver(database),
    },
    botDock: {
      todosStore: botTodosStore,
      goalsStore: botGoalsStore,
      canAccessBot: async (actor, botId) =>
        Boolean(await agentProfileStore.get(actor, botId)),
      resolveOrganizationId: () => DEFAULT_ORGANIZATION_ID,
      onGoalUpdated: (userId, botId, goal) =>
        goalContinuation.publishGoalUpdated(userId, botId, goal),
      onGoalResumed: (userId, botId, goal) => {
        void goalContinuation.kickoffIfIdle(userId, botId, goal);
      },
    },
    backgroundAgents: {
      store: backgroundAgentStore,
      runtime: backgroundAgentRuntime,
      ingress: backgroundAgentIngress,
      mcp: backgroundAgentMcp,
      registryFetchOptions: {
        allowPrivateHosts: config.computer?.allowPrivateHosts === true,
        allowedHosts: config.agentEndpointAllowedHosts,
        ...(config.thisMachineHost
          ? { thisMachineHost: config.thisMachineHost }
          : {}),
      },
    },
    webProviderOAuth,
    webPush: {
      service: webPushService,
      findFirstBot: async (actor) => {
        const bots = await agentProfileStore.list(actor);
        const first = bots[0];
        return first ? { id: first.id, name: first.name } : null;
      },
    },
    models: modelCatalogue,
    modelChoices,
    // The checklist onboarding ends on. Facts and verdicts about this configuration, never values.
    setup: createSetupSources({
      productName: tenantPackage.productName,
      config,
      environment: process.env,
      model: {
        provider: runtimeModel.provider,
        keyId: tenantPackage.model.credentialSecretRef,
        defaultModel: runtimeModel.defaultModel,
        plan: Boolean(runtimeModel.plan),
        check: checkModelAvailability,
      },
      credentials: credentialStore,
      modelCheckAtBoot,
      entitlements: () => selfHostBannerIntelligence.getRuntimeEntitlements(),
      computer: Boolean(config.computer),
      computerCheck: createComputerCheck({
        provider: computerProvider,
        controls: enterpriseControls,
        ...(config.computer?.token ? { token: config.computer.token } : {}),
        ...(config.webBotAuth ? { webBotAuth: config.webBotAuth } : {}),
      }),
      apps: {
        configured: Boolean(composio),
        provider: composio?.provider ?? config.brokerProvider ?? "composio",
      },
      chat: Boolean(deliveryProviders.slack),
    }),
  },
  createSelfHostBanner({
    enabled: config.selfHostBanner,
    entitlements: () => selfHostBannerIntelligence.getRuntimeEntitlements(),
  }),

  identityStore,
  identityGithubCallback,
  profileStore,
);

startHttpServer({
  port,
  config,
  resolveRequestActor,
  agentProfileStore,
  computerGateway,
  app,
});

if (config.singleUser) {
  // Loud, every boot. A server that is not checking who is asking should never be a quiet default.
  console.warn(
    "No identity provider is configured, so every request is treated as " +
      `${DEV_ACTOR.email} (administrator). Configure GOOGLE_OAUTH_*, ` +
      "MICROSOFT_OAUTH_* or OKTA_OAUTH_* before anybody else can reach this.",
  );
}

// Each listener holds a connection of its own for the life of the process. Released on the way out,
// so a watch-mode restart does not leave two behind on every reload.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    routineSweep.stop();
    responsibilitySweep.stop();
    wakeUpSweep.stop();
    wakeUpReaper.stop();
    memorySweep.stop();
    proactiveSweep.stop();
    taskSweep.stop();
    approvalSweep.stop();
    personResponseSweep.stop();
    groupSweep.stop();
    recorderExpirySweep.stop();
    webProviderOAuth.dispose();
    if (firstAutoApproveSweep) clearTimeout(firstAutoApproveSweep);
    if (autoApproveTimer) clearInterval(autoApproveTimer);
    for (const sweep of deliverySweeps) sweep.stop();
    for (const sweep of bgAgentSweeps) sweep.stop();
    backgroundAgentRunners.stop();
    void Promise.allSettled([
      productTelemetry.flush(),
      shutdownLangfuse(),
      channelActivityListener.stop(),
      policyListener.stop(),
      // Started only where handing work between Bots is switched on, so it is often not there.
      workOfferedListener?.stop() ?? Promise.resolve(),
      bgWorkOfferedListener?.stop() ?? Promise.resolve(),
      backgroundAgentRuntime.disposeAll(),
      backgroundAgentMcp.close(),
      Promise.resolve(retentionSweeps.stop()),
      embeddedThreads?.close() ?? Promise.resolve(),
    ]).finally(() => process.exit(0));
  });
}

console.info(`Supabots server listening on http://127.0.0.1:${port}`);
