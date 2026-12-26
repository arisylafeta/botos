import type {
  AgUiAbstractAgent as AbstractAgent,
  AgUiMessage as Message,
} from "@openbot/toolkit/turn";
import { createActionCardTools } from "../action-cards";
import { canUseComputer } from "../agents/computer-access";
import { createArtifactTools } from "../artifacts";
import { PERSON_INITIATOR } from "../audit";
import {
  type HeadlessTool,
  HeadlessToolsMiddleware,
} from "../chat/headless-tools";
import type { ChannelMessagePart, ChannelMessageToolPart } from "../chat/types";
import { createHeadlessComputerTools } from "../computer/headless-tools";
import { DEFAULT_ORGANIZATION_ID } from "../v2/org";
import { createPiVoiceBrainRunner } from "../voice/live-sideband";
import type { LegacyCoworkerServices } from "./compat-types";
import type { AgentResolverServices } from "./wire-agent-resolver";
import type { CoreServices } from "./wire-core";
import type { GovernanceServices } from "./wire-governance";
import type { PluginServices } from "./wire-plugins";
import type { TurnRuntimeServices } from "./wire-turn-runtime";

const MAX_VOICE_THREAD_HISTORY = 20;

function parseJsonValue(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export function createLiveVoiceWiring(
  core: CoreServices,
  gov: GovernanceServices,
  plugins: PluginServices,
  rt: TurnRuntimeServices,
  resolver: AgentResolverServices,
): NonNullable<LegacyCoworkerServices["liveVoice"]> {
  const { channelStore, bootAuditStore, componentCatalog, runtimeModel } = core;
  const {
    actionCardStore,
    actionCardEvents,
    channelPresence,
    notifyPushForActionCard,
    computerGateway,
  } = gov;
  const { signInService } = plugins;
  const { chatStore, artifactStore, artifactEvents } = rt;
  const { actorAgentResolver } = resolver;

  const explicitVoiceBrainModel =
    process.env.SUPABOTS_VOICE_BRAIN_MODEL?.trim() || undefined;
  const voiceBrainModel = explicitVoiceBrainModel || runtimeModel.defaultModel;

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
    loadRecentChat: async ({ actor, botId }) =>
      (await directThreadHistory(actor, botId)).messages.flatMap((message) =>
        (message.role === "user" || message.role === "assistant") &&
        typeof message.content === "string"
          ? [{ role: message.role, text: message.content }]
          : [],
      ),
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
        inMemoryMessages: Message[];
      };
      let disposed = false;
      let warmPromise: Promise<WarmCall> | null = null;

      const warm = (): Promise<WarmCall> => {
        if (warmPromise) return warmPromise;
        const pending = (async (): Promise<WarmCall> => {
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
          const [computerTools, componentTools, history] = await Promise.all([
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
            componentCatalog.toolsForTurn({
              agentId: botId,
              ownerUserId: actor.id,
              initiator: PERSON_INITIATOR,
            }),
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
                if (userText) {
                  await chatStore.appendMessage({
                    id: `voice-user-${crypto.randomUUID()}`,
                    threadId,
                    runId: null,
                    role: "user",
                    parts: [{ type: "text", text: userText, state: "done" }],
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
}
