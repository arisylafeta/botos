/**
 * Backwards-compatible facade for Web-native Model Provider OAuth + Pi OAuth Relay Pipe.
 * Canonical modules live under `server/src/providers/{oauth-kit,google-oauth,web-types,web-relay,web-providers,routes}.ts`.
 */

export {
  GOOGLE_WEB_OAUTH_SCOPES,
  hasRequiredGoogleGeminiScope,
} from "./providers/google-oauth";
export { pkceChallengeS256 } from "./providers/oauth-kit";
export {
  createWebProviderOAuthRoutes,
  type WebProviderOAuthRouteDeps,
} from "./providers/routes";
export {
  createWebProviderOAuthService,
  type WebProviderOAuthService,
} from "./providers/web-providers";
export {
  type GetPiOAuthProviderFn,
  isPiRelayProviderId,
  isWebOAuthProviderId,
  PI_RELAY_PROVIDER_IDS,
  type PiRelayProviderId,
  PROVIDER_OAUTH_BROADCAST_CHANNEL,
  PROVIDER_OAUTH_COMPLETE_MESSAGE_TYPE,
  type RelaySessionSnapshot,
  type RelaySessionStatus,
  type ResolvedWebOAuthToken,
  renderProviderOAuthPopupHtml,
  type StartAuthorizationResult,
  type StoredWebOAuthSecret,
  validateEnterpriseDomain,
  validateHttpsAuthorizationUrl,
  WEB_OAUTH_PROVIDER_IDS,
  WEB_OAUTH_PROVIDERS,
  type WebOAuthClientConfig,
  type WebOAuthFlowKind,
  type WebOAuthProviderId,
  type WebOAuthProviderMetadata,
  type WebOAuthProviderStatus,
  type WebOAuthStatusResponse,
  WebProviderOAuthError,
  type WebProviderOAuthServiceOptions,
  type WebProviderOAuthVault,
  webOAuthCredentialKeyId,
} from "./providers/web-types";
