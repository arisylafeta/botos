import { join } from "node:path";
import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import { and, eq, isNull } from "drizzle-orm";
import postgres from "postgres";
import { enterpriseControls } from "../admin/controls";
import {
  chooseOpenAIApi,
  normalizeModelBaseUrls,
  runtimeModelForEnvironment,
} from "../agent-builder";
import type { RunAssertion } from "../agents/callback-token";
import { configureBotLifecycle } from "../agents/lifecycle";
import { createAgentProfileStore } from "../agents/profile-store";
import type { AgentActor } from "../agents/profile-types";
import { createRuntimeAgentLoader } from "../agents/runtime-agents";
import {
  type PersonQuestion,
  questionConversationBot,
} from "../approvals/questions";
import { createApprovalStore } from "../approvals/store";
import { ApprovalRefusedError } from "../approvals/types";
import { auditSink, createAuditStore } from "../audit";
import { createAuth } from "../auth";
import { DEV_ACTOR, initializeDevActorUser } from "../auth/dev-actor";
import { createEntra, withEntraBearer } from "../auth/entra";
import { type AuthService, createRoleRepository } from "../auth/guards";
import { createIdentityProviderStore } from "../auth/identity-provider-store";
import { createOrganizationAuth } from "../auth/organization";
import { organizationUserStore } from "../auth/organization-store";
import { createBgAgentRegistryStore } from "../background-agents";
import { personBrowserEgressPolicy } from "../browser/egress";
import { botRecordRefusal, withPersonBrowsers } from "../browser/host";
import {
  createChannelEventHub,
  startChannelActivityListener,
} from "../channels/events";
import { groupSourceForRun } from "../channels/group";
import { type ChannelStore, createChannelStore } from "../channels/routes";
import { createThreadIdentity } from "../channels/thread-identity";
import { headlessComponentCatalog } from "../components/headless";
import { createComponentStore } from "../components/store";
import { createPageFrameStore } from "../computer/page-frames";
import { startPolicyListener } from "../computer/policy-listener";
import { withPolicyPushOnWake } from "../computer/policy-network";
import {
  createPolicyStore,
  DEFAULT_ACTION_POLICY,
} from "../computer/policy-store";
import { createComputerProvider } from "../computer/provider";
import type { DeploymentConfig } from "../config";
import { createCredentialStore, resolveModelApiKey } from "../credentials";
import { applyMigrations } from "../db/apply-migrations";
import { createDatabase } from "../db/client";
import {
  channelAgents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
} from "../db/schema";
import { retireIdentityLinks, retireOwnedAccounts } from "../identity/retire";
import { createIdentityStore } from "../identity/store";
import { createProfileStore } from "../people/profile";
import { createPeopleStore } from "../people/store";
import { createRequestActor } from "../request-actor";
import { createModelCompleter, createSkillChooser } from "../routing/model";
import {
  deploymentNameOf,
  loadTenantPackage,
  synchronizeTenantPackage,
} from "../tenant-package";
import type { BootBindings } from "./wire-bindings";

export async function wireCoreServices(
  config: DeploymentConfig,
  bindings: BootBindings,
) {
  {
    const migrationClient = postgres(config.databaseUrl, {
      max: 1,
      onnotice: () => {},
    });
    try {
      await applyMigrations(
        migrationClient,
        join(import.meta.dir, "..", "..", "drizzle"),
      );
      console.info(
        JSON.stringify({ type: "migrations-applied", status: "ok" }),
      );
    } finally {
      await migrationClient.end({ timeout: 5 }).catch(() => {});
    }
  }

  const database = createDatabase(config.databaseUrl);
  const profileStore = createProfileStore(database);
  configureBotLifecycle({ database });
  await initializeDevActorUser(database, config.singleUser);

  const credentialStore = createCredentialStore(database);
  const identityStore = createIdentityStore(database, credentialStore);
  const agentProfileStore = createAgentProfileStore(database);
  const tenantPackage = await loadTenantPackage(config.tenantPackageDirectory);
  const deploymentId =
    config.deploymentId ?? (await deploymentNameOf(database, tenantPackage));
  const threadIdentity = createThreadIdentity(deploymentId);
  const baseChannelStore = createChannelStore(
    database,
    agentProfileStore,
    threadIdentity,
  );
  const channelStore: ChannelStore = {
    ...baseChannelStore,
    async recordActivity(actor, channelId, activity, source) {
      await baseChannelStore.recordActivity(actor, channelId, activity, source);
      if (activity.agentId === null)
        bindings.personSpoke?.(actor.id, channelId);
    },
  };
  const channelEvents = createChannelEventHub();
  const componentStore = createComponentStore(database);
  const channelActivityListener = await startChannelActivityListener(
    config.databaseUrl,
    channelEvents,
  );
  const roleRepository = createRoleRepository(database);
  const loadAgentsForActor = createRuntimeAgentLoader(database);
  await synchronizeTenantPackage(database, tenantPackage);

  const signOutRecorders = (userId: string, ending: string) =>
    bindings.signOutRecorders(userId, ending);

  const peopleStore = createPeopleStore(
    database,
    config.auth?.initialAdminEmails ?? [],
    (userId, by) =>
      retireOwnedAccounts({
        plugins: () => bindings.retirePluginConnections(userId, by),
        identities: () =>
          retireIdentityLinks(
            database,
            credentialStore,
            (executor) => createAuditStore(executor),
            userId,
            by,
          ),
        recorders: () => signOutRecorders(userId, "person_removed"),
      }),
  );
  const identityProviderStore = createIdentityProviderStore(database);
  const signInAuditStore = createAuditStore(database);

  const organizationAuth = config.organizationAuthUrl
    ? createOrganizationAuth({
        authorityUrl: config.organizationAuthUrl,
        materializeUser: organizationUserStore(database),
        signOutRecorders,
      })
    : undefined;
  const betterAuth =
    !organizationAuth && config.auth
      ? createAuth(
          config,
          database,
          (email) => peopleStore.isRevoked(email),
          signInAuditStore,
          {
            signOutRecorders,
            vouchesForMicrosoftToken: (token: string): boolean =>
              entra?.vouches(token) ?? false,
          },
        )
      : undefined;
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
    resolveRecorder: (request) =>
      bindings.resolveRecorder?.(request) ?? Promise.resolve(null),
    getSession: async (headers) =>
      (await auth?.api.getSession({ headers })) ?? null,
    rolesForUser: (id) => roleRepository.rolesForUser(id),
  });

  const personBrowserPolicy = personBrowserEgressPolicy({
    native: config.browser !== undefined,
    allowPrivateHosts: config.computer?.allowPrivateHosts ?? false,
    openbotUrls: [config.publicUrl, config.appUrl],
    gatewayUrl: config.runtime.intelligence.gatewayWsUrl,
  });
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
  const recordRefused =
    botRecordRefusal(computerProvider, config.edition) ?? undefined;
  if (computerProvider?.warm) {
    void computerProvider.warm();
  }

  const policyStore = createPolicyStore(
    config.computer?.policy ?? DEFAULT_ACTION_POLICY,
    database,
  );
  const policySource = await policyStore.load();
  const policyListener = await startPolicyListener(
    config.databaseUrl,
    policyStore,
  );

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
  const componentCatalog = headlessComponentCatalog({
    store: componentStore,
    audit: auditSink(bootAuditStore),
  });
  const pageFrameStore = createPageFrameStore(database);

  const actorFor = async (ownerUserId: string): Promise<AgentActor> => {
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
      .innerJoin(
        channels,
        eq(channels.id, intelligenceChannelMappings.channelId),
      )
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
  normalizeModelBaseUrls();
  const runtimeModel = runtimeModelForEnvironment(tenantPackage.model);
  if (chooseOpenAIApi(runtimeModel) === "responses") {
    console.info(
      JSON.stringify({
        type: "openai-api",
        api: "responses",
        model: runtimeModel.defaultModel,
        message: `${runtimeModel.defaultModel} takes tools only through the Responses API, so the built-in Bots call /responses at OPENAI_BASE_URL. Set COPILOTKIT_OPENAI_API=chat to call /chat/completions instead.`,
      }),
    );
  }

  const resolveDeploymentModelKey = () =>
    resolveModelApiKey({
      encryptionKey: config.keyEncryptionKey,
      reader: credentialStore,
      provider: runtimeModel.provider,
      keyId: tenantPackage.model.credentialSecretRef,
      environment: process.env,
    });

  const chooseSkills = createSkillChooser(
    runtimeModel,
    resolveDeploymentModelKey,
  );
  const reviewActions = createModelCompleter({
    model: runtimeModel,
    resolveApiKey: resolveDeploymentModelKey,
  });
  const writeBoundaries = createModelCompleter({
    model: runtimeModel,
    resolveApiKey: resolveDeploymentModelKey,
    timeoutMs: 45_000,
    maxTokens: 16_000,
  });

  return {
    database,
    profileStore,
    credentialStore,
    identityStore,
    agentProfileStore,
    tenantPackage,
    deploymentId,
    threadIdentity,
    channelStore,
    channelEvents,
    componentStore,
    channelActivityListener,
    roleRepository,
    loadAgentsForActor,
    peopleStore,
    identityProviderStore,
    signOutRecorders,
    organizationAuth,
    betterAuth,
    entra,
    auth,
    resolveRequestActor,
    personBrowserPolicy,
    computerProvider,
    recordRefused,
    policyStore,
    policySource,
    policyListener,
    bootAuditStore,
    backgroundAgentStore,
    componentCatalog,
    pageFrameStore,
    actorFor,
    channelSourceForRun,
    sourceForCoordinationRun,
    authoriseQuestion,
    storedApprovals,
    runtimeModel,
    chooseSkills,
    reviewActions,
    writeBoundaries,
  };
}

export type CoreServices = Awaited<ReturnType<typeof wireCoreServices>>;
