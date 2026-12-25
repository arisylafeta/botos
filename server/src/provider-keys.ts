/**
 * Encrypted Vault API key management & HTTP routes for all core and Pi key-first providers
 * (`GET /api/providers/keys`, `PUT /api/providers/keys/:provider`,
 * `DELETE /api/providers/keys/:provider`).
 *
 * Security invariants:
 * - Never returns raw API keys, prefixes, or encrypted envelopes in HTTP responses or audit logs.
 * - Write/delete endpoints require authenticated admin (`requireUser` + `requireAdmin`) AND
 *   explicit CSRF header (`x-botos-chat: 1`) plus `Cache-Control: no-store`.
 * - Keys are stored write-only encrypted via AES-256-GCM in the existing `credentials` table
 *   (`kind = "model"`, `keyId = vaultKeyIdForProvider(provider)`).
 * - Deleting a saved Vault key revokes only the API key row(s) — never OAuth grants — and
 *   cleanly falls back to server environment variables when configured.
 */

import {
  CAPABILITY_PROVIDER_IDS,
  type CapabilityProviderId,
  getPiKeyProviderEntry,
  getProviderEntry,
  isVaultKeyProviderId,
  PI_KEY_PROVIDER_IDS,
  PI_KEY_PROVIDER_REGISTRY,
  type PiProviderKeyStatus,
  PROVIDER_REGISTRY,
  type ProviderKeyMutationResponse,
  type ProviderKeySource,
  type ProviderKeyStatusItem,
  type ProviderKeysStatusResponse,
  type VaultKeyProviderId,
  vaultKeyIdForProvider,
} from "@openbot/shared/provider-registry";
import { Hono, type MiddlewareHandler } from "hono";
import { type AppVariables, requireAdmin } from "./auth/guards";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "./chat/types";
import type {
  CredentialAdminService,
  CredentialStatus,
  ModelKeyName,
} from "./credentials";

const MAX_API_KEY_CHARS = 512;
const CONTROL_CHAR_RE = /\p{C}/u;

const OAUTH_CREDENTIAL_MATCHERS: Partial<
  Record<VaultKeyProviderId, { provider: string; keyId: string }>
> = {
  google: { provider: "google", keyId: "google-oauth" },
  openai: { provider: "openai-codex", keyId: "openai-codex-oauth" },
  anthropic: { provider: "anthropic", keyId: "anthropic-oauth" },
  openrouter: { provider: "openrouter", keyId: "openrouter-oauth" },
};

function hasAnyEnv(
  env: Readonly<Record<string, string | undefined>>,
  names: readonly string[] | undefined,
): boolean {
  if (!names) return false;
  return names.some((name) => Boolean(env[name]?.trim()));
}

/** Validates a plaintext API key before encryption and storage in Vault. */
export function validateProviderApiKey(
  raw: unknown,
): { ok: true; apiKey: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "API key must be a non-empty string." };
  }
  const apiKey = raw.trim();
  if (
    !apiKey ||
    apiKey.length > MAX_API_KEY_CHARS ||
    CONTROL_CHAR_RE.test(apiKey)
  ) {
    return {
      ok: false,
      error: `API key must be 1 to ${MAX_API_KEY_CHARS} printable characters.`,
    };
  }
  return { ok: true, apiKey };
}

function isMatchingVaultApiKey(
  cred: CredentialStatus,
  providerId: VaultKeyProviderId,
  deploymentModelKey?: ModelKeyName,
): boolean {
  if (cred.kind !== "model" || cred.revokedAt !== null) return false;
  if (cred.keyId.endsWith("-oauth")) return false;
  if (cred.provider !== providerId) return false;
  const canonicalKeyId = vaultKeyIdForProvider(providerId);
  return (
    cred.keyId === canonicalKeyId ||
    (deploymentModelKey?.provider === providerId &&
      cred.keyId === deploymentModelKey.keyId)
  );
}

/**
 * Computes safe connection status across all key-first Pi providers.
 * NEVER returns raw API keys, prefixes, or encrypted envelopes.
 */
export function resolvePiProviderKeyStatuses(input: {
  credentials: readonly CredentialStatus[];
  env: Readonly<Record<string, string | undefined>>;
  deploymentModelKey?: ModelKeyName;
}): PiProviderKeyStatus[] {
  const liveModelCreds = input.credentials.filter(
    (cred) => cred.kind === "model" && cred.revokedAt === null,
  );

  return PI_KEY_PROVIDER_IDS.map((id) => {
    const entry = PI_KEY_PROVIDER_REGISTRY[id];
    const oauthMatch = OAUTH_CREDENTIAL_MATCHERS[id];
    const hasOAuthCred = oauthMatch
      ? liveModelCreds.some(
          (cred) =>
            cred.provider === oauthMatch.provider &&
            cred.keyId === oauthMatch.keyId,
        )
      : false;
    const hasVaultKey = liveModelCreds.some((cred) =>
      isMatchingVaultApiKey(cred, id, input.deploymentModelKey),
    );
    const hasEnvKey = hasAnyEnv(input.env, entry.envVars);

    let source: ProviderKeySource = "none";
    if (hasOAuthCred) source = "oauth";
    else if (hasVaultKey) source = "vault";
    else if (hasEnvKey) source = "env";

    return {
      id: entry.id,
      displayName: entry.displayName,
      connected: source !== "none",
      source,
      hasVaultKey,
      hasEnvKey,
      envVar: entry.envVars[0] ?? "",
    };
  });
}

/** Computes safe connection status for one Vault-key-capable provider (core or Pi). */
export function resolveProviderKeyStatus(input: {
  provider: VaultKeyProviderId;
  credentials: readonly CredentialStatus[];
  env: Readonly<Record<string, string | undefined>>;
  deploymentModelKey?: ModelKeyName;
}): ProviderKeyStatusItem {
  const piEntry = getPiKeyProviderEntry(input.provider);
  if (piEntry) {
    const found = resolvePiProviderKeyStatuses({
      credentials: input.credentials,
      env: input.env,
      deploymentModelKey: input.deploymentModelKey,
    }).find((item) => item.id === piEntry.id);
    if (found) return found;
  }

  const coreEntry = PROVIDER_REGISTRY[input.provider as CapabilityProviderId];
  const liveModelCreds = input.credentials.filter(
    (cred) => cred.kind === "model" && cred.revokedAt === null,
  );
  const oauthMatch = OAUTH_CREDENTIAL_MATCHERS[input.provider];
  const hasOAuthCred = oauthMatch
    ? liveModelCreds.some(
        (cred) =>
          cred.provider === oauthMatch.provider &&
          cred.keyId === oauthMatch.keyId,
      )
    : false;
  const hasVaultKey = liveModelCreds.some((cred) =>
    isMatchingVaultApiKey(cred, coreEntry.id, input.deploymentModelKey),
  );
  const hasEnvKey = hasAnyEnv(input.env, coreEntry.envVars.apiKey);

  let source: ProviderKeySource = "none";
  if (hasOAuthCred) source = "oauth";
  else if (hasVaultKey) source = "vault";
  else if (hasEnvKey) source = "env";

  const primaryEnvVar = coreEntry.envVars.apiKey?.[0];
  return {
    id: coreEntry.id,
    displayName: coreEntry.displayName,
    connected: source !== "none",
    source,
    hasVaultKey,
    hasEnvKey,
    ...(primaryEnvVar ? { envVar: primaryEnvVar } : {}),
  };
}

/** Computes safe connection statuses across ALL core + Pi key-first providers. */
export function resolveAllProviderKeyStatuses(input: {
  credentials: readonly CredentialStatus[];
  env: Readonly<Record<string, string | undefined>>;
  deploymentModelKey?: ModelKeyName;
}): ProviderKeyStatusItem[] {
  const core = CAPABILITY_PROVIDER_IDS.map((id) =>
    resolveProviderKeyStatus({
      provider: id,
      credentials: input.credentials,
      env: input.env,
      deploymentModelKey: input.deploymentModelKey,
    }),
  );
  const pi = resolvePiProviderKeyStatuses({
    credentials: input.credentials,
    env: input.env,
    deploymentModelKey: input.deploymentModelKey,
  });
  return [...core, ...pi];
}

/** Normalizes a raw provider path/body parameter into a canonical `VaultKeyProviderId`, or `undefined`. */
export function normalizeVaultKeyProvider(
  raw: string | undefined,
): VaultKeyProviderId | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (isVaultKeyProviderId(normalized)) return normalized;
  const core = getProviderEntry(normalized);
  if (core) return core.id;
  for (const id of PI_KEY_PROVIDER_IDS) {
    const entry = PI_KEY_PROVIDER_REGISTRY[id];
    if (entry.aliases?.includes(normalized)) return id;
  }
  return undefined;
}

/** Encrypts and saves (or atomically rotates) a provider API key in Vault. */
export async function saveProviderApiKey(input: {
  credentialService: CredentialAdminService;
  provider: VaultKeyProviderId;
  apiKey: string;
  actorUserId?: string;
}): Promise<void> {
  await input.credentialService.create({
    kind: "model",
    provider: input.provider,
    keyId: vaultKeyIdForProvider(input.provider),
    metadata: { source: "ai_models_settings" },
    plaintext: input.apiKey,
    actorUserId: input.actorUserId,
  });
}

/**
 * Revokes all live Vault API key credentials for `provider` without touching OAuth credentials.
 * Returns `true` if at least one live Vault API key was revoked.
 */
export async function deleteProviderApiKey(input: {
  credentialService: CredentialAdminService;
  provider: VaultKeyProviderId;
  actorUserId?: string;
}): Promise<boolean> {
  const all = await input.credentialService.list();
  const matching = all.filter((cred) =>
    isMatchingVaultApiKey(
      cred,
      input.provider,
      input.credentialService.modelKey,
    ),
  );
  if (matching.length === 0) return false;
  for (const cred of matching) {
    await input.credentialService.revoke(cred.id, input.actorUserId);
  }
  return true;
}

export type ProviderKeyRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  credentialService?: CredentialAdminService;
  env?: Readonly<Record<string, string | undefined>>;
  /** Called after a provider API key is saved or removed so the model catalogue refreshes promptly. */
  onProviderKeyChanged?: () => void;
};

export function createProviderKeyRoutes(deps: ProviderKeyRouteDeps) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const env = deps.env ?? process.env;

  routes.get("/api/providers/keys", deps.requireUser, async (context) => {
    context.header("Cache-Control", "no-store");
    const credentials = deps.credentialService
      ? await deps.credentialService.list()
      : [];
    const response: ProviderKeysStatusResponse = {
      providers: resolveAllProviderKeyStatuses({
        credentials,
        env,
        deploymentModelKey: deps.credentialService?.modelKey,
      }),
      canEdit: context.var.actor.role === "admin",
    };
    return context.json(response);
  });

  routes.put(
    "/api/providers/keys/:provider",
    deps.requireUser,
    async (context) => {
      context.header("Cache-Control", "no-store");
      const denied = requireAdmin(context);
      if (denied) return denied;

      if (context.req.header(CHAT_CSRF_HEADER) !== CHAT_CSRF_VALUE) {
        return context.json(
          { error: "Missing required CSRF protection header." },
          403,
        );
      }

      if (!deps.credentialService) {
        return context.json(
          { error: "Credential storage is not configured." },
          503,
        );
      }

      const provider = normalizeVaultKeyProvider(context.req.param("provider"));
      if (!provider) {
        return context.json({ error: "Unsupported model provider." }, 404);
      }

      const body = (await context.req.json().catch(() => null)) as {
        apiKey?: unknown;
      } | null;
      const checked = validateProviderApiKey(body?.apiKey);
      if (!checked.ok) {
        return context.json({ error: checked.error }, 400);
      }

      await saveProviderApiKey({
        credentialService: deps.credentialService,
        provider,
        apiKey: checked.apiKey,
        actorUserId: context.var.actor.id,
      });
      deps.onProviderKeyChanged?.();

      const credentials = await deps.credentialService.list();
      const response: ProviderKeyMutationResponse = {
        provider: resolveProviderKeyStatus({
          provider,
          credentials,
          env,
          deploymentModelKey: deps.credentialService.modelKey,
        }),
      };
      return context.json(response);
    },
  );

  routes.delete(
    "/api/providers/keys/:provider",
    deps.requireUser,
    async (context) => {
      context.header("Cache-Control", "no-store");
      const denied = requireAdmin(context);
      if (denied) return denied;

      if (context.req.header(CHAT_CSRF_HEADER) !== CHAT_CSRF_VALUE) {
        return context.json(
          { error: "Missing required CSRF protection header." },
          403,
        );
      }

      if (!deps.credentialService) {
        return context.json(
          { error: "Credential storage is not configured." },
          503,
        );
      }

      const provider = normalizeVaultKeyProvider(context.req.param("provider"));
      if (!provider) {
        return context.json({ error: "Unsupported model provider." }, 404);
      }

      const removed = await deleteProviderApiKey({
        credentialService: deps.credentialService,
        provider,
        actorUserId: context.var.actor.id,
      });
      if (removed) {
        deps.onProviderKeyChanged?.();
      }

      const credentials = await deps.credentialService.list();
      const response: ProviderKeyMutationResponse = {
        provider: resolveProviderKeyStatus({
          provider,
          credentials,
          env,
          deploymentModelKey: deps.credentialService.modelKey,
        }),
        removed,
      };
      return context.json(response);
    },
  );

  return routes;
}
