import {
  type ImageProviderId,
  PROVIDER_REGISTRY,
  vaultKeyIdForProvider,
} from "@openbot/shared/provider-registry";
import { enterpriseControls } from "../admin/controls";
import { createWakeUpStore } from "../agents/wake-up";
import { createAuditStore } from "../audit";
import { sessionLifetimeMs } from "../auth";
import { createModelChoices } from "../channels/model-choice";
import type { DeploymentConfig } from "../config";
import {
  createCredentialAdminService,
  resolveModelApiKey,
  resolveVaultProviderApiKey,
} from "../credentials";
import { createDeliveryScopes } from "../delivery/scope";
import { createHostAccessBroker } from "../host-access/broker";
import { createDatabaseMediaSettingsStore } from "../media/media-settings";
import { createMemoryDefaults } from "../memory/defaults";
import { createMemoryIngestion } from "../memory/ingestion";
import { createMemoryRuntime } from "../memory/runtime";
import { createMemoryStore } from "../memory/store";
import { reportModelAvailability } from "../model-availability-check";
import { createModelCatalogue } from "../model-catalogue";
import { createCheckInScope } from "../proactive/scope";
import { createWebProviderOAuthService } from "../provider-oauth-web";
import { createRecorderExtension } from "../recorder/wiring";
import { createIntentRouter } from "../routing/classify";
import { createModelCompleter, routingModelFor } from "../routing/model";
import type { PiProviderId } from "../runtime/provider-auth";
import { modelKeyOf } from "../setup/checklist";
import { createTeamBots } from "../team-bots/team-bots";
import {
  type FauxDemoProviderHandle,
  registerFauxDemoProvider,
} from "./faux-demo-provider";
import type { BootBindings } from "./wire-bindings";
import type { CoreServices } from "./wire-core";
import type { GovernanceServices } from "./wire-governance";
import type { PluginServices } from "./wire-plugins";

export async function wireModelsAndMemory(
  config: DeploymentConfig,
  core: CoreServices,
  gov: GovernanceServices,
  plugins: PluginServices,
  bindings: BootBindings,
) {
  const {
    database,
    credentialStore,
    agentProfileStore,
    tenantPackage,
    threadIdentity,
    channelStore,
    roleRepository,
    peopleStore,
    organizationAuth,
    betterAuth,
    bootAuditStore,
    actorFor,
    runtimeModel,
  } = core;
  const { approvalService } = gov;
  const { pluginStore } = plugins;

  const fauxDemoProvider: FauxDemoProviderHandle | undefined = config
    .loopbackDev?.demoLlmFallback
    ? registerFauxDemoProvider()
    : undefined;

  const intentRouter = createIntentRouter({
    complete: createModelCompleter({
      model: runtimeModel,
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

    if (provider === "openai" && runtimeModel.provider !== "openai") {
      const configuredBase = process.env.OPENAI_BASE_URL?.trim();
      if (configuredBase) {
        try {
          if (new URL(configuredBase).host !== "api.openai.com") return null;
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
  bindings.resolveProviderApiKey = resolveProviderApiKey;

  const resolveRuntimeModelApiKey = () =>
    resolveProviderApiKey(runtimeModel.provider);

  const mediaSettingsStore = createDatabaseMediaSettingsStore(database);
  const credentialAdminService = createCredentialAdminService(
    config.keyEncryptionKey,
    credentialStore,
    createAuditStore(database),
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
    onCredentialChanged: () => refreshCatalogueOnOAuthChange?.(),
  });
  bindings.resolveWebOAuthToken = (provider) =>
    webProviderOAuth.resolveAccessToken(provider);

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

  const modelChoices = createModelChoices({
    database,
    model: runtimeModel,
    catalogue: modelCatalogue,
  });
  bindings.pickModelForRun = (userId, threadId, options) =>
    modelChoices.forRun(userId, threadId, options);

  const hostAccessBroker = createHostAccessBroker(Date.now, {
    approvalGate: approvalService.gate,
    commandPolicy: (actorId) => approvalService.hostCommandPolicy(actorId),
  });
  const personalMemoryStore = createMemoryStore(database);
  const recorderExtension = createRecorderExtension({
    config,
    database,
    organizationAuth,
    roleRepository,
    peopleStore,
    auditStore: bootAuditStore,
    ...(betterAuth
      ? { sessionLifetimeMs: await sessionLifetimeMs(betterAuth) }
      : {}),
    auditFor: (executor) => createAuditStore(executor),
  });
  bindings.signOutRecorders = (userId, ending) =>
    recorderExtension.signOut(userId, ending);
  bindings.resolveRecorder = (request) => recorderExtension.resolve(request);

  const memoryIngestion = createMemoryIngestion({
    store: personalMemoryStore,
    plugins: pluginStore,
    canUseBot: async (owner, bot) =>
      (await pluginStore.agentOwner(bot)) === owner ||
      (await agentProfileStore.get(await actorFor(owner), bot)) !== null,
  });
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
  const checkInScope = createCheckInScope({
    catalogue: pluginStore,
    ownConnections: (userId) => pluginStore.ownConnections(userId),
    unaskedOwnAccount: (ownerUserId, agentId) =>
      teamBots.unaskedOwnAccount(ownerUserId, agentId),
  });
  const { scopeFor: deliveryScopeFor, authorise: authoriseDeliveryScope } =
    createDeliveryScopes({
      database,
      people: peopleStore,
      actorFor,
      channels: channelStore,
      bots: agentProfileStore,
    });

  const memoryDefaults = createMemoryDefaults({
    database,
    ingestion: memoryIngestion,
    sources: config.memoryDefaults.sources,
    research: config.memoryDefaults.research,
    edition: config.edition,
    channelBots: async (ownerUserId, channelId) =>
      (await channelStore.get(await actorFor(ownerUserId), channelId))
        ?.agentIds ?? null,
    canDeliver: async (ownerUserId, channelId, agentId) =>
      (await deliveryScopeFor(ownerUserId, channelId, agentId)) !== null,
    mintThreadId: () => threadIdentity.mint(),
    publishedByAnother: (ownerUserId, agentId) =>
      teamBots.publishedByAnother(ownerUserId, agentId),
  });
  bindings.personSpoke = memoryDefaults.personSpoke;
  const memoryRuntime = createMemoryRuntime({
    edition: config.edition,
    defaults: memoryDefaults,
    ingestion: memoryIngestion,
    store: personalMemoryStore,
  });
  const wakeUpStore = createWakeUpStore(database, {
    auditStore: bootAuditStore,
  });

  return {
    intentRouter,
    checkModelAvailability,
    modelCheckAtBoot,
    resolveProviderApiKey,
    resolveRuntimeModelApiKey,
    mediaSettingsStore,
    credentialAdminService,
    webProviderOAuth,
    lookupImageProviderSecret,
    modelCatalogue,
    modelChoices,
    hostAccessBroker,
    personalMemoryStore,
    recorderExtension,
    memoryIngestion,
    teamBots,
    checkInScope,
    deliveryScopeFor,
    authoriseDeliveryScope,
    memoryRuntime,
    wakeUpStore,
    fauxDemoProvider,
  };
}

export type ModelMemoryServices = Awaited<
  ReturnType<typeof wireModelsAndMemory>
>;
