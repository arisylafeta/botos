/**
 * Unified Web-native Model Provider OAuth + Pi OAuth Relay service.
 * Composes `OAuthKit`, `google-oauth.ts`, `web-callbacks.ts`, `web-relay.ts`, and `web-refresh.ts`.
 */

import { getOAuthProvider } from "@mariozechner/pi-ai/oauth";
import {
  buildGoogleAuthorizeUrl,
  resolveGoogleOAuthClient,
  revokeGoogleToken,
} from "./google-oauth";
import {
  createOAuthKit,
  createOpaqueToken,
  OAuthStateError,
} from "./oauth-kit";
import {
  type CallbackOutcome,
  completeGoogleCallback,
  completeOpenRouterCallback,
} from "./web-callbacks";
import { createWebOAuthTokenResolver } from "./web-refresh";
import { createRelaySessionManager } from "./web-relay";
import {
  DEFAULT_ORG_ID,
  type GetPiOAuthProviderFn,
  type StartAuthorizationResult,
  WEB_OAUTH_PROVIDER_IDS,
  WEB_OAUTH_PROVIDERS,
  type WebOAuthProviderId,
  type WebOAuthProviderStatus,
  type WebOAuthStatusResponse,
  WebProviderOAuthError,
  type WebProviderOAuthServiceOptions,
} from "./web-types";

const STATE_TTL_MS = 10 * 60_000;
const MAX_PENDING_STATES = 500;
const OPENROUTER_AUTHORIZE_URL = "https://openrouter.ai/auth";

export function createWebProviderOAuthService(
  options: WebProviderOAuthServiceOptions,
) {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const resolvePiProvider: GetPiOAuthProviderFn =
    options.getPiOAuthProvider ?? getOAuthProvider;
  const kit = createOAuthKit({
    encryptionKey: options.encryptionKey,
    ...(options.fetch ? { fetchImpl: options.fetch as typeof fetch } : {}),
    now,
  });

  const pendingNonces = new Map<string, number>();
  const relay = createRelaySessionManager({
    resolvePiProvider,
    credentialService: options.credentialService,
    now,
    onCredentialChanged: options.onCredentialChanged,
  });
  const tokens = createWebOAuthTokenResolver({
    encryptionKey: options.encryptionKey,
    vault: options.vault,
    env,
    kit,
    now,
    resolvePiProvider,
  });

  const normalizedPublicUrl = options.publicUrl?.trim().replace(/\/+$/, "");
  const fallbackSettingsUrl = `${(options.appUrl ?? "").trim().replace(/\/+$/, "")}/settings/models`;

  function redirectUriFor(provider: "google" | "openrouter"): string | null {
    if (!normalizedPublicUrl) return null;
    return `${normalizedPublicUrl}/api/providers/oauth/${provider}/callback`;
  }

  function recordPendingNonce(nonce: string, expiresAt: number): void {
    const current = now();
    for (const [key, exp] of pendingNonces) {
      if (exp <= current) pendingNonces.delete(key);
    }
    while (pendingNonces.size >= MAX_PENDING_STATES) {
      const oldest = pendingNonces.keys().next().value;
      if (!oldest) break;
      pendingNonces.delete(oldest);
    }
    pendingNonces.set(nonce, expiresAt);
  }

  function isProviderAvailable(providerId: WebOAuthProviderId): boolean {
    if (providerId === "google") {
      return Boolean(resolveGoogleOAuthClient(env) && redirectUriFor("google"));
    }
    if (providerId === "openrouter") {
      return Boolean(redirectUriFor("openrouter"));
    }
    return Boolean(resolvePiProvider(providerId));
  }

  async function getStatus(): Promise<WebOAuthStatusResponse> {
    const credentials = await options.vault.list();
    const providers = {} as Record<WebOAuthProviderId, WebOAuthProviderStatus>;

    for (const providerId of WEB_OAUTH_PROVIDER_IDS) {
      const meta = WEB_OAUTH_PROVIDERS[providerId];
      const available = isProviderAvailable(providerId);
      const liveMeta = credentials.find(
        (cred) =>
          cred.kind === "model" &&
          cred.provider === providerId &&
          cred.keyId === meta.credentialKeyId &&
          cred.revokedAt === null,
      );
      if (!liveMeta) {
        providers[providerId] = {
          flow: meta.flow,
          available,
          connected: false,
        };
        continue;
      }

      let email =
        typeof liveMeta.metadata.email === "string"
          ? liveMeta.metadata.email
          : undefined;
      let expiresAt =
        typeof liveMeta.metadata.expiresAt === "string"
          ? liveMeta.metadata.expiresAt
          : undefined;
      let quotaProject =
        typeof liveMeta.metadata.quotaProject === "string"
          ? liveMeta.metadata.quotaProject
          : undefined;

      try {
        const live = await tokens.readLiveSecret(providerId);
        if (live) {
          if (live.secret.provider === "google") {
            email = live.secret.email ?? email;
            expiresAt = new Date(live.secret.expiresAt).toISOString();
            quotaProject =
              live.secret.quotaProject ??
              quotaProject ??
              resolveGoogleOAuthClient(env)?.quotaProject;
          } else if (
            "kind" in live.secret &&
            live.secret.kind === "pi_oauth" &&
            live.secret.credentials.expires > 0
          ) {
            expiresAt = new Date(live.secret.credentials.expires).toISOString();
          }
        }
      } catch {
        // Fall back to metadata if unreadable; never expose secrets.
      }

      providers[providerId] = {
        flow: meta.flow,
        available,
        connected: true,
        ...(email ? { email } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        ...(quotaProject ? { quotaProject } : {}),
      };
    }

    return { providers };
  }

  async function startAuthorization(input: {
    provider: WebOAuthProviderId;
    actorId: string;
    organizationId?: string;
    enterpriseDomain?: string;
  }): Promise<StartAuthorizationResult> {
    const orgId = input.organizationId ?? DEFAULT_ORG_ID;

    if (input.provider === "google" || input.provider === "openrouter") {
      const redirectUri = redirectUriFor(input.provider);
      const googleClient =
        input.provider === "google" ? resolveGoogleOAuthClient(env) : null;
      if (!redirectUri || (input.provider === "google" && !googleClient)) {
        throw new WebProviderOAuthError(
          input.provider === "google"
            ? "Google Gemini OAuth is not configured on this server."
            : "OpenRouter OAuth requires a configured public URL on this server.",
          503,
        );
      }
      const pkce = kit.createPkcePair();
      const nonce = createOpaqueToken(16);
      const issuedAt = now();
      const expiresAt = issuedAt + STATE_TTL_MS;
      recordPendingNonce(nonce, expiresAt);
      const state = kit.sealState({
        provider: input.provider,
        actorId: input.actorId,
        organizationId: orgId,
        codeVerifier: pkce.verifier,
        redirectUri,
        nonce,
        issuedAt,
        expiresAt,
      });

      if (input.provider === "google" && googleClient) {
        return {
          flow: "redirect",
          authorizationUrl: buildGoogleAuthorizeUrl({
            clientId: googleClient.clientId,
            redirectUri,
            state,
            codeChallenge: pkce.challenge,
          }),
        };
      }
      const callbackWithState = `${redirectUri}?state=${encodeURIComponent(state)}`;
      const url = new URL(OPENROUTER_AUTHORIZE_URL);
      url.searchParams.set("callback_url", callbackWithState);
      url.searchParams.set("code_challenge", pkce.challenge);
      url.searchParams.set("code_challenge_method", pkce.method);
      return { flow: "redirect", authorizationUrl: url.toString() };
    }

    return relay.startRelay({
      provider: input.provider,
      actorId: input.actorId,
      organizationId: orgId,
      enterpriseDomain: input.enterpriseDomain,
    });
  }

  async function handleCallback(input: {
    provider: WebOAuthProviderId;
    code?: string;
    state?: string;
    error?: string;
    actorId: string;
    organizationId?: string;
  }): Promise<CallbackOutcome> {
    const meta = WEB_OAUTH_PROVIDERS[input.provider];
    if (meta.flow !== "redirect") {
      return {
        ok: false,
        status: 400,
        error: `${meta.displayName} does not use a browser redirect callback.`,
      };
    }

    const stateToken = input.state?.trim() ?? "";
    let opened: ReturnType<typeof kit.openState> | null = null;
    if (stateToken) {
      try {
        opened = kit.openState(stateToken);
      } catch (err) {
        if (!(err instanceof OAuthStateError)) throw err;
        opened = null;
      }
    }
    const nonceLive = opened ? pendingNonces.delete(opened.nonce) : false;

    if (input.error) {
      return {
        ok: false,
        status: 400,
        error:
          input.error === "access_denied"
            ? `${meta.displayName} authorization was canceled.`
            : `${meta.displayName} authorization failed.`,
      };
    }

    const expectedOrg = input.organizationId ?? DEFAULT_ORG_ID;
    if (
      !opened ||
      !nonceLive ||
      opened.provider !== input.provider ||
      opened.actorId !== input.actorId ||
      opened.organizationId !== expectedOrg
    ) {
      return {
        ok: false,
        status: 400,
        error: "Invalid or expired OAuth state. Please try connecting again.",
      };
    }

    const code = input.code?.trim();
    if (!code) {
      return {
        ok: false,
        status: 400,
        error: "Authorization code was missing from the callback.",
      };
    }

    if (input.provider === "openrouter") {
      return completeOpenRouterCallback({
        kit,
        credentialService: options.credentialService,
        now,
        onCredentialChanged: options.onCredentialChanged,
        code,
        codeVerifier: opened.codeVerifier,
        actorId: input.actorId,
      });
    }
    return completeGoogleCallback({
      kit,
      env,
      credentialService: options.credentialService,
      readLiveSecret: tokens.readLiveSecret,
      now,
      onCredentialChanged: options.onCredentialChanged,
      code,
      codeVerifier: opened.codeVerifier,
      redirectUri: opened.redirectUri,
      actorId: input.actorId,
    });
  }

  async function disconnect(input: {
    provider: WebOAuthProviderId;
    actorId: string;
    organizationId?: string;
  }): Promise<{ disconnected: true; provider: WebOAuthProviderId }> {
    const meta = WEB_OAUTH_PROVIDERS[input.provider];
    kit.clearRefreshLock(
      `${input.organizationId ?? DEFAULT_ORG_ID}:${input.provider}`,
    );
    const live = await options.vault.findLiveByKey({
      kind: "model",
      provider: input.provider,
      keyId: meta.credentialKeyId,
    });
    if (live) {
      if (input.provider === "google") {
        try {
          const existing = await tokens.readLiveSecret("google");
          if (existing?.secret.provider === "google") {
            await revokeGoogleToken(
              kit,
              existing.secret.refreshToken || existing.secret.accessToken,
            );
          }
        } catch {
          // Best-effort remote revoke.
        }
      }
      await options.credentialService.revoke(live.id, input.actorId);
      options.onCredentialChanged?.(input.provider);
    }
    return { disconnected: true, provider: input.provider };
  }

  function dispose(): void {
    relay.dispose();
    pendingNonces.clear();
  }

  return {
    getStatus,
    startAuthorization,
    getRelaySession: relay.getRelaySession,
    submitRelayCode: relay.submitRelayCode,
    cancelRelaySession: relay.cancelRelaySession,
    handleCallback,
    disconnect,
    resolveAccessToken: tokens.resolveAccessToken,
    dispose,
    fallbackSettingsUrl,
  };
}

export type WebProviderOAuthService = ReturnType<
  typeof createWebProviderOAuthService
>;
