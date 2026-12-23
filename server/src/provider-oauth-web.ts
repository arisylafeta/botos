/**
 * Web-native Model Provider OAuth + Pi OAuth Relay Pipe.
 *
 * Supports 5 OAuth-capable model providers cleanly in one extensible registry:
 * 1. `google`         — 1-click Web OAuth2 + PKCE popup (`SUPABOTS_GOOGLE_MODEL_OAUTH_CLIENT_ID` -> `GOOGLE_OAUTH_CLIENT_ID`)
 * 2. `openrouter`     — 1-click Web PKCE OAuth popup (zero client secret needed)
 * 3. `github-copilot` — Pi OAuth Relay Pipe device-code flow (`@mariozechner/pi-ai/oauth`)
 * 4. `openai-codex`   — Pi OAuth Relay Pipe manual-code flow (ChatGPT Plus/Pro)
 * 5. `anthropic`      — Pi OAuth Relay Pipe manual-code flow (Claude Pro/Max)
 *
 * Security invariants:
 * - Admin-only mutations (`requireAdmin`), CSRF header (`x-botos-chat: 1`) on `POST`/`DELETE`.
 * - Redirect flows use 256-bit random `state` + PKCE `S256`, single-use server-side state store
 *   with 10-minute TTL bound to `actor.id` + `organizationId`.
 * - Relay sessions use in-memory `Map` with 10-minute TTL, `AbortController` cleanup, max 10 active
 *   sessions, and strict admin-owner binding (`actor.id` + `organizationId`).
 * - All tokens and `OAuthCredentials` are encrypted at rest via AES-256-GCM (`KEY_ENCRYPTION_KEY`)
 *   in the existing `credentials` table (`kind = "model"`, `keyId = "<provider>-oauth"`). NEVER
 *   plaintext on disk, in metadata, in HTTP responses, or in logs.
 * - Automatic refresh of expired/expiring (`< 2 min`) tokens is serialized per org/provider with an
 *   in-memory promise lock so concurrent turns never race-refresh.
 */

import { createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import {
  getModels,
  type OAuthCredentials,
  type OAuthProviderInterface,
} from "@mariozechner/pi-ai";
import { getOAuthProvider } from "@mariozechner/pi-ai/oauth";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { type AppVariables, requireAdmin } from "./auth/guards";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "./chat/types";
import {
  type CredentialAdminService,
  type CredentialSecretReader,
  type CredentialStatusReader,
  type CredentialStore,
  decryptSecret,
  encryptSecret,
} from "./credentials";
import { OAUTH_REQUEST_TIMEOUT_MS } from "./timeouts";

export const WEB_OAUTH_PROVIDER_IDS = [
  "google",
  "openrouter",
  "github-copilot",
  "openai-codex",
  "anthropic",
] as const;
export type WebOAuthProviderId = (typeof WEB_OAUTH_PROVIDER_IDS)[number];

export type WebOAuthFlowKind = "redirect" | "device" | "manual-code";

export const PI_RELAY_PROVIDER_IDS = [
  "github-copilot",
  "openai-codex",
  "anthropic",
] as const;
export type PiRelayProviderId = (typeof PI_RELAY_PROVIDER_IDS)[number];

/**
 * Official Google Gemini OAuth scopes (`https://ai.google.dev/gemini-api/docs/oauth`) matching
 * Desktop (`provider_oauth.rs`) plus `openid email` for connected-account display.
 */
export const GOOGLE_WEB_OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/generative-language.retriever",
  "https://www.googleapis.com/auth/cloud-platform",
  "openid",
  "email",
] as const;

const GOOGLE_GEMINI_REQUIRED_ANY_SCOPES: ReadonlySet<string> = new Set([
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/generative-language.retriever",
  "https://www.googleapis.com/auth/generative-language",
]);

/** Returns true when Google's granted `scope` string includes Gemini/Cloud API access. */
export function hasRequiredGoogleGeminiScope(rawScope: string): boolean {
  return rawScope
    .split(/\s+/)
    .some((scope) => GOOGLE_GEMINI_REQUIRED_ANY_SCOPES.has(scope));
}

export const PROVIDER_OAUTH_COMPLETE_MESSAGE_TYPE =
  "supabots:provider-oauth-complete";
export const PROVIDER_OAUTH_BROADCAST_CHANNEL = "supabots-provider-oauth";

const STATE_TTL_MS = 10 * 60_000;
const RELAY_SESSION_TTL_MS = 10 * 60_000;
const MAX_PENDING_STATES = 500;
const MAX_ACTIVE_RELAY_SESSIONS = 10;
const REFRESH_LEEWAY_MS = 120_000;
const DEFAULT_ORG_ID = "default";

const OPENROUTER_AUTHORIZE_URL = "https://openrouter.ai/auth";
const OPENROUTER_KEYS_URL = "https://openrouter.ai/api/v1/auth/keys";

export type WebOAuthClientConfig = {
  clientId: string;
  clientSecret: string;
  quotaProject?: string;
};

export type WebOAuthProviderMetadata = {
  readonly id: WebOAuthProviderId;
  readonly displayName: string;
  readonly flow: WebOAuthFlowKind;
  readonly credentialKeyId: string;
};

export const WEB_OAUTH_PROVIDERS: Readonly<
  Record<WebOAuthProviderId, WebOAuthProviderMetadata>
> = {
  google: {
    id: "google",
    displayName: "Google Gemini",
    flow: "redirect",
    credentialKeyId: "google-oauth",
  },
  openrouter: {
    id: "openrouter",
    displayName: "OpenRouter",
    flow: "redirect",
    credentialKeyId: "openrouter-oauth",
  },
  "github-copilot": {
    id: "github-copilot",
    displayName: "GitHub Copilot",
    flow: "device",
    credentialKeyId: "github-copilot-oauth",
  },
  "openai-codex": {
    id: "openai-codex",
    displayName: "ChatGPT Plus/Pro",
    flow: "manual-code",
    credentialKeyId: "openai-codex-oauth",
  },
  anthropic: {
    id: "anthropic",
    displayName: "Claude Pro/Max",
    flow: "manual-code",
    credentialKeyId: "anthropic-oauth",
  },
};

function resolveGoogleOAuthClient(
  env: Readonly<Record<string, string | undefined>>,
): WebOAuthClientConfig | null {
  const dedicatedId = env.SUPABOTS_GOOGLE_MODEL_OAUTH_CLIENT_ID?.trim();
  const dedicatedSecret = env.SUPABOTS_GOOGLE_MODEL_OAUTH_CLIENT_SECRET?.trim();
  const quotaProject =
    env.SUPABOTS_GOOGLE_MODEL_OAUTH_QUOTA_PROJECT?.trim() ||
    env.GOOGLE_CLOUD_PROJECT?.trim() ||
    undefined;

  if (dedicatedId) {
    if (!dedicatedSecret) return null;
    return {
      clientId: dedicatedId,
      clientSecret: dedicatedSecret,
      ...(quotaProject ? { quotaProject } : {}),
    };
  }

  const sharedId = env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const sharedSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  if (!sharedId || !sharedSecret) return null;
  return {
    clientId: sharedId,
    clientSecret: sharedSecret,
    ...(quotaProject ? { quotaProject } : {}),
  };
}

export function isWebOAuthProviderId(
  value: string | undefined,
): value is WebOAuthProviderId {
  if (!value) return false;
  return (WEB_OAUTH_PROVIDER_IDS as readonly string[]).includes(value);
}

export function isPiRelayProviderId(
  value: string | undefined,
): value is PiRelayProviderId {
  if (!value) return false;
  return (PI_RELAY_PROVIDER_IDS as readonly string[]).includes(value);
}

export function webOAuthCredentialKeyId(provider: WebOAuthProviderId): string {
  return WEB_OAUTH_PROVIDERS[provider].credentialKeyId;
}

export type WebOAuthProviderStatus = {
  flow: WebOAuthFlowKind;
  available: boolean;
  connected: boolean;
  email?: string;
  expiresAt?: string;
  quotaProject?: string;
};

export type WebOAuthStatusResponse = {
  providers: Record<WebOAuthProviderId, WebOAuthProviderStatus>;
};

export type StartAuthorizationResult =
  | {
      flow: "redirect";
      authorizationUrl: string;
    }
  | {
      flow: "device" | "manual-code";
      sessionId: string;
      authorizationUrl: string;
      instructions?: string;
      userCode?: string;
    };

export type RelaySessionStatus =
  | "waiting"
  | "connected"
  | "failed"
  | "canceled";

export type RelaySessionSnapshot = {
  sessionId: string;
  provider: PiRelayProviderId;
  flow: "device" | "manual-code";
  status: RelaySessionStatus;
  authorizationUrl?: string;
  instructions?: string;
  userCode?: string;
  progress?: string;
  error?: string;
};

export type ResolvedWebOAuthToken = {
  accessToken: string;
  expiresAt?: number;
  email?: string;
  quotaProject?: string;
  baseUrl?: string;
};

const googleSecretSchema = z.object({
  version: z.literal(1),
  provider: z.literal("google"),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: z.number().finite().positive(),
  scope: z.string(),
  email: z.string().optional(),
  clientId: z.string().min(1),
  quotaProject: z.string().min(1).optional(),
});

const openRouterSecretSchema = z.object({
  version: z.literal(1),
  provider: z.literal("openrouter"),
  apiKey: z.string().min(1),
  createdAt: z.number().finite().positive(),
});

const piOAuthSecretSchema = z.object({
  version: z.literal(2),
  kind: z.literal("pi_oauth"),
  provider: z.enum(PI_RELAY_PROVIDER_IDS),
  credentials: z
    .object({
      refresh: z.string(),
      access: z.string().min(1),
      expires: z.number().finite(),
    })
    .passthrough(),
  updatedAt: z.number().finite().positive(),
});

const storedSecretSchema = z.union([
  googleSecretSchema,
  openRouterSecretSchema,
  piOAuthSecretSchema,
]);

export type StoredWebOAuthSecret = z.infer<typeof storedSecretSchema>;

const googleTokenExchangeSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().finite().positive().optional(),
  scope: z.string().optional(),
  token_type: z.string().optional(),
  id_token: z.string().optional(),
});

const openRouterKeyExchangeSchema = z.object({
  key: z.string().min(1),
});

type PendingRedirectState = {
  provider: "google" | "openrouter";
  actorId: string;
  organizationId: string;
  codeVerifier: string;
  redirectUri: string;
  expiresAt: number;
};

type RelaySessionInternal = {
  sessionId: string;
  provider: PiRelayProviderId;
  flow: "device" | "manual-code";
  actorId: string;
  organizationId: string;
  status: RelaySessionStatus;
  authorizationUrl?: string;
  instructions?: string;
  userCode?: string;
  progress?: string;
  error?: string;
  expiresAt: number;
  abortController: AbortController;
  timer: ReturnType<typeof setTimeout>;
  resolveManualCode?: (code: string) => void;
  rejectManualCode?: (err: Error) => void;
  pendingManualCode?: string;
  completionPromise: Promise<void>;
};

type FetchFn = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type GetPiOAuthProviderFn = (
  id: string,
) => OAuthProviderInterface | undefined;

export type WebProviderOAuthVault = Pick<
  CredentialStore,
  "findLiveByKey" | "updateSecret"
> &
  CredentialSecretReader &
  CredentialStatusReader;

export type WebProviderOAuthServiceOptions = {
  encryptionKey: string;
  vault: WebProviderOAuthVault;
  credentialService: CredentialAdminService;
  publicUrl?: string;
  appUrl?: string;
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: FetchFn;
  now?: () => number;
  getPiOAuthProvider?: GetPiOAuthProviderFn;
  onCredentialChanged?: (provider: WebOAuthProviderId) => void;
};

function createCodeVerifier(): string {
  return randomBytes(48).toString("base64url");
}

function createOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function pkceChallengeS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function extractEmailFromIdToken(
  idToken: string | undefined,
): string | undefined {
  if (!idToken) return undefined;
  const parts = idToken.split(".");
  if (parts.length < 2 || !parts[1]) return undefined;
  try {
    const parsed = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as { email?: unknown };
    if (typeof parsed.email === "string" && parsed.email.includes("@")) {
      return parsed.email.trim();
    }
  } catch {
    // Ignore malformed id_token; caller falls back to userinfo endpoint.
  }
  return undefined;
}

function extractUserCode(instructions: string | undefined): string | undefined {
  if (!instructions) return undefined;
  const match = /Enter code:\s*([A-Z0-9-]+)/i.exec(instructions);
  return match?.[1]?.trim() || undefined;
}

const SAFE_REFRESH_FAILED_MESSAGE =
  "Model provider sign-in expired. Reconnect in Settings → AI & Models.";
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_ALPHA_RE = /^[a-z]{2,63}$/;
const FORBIDDEN_ENTERPRISE_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".home.arpa",
  ".lan",
  ".home",
  ".corp",
  ".intranet",
] as const;

/**
 * Validates an optional GitHub Enterprise Server hostname to prevent SSRF against
 * loopback, link-local, RFC1918/IP literals, internal metadata hosts, ports, or paths.
 */
export function validateEnterpriseDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  if (
    trimmed.length > 253 ||
    /[\s/:?#@\\]/.test(trimmed) ||
    trimmed.startsWith(".") ||
    trimmed.endsWith(".")
  ) {
    throw new WebProviderOAuthError(
      "Enter a valid public GitHub Enterprise hostname (for example, company.ghe.com).",
      400,
    );
  }
  const strippedBrackets = trimmed.replace(/^\[|\]$/g, "");
  if (isIP(strippedBrackets) !== 0 || /^\d+$/.test(trimmed)) {
    throw new WebProviderOAuthError(
      "IP addresses are not allowed for GitHub Enterprise domains.",
      400,
    );
  }
  if (
    trimmed === "localhost" ||
    FORBIDDEN_ENTERPRISE_SUFFIXES.some((suffix) => trimmed.endsWith(suffix))
  ) {
    throw new WebProviderOAuthError(
      "Private or local hostnames are not allowed for GitHub Enterprise domains.",
      400,
    );
  }
  const labels = trimmed.split(".");
  if (
    labels.length < 2 ||
    !labels.every((label) => DNS_LABEL_RE.test(label)) ||
    !TLD_ALPHA_RE.test(labels.at(-1) ?? "")
  ) {
    throw new WebProviderOAuthError(
      "Enter a valid public GitHub Enterprise hostname (for example, company.ghe.com).",
      400,
    );
  }
  return trimmed;
}

/** Rejects non-HTTPS authorization URLs (e.g. `javascript:`, `data:`, `http:`) before handing them to the browser. */
export function validateHttpsAuthorizationUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new WebProviderOAuthError(
      "Provider returned an invalid authorization URL.",
      502,
    );
  }
  if (
    parsed.protocol !== "https:" ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password
  ) {
    throw new WebProviderOAuthError(
      "Provider returned an unsupported authorization URL.",
      502,
    );
  }
  return parsed.toString();
}

function sanitizeRelayError(error: unknown): string {
  const raw =
    error instanceof Error ? error.message : "OAuth sign-in did not complete.";
  const scrubbed = sanitizeRunError(raw);
  const firstLine =
    scrubbed.split(/\r?\n/)[0]?.trim() || "OAuth sign-in failed.";
  return firstLine.length > 220 ? `${firstLine.slice(0, 217)}...` : firstLine;
}

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Sleek self-closing popup HTML returned from `GET /api/providers/oauth/:provider/callback`.
 *
 * Notifies the opener via same-origin `postMessage` and `BroadcastChannel`, then calls
 * `window.close()`. When reached via full-page redirect (popup blocked), redirects back
 * to the AI & Models settings page.
 */
export function renderProviderOAuthPopupHtml(input: {
  provider: string;
  status: "connected" | "failed";
  email?: string;
  error?: string;
  fallbackUrl: string;
}): string {
  const payload = safeInlineJson({
    type: PROVIDER_OAUTH_COMPLETE_MESSAGE_TYPE,
    provider: input.provider,
    status: input.status,
    ...(input.email ? { email: input.email } : {}),
    ...(input.error ? { error: input.error } : {}),
  });
  const channelName = safeInlineJson(PROVIDER_OAUTH_BROADCAST_CHANNEL);
  const fallbackUrlJson = safeInlineJson(input.fallbackUrl);
  const title =
    input.status === "connected" ? "Connected" : "Connection incomplete";
  const message =
    input.status === "connected"
      ? input.email
        ? `Connected as ${escapeHtml(input.email)}. You can close this window.`
        : "Connected! You can close this window."
      : escapeHtml(
          input.error ??
            "Connection wasn't completed. You can close this window and try again.",
        );

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>${title}</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 14px;
      color: CanvasText;
      background: Canvas;
      padding: 24px;
      text-align: center;
    }
    p { margin: 0; opacity: 0.85; max-width: 360px; line-height: 1.5; }
  </style>
</head>
<body>
  <p>${message}</p>
  <script>
    (function () {
      var payload = ${payload};
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(payload, window.location.origin);
        }
      } catch (_err) {}
      try {
        if (typeof BroadcastChannel !== "undefined") {
          var channel = new BroadcastChannel(${channelName});
          channel.postMessage(payload);
          channel.close();
        }
      } catch (_err) {}
      try {
        window.close();
      } catch (_err) {}
      window.setTimeout(function () {
        if (!window.closed) {
          window.location.replace(${fallbackUrlJson});
        }
      }, 250);
    })();
  </script>
</body>
</html>`;
}

export class WebProviderOAuthError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "WebProviderOAuthError";
    this.status = status;
  }
}

export function createWebProviderOAuthService(
  options: WebProviderOAuthServiceOptions,
) {
  const env = options.env ?? process.env;
  const doFetch: FetchFn = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const resolvePiProvider: GetPiOAuthProviderFn =
    options.getPiOAuthProvider ?? getOAuthProvider;

  const pendingStates = new Map<string, PendingRedirectState>();
  const relaySessions = new Map<string, RelaySessionInternal>();
  const refreshLocks = new Map<string, Promise<ResolvedWebOAuthToken | null>>();

  const normalizedPublicUrl = options.publicUrl?.trim().replace(/\/+$/, "");
  const fallbackSettingsUrl = `${(options.appUrl ?? "").trim().replace(/\/+$/, "")}/settings/models`;

  function redirectUriFor(provider: "google" | "openrouter"): string | null {
    if (!normalizedPublicUrl) return null;
    return `${normalizedPublicUrl}/api/providers/oauth/${provider}/callback`;
  }

  function pruneRedirectStates(): void {
    const current = now();
    for (const [key, entry] of pendingStates) {
      if (entry.expiresAt <= current) {
        pendingStates.delete(key);
      }
    }
    while (pendingStates.size >= MAX_PENDING_STATES) {
      const oldest = pendingStates.keys().next().value;
      if (!oldest) break;
      pendingStates.delete(oldest);
    }
  }

  function cleanupRelaySession(session: RelaySessionInternal): void {
    clearTimeout(session.timer);
    if (!session.abortController.signal.aborted) {
      session.abortController.abort();
    }
    if (session.rejectManualCode) {
      const reject = session.rejectManualCode;
      session.rejectManualCode = undefined;
      session.resolveManualCode = undefined;
      reject(new Error("OAuth session cancelled."));
    }
  }

  function pruneRelaySessions(): void {
    const current = now();
    for (const [id, session] of relaySessions) {
      if (session.expiresAt <= current) {
        if (session.status === "waiting") {
          session.status = "failed";
          session.error = "OAuth session expired. Please try again.";
        }
        cleanupRelaySession(session);
        relaySessions.delete(id);
      }
    }
  }

  function activeRelaySessionCount(): number {
    let count = 0;
    for (const session of relaySessions.values()) {
      if (session.status === "waiting") count += 1;
    }
    return count;
  }

  function snapshotRelaySession(
    session: RelaySessionInternal,
  ): RelaySessionSnapshot {
    return {
      sessionId: session.sessionId,
      provider: session.provider,
      flow: session.flow,
      status: session.status,
      ...(session.authorizationUrl
        ? { authorizationUrl: session.authorizationUrl }
        : {}),
      ...(session.instructions ? { instructions: session.instructions } : {}),
      ...(session.userCode ? { userCode: session.userCode } : {}),
      ...(session.progress ? { progress: session.progress } : {}),
      ...(session.error ? { error: session.error } : {}),
    };
  }

  async function readLiveSecret(
    provider: WebOAuthProviderId,
  ): Promise<{ id: string; secret: StoredWebOAuthSecret } | null> {
    const keyId = webOAuthCredentialKeyId(provider);
    const live = await options.vault.findLiveByKey({
      kind: "model",
      provider,
      keyId,
    });
    if (!live) return null;
    const raw = await options.vault.readSecret(live.id);
    if (!raw || raw.revokedAt) return null;
    const decrypted = await decryptSecret(
      options.encryptionKey,
      raw.encryptedValue,
    );
    const parsed = storedSecretSchema.parse(JSON.parse(decrypted));
    if (parsed.provider !== provider) return null;
    return { id: live.id, secret: parsed };
  }

  async function fetchGoogleUserEmail(
    accessToken: string,
  ): Promise<string | undefined> {
    try {
      const response = await doFetch(
        "https://openidconnect.googleapis.com/v1/userinfo",
        {
          method: "GET",
          redirect: "error",
          signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
          headers: {
            authorization: `Bearer ${accessToken}`,
            accept: "application/json",
          },
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        return undefined;
      }
      const data = (await response.json()) as { email?: unknown };
      if (typeof data.email === "string" && data.email.includes("@")) {
        return data.email.trim();
      }
    } catch {
      // Best-effort display metadata only.
    }
    return undefined;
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
        const live = await readLiveSecret(providerId);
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
    const meta = WEB_OAUTH_PROVIDERS[input.provider];
    const orgId = input.organizationId ?? DEFAULT_ORG_ID;

    if (input.provider === "google") {
      const client = resolveGoogleOAuthClient(env);
      const redirectUri = redirectUriFor("google");
      if (!client || !redirectUri) {
        throw new WebProviderOAuthError(
          "Google Gemini OAuth is not configured on this server.",
          503,
        );
      }
      pruneRedirectStates();
      const state = createOpaqueToken();
      const codeVerifier = createCodeVerifier();
      const codeChallenge = pkceChallengeS256(codeVerifier);
      pendingStates.set(state, {
        provider: "google",
        actorId: input.actorId,
        organizationId: orgId,
        codeVerifier,
        redirectUri,
        expiresAt: now() + STATE_TTL_MS,
      });

      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.searchParams.set("client_id", client.clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", GOOGLE_WEB_OAUTH_SCOPES.join(" "));
      url.searchParams.set("access_type", "offline");
      url.searchParams.set("prompt", "consent");
      url.searchParams.set("state", state);
      url.searchParams.set("code_challenge", codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");

      return { flow: "redirect", authorizationUrl: url.toString() };
    }

    if (input.provider === "openrouter") {
      const redirectUri = redirectUriFor("openrouter");
      if (!redirectUri) {
        throw new WebProviderOAuthError(
          "OpenRouter OAuth requires a configured public URL on this server.",
          503,
        );
      }
      pruneRedirectStates();
      const state = createOpaqueToken();
      const codeVerifier = createCodeVerifier();
      const codeChallenge = pkceChallengeS256(codeVerifier);
      const callbackWithState = `${redirectUri}?state=${encodeURIComponent(state)}`;
      pendingStates.set(state, {
        provider: "openrouter",
        actorId: input.actorId,
        organizationId: orgId,
        codeVerifier,
        redirectUri: callbackWithState,
        expiresAt: now() + STATE_TTL_MS,
      });

      const url = new URL(OPENROUTER_AUTHORIZE_URL);
      url.searchParams.set("callback_url", callbackWithState);
      url.searchParams.set("code_challenge", codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");

      return { flow: "redirect", authorizationUrl: url.toString() };
    }

    // Pi OAuth Relay Pipe (`github-copilot`, `openai-codex`, `anthropic`)
    const relayProvider: PiRelayProviderId = input.provider;
    const piProvider = resolvePiProvider(relayProvider);
    if (!piProvider) {
      throw new WebProviderOAuthError(
        `${meta.displayName} OAuth provider is not available on this server.`,
        503,
      );
    }

    const enterpriseDomain =
      relayProvider === "github-copilot" && input.enterpriseDomain
        ? validateEnterpriseDomain(input.enterpriseDomain)
        : "";

    pruneRelaySessions();
    // M5: Cancel any stale waiting session for the same provider (releases fixed callback ports
    // such as Anthropic's 53692 / Codex's 1455) before launching a new login flow.
    const staleForProvider: RelaySessionInternal[] = [];
    for (const [id, existing] of relaySessions) {
      if (
        existing.provider === relayProvider &&
        existing.status === "waiting"
      ) {
        existing.status = "canceled";
        cleanupRelaySession(existing);
        relaySessions.delete(id);
        staleForProvider.push(existing);
      }
    }
    if (staleForProvider.length > 0) {
      let drainTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled(
            staleForProvider.map((stale) => stale.completionPromise),
          ),
          new Promise<void>((resolve) => {
            drainTimer = setTimeout(resolve, 2_000);
            drainTimer.unref?.();
          }),
        ]);
      } finally {
        if (drainTimer) clearTimeout(drainTimer);
      }
    }

    if (activeRelaySessionCount() >= MAX_ACTIVE_RELAY_SESSIONS) {
      throw new WebProviderOAuthError(
        "Too many OAuth sign-in sessions are already in progress. Cancel one or wait a moment.",
        429,
      );
    }

    const sessionId = createOpaqueToken();
    const abortController = new AbortController();
    const flow = meta.flow as "device" | "manual-code";

    let resolveAuthReady!: (info: {
      url: string;
      instructions?: string;
    }) => void;
    let rejectAuthReady!: (error: Error) => void;
    let authSettled = false;

    const authReadyPromise = new Promise<{
      url: string;
      instructions?: string;
    }>((resolve, reject) => {
      resolveAuthReady = (info) => {
        if (authSettled) return;
        authSettled = true;
        resolve(info);
      };
      rejectAuthReady = (err) => {
        if (authSettled) return;
        authSettled = true;
        reject(err);
      };
    });

    const session: RelaySessionInternal = {
      sessionId,
      provider: relayProvider,
      flow,
      actorId: input.actorId,
      organizationId: orgId,
      status: "waiting",
      expiresAt: now() + RELAY_SESSION_TTL_MS,
      abortController,
      timer: setTimeout(() => {
        if (session.status === "waiting") {
          session.status = "failed";
          session.error = "OAuth session timed out. Please try again.";
        }
        cleanupRelaySession(session);
        relaySessions.delete(sessionId);
      }, RELAY_SESSION_TTL_MS),
      completionPromise: Promise.resolve(),
    };
    session.timer.unref?.();

    const waitForManualCode = (): Promise<string> => {
      if (session.pendingManualCode !== undefined) {
        const value = session.pendingManualCode;
        session.pendingManualCode = undefined;
        return Promise.resolve(value);
      }
      if (abortController.signal.aborted) {
        return Promise.reject(new Error("OAuth session cancelled."));
      }
      return new Promise<string>((resolve, reject) => {
        session.resolveManualCode = resolve;
        session.rejectManualCode = reject;
      });
    };

    session.completionPromise = (async () => {
      try {
        const credentials = await piProvider.login({
          onAuth: (info) => {
            try {
              const safeUrl = validateHttpsAuthorizationUrl(info.url);
              session.authorizationUrl = safeUrl;
              if (info.instructions) {
                session.instructions = info.instructions;
                const code = extractUserCode(info.instructions);
                if (code) session.userCode = code;
              }
              resolveAuthReady({
                url: safeUrl,
                ...(info.instructions
                  ? { instructions: info.instructions }
                  : {}),
              });
            } catch (urlError) {
              rejectAuthReady(
                urlError instanceof Error
                  ? urlError
                  : new WebProviderOAuthError(
                      "Provider returned an unsupported authorization URL.",
                      502,
                    ),
              );
            }
          },
          onPrompt: async (prompt) => {
            if (relayProvider === "github-copilot") {
              return enterpriseDomain;
            }
            if (prompt.allowEmpty) return "";
            return waitForManualCode();
          },
          onProgress: (message) => {
            session.progress = message;
          },
          ...(flow === "manual-code"
            ? { onManualCodeInput: () => waitForManualCode() }
            : {}),
          signal: abortController.signal,
        });

        if (abortController.signal.aborted || session.status === "canceled") {
          return;
        }

        const stored: StoredWebOAuthSecret = {
          version: 2,
          kind: "pi_oauth",
          provider: relayProvider,
          credentials,
          updatedAt: now(),
        };
        const expiresAtIso =
          credentials.expires > 0
            ? new Date(credentials.expires).toISOString()
            : undefined;

        await options.credentialService.create({
          kind: "model",
          provider: relayProvider,
          keyId: meta.credentialKeyId,
          metadata: {
            source: "web_oauth",
            authType: "oauth",
            ...(expiresAtIso ? { expiresAt: expiresAtIso } : {}),
          },
          plaintext: JSON.stringify(stored),
          actorUserId: input.actorId,
        });

        session.status = "connected";
        session.progress = undefined;
        session.error = undefined;
        clearTimeout(session.timer);
        options.onCredentialChanged?.(relayProvider);
      } catch (error) {
        if (session.status !== "canceled") {
          session.status = "failed";
          session.error = sanitizeRelayError(error);
        }
        clearTimeout(session.timer);
        rejectAuthReady(
          error instanceof Error ? error : new Error("OAuth sign-in failed."),
        );
      }
    })();

    relaySessions.set(sessionId, session);

    let authTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const authInfo = await Promise.race([
        authReadyPromise,
        new Promise<never>((_, reject) => {
          authTimer = setTimeout(
            () =>
              reject(
                new WebProviderOAuthError(
                  `Timed out starting ${meta.displayName} OAuth sign-in.`,
                  504,
                ),
              ),
            OAUTH_REQUEST_TIMEOUT_MS,
          );
          authTimer.unref?.();
        }),
      ]);

      return {
        flow,
        sessionId,
        authorizationUrl: authInfo.url,
        ...(authInfo.instructions
          ? { instructions: authInfo.instructions }
          : {}),
        ...(session.userCode ? { userCode: session.userCode } : {}),
      };
    } catch (error) {
      cleanupRelaySession(session);
      relaySessions.delete(sessionId);
      if (error instanceof WebProviderOAuthError) throw error;
      throw new WebProviderOAuthError(sanitizeRelayError(error), 502);
    } finally {
      if (authTimer) clearTimeout(authTimer);
    }
  }

  function requireOwnedRelaySession(input: {
    sessionId: string;
    actorId: string;
    organizationId?: string;
  }): RelaySessionInternal {
    pruneRelaySessions();
    const session = relaySessions.get(input.sessionId);
    const orgId = input.organizationId ?? DEFAULT_ORG_ID;
    if (
      !session ||
      session.actorId !== input.actorId ||
      session.organizationId !== orgId
    ) {
      throw new WebProviderOAuthError("OAuth session was not found.", 404);
    }
    return session;
  }

  function getRelaySession(input: {
    sessionId: string;
    actorId: string;
    organizationId?: string;
  }): RelaySessionSnapshot {
    const session = requireOwnedRelaySession(input);
    return snapshotRelaySession(session);
  }

  async function submitRelayCode(input: {
    sessionId: string;
    code: string;
    actorId: string;
    organizationId?: string;
  }): Promise<RelaySessionSnapshot> {
    const session = requireOwnedRelaySession(input);
    if (session.flow !== "manual-code") {
      throw new WebProviderOAuthError(
        "This OAuth session does not accept manual authorization codes.",
        400,
      );
    }
    if (session.status !== "waiting") {
      return snapshotRelaySession(session);
    }

    const trimmed = input.code.trim();
    if (!trimmed) {
      throw new WebProviderOAuthError(
        "Paste the full redirect URL or authorization code.",
        400,
      );
    }

    if (session.resolveManualCode) {
      const resolve = session.resolveManualCode;
      session.resolveManualCode = undefined;
      session.rejectManualCode = undefined;
      resolve(trimmed);
    } else {
      session.pendingManualCode = trimmed;
    }

    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        session.completionPromise,
        new Promise<void>((resolve) => {
          settleTimer = setTimeout(resolve, OAUTH_REQUEST_TIMEOUT_MS);
          settleTimer.unref?.();
        }),
      ]);
    } finally {
      if (settleTimer) clearTimeout(settleTimer);
    }

    return snapshotRelaySession(session);
  }

  function cancelRelaySession(input: {
    sessionId: string;
    actorId: string;
    organizationId?: string;
  }): { canceled: true; sessionId: string } {
    const session = requireOwnedRelaySession(input);
    session.status = "canceled";
    cleanupRelaySession(session);
    relaySessions.delete(session.sessionId);
    return { canceled: true, sessionId: session.sessionId };
  }

  async function handleCallback(input: {
    provider: WebOAuthProviderId;
    code?: string;
    state?: string;
    error?: string;
    actorId: string;
    organizationId?: string;
  }): Promise<
    | {
        ok: true;
        provider: WebOAuthProviderId;
        email?: string;
        expiresAt?: string;
      }
    | { ok: false; status: number; error: string }
  > {
    const meta = WEB_OAUTH_PROVIDERS[input.provider];
    if (meta.flow !== "redirect") {
      return {
        ok: false,
        status: 400,
        error: `${meta.displayName} does not use a browser redirect callback.`,
      };
    }

    const stateToken = input.state?.trim();
    const pending = stateToken ? pendingStates.get(stateToken) : undefined;
    // Consume immediately so a state token can never be replayed.
    if (stateToken) {
      pendingStates.delete(stateToken);
    }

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
      !pending ||
      pending.expiresAt <= now() ||
      pending.provider !== input.provider ||
      pending.actorId !== input.actorId ||
      pending.organizationId !== expectedOrg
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

    // OpenRouter PKCE exchange (zero client secret)
    if (input.provider === "openrouter") {
      let response: Response;
      try {
        response = await doFetch(OPENROUTER_KEYS_URL, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            code,
            code_verifier: pending.codeVerifier,
            code_challenge_method: "S256",
          }),
        });
      } catch {
        return {
          ok: false,
          status: 502,
          error: "Could not reach OpenRouter to finish authorization.",
        };
      }

      if (!response.ok) {
        await response.body?.cancel();
        return {
          ok: false,
          status: 502,
          error: "OpenRouter rejected the authorization code.",
        };
      }

      let parsed: z.infer<typeof openRouterKeyExchangeSchema>;
      try {
        parsed = openRouterKeyExchangeSchema.parse(await response.json());
      } catch {
        return {
          ok: false,
          status: 502,
          error: "OpenRouter returned an unexpected key response.",
        };
      }

      const secret: StoredWebOAuthSecret = {
        version: 1,
        provider: "openrouter",
        apiKey: parsed.key,
        createdAt: now(),
      };

      await options.credentialService.create({
        kind: "model",
        provider: "openrouter",
        keyId: meta.credentialKeyId,
        metadata: {
          source: "web_oauth",
          authType: "oauth",
        },
        plaintext: JSON.stringify(secret),
        actorUserId: input.actorId,
      });

      options.onCredentialChanged?.("openrouter");
      return { ok: true, provider: "openrouter" };
    }

    // Google OAuth2 + PKCE exchange
    const client = resolveGoogleOAuthClient(env);
    if (!client) {
      return {
        ok: false,
        status: 503,
        error: "Google Gemini OAuth is not configured on this server.",
      };
    }

    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: pending.codeVerifier,
      redirect_uri: pending.redirectUri,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    });

    let tokenResponse: Response;
    try {
      tokenResponse = await doFetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body,
      });
    } catch {
      return {
        ok: false,
        status: 502,
        error: "Could not reach Google to finish authorization.",
      };
    }

    if (!tokenResponse.ok) {
      await tokenResponse.body?.cancel();
      return {
        ok: false,
        status: 502,
        error: "Google rejected the authorization code.",
      };
    }

    let tokens: z.infer<typeof googleTokenExchangeSchema>;
    try {
      tokens = googleTokenExchangeSchema.parse(await tokenResponse.json());
    } catch {
      return {
        ok: false,
        status: 502,
        error: "Google returned an unexpected token response.",
      };
    }

    if (tokens.token_type && tokens.token_type.toLowerCase() !== "bearer") {
      return {
        ok: false,
        status: 502,
        error: "Google returned an unsupported token type.",
      };
    }

    let refreshToken = tokens.refresh_token;
    if (!refreshToken) {
      try {
        const existing = await readLiveSecret("google");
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
      tokens.scope !== undefined &&
      !hasRequiredGoogleGeminiScope(tokens.scope)
    ) {
      return {
        ok: false,
        status: 400,
        error:
          "Google authorization did not grant Gemini API access. Please reconnect and approve the requested permissions.",
      };
    }

    const email =
      extractEmailFromIdToken(tokens.id_token) ??
      (await fetchGoogleUserEmail(tokens.access_token));
    const expiresAt = now() + (tokens.expires_in ?? 3600) * 1000;
    const scope = tokens.scope ?? GOOGLE_WEB_OAUTH_SCOPES.join(" ");

    const secret: StoredWebOAuthSecret = {
      version: 1,
      provider: "google",
      accessToken: tokens.access_token,
      refreshToken,
      expiresAt,
      scope,
      ...(email ? { email } : {}),
      clientId: client.clientId,
      ...(client.quotaProject ? { quotaProject: client.quotaProject } : {}),
    };

    const expiresAtIso = new Date(expiresAt).toISOString();
    await options.credentialService.create({
      kind: "model",
      provider: "google",
      keyId: meta.credentialKeyId,
      metadata: {
        source: "web_oauth",
        authType: "oauth",
        ...(email ? { email } : {}),
        expiresAt: expiresAtIso,
        scope,
        ...(client.quotaProject ? { quotaProject: client.quotaProject } : {}),
      },
      plaintext: JSON.stringify(secret),
      actorUserId: input.actorId,
    });

    options.onCredentialChanged?.("google");

    return {
      ok: true,
      provider: "google",
      ...(email ? { email } : {}),
      expiresAt: expiresAtIso,
    };
  }

  async function disconnect(input: {
    provider: WebOAuthProviderId;
    actorId: string;
    organizationId?: string;
  }): Promise<{ disconnected: true; provider: WebOAuthProviderId }> {
    const meta = WEB_OAUTH_PROVIDERS[input.provider];
    const lockKey = `${input.organizationId ?? DEFAULT_ORG_ID}:${input.provider}`;
    refreshLocks.delete(lockKey);

    const live = await options.vault.findLiveByKey({
      kind: "model",
      provider: input.provider,
      keyId: meta.credentialKeyId,
    });

    if (live) {
      if (input.provider === "google") {
        try {
          const existing = await readLiveSecret("google");
          if (existing?.secret.provider === "google") {
            const tokenToRevoke =
              existing.secret.refreshToken || existing.secret.accessToken;
            const response = await doFetch(
              "https://oauth2.googleapis.com/revoke",
              {
                method: "POST",
                redirect: "error",
                signal: AbortSignal.timeout(5_000),
                headers: {
                  "content-type": "application/x-www-form-urlencoded",
                },
                body: new URLSearchParams({ token: tokenToRevoke }),
              },
            );
            await response.body?.cancel();
          }
        } catch {
          // Best-effort remote revoke; local vault revocation always completes.
        }
      }

      await options.credentialService.revoke(live.id, input.actorId);
      options.onCredentialChanged?.(input.provider);
    }

    return { disconnected: true, provider: input.provider };
  }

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

  async function resolveAccessToken(
    provider: WebOAuthProviderId,
    resolveOptions?: { forceRefresh?: boolean; organizationId?: string },
  ): Promise<ResolvedWebOAuthToken | null> {
    const live = await readLiveSecret(provider);
    if (!live) return null;

    const { secret } = live;

    // OpenRouter mints a durable API key via PKCE — no refresh needed.
    if (secret.provider === "openrouter") {
      return { accessToken: secret.apiKey };
    }

    // Pi OAuth Relay credentials (`github-copilot`, `openai-codex`, `anthropic`)
    if ("kind" in secret && secret.kind === "pi_oauth") {
      const piProvider = resolvePiProvider(secret.provider);
      if (!piProvider) {
        throw new WebProviderOAuthError(
          `${WEB_OAUTH_PROVIDERS[secret.provider].displayName} OAuth provider is unavailable.`,
          503,
        );
      }

      const creds = secret.credentials as OAuthCredentials;
      const needsRefresh =
        resolveOptions?.forceRefresh === true ||
        creds.expires <= now() + REFRESH_LEEWAY_MS;

      if (!needsRefresh) {
        const baseUrl =
          secret.provider === "github-copilot"
            ? resolveCopilotBaseUrl(piProvider, creds)
            : undefined;
        return {
          accessToken: piProvider.getApiKey(creds),
          expiresAt: creds.expires,
          ...(baseUrl ? { baseUrl } : {}),
        };
      }

      const lockKey = `${resolveOptions?.organizationId ?? DEFAULT_ORG_ID}:${provider}`;
      const existingRefresh = refreshLocks.get(lockKey);
      if (existingRefresh) return existingRefresh;

      const previousAccess = creds.access;
      const work = (async (): Promise<ResolvedWebOAuthToken | null> => {
        const latest = await readLiveSecret(provider);
        if (!latest || !("kind" in latest.secret)) return null;
        const latestCreds = latest.secret.credentials as OAuthCredentials;
        if (
          (!resolveOptions?.forceRefresh &&
            latestCreds.expires > now() + REFRESH_LEEWAY_MS) ||
          (resolveOptions?.forceRefresh &&
            latestCreds.access !== previousAccess &&
            latestCreds.expires > now() + REFRESH_LEEWAY_MS)
        ) {
          const baseUrl =
            latest.secret.provider === "github-copilot"
              ? resolveCopilotBaseUrl(piProvider, latestCreds)
              : undefined;
          return {
            accessToken: piProvider.getApiKey(latestCreds),
            expiresAt: latestCreds.expires,
            ...(baseUrl ? { baseUrl } : {}),
          };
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
          updatedAt: now(),
        };
        const encryptedNext = await encryptSecret(
          options.encryptionKey,
          JSON.stringify(nextSecret),
        );
        await options.vault.updateSecret(latest.id, encryptedNext);

        const baseUrl =
          latest.secret.provider === "github-copilot"
            ? resolveCopilotBaseUrl(piProvider, refreshed)
            : undefined;
        return {
          accessToken: piProvider.getApiKey(refreshed),
          expiresAt: refreshed.expires,
          ...(baseUrl ? { baseUrl } : {}),
        };
      })();

      refreshLocks.set(lockKey, work);
      try {
        return await work;
      } finally {
        if (refreshLocks.get(lockKey) === work) {
          refreshLocks.delete(lockKey);
        }
      }
    }

    // Google Gemini OAuth token refresh
    if (secret.provider !== "google") return null;

    const configuredQuotaProject = resolveGoogleOAuthClient(env)?.quotaProject;
    const resolvedQuotaProject = secret.quotaProject ?? configuredQuotaProject;

    const needsRefresh =
      resolveOptions?.forceRefresh === true ||
      secret.expiresAt <= now() + REFRESH_LEEWAY_MS;

    if (!needsRefresh) {
      return {
        accessToken: secret.accessToken,
        expiresAt: secret.expiresAt,
        ...(secret.email ? { email: secret.email } : {}),
        ...(resolvedQuotaProject ? { quotaProject: resolvedQuotaProject } : {}),
      };
    }

    const lockKey = `${resolveOptions?.organizationId ?? DEFAULT_ORG_ID}:${provider}`;
    const existingRefresh = refreshLocks.get(lockKey);
    if (existingRefresh) {
      return existingRefresh;
    }

    const previousAccessToken = secret.accessToken;
    const work = (async (): Promise<ResolvedWebOAuthToken | null> => {
      const latest = await readLiveSecret("google");
      if (latest?.secret.provider !== "google") return null;
      const latestQuotaProject =
        latest.secret.quotaProject ?? configuredQuotaProject;
      if (
        (!resolveOptions?.forceRefresh &&
          latest.secret.expiresAt > now() + REFRESH_LEEWAY_MS) ||
        (resolveOptions?.forceRefresh &&
          latest.secret.accessToken !== previousAccessToken &&
          latest.secret.expiresAt > now() + REFRESH_LEEWAY_MS)
      ) {
        return {
          accessToken: latest.secret.accessToken,
          expiresAt: latest.secret.expiresAt,
          ...(latest.secret.email ? { email: latest.secret.email } : {}),
          ...(latestQuotaProject ? { quotaProject: latestQuotaProject } : {}),
        };
      }

      const client = resolveGoogleOAuthClient(env);
      if (!client) {
        throw new WebProviderOAuthError(
          "Google Gemini OAuth client is not configured for token refresh.",
          503,
        );
      }

      const body = new URLSearchParams({
        grant_type: "refresh_token",
        client_id: latest.secret.clientId || client.clientId,
        client_secret: client.clientSecret,
        refresh_token: latest.secret.refreshToken,
      });

      const response = await doFetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body,
      });

      if (!response.ok) {
        await response.body?.cancel();
        throw new WebProviderOAuthError(
          "Google Gemini refused token refresh. Please reconnect in Settings.",
          401,
        );
      }

      const refreshed = googleTokenExchangeSchema.parse(await response.json());
      if (
        refreshed.token_type &&
        refreshed.token_type.toLowerCase() !== "bearer"
      ) {
        throw new WebProviderOAuthError(
          "Google returned an unsupported token type.",
          502,
        );
      }

      const nextQuotaProject =
        latest.secret.quotaProject ?? client.quotaProject;
      const nextSecret: StoredWebOAuthSecret = {
        ...latest.secret,
        accessToken: refreshed.access_token,
        refreshToken: refreshed.refresh_token ?? latest.secret.refreshToken,
        expiresAt: now() + (refreshed.expires_in ?? 3600) * 1000,
        ...(refreshed.scope ? { scope: refreshed.scope } : {}),
        ...(nextQuotaProject ? { quotaProject: nextQuotaProject } : {}),
      };

      const encryptedNext = await encryptSecret(
        options.encryptionKey,
        JSON.stringify(nextSecret),
      );
      await options.vault.updateSecret(latest.id, encryptedNext);

      return {
        accessToken: nextSecret.accessToken,
        expiresAt: nextSecret.expiresAt,
        ...(nextSecret.email ? { email: nextSecret.email } : {}),
        ...(nextSecret.quotaProject
          ? { quotaProject: nextSecret.quotaProject }
          : {}),
      };
    })();

    refreshLocks.set(lockKey, work);
    try {
      return await work;
    } finally {
      if (refreshLocks.get(lockKey) === work) {
        refreshLocks.delete(lockKey);
      }
    }
  }

  /** Cancels and clears all pending relay sessions (for graceful shutdown / tests). */
  function dispose(): void {
    for (const session of relaySessions.values()) {
      cleanupRelaySession(session);
    }
    relaySessions.clear();
    pendingStates.clear();
  }

  return {
    getStatus,
    startAuthorization,
    getRelaySession,
    submitRelayCode,
    cancelRelaySession,
    handleCallback,
    disconnect,
    resolveAccessToken,
    dispose,
    fallbackSettingsUrl,
  };
}

export type WebProviderOAuthService = ReturnType<
  typeof createWebProviderOAuthService
>;

export type WebProviderOAuthRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  service: WebProviderOAuthService;
  resolveOrganizationId?: (headers: Headers) => string | undefined;
};

function organizationIdOf(
  headers: Headers,
  resolver?: (headers: Headers) => string | undefined,
): string {
  return (
    resolver?.(headers)?.trim() ||
    headers.get("openbot-organization")?.trim() ||
    DEFAULT_ORG_ID
  );
}

export function createWebProviderOAuthRoutes(deps: WebProviderOAuthRouteDeps) {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get(
    "/api/providers/oauth/status",
    deps.requireUser,
    async (context) => {
      context.header("Cache-Control", "no-store");
      const denied = requireAdmin(context);
      if (denied) return denied;
      return context.json(await deps.service.getStatus());
    },
  );

  routes.get(
    "/api/providers/oauth/sessions/:sessionId",
    deps.requireUser,
    async (context) => {
      context.header("Cache-Control", "no-store");
      const denied = requireAdmin(context);
      if (denied) return denied;

      try {
        const snapshot = deps.service.getRelaySession({
          sessionId: context.req.param("sessionId"),
          actorId: context.var.actor.id,
          organizationId: organizationIdOf(
            context.req.raw.headers,
            deps.resolveOrganizationId,
          ),
        });
        return context.json(snapshot);
      } catch (error) {
        if (error instanceof WebProviderOAuthError) {
          return context.json(
            { error: error.message },
            error.status as 400 | 401 | 403 | 404 | 429 | 502 | 503 | 504,
          );
        }
        throw error;
      }
    },
  );

  routes.post(
    "/api/providers/oauth/sessions/:sessionId/code",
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

      const body = (await context.req.json().catch(() => null)) as {
        code?: unknown;
      } | null;
      if (!body || typeof body.code !== "string" || !body.code.trim()) {
        return context.json(
          { error: "Provide the authorization code or redirect URL." },
          400,
        );
      }

      try {
        const snapshot = await deps.service.submitRelayCode({
          sessionId: context.req.param("sessionId"),
          code: body.code,
          actorId: context.var.actor.id,
          organizationId: organizationIdOf(
            context.req.raw.headers,
            deps.resolveOrganizationId,
          ),
        });
        return context.json(snapshot);
      } catch (error) {
        if (error instanceof WebProviderOAuthError) {
          return context.json(
            { error: error.message },
            error.status as 400 | 401 | 403 | 404 | 429 | 502 | 503 | 504,
          );
        }
        throw error;
      }
    },
  );

  routes.delete(
    "/api/providers/oauth/sessions/:sessionId",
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

      try {
        const result = deps.service.cancelRelaySession({
          sessionId: context.req.param("sessionId"),
          actorId: context.var.actor.id,
          organizationId: organizationIdOf(
            context.req.raw.headers,
            deps.resolveOrganizationId,
          ),
        });
        return context.json(result);
      } catch (error) {
        if (error instanceof WebProviderOAuthError) {
          return context.json(
            { error: error.message },
            error.status as 400 | 401 | 403 | 404 | 429 | 502 | 503 | 504,
          );
        }
        throw error;
      }
    },
  );

  routes.post(
    "/api/providers/oauth/:provider/start",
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

      const rawProvider = context.req.param("provider");
      if (!isWebOAuthProviderId(rawProvider)) {
        return context.json(
          { error: "Unsupported OAuth model provider." },
          404,
        );
      }

      const body = (await context.req.json().catch(() => null)) as {
        enterpriseDomain?: unknown;
      } | null;
      const enterpriseDomain =
        typeof body?.enterpriseDomain === "string"
          ? body.enterpriseDomain
          : undefined;

      try {
        const result = await deps.service.startAuthorization({
          provider: rawProvider,
          actorId: context.var.actor.id,
          organizationId: organizationIdOf(
            context.req.raw.headers,
            deps.resolveOrganizationId,
          ),
          ...(enterpriseDomain ? { enterpriseDomain } : {}),
        });
        return context.json(result);
      } catch (error) {
        if (error instanceof WebProviderOAuthError) {
          return context.json(
            { error: error.message },
            error.status as 400 | 401 | 403 | 404 | 429 | 502 | 503 | 504,
          );
        }
        throw error;
      }
    },
  );

  routes.get(
    "/api/providers/oauth/:provider/callback",
    deps.requireUser,
    async (context) => {
      const denied = requireAdmin(context);
      if (denied) return denied;

      const rawProvider = context.req.param("provider");
      if (!isWebOAuthProviderId(rawProvider)) {
        return new Response(
          renderProviderOAuthPopupHtml({
            provider: rawProvider,
            status: "failed",
            error: "Unsupported OAuth model provider.",
            fallbackUrl: deps.service.fallbackSettingsUrl,
          }),
          {
            status: 404,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-store",
            },
          },
        );
      }

      const outcome = await deps.service.handleCallback({
        provider: rawProvider,
        code: context.req.query("code"),
        state: context.req.query("state"),
        error: context.req.query("error"),
        actorId: context.var.actor.id,
        organizationId: organizationIdOf(
          context.req.raw.headers,
          deps.resolveOrganizationId,
        ),
      });

      if (!outcome.ok) {
        return new Response(
          renderProviderOAuthPopupHtml({
            provider: rawProvider,
            status: "failed",
            error: outcome.error,
            fallbackUrl: deps.service.fallbackSettingsUrl,
          }),
          {
            status: outcome.status,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-store",
            },
          },
        );
      }

      return new Response(
        renderProviderOAuthPopupHtml({
          provider: rawProvider,
          status: "connected",
          ...(outcome.email ? { email: outcome.email } : {}),
          fallbackUrl: deps.service.fallbackSettingsUrl,
        }),
        {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          },
        },
      );
    },
  );

  routes.delete(
    "/api/providers/oauth/:provider",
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

      const rawProvider = context.req.param("provider");
      if (!isWebOAuthProviderId(rawProvider)) {
        return context.json(
          { error: "Unsupported OAuth model provider." },
          404,
        );
      }

      const result = await deps.service.disconnect({
        provider: rawProvider,
        actorId: context.var.actor.id,
        organizationId: organizationIdOf(
          context.req.raw.headers,
          deps.resolveOrganizationId,
        ),
      });
      return context.json(result);
    },
  );

  return routes;
}
