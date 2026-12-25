import type { AbstractAgent } from "@ag-ui/client";
import type { ComputerGuidance } from "@openbot/shared/bot-prompt";
import {
  type AsksEveryStepForRun,
  type BackgroundAgentToolsForRun,
  type GoalToolForBot,
  type HandoffForRun,
  type HoldsTools,
  type LoadAgentsForActor,
  type LoadAppsForBot,
  type LoadAttachment,
  type LoadInstructions,
  type LoadToolsForBot,
  type MarkAttachmentsSent,
  type OnSubagentApprovalSuspended,
  type PickedModel,
  type RecordToolLimitRefusal,
  type ResolveProviderApiKey,
  type RuntimeModel,
  resolveModelForRun,
  resolveRuntimeAgents,
  type SignRun,
  type TodoToolForBot,
  type ToolSelection,
  type TurnToolsForRun,
} from "../agent-builder";
import type { AuditInitiator } from "../audit";
import {
  CANCEL_BACKGROUND_AGENT_TOOL,
  MESSAGE_BACKGROUND_AGENT_TOOL,
} from "../background-agents/tools";
import type { AgentFetch, StallGuard } from "../channels/stall-guard";
import type { AcquireLearnedSkills } from "../learning/runtime";
import type { LoadPersonalMemory } from "../memory/tools";
import type { RunChoice } from "../model-catalogue";
import { NameContextMiddleware } from "../people/name-context";
import { isProactiveInitiator } from "../proactive/initiator";
import type { ResolveWebOAuthTokenFn } from "../runtime/provider-auth";
import type { ProductTelemetry } from "../telemetry/product";
import type { AgentActor } from "./profile-types";

export type AgentResolutionContext = {
  initiator?: AuditInitiator;
  depth?: number;
  /**
   * Which runs on the Bots built may hold their tools. Absent means every run does. Set only for the
   * runtime's own map, which it also runs for itself (`isAskedRun` in copilot.ts).
   */
  holdsTools?: HoldsTools;
  /**
   * Explicit model override (e.g. `SUPABOTS_VOICE_BRAIN_MODEL` or `POST /api/chat/:threadId`).
   * Validated through `chooseModel` when wired so disallowed/stale overrides never reach upstream.
   */
  modelOverride?: string;
  /** Optional thinking effort override paired with `modelOverride` or the conversation's model. */
  effortOverride?: string;
  /** Group conversation id when resolving for a multi-bot channel (suppresses direct-chat-only tools). */
  groupId?: string;
};

export class CoworkerUnavailableError extends Error {}

export type ActorAgentResolver = {
  resolveAgentsForActor(
    actor: AgentActor,
    context?: AgentResolutionContext,
  ): Promise<Record<string, AbstractAgent>>;
  resolveAgentForActor(
    actor: AgentActor,
    agentId: string,
    context?: AgentResolutionContext,
  ): Promise<AbstractAgent>;
};

export type ActorAgentResolverDependencies = {
  productTelemetry?: Pick<ProductTelemetry, "middleware">;
  loadNameForActor?: (actorId: string) => Promise<string | null>;
  loadAgents: LoadAgentsForActor;
  model: RuntimeModel;
  resolveModelApiKey: () => Promise<string | null>;
  resolveProviderApiKey?: ResolveProviderApiKey;
  resolveWebOAuthToken?: ResolveWebOAuthTokenFn;
  stallGuard?: StallGuard;
  loadToolsForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
  ) => LoadToolsForBot;
  /** The apps each Bot holds, as they stand for whoever is asking. See `LoadAppsForBot`. */
  loadAppsForActor?: (actorId: string) => LoadAppsForBot;
  signRunForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
    depth?: number,
  ) => SignRun;
  computerGuidance?: ComputerGuidance;
  loadVendors?: () => Promise<readonly string[]>;
  selectionForActor?: (actorId: string) => ToolSelection;
  agentFetch?: AgentFetch;
  /**
   * What a Bot may reach past itself for, resolved for whoever is asking.
   *
   * Per actor for the same reason the tools are: which Bots may be reached is decided against the
   * roster that person can see, so a Bot must never be able to address one they cannot.
   */
  handoffForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
    depth?: number,
  ) => HandoffForRun;
  loadInstructionsForActor?: (actorId: string) => LoadInstructions;
  loadAttachmentForActor?: (actorId: string) => LoadAttachment;
  markAttachmentsSentForActor?: (actorId: string) => MarkAttachmentsSent;
  acquireLearnedSkills?: AcquireLearnedSkills;
  loadPersonalMemoryForActor?: (actorId: string) => LoadPersonalMemory;
  /**
   * The model a person picked for the conversation a run answers in. Absent, the deployment's. Given
   * what started the run, so a run nobody is watching can think harder (`runModeOf`).
   */
  pickedModelForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
  ) => PickedModel;
  /**
   * Validates and resolves explicit `modelOverride` / `effortOverride` inputs against the live
   * model catalogue and admin allowlist (`modelCatalogue.choose`).
   */
  chooseModel?: (
    saved: { model?: string | null; effort?: string | null } | null | undefined,
  ) => Promise<RunChoice>;
  /** Writes the row for a run refused for sending more tools than its model accepts. */
  recordToolLimitRefusalForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
  ) => RecordToolLimitRefusal;
  /** Per-turn dynamic tools (e.g. `generate_image`) resolved with actor and thread scope. */
  turnToolsForActor?: (
    actorId: string,
    initiator?: AuditInitiator,
  ) => TurnToolsForRun;
  /** Per-bot `todo_list` Pi runtime tool bound to the signed-in owner. */
  todoToolForActor?: (actorId: string) => TodoToolForBot;
  /** Per-bot `start_bot_goal` Pi runtime tool (only offered on live person-initiated direct chat turns). */
  goalToolForActor?: (actorId: string) => GoalToolForBot;
  /** Whether a thread asks for approval before every step (gates `delegate_subagent`). */
  asksEveryStepForActor?: (actorId: string) => AsksEveryStepForRun;
  /** Cleanup hook called if a sub-agent tool triggers `HeadlessToolSuspension` (withdraws orphaned approvals). */
  onSubagentApprovalSuspendedForActor?: (
    actorId: string,
  ) => OnSubagentApprovalSuspended;
  /**
   * Per-actor Background Agent tools + `<background_agents>` roster prompt section.
   * Dispatch & cancel tools are automatically suppressed in proactive check-ins and multi-bot groups.
   */
  backgroundAgentToolsForBot?: (
    actorId: string,
    initiator?: AuditInitiator,
    depth?: number,
    scope?: { groupId?: string; checkIn?: boolean },
  ) => BackgroundAgentToolsForRun;
};

/**
 * Resolves the coworkers available to one OpenBot actor.
 *
 * Every surface enters through this boundary so it shares the same visibility, grants, assertions,
 * skill selection, and endpoint dial policy for a person.
 */
export function createActorAgentResolver(
  deps: ActorAgentResolverDependencies,
): ActorAgentResolver {
  const resolveRegisteredAgents = async (
    actor: AgentActor,
    registered: Awaited<ReturnType<LoadAgentsForActor>>,
    /**
     * Build only this Bot, when the caller already knows which one it wants.
     *
     * The roster is still read in full, so a Bot this person cannot see is still absent. The others
     * are simply neither built nor asked what they hold, which is a query per Bot a headless turn
     * or a Slack thread has no use for.
     */
    onlyAgentId?: string,
    context?: AgentResolutionContext,
  ) => {
    /*
     * Learned Skills for this person's run: the Bot's own, plus the person's own Learning space and every Skill another
     * person opened (learning/runtime.ts). Bound here, where the person is known, so every path that builds a Bot for
     * them (a turn, a hop, a routine, a remote Bot) asks for the same set.
     */
    const acquire = deps.acquireLearnedSkills;
    const acquireForActor: AcquireLearnedSkills | undefined = acquire
      ? (agentId, signal) => acquire(agentId, signal, actor.id)
      : undefined;
    /*
     * A check-in offers everything the Bot may read without skill narrowing: narrowing picks tools
     * from the latest message, which for a check-in is Supabots's own instruction, and its reads
     * are already only what the person connected (`proactive/scope.ts`).
     */
    const checkIn = isProactiveInitiator(context?.initiator);
    const runnable = registered;
    let effectiveModel: RuntimeModel = deps.model;
    if (context?.modelOverride) {
      const resolvedOverride = deps.chooseModel
        ? await deps.chooseModel({
            model: context.modelOverride,
            effort: context.effortOverride ?? null,
          })
        : {
            model: context.modelOverride,
            ...(context.effortOverride
              ? { effort: context.effortOverride }
              : {}),
          };
      effectiveModel = {
        ...resolveModelForRun(deps.model, resolvedOverride),
        plan: undefined,
      };
    }
    const getApiKeyForRun =
      effectiveModel.provider === deps.model.provider
        ? deps.resolveModelApiKey
        : deps.resolveProviderApiKey
          ? () =>
              deps.resolveProviderApiKey?.(effectiveModel.provider) ??
              Promise.resolve(null)
          : async () => null;
    const basePickedModel = context?.modelOverride
      ? undefined
      : deps.pickedModelForActor?.(actor.id, context?.initiator);
    const pickedModel: PickedModel | undefined =
      basePickedModel && context?.effortOverride
        ? async (input) => {
            const base = await basePickedModel(input);
            if (!base) return null;
            if (deps.chooseModel) {
              return deps.chooseModel({
                model: base.model,
                effort: context.effortOverride,
              });
            }
            return { ...base, effort: context.effortOverride };
          }
        : basePickedModel;
    const rawBgTools = deps.backgroundAgentToolsForBot?.(
      actor.id,
      context?.initiator,
      context?.depth,
      { groupId: context?.groupId, checkIn },
    );
    const backgroundAgentTools: BackgroundAgentToolsForRun | undefined =
      rawBgTools
        ? async (botId, input) => {
            // Phase 1 scopes Background Agent dispatch strictly to direct Bot conversations.
            if (context?.groupId) {
              return { tools: [], promptSection: null };
            }
            const resolved = await rawBgTools(botId, input);
            if (!checkIn) return resolved;
            // Proactive check-ins suppress dispatch & cancel while keeping read-only `check_background_agent`.
            const filtered = resolved.tools.filter(
              (tool) =>
                tool.name !== MESSAGE_BACKGROUND_AGENT_TOOL &&
                tool.name !== CANCEL_BACKGROUND_AGENT_TOOL,
            );
            return {
              tools: filtered,
              promptSection:
                filtered.length > 0 ? resolved.promptSection : null,
            };
          }
        : undefined;
    return resolveRuntimeAgents(
      () => Promise.resolve(runnable),
      effectiveModel,
      getApiKeyForRun,
      deps.stallGuard,
      deps.loadToolsForActor?.(actor.id, context?.initiator),
      deps.signRunForActor?.(actor.id, context?.initiator, context?.depth),
      deps.computerGuidance,
      deps.loadVendors,
      checkIn ? undefined : deps.selectionForActor?.(actor.id),
      deps.agentFetch,
      deps.handoffForActor?.(actor.id, context?.initiator, context?.depth),
      onlyAgentId,
      deps.loadInstructionsForActor?.(actor.id),
      context?.initiator,
      deps.loadAttachmentForActor?.(actor.id),
      deps.markAttachmentsSentForActor?.(actor.id),
      acquireForActor,
      deps.loadPersonalMemoryForActor?.(actor.id),
      deps.recordToolLimitRefusalForActor?.(actor.id, context?.initiator),
      context?.holdsTools,
      pickedModel,
      deps.loadAppsForActor?.(actor.id),
      deps.turnToolsForActor?.(actor.id, context?.initiator),
      deps.resolveWebOAuthToken,
      deps.resolveProviderApiKey,
      deps.todoToolForActor?.(actor.id),
      deps.asksEveryStepForActor?.(actor.id),
      deps.onSubagentApprovalSuspendedForActor?.(actor.id),
      !checkIn && context?.initiator?.kind === "person" && !context.groupId
        ? deps.goalToolForActor?.(actor.id)
        : undefined,
      backgroundAgentTools,
    ).then((agents) => {
      const loadName = deps.loadNameForActor;
      if (loadName) {
        for (const registeredAgent of runnable) {
          if (registeredAgent.type !== "built_in") continue;
          agents[registeredAgent.id]?.use(
            new NameContextMiddleware(() => loadName(actor.id)),
          );
        }
      }
      if (deps.productTelemetry)
        for (const agent of Object.values(agents)) {
          agent.use(deps.productTelemetry.middleware(actor.id));
        }
      return agents;
    });
  };

  const resolveAgentsForActor = async (
    actor: AgentActor,
    context?: AgentResolutionContext,
  ) =>
    resolveRegisteredAgents(
      actor,
      await deps.loadAgents(actor),
      undefined,
      context,
    );

  return {
    resolveAgentsForActor,
    async resolveAgentForActor(actor, agentId, context) {
      const registered = await deps.loadAgents(actor);
      if (!registered.some((agent) => agent.id === agentId)) {
        throw new CoworkerUnavailableError(
          `Coworker ${agentId} is unavailable to this user.`,
        );
      }

      const agents = await resolveRegisteredAgents(
        actor,
        registered,
        agentId,
        context,
      );
      const agent = Object.hasOwn(agents, agentId)
        ? agents[agentId]
        : undefined;
      if (!agent) {
        throw new CoworkerUnavailableError(
          `Coworker ${agentId} is unavailable to this user.`,
        );
      }
      return agent;
    },
  };
}
