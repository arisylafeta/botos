/**
 * Shared types, schemas, SSRF/URL validators, and popup HTML adapter for Web Model Provider OAuth.
 */

import { isIP } from "node:net";
import type { OAuthProviderInterface } from "@mariozechner/pi-ai";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { z } from "zod";
import type { GoogleOAuthClientConfig } from "./google-oauth";
import { renderPopupCompleteHtml } from "./oauth-kit";
import type {
  CredentialAdminService,
  CredentialSecretReader,
  CredentialStatusReader,
  CredentialStore,
} from "./vault-crypto";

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

export const PROVIDER_OAUTH_COMPLETE_MESSAGE_TYPE =
  "supabots:provider-oauth-complete";
export const PROVIDER_OAUTH_BROADCAST_CHANNEL = "supabots-provider-oauth";
export const SAFE_REFRESH_FAILED_MESSAGE =
  "Model provider sign-in expired. Reconnect in Settings → AI & Models.";
export const DEFAULT_ORG_ID = "default";

export type WebOAuthClientConfig = GoogleOAuthClientConfig;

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
  | { flow: "redirect"; authorizationUrl: string }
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

export const googleSecretSchema = z.object({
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

export const openRouterSecretSchema = z.object({
  version: z.literal(1),
  provider: z.literal("openrouter"),
  apiKey: z.string().min(1),
  createdAt: z.number().finite().positive(),
});

export const piOAuthSecretSchema = z.object({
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

export const storedSecretSchema = z.union([
  googleSecretSchema,
  openRouterSecretSchema,
  piOAuthSecretSchema,
]);

export type StoredWebOAuthSecret = z.infer<typeof storedSecretSchema>;

export type FetchFn = (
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

export class WebProviderOAuthError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "WebProviderOAuthError";
    this.status = status;
  }
}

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

/** Validates a public GitHub Enterprise Server hostname, blocking IPs/loopback/private suffixes. */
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

/** Rejects non-HTTPS authorization URLs before handing them to the browser. */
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

export function sanitizeRelayError(error: unknown): string {
  const raw =
    error instanceof Error ? error.message : "OAuth sign-in did not complete.";
  const scrubbed = sanitizeRunError(raw);
  const firstLine =
    scrubbed.split(/\r?\n/)[0]?.trim() || "OAuth sign-in failed.";
  return firstLine.length > 220 ? `${firstLine.slice(0, 217)}...` : firstLine;
}

export function extractUserCode(
  instructions: string | undefined,
): string | undefined {
  if (!instructions) return undefined;
  const match = /Enter code:\s*([A-Z0-9-]+)/i.exec(instructions);
  return match?.[1]?.trim() || undefined;
}

/** Renders self-closing OAuth completion HTML via unified `OAuthKit.renderPopupCompleteHtml`. */
export function renderProviderOAuthPopupHtml(input: {
  provider: string;
  status: "connected" | "failed";
  email?: string;
  error?: string;
  fallbackUrl: string;
}): string {
  const label = isWebOAuthProviderId(input.provider)
    ? WEB_OAUTH_PROVIDERS[input.provider].displayName
    : input.provider;
  return renderPopupCompleteHtml({
    ok: input.status === "connected",
    label,
    origin: "",
    provider: input.provider,
    messageType: PROVIDER_OAUTH_COMPLETE_MESSAGE_TYPE,
    broadcastChannel: PROVIDER_OAUTH_BROADCAST_CHANNEL,
    ...(input.email ? { email: input.email } : {}),
    ...(input.error ? { error: input.error } : {}),
    fallbackUrl: input.fallbackUrl,
  });
}
