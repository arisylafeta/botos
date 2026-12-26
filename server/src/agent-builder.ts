import {
  DISCOVER_APPS_TOOL,
  REQUEST_APP_CONNECT_TOOL,
} from "@openbot/shared/connect-prompt";
import { MODEL_TOOL_LIMIT } from "@openbot/shared/model-tool-limit";
import { runTimeZone } from "@openbot/shared/person-time-zone";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { sayingProviderRefusals } from "./agents/provider-refusal";
import {
  appendSteerMessages,
  type LegacyAgentTail,
  type ResolveAgentTail,
  refusingProviderFor,
  type TurnConfig,
  turnConfigFromTail,
  UnavailableBotAgent,
} from "./agents/runtime-agents";
import * as TL from "./agents/tool-limit";
import { observeModelConnection } from "./desktop-connection-failure";
import { PersonalMemoryMiddleware } from "./memory/tools";
import { grantedToolGuidance, holdsWebSearch } from "./plugins/tools";
import { START_BOT_GOAL_TOOL } from "./runtime/goal-tool";
import * as Pi from "./runtime/pi-agent";
import {
  createDelegateSubagentTool,
  DELEGATE_SUBAGENT_TOOL,
} from "./runtime/subagent-tool";
import { TODO_LIST_TOOL } from "./runtime/todo-tool";

export type {
  AgentRunChoice,
  AgentStandingProfile,
  AsksEveryStepForRun,
  BackgroundAgentToolsForRun,
  GoalToolForBot,
  HandoffForRun,
  HoldsTools,
  IdentifyActor,
  IdentifyUser,
  LoadAgentsForActor,
  LoadAppsForBot,
  LoadInstructions,
  LoadToolsForBot,
  OnSubagentApprovalSuspended,
  PickedModel,
  RecordToolLimitRefusal,
  ResolveProviderApiKey,
  SignRun,
  TodoToolForBot,
  ToolSelection,
  TurnConfig,
  TurnToolsForRun,
} from "./agents/runtime-agents";
export {
  chooseOpenAIApi,
  extractToolBudgetQuery,
  fitTurnTools,
  inlineMessageAttachments,
  type LoadAttachment,
  type MarkAttachmentsSent,
  normalizeModelBaseUrls,
  type RegisteredAgent,
  type RuntimeModel,
  registeredAgentFromRow,
  resolveModelForRun,
  runtimeModelForEnvironment,
  selfAddressGuidance,
} from "./agents/tool-limit";

const CARD_TOOLS = [
  "propose_action_card",
  "update_action_card",
  "list_action_cards",
  "delete_action_card",
];

const buildPiTools = (tools: readonly GrantedTool[]): Pi.PiRuntimeTool[] =>
  tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    ...(tool.reads ? { reads: true } : {}),
    ...(tool.ref ? { ref: tool.ref } : {}),
    execute: (args, ex) =>
      tool.execute(args, {
        toolCallId: ex?.toolCallId,
        signal: ex?.abortSignal,
      }),
  }));

export async function buildAgentsFromConfig(
  cfg: TurnConfig,
): Promise<Record<string, Pi.AgUiAgent>> {
  const entries: Record<string, Pi.AgUiAgent> = {};
  const optBase = {
    ...(cfg.resolveWebOAuthToken
      ? { resolveWebOAuthToken: cfg.resolveWebOAuthToken }
      : {}),
    ...(cfg.loadout ? { loadout: cfg.loadout } : {}),
  };
  await Promise.all(
    cfg.registered.map(async (agent) => {
      if (agent.type === "unavailable") {
        entries[agent.id] = new UnavailableBotAgent(agent);
        return;
      }
      const [standing, baseTools] = await Promise.all([
        cfg.loadInstructions
          ? cfg.loadInstructions(agent.id).catch(() => null)
          : null,
        cfg.loadTools ? cfg.loadTools(agent.id).catch(() => []) : [],
      ]);
      const inline = (msgs: Pi.AgUiMessage[], tid: string) =>
        TL.inlineMessageAttachments(
          msgs,
          tid,
          cfg.loadAttachment,
          cfg.markAttachmentsSent,
        );
      const observeFor = (m: TL.RuntimeModel) => (s: Pi.AgUiRunStream) =>
        sayingProviderRefusals(
          observeModelConnection(s),
          agent,
          refusingProviderFor(m),
          { untilError: true },
        );
      const attachMem = (a: Pi.PiAgUiAgent) => {
        if (cfg.loadPersonalMemory)
          a.use(new PersonalMemoryMiddleware(agent.id, cfg.loadPersonalMemory));
        return a;
      };
      const initPrompt = TL.buildTurnSystemPrompt(
        agent,
        cfg.model,
        cfg.computerGuidance,
        standing,
        undefined,
        cfg.initiator,
      );
      const runtimeAgent = attachMem(
        new Pi.PiAgUiAgent({
          agentId: agent.id,
          provider: cfg.model.provider,
          model: cfg.model.defaultModel,
          apiKey: cfg.apiKey,
          ...optBase,
          thinkingLevel: cfg.model.effort,
          systemPrompt: initPrompt,
          tools: buildPiTools(baseTools),
          hooks: { inline, observe: observeFor(cfg.model) },
        }),
      );

      let activeTurn: Pi.PiAgUiAgent | null = null;
      let abortReq = false;
      const pendingSteers: string[] = [];
      let extraSub: readonly Pi.PiRuntimeTool[] = [];
      runtimeAgent.setExtraSubagentTools = (tools) => {
        extraSub = tools;
      };
      runtimeAgent.steer = (text: string) => {
        const t = text.trim();
        if (!t) return false;
        if (activeTurn?.steer(t)) return true;
        pendingSteers.push(t);
        return true;
      };
      runtimeAgent.abortRun = () => {
        abortReq = true;
        pendingSteers.length = 0;
        activeTurn?.abortRun();
      };
      runtimeAgent.run = (input) =>
        Pi.createAgUiEventStream((obs) => {
          abortReq = false;
          activeTurn = null;
          let disposed = false;
          let innerSub: { unsubscribe(): void } | undefined;
          const runInput = appendSteerMessages(input, pendingSteers.splice(0));
          const release = (inst: Pi.PiAgUiAgent) => {
            if (!abortReq) {
              const left = inst.takeUnconsumedSteers();
              if (left.length) pendingSteers.unshift(...left);
            }
            if (activeTurn === inst) activeTurn = null;
          };
          void (async () => {
            const allows = cfg.holdsTools ? cfg.holdsTools(runInput) : true;
            const choice = cfg.pickedModel
              ? await cfg.pickedModel(runInput).catch(() => null)
              : null;
            const effModel = choice
              ? TL.resolveModelForRun(cfg.model, choice)
              : cfg.model;
            const effKey =
              effModel.provider === cfg.model.provider
                ? cfg.apiKey
                : cfg.resolveProviderApiKey
                  ? await cfg
                      .resolveProviderApiKey(effModel.provider)
                      .catch(() => null)
                  : null;
            const emptyBg = {
              tools: [] as GrantedTool[],
              promptSection: null as string | null,
            };
            const [ho, dyn, bgRes, vendors, apps, asksEvery] =
              await Promise.all([
                allows && cfg.handoff
                  ? cfg.handoff(agent.id, runInput).catch(() => [])
                  : [],
                allows && cfg.turnTools
                  ? cfg.turnTools(agent.id, runInput).catch(() => [])
                  : [],
                allows && cfg.backgroundAgentTools
                  ? cfg
                      .backgroundAgentTools(agent.id, runInput)
                      .catch(() => emptyBg)
                  : emptyBg,
                cfg.loadVendors ? cfg.loadVendors().catch(() => []) : [],
                cfg.loadApps
                  ? cfg.loadApps(agent.id).catch(() => undefined)
                  : undefined,
                cfg.asksEveryStepForRun
                  ? cfg.asksEveryStepForRun(runInput).catch(() => false)
                  : false,
              ]);
            const resolvedTools = allows ? [...baseTools, ...ho, ...dyn] : [];
            const inNames = new Set((runInput.tools ?? []).map((t) => t.name));
            const canConnect = inNames.has(REQUEST_APP_CONNECT_TOOL);
            const hasArtifacts =
              inNames.has("artifact_create") || inNames.has("artifact_edit");
            const hasCards = CARD_TOOLS.some((n) => inNames.has(n));
            const todoTool =
              allows && cfg.todoToolForBot
                ? cfg.todoToolForBot(agent.id)
                : null;
            const goalTool =
              allows && cfg.initiator?.kind === "person" && cfg.goalToolForBot
                ? cfg.goalToolForBot(agent.id)
                : null;
            const bgPi = allows
              ? buildPiTools(bgRes.tools.filter((t) => !inNames.has(t.name)))
              : [];
            const wantsSub =
              !asksEvery && allows && !inNames.has(DELEGATE_SUBAGENT_TOOL);
            const wantsTodo = todoTool !== null && !inNames.has(TODO_LIST_TOOL);
            const wantsGoal =
              goalTool !== null && !inNames.has(START_BOT_GOAL_TOOL);
            const reserved =
              (wantsSub ? 1 : 0) +
              (wantsTodo ? 1 : 0) +
              (wantsGoal ? 1 : 0) +
              bgPi.length;
            const mLimit = TL.toolLimitFor(effModel);
            const effLimit = mLimit?.limit ?? MODEL_TOOL_LIMIT;
            const { kept: fitted, later } = TL.fitTurnTools({
              tools: resolvedTools,
              inputTools: runInput.tools,
              messages: runInput.messages,
              limit: Math.max(1, effLimit - reserved),
            });
            const limitRef = mLimit ?? {
              provider: TL.OPENBOT_TOOL_LIMIT,
              limit: effLimit,
            };
            const fittedPi = buildPiTools(fitted);
            const turnPi: Pi.PiRuntimeTool[] = [...fittedPi];
            const push = (t: Pi.PiRuntimeTool | null) => {
              if (!t || turnPi.some((x) => x.name === t.name)) return false;
              const cnt = new Set([...turnPi.map((x) => x.name), ...inNames])
                .size;
              if (cnt >= limitRef.limit) return false;
              turnPi.push(t);
              return true;
            };
            const subTool = wantsSub
              ? createDelegateSubagentTool({
                  parentAgentId: agent.id,
                  provider: effModel.provider,
                  model: effModel.defaultModel,
                  apiKey: effKey,
                  resolveWebOAuthToken: cfg.resolveWebOAuthToken,
                  thinkingLevel: effModel.effort,
                  parentTools: [...fittedPi, ...extraSub],
                  ...(cfg.onSubagentApprovalSuspended
                    ? { onApprovalSuspended: cfg.onSubagentApprovalSuspended }
                    : {}),
                })
              : null;
            const incSub = wantsSub && push(subTool);
            const incTodo = wantsTodo && push(todoTool);
            const incGoal = wantsGoal && push(goalTool);
            const incBg = bgPi.filter((t) => push(t)).length;
            const toolGuidance = grantedToolGuidance(
              resolvedTools,
              vendors,
              new Set(),
              apps,
              later,
              { canRequestAppConnect: canConnect },
            );
            const sysPrompt = TL.buildTurnSystemPrompt(
              agent,
              effModel,
              cfg.computerGuidance,
              standing,
              runTimeZone(runInput.context),
              cfg.initiator,
              {
                hasSearch:
                  holdsWebSearch(fitted) ||
                  fitted.some((t) => t.name === "web_search"),
                toolGuidance,
                canRequestAppConnect: canConnect,
                hasDiscover: resolvedTools.some(
                  (t) => t.name === DISCOVER_APPS_TOOL,
                ),
                hasArtifactTools: hasArtifacts,
                hasActionCardTools: hasCards,
                hasSubagentTool: incSub,
                hasTodoTool: incTodo,
                hasGoalTool: incGoal,
                backgroundAgentsGuidance:
                  incBg > 0 ? bgRes.promptSection : null,
              },
            );
            const nextAgent = attachMem(
              new Pi.PiAgUiAgent({
                agentId: agent.id,
                provider: effModel.provider,
                model: effModel.defaultModel,
                apiKey: effKey,
                ...optBase,
                thinkingLevel: effModel.effort,
                systemPrompt: sysPrompt,
                tools: turnPi,
                hooks: {
                  admitTools: (names) => {
                    if (names.length <= limitRef.limit) return undefined;
                    const rec = {
                      tools: names.length,
                      limit: limitRef.limit,
                      provider: limitRef.provider,
                    };
                    void cfg
                      .recordToolLimitRefusal?.(agent.id, rec)
                      .catch(() => {});
                    return TL.toolLimitRefusal(
                      agent.name,
                      names.length,
                      limitRef,
                    );
                  },
                  inline,
                  observe: observeFor(effModel),
                },
              }),
            );
            activeTurn = nextAgent;
            if (abortReq || disposed) {
              nextAgent.abortRun();
              if (disposed) return release(nextAgent);
            }
            innerSub = nextAgent
              .run(appendSteerMessages(runInput, pendingSteers.splice(0)))
              .subscribe({
                next: (ev) => obs.next?.(ev),
                error: (err) => {
                  release(nextAgent);
                  obs.error?.(err);
                },
                complete: () => {
                  release(nextAgent);
                  obs.complete?.();
                },
              });
          })().catch((err) => obs.error?.(err));
          return () => {
            disposed = true;
            innerSub?.unsubscribe();
            if (activeTurn) release(activeTurn);
          };
        });
      entries[agent.id] = runtimeAgent;
    }),
  );
  return entries;
}

export async function buildAgents(
  cfg: TurnConfig,
): Promise<Record<string, Pi.AgUiAgent>>;
export async function buildAgents(
  registered: readonly TL.RegisteredAgent[],
  model: TL.RuntimeModel,
  apiKey: string | null,
  ...tail: LegacyAgentTail
): Promise<Record<string, Pi.AgUiAgent>>;
export async function buildAgents(
  first: TurnConfig | readonly TL.RegisteredAgent[],
  model?: TL.RuntimeModel,
  apiKey?: string | null,
  ...t: LegacyAgentTail
) {
  if (!Array.isArray(first)) return buildAgentsFromConfig(first as TurnConfig);
  return buildAgentsFromConfig(
    turnConfigFromTail(first, model as TL.RuntimeModel, apiKey ?? null, t, 0),
  );
}

export async function resolveRuntimeAgents(
  loadAgents: () => Promise<TL.RegisteredAgent[]>,
  model: TL.RuntimeModel,
  getApiKey: () => Promise<string | null> = async () => null,
  ...t: ResolveAgentTail
): Promise<Record<string, Pi.AgUiAgent>> {
  const all = await loadAgents();
  if (all.length === 0)
    throw new Error(
      "No agents are registered. Add one to the tenant package or the agents table.",
    );
  const registered =
    t[8] === undefined ? all : all.filter((a) => a.id === t[8]);
  if (registered.length === 0) return {};
  const apiKey = registered.some((a) => a.type === "built_in")
    ? await getApiKey()
    : null;
  return buildAgentsFromConfig(
    turnConfigFromTail(registered, model, apiKey, t, 1),
  );
}
