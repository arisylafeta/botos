import type { AgUiAbstractAgent as AbstractAgent } from "@openbot/toolkit/turn";
import { and, eq } from "drizzle-orm";
import { createActionCardTools } from "../action-cards";
import { canUseComputer } from "../agents/computer-access";
import { serverTurnAdmission } from "../agents/turn-admission";
import type { AuditInitiator } from "../audit";
import { createChatTurnRunner } from "../chat/headless-turn";
import type { ChatStore } from "../chat/store";
import type { InMemoryRunHub } from "../chat/stream-bus";
import { createHeadlessComputerTools } from "../computer/headless-tools";
import { intelligenceChannelMappings } from "../db/schema";
import { createRoutineRunner } from "../routines/runner";
import type { CoreServices } from "./wire-core";
import type { GovernanceServices } from "./wire-governance";
import type { PluginServices } from "./wire-plugins";

export function wireRoutineRunner(deps: {
  core: CoreServices;
  gov: GovernanceServices;
  plugins: PluginServices;
  chatStore: ChatStore;
  chatStreamBus: InMemoryRunHub;
  chatWorkerId: string;
  buildAgentFor: (input: {
    ownerUserId: string;
    agentId: string;
    initiator: AuditInitiator;
    depth?: number;
    subagent?: boolean;
  }) => Promise<AbstractAgent>;
}) {
  const {
    core: {
      database,
      agentProfileStore,
      channelStore,
      bootAuditStore,
      componentCatalog,
      actorFor,
    },
    gov: {
      actionCardStore,
      actionCardEvents,
      channelPresence,
      notifyPushForActionCard,
      actionCardEmitters,
      notifyPushForTurn,
      computerGateway,
    },
    plugins: { signInService, routineStore },
    chatStore,
    chatStreamBus,
    chatWorkerId,
    buildAgentFor,
  } = deps;

  return createRoutineRunner({
    routineStore,
    channelStore,
    onRoutineCompleted: (event) =>
      actionCardEmitters.emitRoutineCompleted(event),
    runTurn: createChatTurnRunner({
      store: chatStore,
      streamBus: chatStreamBus,
      workerId: chatWorkerId,
      contextKind: "routine",
      onTurnComplete: notifyPushForTurn,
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
        if (!profile)
          throw new Error("That Bot is not available to this owner.");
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
}
