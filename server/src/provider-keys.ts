/**
 * Backwards-compatible facade for Provider API key Vault management & routes.
 * Canonical modules live under `server/src/providers/{keys,routes}.ts`.
 */

export {
  deleteProviderApiKey,
  normalizeVaultKeyProvider,
  resolveAllProviderKeyStatuses,
  resolvePiProviderKeyStatuses,
  resolveProviderKeyStatus,
  saveProviderApiKey,
  validateProviderApiKey,
} from "./providers/keys";
export {
  createProviderKeyRoutes,
  type ProviderKeyRouteDeps,
} from "./providers/routes";
