import type { Hono as HonoApp } from "hono";
import type { ActionCardRouteDeps } from "../action-cards/routes";
import type { ResolvedBotAvatar } from "../agents/avatar-png";
import type { BotLifecycleServices } from "../agents/lifecycle-routes";
import type { AgentProfileStore } from "../agents/profile-store";
import type { RuleVocabulary } from "../approvals/rule-vocabulary";
import type { ApprovalService } from "../approvals/service";
import type { ArtifactEventHub, ArtifactStore } from "../artifacts";
import type { AuditReader, AuditStore } from "../audit";
import type { AppVariables, AuthService, RoleRepository } from "../auth/guards";
import type { IdentityProviderStore } from "../auth/identity-provider-store";
import type { BackgroundAgentRouteDeps } from "../background-agents";
import type { BotDockRouteDeps } from "../bot-dock";
import type { BotBrowserRouteDeps } from "../browser/bot-browser";
import type { BrowserRouteDeps } from "../browser/routes";
import type { ChannelEventHub } from "../channels/events";
import type { GroupConversations } from "../channels/group";
import type { ModelChoices } from "../channels/model-choice";
import type { ChannelStore } from "../channels/routes";
import type { ThreadIdentity } from "../channels/thread-identity";
import type { ChatRouteDeps } from "../chat/routes";
import type { ComponentStore } from "../components/store";
import type { ComputerGateway } from "../computer/gateway";
import type { PageFrameStore } from "../computer/page-frames";
import type { PolicyStore } from "../computer/policy-store";
import type { DeploymentConfig } from "../config";
import type { CredentialAdminService } from "../credentials";
import type { Database } from "../db/client";
import type {
  createDeliveryRoutes,
  createDeliveryWebhookRoutes,
} from "../delivery/routes";
import type { WebPushService } from "../delivery/web-push";
import type { HostAccessBroker } from "../host-access/broker";
import type { IdentityStore } from "../identity/store";
import type { MediaSettingsStore } from "../media/media-settings";
import type { MemoryIngestion } from "../memory/ingestion";
import type { MemoryStore } from "../memory/store";
import type { ModelCatalogueReader } from "../model-catalogue";
import type { SignInService } from "../passwords/service";
import type { OnboardingStore } from "../people/onboarding";
import type { ProfileStore } from "../people/profile";
import type { PeopleStore } from "../people/store";
import type { BrokerProvider } from "../plugins/access";
import type { AccountModeSwitch } from "../plugins/account-mode";
import type { ComposioBroker } from "../plugins/broker";
import type { SharedUseStore } from "../plugins/shared-use-store";
import type { PluginStore } from "../plugins/store";
import type { ProactiveEngine } from "../proactive/engine";
import type { ProactiveStore } from "../proactive/store";
import type { ModelProviderProxy } from "../provider-oauth";
import type { WebProviderOAuthService } from "../provider-oauth-web";
import type { RecorderExtensionDeps } from "../recorder/wiring";
import type { ResponsibilityBindingStore } from "../responsibilities/bindings";
import type { ResponsibilityEngine } from "../responsibilities/engine";
import type { TriggerStore } from "../responsibilities/triggers";
import type { ResponsibilityStore } from "../responsibilities/types";
import type { RoutineStore } from "../routines/routes";
import type { RoutineRunner } from "../routines/runner";
import type { IntentRouter } from "../routing/classify";
import type { ModelCompleter } from "../routing/model";
import type { SetupSources } from "../setup/checklist";
import type { TaskRunner } from "../tasks/runner";
import type { TaskStore } from "../tasks/store";
import type { TeamBots } from "../team-bots/team-bots";
import type { PackageStatusReader } from "../tenant-package";
import type { UserInstructionsStore } from "../user-instructions";
import type { UserPreferencesStore } from "../user-preferences";
import type {
  LiveVoiceBrainFactory,
  LiveVoiceRecentChatLoader,
} from "../voice/routes";
import type { VoiceSessionServices } from "../voice/session-routes";

export type LegacyCoworkerServices = {
  approvals?: ApprovalService;
  recorder?: RecorderExtensionDeps;
  browser?: Omit<BrowserRouteDeps, "requireUser" | "auditStore">;
  botBrowser?: Omit<BotBrowserRouteDeps, "gateway" | "auditStore" | "botName">;
  shared?: { modes: AccountModeSwitch; use: SharedUseStore };
  passwords?: SignInService;
  delivery?: {
    authenticated: Omit<
      Parameters<typeof createDeliveryRoutes>[0],
      "requireUser"
    >;
    webhooks: Parameters<typeof createDeliveryWebhookRoutes>[0];
  };
  memory?: { store: MemoryStore; ingestion: MemoryIngestion };
  proactive?: { store: ProactiveStore; engine: ProactiveEngine };
  tasks?: { store: TaskStore; runner: TaskRunner };
  responsibilities?: {
    store: ResponsibilityStore;
    engine: ResponsibilityEngine;
    bindings: ResponsibilityBindingStore;
    triggers?: {
      store: TriggerStore;
      emailDomain: string | null;
      ingressRoutes: HonoApp;
      emailRoutes: HonoApp | null;
    };
  };
  groups?: GroupConversations;
  teamBots?: TeamBots;
  lifecycle?: BotLifecycleServices;
  setup?: SetupSources;
  models?: ModelCatalogueReader;
  modelChoices?: ModelChoices;
  boundaryWriter?: ModelCompleter;
  approvalRules?: { vocabulary: () => Promise<RuleVocabulary> };
  auditQuestions?: unknown;
  whatIf?: unknown;
  liveVoice?: {
    createBrainRunner: LiveVoiceBrainFactory;
    loadRecentChat?: LiveVoiceRecentChatLoader;
    brainModel?: string;
  };
  chat?: Omit<ChatRouteDeps, "requireUser">;
  artifacts?: { store: ArtifactStore; events: ArtifactEventHub };
  actionCards?: Omit<ActionCardRouteDeps, "requireUser">;
  mediaSettings?: MediaSettingsStore;
  webProviderOAuth?: WebProviderOAuthService;
  botAvatar?: {
    resolveAvatar: (botId: string) => Promise<ResolvedBotAvatar | null>;
    resolveAvatarSeed?: (botId: string) => Promise<string | null>;
  };
  botDock?: Omit<BotDockRouteDeps, "requireUser">;
  backgroundAgents?: Omit<BackgroundAgentRouteDeps, "requireUser" | "enabled">;
  webPush?: {
    service: WebPushService;
    findFirstBot?: (
      actor: AppVariables["actor"],
    ) => Promise<{ id: string; name: string } | null>;
  };
};

export type LegacyAppServices = {
  config: DeploymentConfig;
  auth?: AuthService;
  roleRepository?: RoleRepository;
  auditReader?: AuditReader;
  credentialService?: CredentialAdminService;
  packageStatusReader?: PackageStatusReader;
  copilotHandler?: HonoApp;
  computerGateway?: ComputerGateway;
  computerPolicy?: PolicyStore;
  agentProfileStore?: AgentProfileStore;
  channelStore?: ChannelStore;
  channelEvents?: ChannelEventHub;
  auditStore?: AuditStore;
  componentStore?: ComponentStore;
  pluginStore?: PluginStore;
  _legacySandboxedStore?: unknown;
  threadIdentity?: ThreadIdentity;
  peopleStore?: PeopleStore;
  identityProviders?: IdentityProviderStore;
  intentRouter?: IntentRouter;
  pageFrames?: PageFrameStore;
  routineRunner?: RoutineRunner;
  routineStore?: RoutineStore;
  onboardingStore?: OnboardingStore;
  userInstructions?: UserInstructionsStore;
  attachmentDatabase?: Database;
  hostAccessBroker?: HostAccessBroker;
  desktopHostToken?: string;
  _legacyDeploymentToolCaller?: unknown;
  composio?: { broker: ComposioBroker; provider: BrokerProvider };
  modelProviderProxy?: ModelProviderProxy;
  userPreferences?: UserPreferencesStore;
  voiceSessions?: VoiceSessionServices;
  _legacyLearning?: unknown;
  coworker?: LegacyCoworkerServices;
  _legacySelfHostBanner?: unknown;
  identity?: IdentityStore;
  identityGithubCallback?: HonoApp<{ Variables: AppVariables }>;
  profileStore?: ProfileStore;
};

export type LegacyCreateAppTail = [
  auth?: AuthService,
  roleRepository?: RoleRepository,
  auditReader?: AuditReader,
  credentialService?: CredentialAdminService,
  packageStatusReader?: PackageStatusReader,
  copilotHandler?: HonoApp,
  computerGateway?: ComputerGateway,
  computerPolicy?: PolicyStore,
  agentProfileStore?: AgentProfileStore,
  channelStore?: ChannelStore,
  channelEvents?: ChannelEventHub,
  auditStore?: AuditStore,
  componentStore?: ComponentStore,
  pluginStore?: PluginStore,
  _legacySandboxedStore?: unknown,
  threadIdentity?: ThreadIdentity,
  peopleStore?: PeopleStore,
  identityProviders?: IdentityProviderStore,
  intentRouter?: IntentRouter,
  pageFrames?: PageFrameStore,
  routineRunner?: RoutineRunner,
  routineStore?: RoutineStore,
  onboardingStore?: OnboardingStore,
  userInstructions?: UserInstructionsStore,
  attachmentDatabase?: Database,
  hostAccessBroker?: HostAccessBroker,
  desktopHostToken?: string,
  _legacyDeploymentToolCaller?: unknown,
  composio?: { broker: ComposioBroker; provider: BrokerProvider },
  modelProviderProxy?: ModelProviderProxy,
  userPreferences?: UserPreferencesStore,
  voiceSessions?: VoiceSessionServices,
  _legacyLearning?: unknown,
  coworker?: LegacyCoworkerServices,
  _legacySelfHostBanner?: unknown,
  identity?: IdentityStore,
  identityGithubCallback?: HonoApp<{ Variables: AppVariables }>,
  profileStore?: ProfileStore,
];
