/**
 * Encrypted Vault secret reader and serialized token refresh engine for Web Provider OAuth
 * (`google`, `openrouter`, `github-copilot`, `openai-codex`, `anthropic`).
 */

import {
  getModels,
  type OAuthCredentials,
  type OAuthProviderInterface,
} from "@mariozechner/pi-ai";
import { exchangeGoogleToken, resolveGoogleOAuthClient } from "./google-oauth";
import type { OAuthKit } from "./oauth-kit";
import { decryptSecret, encryptSecret } from "./vault-crypto";
import {
  DEFAULT_ORG_ID,
  type GetPiOAuthProviderFn,
  type ResolvedWebOAuthToken,
  SAFE_REFRESH_FAILED_MESSAGE,
  type StoredWebOAuthSecret,
  storedSecretSchema,
  WEB_OAUTH_PROVIDERS,
  type WebOAuthProviderId,
  WebProviderOAuthError,
  type WebProviderOAuthVault,
  webOAuthCredentialKeyId,
} from "./web-types";

const REFRESH_LEEWAY_MS = 120_000;

function resolveCopilotBaseUrl(
  piProvider: OAuthProviderInterface,
  credentials: OAuthCredentials,
): string | undefined {
  if (!piProvider.modifyModels) return undefined;
  try {
    const firstModel = getModels("github-copilot")[0];
    if (!firstModel) return undefined;
    const modified = piProvider.modifyModels([firstModel], credentials);
    return modified[0]?.baseUrl;
  } catch {
    return undefined;
  }
}

export function createWebOAuthTokenResolver(deps: {
  encryptionKey: string;
  vault: WebProviderOAuthVault;
  env: Readonly<Record<string, string | undefined>>;
  kit: OAuthKit;
  now: () => number;
  resolvePiProvider: GetPiOAuthProviderFn;
}) {
  async function readLiveSecret(
    provider: WebOAuthProviderId,
  ): Promise<{ id: string; secret: StoredWebOAuthSecret } | null> {
    const keyId = webOAuthCredentialKeyId(provider);
    const live = await deps.vault.findLiveByKey({
      kind: "model",
      provider,
      keyId,
    });
    if (!live) return null;
    const raw = await deps.vault.readSecret(live.id);
    if (!raw || raw.revokedAt) return null;
    const decrypted = await decryptSecret(
      deps.encryptionKey,
      raw.encryptedValue,
    );
    const parsed = storedSecretSchema.parse(JSON.parse(decrypted));
    if (parsed.provider !== provider) return null;
    return { id: live.id, secret: parsed };
  }

  async function resolvePiOAuthToken(
    provider: WebOAuthProviderId,
    secret: Extract<StoredWebOAuthSecret, { kind: "pi_oauth" }>,
    lockKey: string,
    forceRefresh: boolean,
  ): Promise<ResolvedWebOAuthToken | null> {
    const piProvider = deps.resolvePiProvider(secret.provider);
    if (!piProvider) {
      throw new WebProviderOAuthError(
        `${WEB_OAUTH_PROVIDERS[secret.provider].displayName} OAuth provider is unavailable.`,
        503,
      );
    }
    const creds = secret.credentials as OAuthCredentials;
    const toToken = (c: OAuthCredentials): ResolvedWebOAuthToken => {
      const baseUrl =
        secret.provider === "github-copilot"
          ? resolveCopilotBaseUrl(piProvider, c)
          : undefined;
      return {
        accessToken: piProvider.getApiKey(c),
        expiresAt: c.expires,
        ...(baseUrl ? { baseUrl } : {}),
      };
    };
    if (!forceRefresh && creds.expires > deps.now() + REFRESH_LEEWAY_MS) {
      return toToken(creds);
    }
    const previousAccess = creds.access;
    return deps.kit.withRefreshLock(lockKey, async () => {
      const latest = await readLiveSecret(provider);
      if (!latest || !("kind" in latest.secret)) return null;
      const latestCreds = latest.secret.credentials as OAuthCredentials;
      if (
        (!forceRefresh &&
          latestCreds.expires > deps.now() + REFRESH_LEEWAY_MS) ||
        (forceRefresh &&
          latestCreds.access !== previousAccess &&
          latestCreds.expires > deps.now() + REFRESH_LEEWAY_MS)
      ) {
        return toToken(latestCreds);
      }
      let refreshed: OAuthCredentials;
      try {
        refreshed = await piProvider.refreshToken(latestCreds);
      } catch {
        throw new WebProviderOAuthError(SAFE_REFRESH_FAILED_MESSAGE, 401);
      }
      const nextSecret: StoredWebOAuthSecret = {
        version: 2,
        kind: "pi_oauth",
        provider: latest.secret.provider,
        credentials: refreshed,
        updatedAt: deps.now(),
      };
      await deps.vault.updateSecret(
        latest.id,
        await encryptSecret(deps.encryptionKey, JSON.stringify(nextSecret)),
      );
      return toToken(refreshed);
    });
  }

  async function resolveGoogleToken(
    secret: Extract<StoredWebOAuthSecret, { provider: "google" }>,
    lockKey: string,
    forceRefresh: boolean,
  ): Promise<ResolvedWebOAuthToken | null> {
    const configuredQuotaProject = resolveGoogleOAuthClient(
      deps.env,
    )?.quotaProject;
    const toGoogleToken = (
      s: Extract<StoredWebOAuthSecret, { provider: "google" }>,
    ): ResolvedWebOAuthToken => {
      const qp = s.quotaProject ?? configuredQuotaProject;
      return {
        accessToken: s.accessToken,
        expiresAt: s.expiresAt,
        ...(s.email ? { email: s.email } : {}),
        ...(qp ? { quotaProject: qp } : {}),
      };
    };
    if (!forceRefresh && secret.expiresAt > deps.now() + REFRESH_LEEWAY_MS) {
      return toGoogleToken(secret);
    }
    const previousAccessToken = secret.accessToken;
    return deps.kit.withRefreshLock(lockKey, async () => {
      const latest = await readLiveSecret("google");
      if (latest?.secret.provider !== "google") return null;
      if (
        (!forceRefresh &&
          latest.secret.expiresAt > deps.now() + REFRESH_LEEWAY_MS) ||
        (forceRefresh &&
          latest.secret.accessToken !== previousAccessToken &&
          latest.secret.expiresAt > deps.now() + REFRESH_LEEWAY_MS)
      ) {
        return toGoogleToken(latest.secret);
      }
      const client = resolveGoogleOAuthClient(deps.env);
      if (!client) {
        throw new WebProviderOAuthError(
          "Google Gemini OAuth client is not configured for token refresh.",
          503,
        );
      }
      const refreshed = await exchangeGoogleToken(
        deps.kit,
        new URLSearchParams({
          grant_type: "refresh_token",
          client_id: latest.secret.clientId || client.clientId,
          client_secret: client.clientSecret,
          refresh_token: latest.secret.refreshToken,
        }),
      );
      if (!refreshed.ok) {
        if (refreshed.kind === "token_type") {
          throw new WebProviderOAuthError(
            "Google returned an unsupported token type.",
            502,
          );
        }
        throw new WebProviderOAuthError(
          "Google Gemini refused token refresh. Please reconnect in Settings.",
          401,
        );
      }
      const nextQuotaProject =
        latest.secret.quotaProject ?? client.quotaProject;
      const nextSecret: StoredWebOAuthSecret = {
        ...latest.secret,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? latest.secret.refreshToken,
        expiresAt: deps.now() + (refreshed.expiresIn ?? 3600) * 1000,
        ...(refreshed.scope ? { scope: refreshed.scope } : {}),
        ...(nextQuotaProject ? { quotaProject: nextQuotaProject } : {}),
      };
      await deps.vault.updateSecret(
        latest.id,
        await encryptSecret(deps.encryptionKey, JSON.stringify(nextSecret)),
      );
      return toGoogleToken(nextSecret);
    });
  }

  async function resolveAccessToken(
    provider: WebOAuthProviderId,
    resolveOptions?: { forceRefresh?: boolean; organizationId?: string },
  ): Promise<ResolvedWebOAuthToken | null> {
    const live = await readLiveSecret(provider);
    if (!live) return null;
    const { secret } = live;
    if (secret.provider === "openrouter") {
      return { accessToken: secret.apiKey };
    }
    const lockKey = `${resolveOptions?.organizationId ?? DEFAULT_ORG_ID}:${provider}`;
    const force = resolveOptions?.forceRefresh === true;
    if ("kind" in secret && secret.kind === "pi_oauth") {
      return resolvePiOAuthToken(provider, secret, lockKey, force);
    }
    if (secret.provider === "google") {
      return resolveGoogleToken(secret, lockKey, force);
    }
    return null;
  }

  return { readLiveSecret, resolveAccessToken };
}
