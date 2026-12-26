import { workOwner } from "@openbot/shared/work-owner";
import { z } from "zod";
import { readApprovedRunAssertion } from "../agents/callback-token";
import { canUseComputer } from "../agents/computer-access";
import { serverTurnAdmission } from "../agents/turn-admission";
import { createApprovedActionExecutor } from "../approvals/execute";
import { type AuditInitiator, PERSON_INITIATOR } from "../audit";
import { markChannelAttachmentsSent } from "../channels/attachments";
import { createGroupConversations, createGroupStore } from "../channels/group";
import { createChatTurnRunner } from "../chat/headless-turn";
import { createHeadlessComputerTools } from "../computer/headless-tools";
import type { DeploymentConfig } from "../config";
import { hostAccessTools } from "../host-access/tools";
import { REFUSAL_MARKER, vendorAnswer } from "../plugins/tools";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_TOOL_REF,
} from "../proactive/private-share";
import { answerTurnTools } from "../responsibilities/tools";
import type { Responsibility } from "../responsibilities/types";
import { createServerResponsibilityEngine } from "../responsibilities/wiring";
import { createWorkQueue } from "../work/queue";
import type { BootBindings } from "./wire-bindings";
import type { CoreServices } from "./wire-core";
import type { GovernanceServices } from "./wire-governance";
import type { ModelMemoryServices } from "./wire-models-memory";
import type { PluginServices } from "./wire-plugins";
import type { TurnRuntimeServices } from "./wire-turn-runtime";

export function wireDomainEngines(
  config: DeploymentConfig,
  core: CoreServices,
  gov: GovernanceServices,
  plugins: PluginServices,
  mm: ModelMemoryServices,
  rt: TurnRuntimeServices,
  bindings: BootBindings,
) {
  const {
    database,
    agentProfileStore,
    threadIdentity,
    channelStore,
    bootAuditStore,
    componentCatalog,
    actorFor,
    sourceForCoordinationRun,
  } = core;
  const { approvalComputerTools, approvalService, computerGateway } = gov;
  const { pluginStore, signInService, responsibilityStore } = plugins;
  const { hostAccessBroker, teamBots } = mm;
  const {
    coordination,
    buildAgentFor,
    chatWorkerId,
    chatStore,
    chatStreamBus,
    goalContinuation,
  } = rt;

  const responsibilityEngine = createServerResponsibilityEngine({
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
    notify: (scope, input) => bindings.deliveryNotifications(scope, input),
  });
  bindings.ingestResponsibilityEvent = (event) =>
    responsibilityEngine.ingest(event);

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
      admission: serverTurnAdmission,
      components: componentCatalog,
      buildAgentFor: (input) => buildAgentFor({ ...input, initiator }),
      toolsForTurn: async () => {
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

  const approvalQueue = createWorkQueue(database);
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
    readRun: (value) =>
      readApprovedRunAssertion(value, config.keyEncryptionKey),
    answer: vendorAnswer,
    privateShareToolRef: PRIVATE_SHARE_TOOL_REF,
    refusalMarker: REFUSAL_MARKER,
    personInitiator: PERSON_INITIATOR,
  });

  const approvalContinuationRunner = createChatTurnRunner({
    store: chatStore,
    streamBus: chatStreamBus,
    workerId: chatWorkerId,
    admission: serverTurnAdmission,
    components: componentCatalog,
    buildAgentFor,
    toolsForTurn: async ({ ownerUserId, agentId, initiator }) =>
      approvalComputerTools(ownerUserId, agentId, initiator),
    onTurnComplete: (event) => {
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
  bindings.runApprovalContinuation = approvalContinuationRunner;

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
    caps: config.handoff,
    mayAddress: async (fromBotId, toBotId) =>
      (
        await pluginStore
          .botsReachableFrom(fromBotId)
          .catch(() => [] as string[])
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
    privateShare: createPrivateShareCheck({ approvals: approvalService.store }),
    listenForConsent: (ownerUserId, agentId) =>
      teamBots.listenForConsent(ownerUserId, agentId),
    markAttachmentsSent: ({ actorId, channelId, ids }) =>
      markChannelAttachmentsSent(database, { actorId, channelId }, ids),
  });

  return {
    responsibilityEngine,
    responsibilityAnswerTurn,
    approvalQueue,
    executeApprovedAction,
    approvalContinuationRunner,
    groupConversations,
  };
}

export type DomainEngineServices = ReturnType<typeof wireDomainEngines>;
