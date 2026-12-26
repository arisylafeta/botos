import { ne, sql } from "drizzle-orm";
import { enterpriseControls } from "../admin/controls";
import { createHandoffDesk } from "../agents/handoff";
import {
  DEPLOYMENT_INITIATOR,
  PERSON_INITIATOR,
  recordAuditEvent,
} from "../audit";
import { DEV_ACTOR } from "../auth/dev-actor";
import { resolveAddressedBackgroundAgent } from "../background-agents";
import { validateAttachmentsForHandoff } from "../channels/attachments";
import { describeComputerIsolation } from "../computer/provider";
import type { DeploymentConfig } from "../config";
import { brokeredConnections } from "../db/schema";
import { createSignInNotifier, createSignInResumer } from "../passwords/resume";
import { createSignInService } from "../passwords/service";
import { createPasswordStore } from "../passwords/store";
import { BROKERED_PROFILE } from "../plugins/access";
import { createAccountModeSwitch } from "../plugins/account-mode";
import { useArcadeClient } from "../plugins/arcade";
import { createArcadeClient } from "../plugins/arcade-adapter";
import { assertActivatable, providerDecision } from "../plugins/broker";
import { useRoutineTools } from "../plugins/builtin-routines";
import { useComposioClient } from "../plugins/composio";
import { createComposioClient } from "../plugins/composio-adapter";
import { backfillBrokeredLogos } from "../plugins/logos";
import { redirectUriFor } from "../plugins/oauth";
import {
  ensureAlwaysOnApp,
  ensurePersonalLearning,
  ensurePersonalSkills,
  ensurePersonalSkillsOwned,
  personalDefaultAppsMemory,
  personalDefaultsDeps,
  startPersonalDefaultApps,
  withPersonalDefaults,
} from "../plugins/personal-defaults";
import {
  arcadeVerifierNotice,
  ownsBrokerProject,
  selectProviderWiring,
  storedProvider,
} from "../plugins/provider-wiring";
import { startBrokeredRelist } from "../plugins/relist";
import {
  createSharedUseGate,
  createSharedUseStore,
} from "../plugins/shared-use-store";
import { ensureSingleUserIdentity } from "../plugins/single-user-identity";
import { createPluginStore } from "../plugins/store";
import { createPrivateShareCheck } from "../proactive/private-share";
import { createResponsibilityBindingStore } from "../responsibilities/bindings";
import { useGoalTools } from "../responsibilities/chat-tools";
import {
  createEmailTriggerRoutes,
  createSnsVerifier,
  fetchText as fetchSnsText,
  inboundEmailConfigFromEnv,
} from "../responsibilities/email";
import {
  createSlackTriggerIngest,
  slackAccessFrom,
  useSlackTriggerIngest,
} from "../responsibilities/slack";
import { createResponsibilityStore } from "../responsibilities/store";
import { createTriggerIngressRoutes } from "../responsibilities/trigger-routes";
import { useTriggerTools } from "../responsibilities/trigger-tools";
import { createTriggerStore } from "../responsibilities/triggers";
import type { ResponsibilityEvent } from "../responsibilities/types";
import { createRoutineStore } from "../routines/store";
import { createWorkQueue } from "../work/queue";
import type { BootBindings } from "./wire-bindings";
import type { CoreServices } from "./wire-core";
import type { GovernanceServices } from "./wire-governance";

export async function wirePluginsAndTriggers(
  config: DeploymentConfig,
  core: CoreServices,
  gov: GovernanceServices,
  bindings: BootBindings,
) {
  const {
    database,
    credentialStore,
    agentProfileStore,
    deploymentId,
    channelStore,
    entra,
    computerProvider,
    policyStore,
    policySource,
    bootAuditStore,
    actorFor,
  } = core;
  const { deliveryStore, approvalService, computerGateway } = gov;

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
  if (wiredProvider) {
    const [{ count: otherProviderRows }] = await database
      .select({ count: sql<number>`count(*)::int` })
      .from(brokeredConnections)
      .where(ne(brokeredConnections.provider, wiredProvider));
    assertActivatable(wiredProvider, otherProviderRows);
  }
  if (wiredProvider === "arcade") {
    const notice = arcadeVerifierNotice(config.publicUrl, {
      ownsProject: ownsBrokerProject(config),
    });
    if (notice) console.warn(notice);
  }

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

  const signInService = computerGateway
    ? createSignInService({
        store: createPasswordStore(database),
        gateway: computerGateway,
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
          notify: (scope, input) =>
            bindings.deliveryNotifications(scope, input),
        }),
        onResolved: (request) =>
          createSignInResumer({
            database,
            resumeResponsibility: (owner, runId, result) =>
              responsibilityStore.resumeWaiting(owner, runId, result),
            continueTurn: ({
              ownerUserId,
              botId,
              snapshot,
              result,
              messageId,
            }) =>
              bindings.runApprovalContinuation({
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
  gov.setSignInService(signInService);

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
    console.warn(
      `${providerConfiguration.configured.map((p) => BROKERED_PROFILE[p].envVar).join(" and ")} are both set and SUPABOTS_BROKER_PROVIDER names neither, so no broker is active: connected apps can be neither connected nor revoked until it is set. Existing connections are read as ${BROKERED_PROFILE[brokerProvider].vendor}'s.`,
    );
  }
  const sharedUseStore = createSharedUseStore(database, brokerProvider);
  await ensureSingleUserIdentity(database, {
    singleUser: config.singleUser,
    provider: composio?.provider ?? null,
  });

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
      privateShareCheck: createPrivateShareCheck({
        approvals: approvalService.store,
      }),
      redirectUri: config.publicUrl
        ? redirectUriFor(config.publicUrl)
        : undefined,
      broker: composio?.broker,
      brokerProvider,
      ...(entra ? { entra } : {}),
    }),
    personalDefaultsDeps(database),
  );
  bindings.retirePluginConnections = (userId, by) =>
    pluginStore.retireConnectionsFor(userId, by);

  const accountModes = createAccountModeSwitch({
    store: pluginStore,
    sharedUse: sharedUseStore,
    teamRules: approvalService.store.policy,
    deploymentId,
    audit: bootAuditStore,
  });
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

  const routineStore = createRoutineStore(database);
  useRoutineTools(routineStore);
  await ensureAlwaysOnApp(pluginStore, personalDefaultsDeps(database));
  await ensurePersonalSkills(pluginStore, personalDefaultsDeps(database)).catch(
    (error: unknown) => {
      console.warn(
        `Couldn't give every Bot its skills at startup; each Bot gets them the first time it runs. ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  );
  await ensurePersonalSkillsOwned(database, DEV_ACTOR, bootAuditStore).catch(
    (error: unknown) => {
      console.warn(
        `Couldn't mark the skills you wrote as yours at startup; the next start tries again. ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  );
  await ensurePersonalLearning(
    personalDefaultsDeps(database),
    bootAuditStore,
  ).catch((error: unknown) => {
    console.warn(
      `Couldn't make sure every Bot takes part in Learning at startup; each Bot is checked again the first time it runs. ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  startPersonalDefaultApps(
    pluginStore,
    personalDefaultsDeps(database),
    personalDefaultAppsMemory(database),
  );
  startBrokeredRelist(pluginStore);

  const responsibilityBindings = createResponsibilityBindingStore(database, {
    store: credentialStore,
    reader: credentialStore,
    encryptionKey: config.keyEncryptionKey,
  });
  const slackAccess = slackAccessFrom(async (ownerUserId, teamId) => {
    const list = await deliveryStore.listBindings(ownerUserId);
    return (
      list.find(
        (b) => b.transport === "slack" && b.realm === teamId && b.enabled,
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
    ingest: (event: ResponsibilityEvent) =>
      bindings.ingestResponsibilityEvent(event),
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
  useSlackTriggerIngest(
    createSlackTriggerIngest({ ...triggerIngressDeps, slackAccess }),
  );
  useTriggerTools({
    triggers: responsibilityTriggerStore,
    responsibilities: responsibilityStore,
    publicUrl: config.publicUrl ?? null,
    emailDomain: inboundEmail?.domain ?? null,
  });
  useGoalTools({
    store: responsibilityStore,
    engine: {
      ingest: (event) => bindings.ingestResponsibilityEvent(event),
    },
    conversationFor: routineStore.conversationFor,
    linkRoutine: routineStore.linkGoal,
  });

  const handoffDesk = createHandoffDesk({
    queue: createWorkQueue(database),
    profiles: agentProfileStore,
    mayAddress: async (fromBotId, toBotId) =>
      (
        await pluginStore
          .botsReachableFrom(fromBotId)
          .catch(() => [] as string[])
      ).includes(toBotId),
    addressable: (fromBotId) => pluginStore.botsReachableFrom(fromBotId),
    actorFor: (userId) => actorFor(userId).catch(() => null),
    auditStore: bootAuditStore,
    caps: config.handoff,
    validateAttachments: (scope, ids) =>
      validateAttachmentsForHandoff(database, scope, ids),
    onOffered: (threadId) => channelStore.signalWork(threadId),
    findBackgroundAgent: async (actor, fromBotId, target) => {
      const reachable = await bindings.listReachableBackgroundAgents(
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

  const isolation = describeComputerIsolation(computerProvider);
  void recordAuditEvent(bootAuditStore, {
    eventType: "computer.isolation_loaded",
    targetType: "computer",
    initiator: DEPLOYMENT_INITIATOR,
    payload: { isolation: isolation.isolation, note: isolation.note },
  }).catch(() => undefined);

  console.info(
    JSON.stringify({
      type: "computer-isolation",
      provider: computerProvider ? computerProvider.name : "none",
      isolation: isolation.isolation,
      ...(isolation.warning ? { warning: isolation.warning } : {}),
    }),
  );

  return {
    composio,
    sharedUseStore,
    pluginStore,
    accountModes,
    signInService,
    routineStore,
    responsibilityStore,
    responsibilityBindings,
    responsibilityTriggers,
    handoffDesk,
  };
}

export type PluginServices = Awaited<ReturnType<typeof wirePluginsAndTriggers>>;
