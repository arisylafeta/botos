import { buildPluginStoreFacade } from "./repos/facade";
import type { PluginStoreOptions } from "./repos/types";

export type { CatalogueEntry } from "./catalogue";
export type { BrokeredAccountRecord } from "./repos/accounts-repo";
export {
  connectionSiblings,
  deploymentFaultSentence,
  exchangeRefreshTokenOverHttp,
  isDeploymentFault,
  refFromToolName,
  toolNameFor,
  unlistedAdvertisedTools,
} from "./repos/tool-helpers";
export {
  type AccessToken,
  BROKERED_PROBE_OUTCOMES,
  type BrokeredDisconnectReason,
  type BrokeredProbe,
  CatalogueEntryUnknownError,
  type ConnectionFootprint,
  CustomServerRefusedError,
  type GrantedPlugins,
  INVALID_CLIENT,
  type OAuthClient,
  OAuthClientReadError,
  type PendingAuthorization,
  type PluginDecision,
  PluginInvariantError,
  type PluginKind,
  PluginRefusedError,
  type PluginStoreOptions,
  type ServerAddress,
  type ServerRecord,
  type SkillActor,
  SkillOwnershipConflictError,
  type SkillRecord,
  TokenRefusedError,
  type ToolRecord,
  type WithdrawnGrant,
} from "./repos/types";

/** Thin compat facade over explicit constructor-injected repos in `./repos/`. */
export function createPluginStore(options: PluginStoreOptions) {
  return buildPluginStoreFacade(options);
}

export type PluginStore = ReturnType<typeof createPluginStore>;
