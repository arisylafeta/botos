import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import type { BackgroundAgentRow } from "../db/schema";
import type { BgSessionSummaryDto } from "./runtime/types";
import { executeDispatchAction } from "./tools/dispatch-action";
import {
  executeCancelAction,
  executeCheckAction,
} from "./tools/manage-actions";
import { formatBgAgentsPrompt } from "./tools/prompt";
import {
  type AddressedBackgroundAgent,
  type BgPrivateShareGate,
  CANCEL_BACKGROUND_AGENT_TOOL,
  CancelBackgroundAgentSchema,
  CHECK_BACKGROUND_AGENT_TOOL,
  CheckBackgroundAgentSchema,
  type CreateBackgroundAgentToolsOptions,
  MESSAGE_BACKGROUND_AGENT_TOOL,
  MessageBackgroundAgentSchema,
  narrowMessageAgentSchema,
  resolveAddressedBackgroundAgent,
} from "./tools/schemas";

export {
  type AddressedBackgroundAgent,
  type BgPrivateShareGate,
  CANCEL_BACKGROUND_AGENT_TOOL,
  CancelBackgroundAgentSchema,
  CHECK_BACKGROUND_AGENT_TOOL,
  CheckBackgroundAgentSchema,
  type CreateBackgroundAgentToolsOptions,
  formatBgAgentsPrompt as buildBackgroundAgentsPromptSection,
  MESSAGE_BACKGROUND_AGENT_TOOL,
  MessageBackgroundAgentSchema,
  resolveAddressedBackgroundAgent,
};

export type ResolvedBackgroundAgentTools = {
  tools: GrantedTool[];
  promptSection: string | null;
  reachableAgents: BackgroundAgentRow[];
  openSessions: BgSessionSummaryDto[];
};

const emptyResult = (): ResolvedBackgroundAgentTools => ({
  tools: [],
  promptSection: null,
  reachableAgents: [],
  openSessions: [],
});

/**
 * Builds the 0..3 reserved Background Agent Bot tools + `<background_agents>` prompt section
 * for a single Bot turn. Never exposes any `approve_background_agent_permission` tool.
 */
export async function createBackgroundAgentToolsForRun(
  options: CreateBackgroundAgentToolsOptions,
): Promise<ResolvedBackgroundAgentTools> {
  const {
    runtime,
    actor,
    botId,
    threadId,
    depth,
    maxDepth = 3,
    maxPerRun = 5,
    suppressMutations = false,
    isMultiBotGroup = false,
  } = options;

  // Phase 1 scopes Background Agent dispatch strictly to direct Bot conversations.
  if (isMultiBotGroup) return emptyResult();

  const [reachableAgents, openSessions] = await Promise.all([
    runtime.listReachableAgentsForBot(actor, botId),
    runtime.listSessions(actor, {
      botId,
      threadId,
      openOnly: true,
      ownerOnly: true,
      limit: 20,
    }),
  ]);

  if (reachableAgents.length === 0 && openSessions.length === 0) {
    return emptyResult();
  }

  const tools: GrantedTool[] = [];
  const canDispatch =
    !suppressMutations &&
    reachableAgents.length > 0 &&
    depth < maxDepth &&
    maxPerRun > 0;

  if (canDispatch) {
    const dispatchCtx = { ...options, maxDepth, maxPerRun, reachableAgents };
    tools.push({
      name: MESSAGE_BACKGROUND_AGENT_TOOL,
      ref: `bg_agent/${MESSAGE_BACKGROUND_AGENT_TOOL}`,
      description:
        "Dispatch work to a connected Background Agent (starting a new isolated session/worktree) or reply/steer/fork an existing session. " +
        "Returns immediately while the Background Agent runs asynchronously; do not fabricate its results before it reports back.",
      parameters: narrowMessageAgentSchema(reachableAgents),
      execute: (rawArgs: unknown) =>
        executeDispatchAction(dispatchCtx, rawArgs),
    });
  }

  tools.push({
    name: CHECK_BACKGROUND_AGENT_TOOL,
    ref: `bg_agent/${CHECK_BACKGROUND_AGENT_TOOL}`,
    reads: true,
    description:
      "Read-only status check for Background Agent sessions: returns independent git ground-truth diff stats, exact USD spend, pending questions/permissions, and recent messages wrapped as untrusted data.",
    parameters: CheckBackgroundAgentSchema,
    execute: (rawArgs: unknown) => executeCheckAction(options, rawArgs),
  });

  if (!suppressMutations) {
    tools.push({
      name: CANCEL_BACKGROUND_AGENT_TOOL,
      ref: `bg_agent/${CANCEL_BACKGROUND_AGENT_TOOL}`,
      description:
        "Immediately cancel an active Background Agent session, revoking its callback credentials and halting execution.",
      parameters: CancelBackgroundAgentSchema,
      execute: (rawArgs: unknown) => executeCancelAction(options, rawArgs),
    });
  }

  return {
    tools,
    promptSection:
      tools.length > 0
        ? formatBgAgentsPrompt({
            agents: reachableAgents,
            openSessions,
            canDispatch,
          })
        : null,
    reachableAgents,
    openSessions,
  };
}
