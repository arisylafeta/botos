/**
 * Web-native Model Provider OAuth client + popup/BroadcastChannel handoff helpers.
 *
 * Supports:
 * - Redirect PKCE popup flows (`google`, `openrouter`)
 * - Pi OAuth Relay Pipe device-code flow (`github-copilot`)
 * - Pi OAuth Relay Pipe manual-code flows (`openai-codex`, `anthropic`)
 */

import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { aiConnectionKeys } from "@/lib/ai-connection/queries";
import { ClientError, client } from "@/lib/client";
import { credentialKeys } from "@/lib/credentials/queries";
import { mediaSettingsKeys } from "@/lib/media/settings";
import { modelKeys } from "@/lib/models/queries";

export type WebOAuthProviderId =
  | "google"
  | "openrouter"
  | "github-copilot"
  | "openai-codex"
  | "anthropic";

export type WebOAuthFlowKind = "redirect" | "device" | "manual-code";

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

export type StartWebOAuthResult =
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
  provider: "github-copilot" | "openai-codex" | "anthropic";
  flow: "device" | "manual-code";
  status: RelaySessionStatus;
  authorizationUrl?: string;
  instructions?: string;
  userCode?: string;
  progress?: string;
  error?: string;
};

export const PROVIDER_OAUTH_COMPLETE_MESSAGE_TYPE =
  "supabots:provider-oauth-complete";
export const PROVIDER_OAUTH_BROADCAST_CHANNEL = "supabots-provider-oauth";

export type ProviderOAuthCompleteEvent = {
  type: typeof PROVIDER_OAUTH_COMPLETE_MESSAGE_TYPE;
  provider: string;
  status: "connected" | "failed";
  email?: string;
  error?: string;
};

const CSRF_HEADERS = { "x-botos-chat": "1" } as const;

export const providerOAuthKeys = {
  all: ["provider-oauth"] as const,
  status: ["provider-oauth", "status"] as const,
};

export function providerOAuthStatusQueryOptions() {
  return queryOptions({
    queryKey: providerOAuthKeys.status,
    queryFn: async ({ signal }): Promise<WebOAuthStatusResponse | null> => {
      try {
        const response = await client("/api/providers/oauth/status", {
          signal,
          fallback: "Couldn't load provider OAuth status.",
        });
        return (await response.json()) as WebOAuthStatusResponse;
      } catch (error) {
        if (
          error instanceof ClientError &&
          (error.status === 404 || error.status === 403)
        ) {
          return null;
        }
        throw error;
      }
    },
  });
}

export async function startProviderOAuth(
  provider: WebOAuthProviderId,
  options?: { enterpriseDomain?: string },
): Promise<StartWebOAuthResult> {
  const response = await client(
    `/api/providers/oauth/${encodeURIComponent(provider)}/start`,
    {
      method: "POST",
      headers: CSRF_HEADERS,
      ...(options?.enterpriseDomain
        ? { body: { enterpriseDomain: options.enterpriseDomain } }
        : {}),
      fallback: "Couldn't start OAuth sign-in.",
    },
  );
  return (await response.json()) as StartWebOAuthResult;
}

export async function pollProviderOAuthSession(
  sessionId: string,
  signal?: AbortSignal,
): Promise<RelaySessionSnapshot> {
  const response = await client(
    `/api/providers/oauth/sessions/${encodeURIComponent(sessionId)}`,
    {
      signal,
      fallback: "Couldn't check OAuth sign-in status.",
    },
  );
  return (await response.json()) as RelaySessionSnapshot;
}

export async function submitProviderOAuthCode(
  sessionId: string,
  code: string,
): Promise<RelaySessionSnapshot> {
  const response = await client(
    `/api/providers/oauth/sessions/${encodeURIComponent(sessionId)}/code`,
    {
      method: "POST",
      headers: CSRF_HEADERS,
      body: { code },
      fallback: "Couldn't complete OAuth sign-in.",
    },
  );
  return (await response.json()) as RelaySessionSnapshot;
}

export async function cancelProviderOAuthSession(
  sessionId: string,
): Promise<void> {
  await client(
    `/api/providers/oauth/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "DELETE",
      headers: CSRF_HEADERS,
      fallback: "Couldn't cancel OAuth sign-in.",
    },
  );
}

export async function disconnectProviderOAuth(
  provider: WebOAuthProviderId,
): Promise<void> {
  await client(`/api/providers/oauth/${encodeURIComponent(provider)}`, {
    method: "DELETE",
    headers: CSRF_HEADERS,
    fallback: "Couldn't disconnect OAuth.",
  });
}

export async function invalidateProviderOAuthQueries(
  queryClient: QueryClient,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: providerOAuthKeys.all }),
    queryClient.invalidateQueries({ queryKey: mediaSettingsKeys.all }),
    queryClient.invalidateQueries({ queryKey: aiConnectionKeys.all }),
    queryClient.invalidateQueries({ queryKey: modelKeys.all }),
    queryClient.invalidateQueries({ queryKey: credentialKeys.all }),
  ]);
}

export function disconnectProviderOAuthMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (provider: WebOAuthProviderId) =>
      disconnectProviderOAuth(provider),
    onSuccess: () => invalidateProviderOAuthQueries(queryClient),
  });
}

/**
 * M3: Validates that an OAuth authorization URL uses strictly `https:` with no embedded
 * credentials, blocking `javascript:`, `data:`, `http:`, or malformed URLs before navigation.
 */
export function isSafeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === "https:" &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

function centeredPopupFeatures(width: number, height: number): string {
  const screenX = window.screenX ?? window.screenLeft ?? 0;
  const screenY = window.screenY ?? window.screenTop ?? 0;
  const outerWidth = window.outerWidth || window.innerWidth || 1024;
  const outerHeight = window.outerHeight || window.innerHeight || 768;
  const left = Math.max(0, Math.round(screenX + (outerWidth - width) / 2));
  const top = Math.max(0, Math.round(screenY + (outerHeight - height) / 2));
  return `width=${width},height=${height},left=${left},top=${top},popup=yes,resizable=yes,scrollbars=yes`;
}

/**
 * M7: Synchronously claims a blank centered OAuth popup inside a click handler BEFORE any
 * `await`, so Safari/Chrome popup blockers preserve the user gesture.
 */
export function claimCenteredOAuthPopup(
  width = 540,
  height = 680,
): Window | null {
  if (typeof window === "undefined") return null;
  const popup = window.open(
    "about:blank",
    "supabots-provider-oauth",
    centeredPopupFeatures(width, height),
  );
  if (!popup) return null;
  try {
    popup.focus();
  } catch {
    // Ignore focus restrictions.
  }
  return popup;
}

/**
 * M3 + M7: Navigates a previously claimed popup to a validated HTTPS authorization URL.
 * Falls back to `window.location.assign` ONLY when `fallbackRedirect` is explicitly true
 * (redirect flows); manual-code flows MUST pass `fallbackRedirect: false` so the user never
 * loses the session ID and code paste box.
 */
export function navigateClaimedPopup(
  popup: Window | null,
  url: string,
  options: { fallbackRedirect?: boolean } = {},
): boolean {
  if (typeof window === "undefined") return false;
  if (!isSafeHttpsUrl(url)) {
    try {
      popup?.close();
    } catch {
      // Ignore close errors.
    }
    return false;
  }
  if (popup && !popup.closed) {
    try {
      popup.location.href = url;
      popup.focus();
      return true;
    } catch {
      // Fall through to blocked-popup handling.
    }
  }
  if (options.fallbackRedirect) {
    window.location.assign(url);
    return true;
  }
  return false;
}

/**
 * Opens a centered 540x680 OAuth popup window for a validated HTTPS URL.
 * Falls back to top-level navigation only when `options.fallbackRedirect !== false`.
 */
export function openCenteredOAuthPopup(
  url: string,
  width = 540,
  height = 680,
  options: { fallbackRedirect?: boolean } = { fallbackRedirect: true },
): Window | null {
  if (typeof window === "undefined") return null;
  if (!isSafeHttpsUrl(url)) return null;
  const popup = window.open(
    url,
    "supabots-provider-oauth",
    centeredPopupFeatures(width, height),
  );
  if (!popup) {
    if (options.fallbackRedirect !== false) {
      window.location.assign(url);
    }
    return null;
  }
  try {
    popup.focus();
  } catch {
    // Ignore focus restrictions.
  }
  return popup;
}

function parseCompletionPayload(
  raw: unknown,
): ProviderOAuthCompleteEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Partial<ProviderOAuthCompleteEvent>;
  if (
    data.type !== PROVIDER_OAUTH_COMPLETE_MESSAGE_TYPE ||
    typeof data.provider !== "string" ||
    !data.provider.trim() ||
    (data.status !== "connected" && data.status !== "failed")
  ) {
    return null;
  }
  return {
    type: PROVIDER_OAUTH_COMPLETE_MESSAGE_TYPE,
    provider: data.provider.trim(),
    status: data.status,
    ...(typeof data.email === "string" && data.email.trim()
      ? { email: data.email.trim() }
      : {}),
    ...(typeof data.error === "string" && data.error.trim()
      ? { error: data.error.trim() }
      : {}),
  };
}

/**
 * Subscribes to same-origin `postMessage` AND `BroadcastChannel` completion notifications
 * emitted by `/api/providers/oauth/:provider/callback`.
 */
export function subscribeProviderOAuthComplete(
  onComplete: (event: ProviderOAuthCompleteEvent) => void,
): () => void {
  if (typeof window === "undefined") return () => {};

  const handleWindowMessage = (event: MessageEvent<unknown>) => {
    if (event.origin !== window.location.origin) return;
    const parsed = parseCompletionPayload(event.data);
    if (parsed) onComplete(parsed);
  };
  window.addEventListener("message", handleWindowMessage);

  let channel: BroadcastChannel | null = null;
  const handleChannelMessage = (event: MessageEvent<unknown>) => {
    const parsed = parseCompletionPayload(event.data);
    if (parsed) onComplete(parsed);
  };
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(PROVIDER_OAUTH_BROADCAST_CHANNEL);
      channel.addEventListener("message", handleChannelMessage);
    } catch {
      channel = null;
    }
  }

  return () => {
    window.removeEventListener("message", handleWindowMessage);
    if (channel) {
      channel.removeEventListener("message", handleChannelMessage);
      channel.close();
    }
  };
}
