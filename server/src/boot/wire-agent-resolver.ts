import { computerGuidance } from "@openbot/shared/bot-prompt";
import { and, eq } from "drizzle-orm";
import { createActorAgentResolver } from "../agents/agent-resolver";
import { botImageSettingsOf } from "../agents/image-settings";
import type { AgentActor } from "../agents/profile-types";
import { isUnattended, runModeOf } from "../agents/run-mode";
import { toolLimitRecorder } from "../agents/tool-limit";
import { type AuditInitiator, PERSON_INITIATOR } from "../audit";
import { createBackgroundAgentToolsForRun } from "../background-agents";
import { validateAttachmentsForHandoff } from "../channels/attachments";
import type { DeploymentConfig } from "../config";
import { agents, intelligenceChannelMappings } from "../db/schema";
import { createGenerateImageToolForTurn } from "../media/image-tool";
import { resolveTurnImageConfig } from "../media/media-settings";
import { createDiscoverAppsTool } from "../plugins/discover-apps-tool";
import { createBrowseSkillMarketplaceTool } from "../plugins/skill-marketplace-tool";
import { createPrivateShareCheck } from "../proactive/private-share";
import {
  restrictCoordinationForRun,
  restrictToolsForRun,
} from "../proactive/restriction";
import {
  withoutGoalCopiesInGoalRun,
  withRepeatingGoalsPinned,
} from "../responsibilities/chat-tools";
import { createTodoListTool } from "../runtime";
import { createStartBotGoalTool } from "../runtime/goal-tool";
import { DEFAULT_ORGANIZATION_ID } from "../v2/org";
import type { BootBindings } from "./wire-bindings";
import type { CoreServices } from "./wire-core";
import type { GovernanceServices } from "./wire-governance";
import type { ModelMemoryServices } from "./wire-models-memory";
import type { PluginServices } from "./wire-plugins";
import type { TurnRuntimeServices } from "./wire-turn-runtime";

export function wireAgentResolver(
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
    profileStore,
    loadAgentsForActor,
    bootAuditStore,
    actorFor,
    runtimeModel,
  } = core;
  const { botTodosStore, botGoalsStore, approvalService } = gov;
  const { composio, sharedUseStore, pluginStore } = plugins;
  const {
    resolveProviderApiKey,
    resolveRuntimeModelApiKey,
    mediaSettingsStore,
    webProviderOAuth,
    lookupImageProviderSecret,
    modelCatalogue,
    modelChoices,
    checkInScope,
    memoryRuntime,
  } = mm;
  const {
    loadToolsForActor,
    loadInstructionsForActor,
    loadAttachmentForActor,
    markAttachmentsSentForActor,
    signRunForActor,
    loadVendors,
    selectionForActor,
    agentFetch,
    coordinationForActor,
    goalContinuation,
    backgroundAgentRuntime,
  } = rt;

  const actorAgentResolver = createActorAgentResolver({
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
    loadToolsForActor: (actorId, initiator) =>
      restrictToolsForRun(
        initiator,
        actorId,
        withRepeatingGoalsPinned(
          initiator,
          actorId,
          withoutGoalCopiesInGoalRun(
            initiator,
            loadToolsForActor(actorId, initiator),
          ),
        ),
        checkInScope,
      ),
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
    handoffForActor: (actorId, initiator, depth) =>
      restrictCoordinationForRun(initiator, async (botId, input) => [
        ...(await coordinationForActor(
          actorId,
          initiator,
          depth,
        )(botId, input)),
      ]),
    loadInstructionsForActor,
    loadNameForActor: async (actorId) => {
      const profile = await profileStore.read(actorId);
      return profile.needsName ? null : profile.name;
    },
    loadAttachmentForActor,
    markAttachmentsSentForActor,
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
        return { tools: resolved.tools, promptSection: resolved.promptSection };
      },
    asksEveryStepForActor: (actorId) => async (input) =>
      (await approvalService.store.asksEveryChange?.(
        actorId,
        input.threadId,
      )) === true,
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
        if (meta?.toolCallId) candidateToolCallIds.add(meta.toolCallId);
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
  bindings.resolveAgentForActor = (actor, agentId, options) =>
    actorAgentResolver.resolveAgentForActor(actor, agentId, options);

  const copilotRuntime = {
    handler: undefined,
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

  return { actorAgentResolver, copilotRuntime };
}

export type AgentResolverServices = ReturnType<typeof wireAgentResolver>;
