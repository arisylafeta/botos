import { createActionCardTools, createActionCardWiring } from "../action-cards";
import { canUseComputer } from "../agents/computer-access";
import { serverTurnAdmission } from "../agents/turn-admission";
import { createArtifactTools } from "../artifacts";
import { PERSON_INITIATOR } from "../audit";
import {
  type HeadlessTool,
  HeadlessToolsMiddleware,
} from "../chat/headless-tools";
import { createChatTurnRunner } from "../chat/headless-turn";
import {
  CHAT_PAUSE_TOOL_DEFS,
  REQUEST_APP_CONNECT_TOOL,
  toAgUiMessages,
} from "../chat/pause-tools";
import type { ChatRunnerDeps } from "../chat/runner";
import { createGenerateSandboxedUiTool } from "../chat/sandboxed-ui-tool";
import { PAUSE_TOOLS } from "../chat/types";
import { createHeadlessComputerTools } from "../computer/headless-tools";
import { PiAgUiAgent } from "../runtime/pi-agent";
import { DEFAULT_ORGANIZATION_ID } from "../v2/org";
import type { AgentResolverServices } from "./wire-agent-resolver";
import type { BootBindings } from "./wire-bindings";
import type { CoreServices } from "./wire-core";
import type { GovernanceServices } from "./wire-governance";
import type { PluginServices } from "./wire-plugins";
import type { TurnRuntimeServices } from "./wire-turn-runtime";

const READ_ONLY_COMPUTER_TOOLS = new Set([
  "computer_read",
  "computer_snapshot",
  "computer_screenshot",
  "computer_scroll",
  "computer_list_files",
  "computer_read_file",
]);

export function wireChatAndActionCards(
  core: CoreServices,
  gov: GovernanceServices,
  plugins: PluginServices,
  rt: TurnRuntimeServices,
  resolver: AgentResolverServices,
  bindings: BootBindings,
) {
  const {
    agentProfileStore,
    threadIdentity,
    channelStore,
    bootAuditStore,
    componentCatalog,
    actorFor,
    storedApprovals,
  } = core;
  const {
    actionCardStore,
    actionCardEvents,
    channelPresence,
    notifyPushForActionCard,
    approvalService,
    computerGateway,
  } = gov;
  const { signInService } = plugins;
  const {
    buildAgentFor,
    chatWorkerId,
    chatStore,
    chatStreamBus,
    activeSteerableAgents,
    goalContinuation,
    backgroundAgentRuntime,
    artifactStore,
    artifactEvents,
  } = rt;
  const { actorAgentResolver } = resolver;

  const actionCardWiring = createActionCardWiring({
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
            cancelHelpRequest: async ({ ownerUserId, botId, requestId }) => {
              const actor = await actorFor(ownerUserId);
              const seat = await computerGateway.seatFor(botId, ownerUserId);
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
        admission: serverTurnAdmission,
        components: componentCatalog,
        buildAgentFor,
        toolsForTurn: async ({ ownerUserId: turnOwner, agentId: turnBotId }) =>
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
  bindings.syncActionCardApprovalSettled = actionCardWiring.syncApprovalSettled;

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

  const chatRunnerDeps: ChatRunnerDeps = {
    store: chatStore,
    streamBus: chatStreamBus,
    onTurnComplete: (event) => {
      if (event.ctx.groupId) return;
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
          ...(ctx.modelOverride ? { modelOverride: ctx.modelOverride } : {}),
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
      if (computerGateway && profile && canUseComputer(profile, actor)) {
        try {
          const seat = await computerGateway.seatFor(ctx.agentId, actor.id);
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
          new HeadlessToolsMiddleware(serverHeadlessTools, ctx.initiator),
        );
      }
      if (agent instanceof PiAgUiAgent && computerTools.length > 0) {
        agent.setExtraSubagentTools(
          computerTools
            .filter(
              (tool) => !PAUSE_TOOLS.has(tool.definition.name) && !tool.hidden,
            )
            .map((tool) => ({
              name: tool.definition.name,
              description: tool.definition.description,
              parameters: tool.definition.parameters,
              ...(READ_ONLY_COMPUTER_TOOLS.has(tool.definition.name)
                ? { reads: true }
                : {}),
              execute: (args, execCtx) =>
                tool.execute(args, {
                  toolCallId: execCtx?.toolCallId ?? crypto.randomUUID(),
                  signal: execCtx?.abortSignal ?? new AbortController().signal,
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

      agent.threadId = ctx.threadId;
      agent.setMessages?.(toAgUiMessages(messages));
      const steerKey = `${actor.id}:${ctx.threadId}`;
      if (agent instanceof PiAgUiAgent) {
        activeSteerableAgents.set(steerKey, agent);
      }

      const events = {
        async *[Symbol.asyncIterator]() {
          const queue: Array<Record<string, unknown> & { type?: unknown }> = [];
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
            } catch {}
            done = true;
            wake();
          };
          signal.addEventListener("abort", onAbort, { once: true });
          void agent
            .runAgent(
              { runId, tools, context: [], forwardedProps: {} },
              {
                onEvent({ event }) {
                  queue.push({ ...event });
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
        typeof (agent as { getModelInfo?: unknown }).getModelInfo === "function"
          ? (
              agent as {
                getModelInfo: () => { provider?: string; model?: string };
              }
            ).getModelInfo()
          : undefined;
      return {
        kind: "ag_ui_events" as const,
        events,
        allowBuiltInDockEvents: agent instanceof PiAgUiAgent,
        ...(modelInfo?.provider ? { provider: modelInfo.provider } : {}),
        ...(modelInfo?.model ? { model: modelInfo.model } : {}),
      };
    },
  };
  bindings.getChatRunnerDeps = () => chatRunnerDeps;

  return { actionCardWiring, chatRunnerDeps };
}
