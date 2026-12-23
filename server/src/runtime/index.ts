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
