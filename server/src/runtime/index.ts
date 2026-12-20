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
  type PiProviderAuthInput,
  PiProviderAuthError,
  type PiProviderId,
  parseProviderAndModel,
  type ResolvedPiRuntimeConfig,
  type ResolveOAuthApiKeyFn,
  resolvePiModel,
  resolvePiProviderAuth,
} from "./provider-auth";

export {
  defaultPiModelFor,
  normalizePiProvider,
  omitDisabledThinking,
  parseProviderAndModel,
  PiAgUiAgent,
  PiProviderAuthError,
  resolvePiModel,
  resolvePiProviderAuth,
};

export type {
  PiAgUiAgentHooks,
  PiAgUiAgentOptions,
  PiAuthMethod,
  PiProviderAuthInput,
  PiProviderId,
  PiRuntimeTool,
  PiToolExecutionContext,
  ResolvedPiRuntimeConfig,
  ResolveOAuthApiKeyFn,
};

/**
 * Factory creating a configured `PiAgUiAgent` instance for BotOS's native Pi → AG-UI runtime.
 */
export function createPiRuntimeAgent(
  options: PiAgUiAgentOptions = {},
): PiAgUiAgent {
  return new PiAgUiAgent(options);
}
