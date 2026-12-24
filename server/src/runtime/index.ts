import {
  createGoogleOAuthStreamFn,
  isGoogleOAuthBearerModel,
  type ResolveFreshGoogleOAuthHeaderFn,
  streamGoogleOAuth,
} from "./google-oauth-stream";
import {
  PiAgUiAgent,
  type PiAgUiAgentHooks,
  type PiAgUiAgentOptions,
  type PiRuntimeTool,
  type PiToolExecutionContext,
} from "./pi-agent";
import {
  defaultPiModelFor,
  normalizePiProvider,
  omitDisabledThinking,
  type PiAuthMethod,
  PiProviderAuthError,
  type PiProviderAuthInput,
  type PiProviderId,
  parseProviderAndModel,
  type ResolvedPiRuntimeConfig,
  type ResolvedWebOAuthProviderToken,
  type ResolveOAuthApiKeyFn,
  type ResolveWebOAuthTokenFn,
  resolvePiModel,
  resolvePiProviderAuth,
  type WebOAuthRuntimeProviderId,
} from "./provider-auth";

export {
  createStartBotGoalTool,
  START_BOT_GOAL_GUIDANCE,
  START_BOT_GOAL_TOOL,
  type StartBotGoalToolInput,
  StartBotGoalToolInputSchema,
} from "./goal-tool";
export {
  type CreateDelegateSubagentToolOptions,
  createDelegateSubagentTool,
  DELEGATE_SUBAGENT_TOOL,
  type DelegateSubagentInput,
  DelegateSubagentInputSchema,
  type DelegateSubagentResult,
  filterToolsForSubagent,
  isAllowedWorkerTool,
  isReadOnlyTool,
  MAX_CONCURRENT_SUBAGENTS,
  MAX_SUBAGENT_CALLS_PER_TURN,
  SUBAGENT_DELEGATION_GUIDANCE,
  type SubagentToolTraceEntry,
  truncateHeadTail,
  validateJsonAgainstSchema,
} from "./subagent-tool";
export {
  createTodoListTool,
  TODO_LIST_GUIDANCE,
  TODO_LIST_TOOL,
} from "./todo-tool";
export type {
  PiAgUiAgentHooks,
  PiAgUiAgentOptions,
  PiAuthMethod,
  PiProviderAuthInput,
  PiProviderId,
  PiRuntimeTool,
  PiToolExecutionContext,
  ResolvedPiRuntimeConfig,
  ResolvedWebOAuthProviderToken,
  ResolveFreshGoogleOAuthHeaderFn,
  ResolveOAuthApiKeyFn,
  ResolveWebOAuthTokenFn,
  WebOAuthRuntimeProviderId,
};
export {
  createGoogleOAuthStreamFn,
  defaultPiModelFor,
  isGoogleOAuthBearerModel,
  normalizePiProvider,
  omitDisabledThinking,
  PiAgUiAgent,
  PiProviderAuthError,
  parseProviderAndModel,
  resolvePiModel,
  resolvePiProviderAuth,
  streamGoogleOAuth,
};

/**
 * Factory creating a configured `PiAgUiAgent` instance for BotOS's native Pi → AG-UI runtime.
 */
export function createPiRuntimeAgent(
  options: PiAgUiAgentOptions = {},
): PiAgUiAgent {
  return new PiAgUiAgent(options);
}
