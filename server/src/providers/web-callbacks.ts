/**
 * Redirect callback token exchanges for Google Gemini and OpenRouter PKCE flows.
 */

import {
  exchangeGoogleToken,
  extractEmailFromIdToken,
  fetchGoogleUserEmail,
  GOOGLE_WEB_OAUTH_SCOPES,
  hasRequiredGoogleGeminiScope,
  resolveGoogleOAuthClient,
} from "./google-oauth";
import {
  type OAuthKit,
  OAuthTokenExchangeError,
  SafeFetchRefusedError,
} from "./oauth-kit";
import type { CredentialAdminService } from "./vault-crypto";
import {
  type StoredWebOAuthSecret,
  WEB_OAUTH_PROVIDERS,
  type WebOAuthProviderId,
} from "./web-types";

const OPENROUTER_KEYS_URL = "https://openrouter.ai/api/v1/auth/keys";

export type CallbackOutcome =
  | {
      ok: true;
      provider: WebOAuthProviderId;
      email?: string;
      expiresAt?: string;
    }
  | { ok: false; status: number; error: string };

export async function completeOpenRouterCallback(deps: {
  kit: OAuthKit;
  credentialService: CredentialAdminService;
  now: () => number;
  onCredentialChanged?: (provider: WebOAuthProviderId) => void;
  code: string;
  codeVerifier: string;
  actorId: string;
}): Promise<CallbackOutcome> {
  try {
    const exchanged = await deps.kit.exchangeToken({
      tokenUrl: OPENROUTER_KEYS_URL,
      contentType: "json",
      body: {
        code: deps.code,
        code_verifier: deps.codeVerifier,
        code_challenge_method: "S256",
      },
    });
    if (!exchanged.apiKey) {
      return {
        ok: false,
        status: 502,
        error: "OpenRouter returned an unexpected key response.",
      };
    }
    const secret: StoredWebOAuthSecret = {
      version: 1,
      provider: "openrouter",
      apiKey: exchanged.apiKey,
      createdAt: deps.now(),
    };
    await deps.credentialService.create({
      kind: "model",
      provider: "openrouter",
      keyId: WEB_OAUTH_PROVIDERS.openrouter.credentialKeyId,
      metadata: { source: "web_oauth", authType: "oauth" },
      plaintext: JSON.stringify(secret),
      actorUserId: deps.actorId,
    });
    deps.onCredentialChanged?.("openrouter");
    return { ok: true, provider: "openrouter" };
  } catch (err) {
    if (err instanceof OAuthTokenExchangeError) {
      const msg =
        err.code === "http"
          ? "OpenRouter rejected the authorization code."
          : err.code === "parse"
            ? "OpenRouter returned an unexpected key response."
            : "Could not reach OpenRouter to finish authorization.";
      return { ok: false, status: 502, error: msg };
    }
    if (err instanceof SafeFetchRefusedError) {
      return {
        ok: false,
        status: 502,
        error: "Could not reach OpenRouter to finish authorization.",
      };
    }
    throw err;
  }
}

export async function completeGoogleCallback(deps: {
  kit: OAuthKit;
  env: Readonly<Record<string, string | undefined>>;
  credentialService: CredentialAdminService;
  readLiveSecret: (
    provider: WebOAuthProviderId,
  ) => Promise<{ id: string; secret: StoredWebOAuthSecret } | null>;
  now: () => number;
  onCredentialChanged?: (provider: WebOAuthProviderId) => void;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  actorId: string;
}): Promise<CallbackOutcome> {
  const client = resolveGoogleOAuthClient(deps.env);
  if (!client) {
    return {
      ok: false,
      status: 503,
      error: "Google Gemini OAuth is not configured on this server.",
    };
  }
  const exchanged = await exchangeGoogleToken(
    deps.kit,
    new URLSearchParams({
      grant_type: "authorization_code",
      code: deps.code,
      code_verifier: deps.codeVerifier,
      redirect_uri: deps.redirectUri,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    }),
  );
  if (!exchanged.ok) {
    const msgByKind = {
      network: "Could not reach Google to finish authorization.",
      http: "Google rejected the authorization code.",
      parse: "Google returned an unexpected token response.",
      token_type: "Google returned an unsupported token type.",
    } as const;
    return { ok: false, status: 502, error: msgByKind[exchanged.kind] };
  }

  let refreshToken = exchanged.refreshToken;
  if (!refreshToken) {
    try {
      const existing = await deps.readLiveSecret("google");
      if (existing?.secret.provider === "google") {
        refreshToken = existing.secret.refreshToken;
      }
    } catch {
      // Handled below.
    }
  }
  if (!refreshToken) {
    return {
      ok: false,
      status: 502,
      error:
        "Google did not return a refresh token. Please revoke prior access and try again.",
    };
  }
  if (
    exchanged.scope !== undefined &&
    !hasRequiredGoogleGeminiScope(exchanged.scope)
  ) {
    return {
      ok: false,
      status: 400,
      error:
        "Google authorization did not grant Gemini API access. Please reconnect and approve the requested permissions.",
    };
  }

  const email =
    extractEmailFromIdToken(exchanged.idToken) ??
    (await fetchGoogleUserEmail(deps.kit, exchanged.accessToken));
  const expiresAt = deps.now() + (exchanged.expiresIn ?? 3600) * 1000;
  const scope = exchanged.scope ?? GOOGLE_WEB_OAUTH_SCOPES.join(" ");
  const secret: StoredWebOAuthSecret = {
    version: 1,
    provider: "google",
    accessToken: exchanged.accessToken,
    refreshToken,
    expiresAt,
    scope,
    ...(email ? { email } : {}),
    clientId: client.clientId,
    ...(client.quotaProject ? { quotaProject: client.quotaProject } : {}),
  };
  const expiresAtIso = new Date(expiresAt).toISOString();
  await deps.credentialService.create({
    kind: "model",
    provider: "google",
    keyId: WEB_OAUTH_PROVIDERS.google.credentialKeyId,
    metadata: {
      source: "web_oauth",
      authType: "oauth",
      ...(email ? { email } : {}),
      expiresAt: expiresAtIso,
      scope,
      ...(client.quotaProject ? { quotaProject: client.quotaProject } : {}),
    },
    plaintext: JSON.stringify(secret),
    actorUserId: deps.actorId,
  });
  deps.onCredentialChanged?.("google");
  return {
    ok: true,
    provider: "google",
    ...(email ? { email } : {}),
    expiresAt: expiresAtIso,
  };
}
