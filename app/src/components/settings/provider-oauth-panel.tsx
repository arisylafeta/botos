import type {
  CapabilityProviderId,
  MediaProviderStatus,
} from "@openbot/shared/provider-registry";
import {
  IconCircleCheckFilled,
  IconCopy,
  IconExternalLink,
  IconLock,
} from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { PrimaryButton } from "@/components/liquid";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { PiProviderSpec } from "@/lib/ai-connection/pi-providers";
import {
  cancelProviderOAuthSession,
  claimCenteredOAuthPopup,
  disconnectProviderOAuthMutationOptions,
  invalidateProviderOAuthQueries,
  isSafeHttpsUrl,
  navigateClaimedPopup,
  pollProviderOAuthSession,
  type RelaySessionSnapshot,
  startProviderOAuth,
  submitProviderOAuthCode,
  subscribeProviderOAuthComplete,
  type WebOAuthProviderId,
  type WebOAuthProviderStatus,
  type WebOAuthStatusResponse,
} from "@/lib/ai-connection/web-oauth";
import { ClientError } from "@/lib/client";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

export const CORE_OAUTH_PROVIDER_MAP: Partial<
  Record<CapabilityProviderId, WebOAuthProviderId>
> = {
  google: "google",
  openai: "openai-codex",
  anthropic: "anthropic",
};

export const PI_OAUTH_PROVIDER_MAP: Readonly<
  Record<string, WebOAuthProviderId>
> = {
  openrouter: "openrouter",
  "github-copilot": "github-copilot",
};

const OAUTH_BUTTON_LABEL: Record<WebOAuthProviderId, string> = {
  google: "Sign in with Google",
  openrouter: "Sign in with OpenRouter",
  "github-copilot": "Sign in with GitHub Copilot",
  "openai-codex": "Sign in with ChatGPT",
  anthropic: "Sign in with Claude",
};

export const OAUTH_CONNECTED_LABEL: Record<WebOAuthProviderId, string> = {
  google: "Connected via Google OAuth",
  openrouter: "Connected via OpenRouter OAuth",
  "github-copilot": "Connected via GitHub Copilot OAuth",
  "openai-codex": "Connected via ChatGPT OAuth",
  anthropic: "Connected via Claude OAuth",
};

const OAUTH_DESCRIPTION: Record<WebOAuthProviderId, string> = {
  google:
    "Sign in with Google to authorize Gemini API access. Tokens are encrypted in your Vault and refreshed automatically.",
  openrouter:
    "Sign in with OpenRouter to mint an encrypted API key automatically via PKCE.",
  "github-copilot":
    "Sign in with your GitHub Copilot account using a one-time device code.",
  "openai-codex":
    "Sign in with your ChatGPT Plus or Pro subscription and paste the final redirect URL.",
  anthropic:
    "Sign in with your Claude Pro or Max subscription and paste the final redirect URL.",
};

/**
 * Reusable OAuth sign-in / connected-status / disconnect panel rendered inside
 * `AiModelsSettings`'s `renderProviderOAuth` and `renderPiProviderOAuth` slots.
 */
export function ProviderOAuthPanel({
  providerId,
  status,
}: {
  providerId: WebOAuthProviderId;
  status: WebOAuthProviderStatus;
}) {
  const disconnectOAuth = useMutation(
    disconnectProviderOAuthMutationOptions(queryClient),
  );
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [relaySession, setRelaySession] = useState<RelaySessionSnapshot | null>(
    null,
  );
  const [manualCode, setManualCode] = useState("");
  const [enterpriseDomain, setEnterpriseDomain] = useState("");
  const [copiedCode, setCopiedCode] = useState(false);
  const [connectedOverride, setConnectedOverride] = useState<{
    connected: boolean;
    email?: string;
  } | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const pendingId = activeSessionIdRef.current;
      activeSessionIdRef.current = null;
      if (pendingId) {
        void cancelProviderOAuthSession(pendingId).catch(() => {});
      }
    };
  }, []);

  // Listen for same-origin popup postMessage + BroadcastChannel completion.
  useEffect(() => {
    if (!waiting) return;
    return subscribeProviderOAuthComplete((event) => {
      if (event.provider !== providerId) return;
      setWaiting(false);
      setBusy(false);
      if (event.status === "connected") {
        setError(null);
        setConnectedOverride({
          connected: true,
          ...(event.email ? { email: event.email } : {}),
        });
        void invalidateProviderOAuthQueries(queryClient);
      } else {
        setError(
          event.error ?? "OAuth authorization wasn't completed. Try again.",
        );
      }
    });
  }, [providerId, waiting]);

  // Poll Pi Relay device-code session (GitHub Copilot) until connected or failed.
  useEffect(() => {
    if (relaySession?.flow !== "device" || relaySession.status !== "waiting") {
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const timer = setInterval(async () => {
      if (cancelled) return;
      try {
        const next = await pollProviderOAuthSession(
          relaySession.sessionId,
          controller.signal,
        );
        if (cancelled) return;
        setRelaySession(next);
        if (next.status === "connected") {
          activeSessionIdRef.current = null;
          setWaiting(false);
          setBusy(false);
          setError(null);
          setConnectedOverride({ connected: true });
          void invalidateProviderOAuthQueries(queryClient);
        } else if (next.status === "failed" || next.status === "canceled") {
          activeSessionIdRef.current = null;
          setWaiting(false);
          setBusy(false);
          setError(next.error ?? "OAuth sign-in did not complete.");
        }
      } catch (err) {
        if (cancelled) return;
        // M6: Treat 404/410 as terminal session expiry instead of polling forever.
        if (
          err instanceof ClientError &&
          (err.status === 404 || err.status === 410)
        ) {
          cancelled = true;
          clearInterval(timer);
          activeSessionIdRef.current = null;
          setRelaySession(null);
          setWaiting(false);
          setBusy(false);
          setError("Sign-in expired. Please try again.");
        }
      }
    }, 2_000);

    return () => {
      cancelled = true;
      controller.abort();
      clearInterval(timer);
    };
  }, [relaySession]);

  const handleStart = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    // M7: Claim the popup synchronously inside the click handler before awaiting `/start`
    // for popup-based flows (redirect & manual-code). Device-code (`github-copilot`) shows
    // the one-time code first with a clickable link, so no blank popup is opened up front.
    const shouldClaimPopup = providerId !== "github-copilot";
    const claimedPopup = shouldClaimPopup
      ? claimCenteredOAuthPopup(540, 680)
      : null;
    try {
      const started = await startProviderOAuth(providerId, {
        ...(providerId === "github-copilot" && enterpriseDomain.trim()
          ? { enterpriseDomain: enterpriseDomain.trim() }
          : {}),
      });
      // M5: If unmounted while `/start` was in flight, clean up the popup and cancel any
      // server-side relay session immediately so ports/sessions never leak.
      if (!mountedRef.current) {
        try {
          claimedPopup?.close();
        } catch {
          // Ignore close errors.
        }
        if (started.flow !== "redirect") {
          void cancelProviderOAuthSession(started.sessionId).catch(() => {});
        }
        return;
      }
      if (!isSafeHttpsUrl(started.authorizationUrl)) {
        try {
          claimedPopup?.close();
        } catch {
          // Ignore close errors.
        }
        if (started.flow !== "redirect") {
          void cancelProviderOAuthSession(started.sessionId).catch(() => {});
        }
        setBusy(false);
        setWaiting(false);
        setError("OAuth provider returned an unsafe sign-in URL.");
        return;
      }
      if (started.flow === "redirect") {
        setWaiting(true);
        setBusy(false);
        navigateClaimedPopup(claimedPopup, started.authorizationUrl, {
          fallbackRedirect: true,
        });
      } else {
        activeSessionIdRef.current = started.sessionId;
        setRelaySession({
          sessionId: started.sessionId,
          provider: providerId as
            | "github-copilot"
            | "openai-codex"
            | "anthropic",
          flow: started.flow,
          status: "waiting",
          authorizationUrl: started.authorizationUrl,
          instructions: started.instructions,
          userCode: started.userCode,
        });
        setWaiting(true);
        setBusy(false);
        if (started.flow === "manual-code") {
          // M7: Never navigate the main app tab away on manual-code flows — if the popup
          // was blocked, the user clicks the `<a target="_blank">` button below while keeping
          // the session ID and paste box intact.
          navigateClaimedPopup(claimedPopup, started.authorizationUrl, {
            fallbackRedirect: false,
          });
        } else {
          try {
            claimedPopup?.close();
          } catch {
            // Ignore close errors.
          }
        }
      }
    } catch (err) {
      try {
        claimedPopup?.close();
      } catch {
        // Ignore close errors.
      }
      if (!mountedRef.current) return;
      setBusy(false);
      setWaiting(false);
      setError(
        err instanceof Error ? err.message : "Couldn't start OAuth sign-in.",
      );
    }
  };

  const handleSubmitManualCode = async () => {
    if (!relaySession || !manualCode.trim() || busy) return;
    setError(null);
    setBusy(true);
    try {
      const result = await submitProviderOAuthCode(
        relaySession.sessionId,
        manualCode.trim(),
      );
      setRelaySession(result);
      setBusy(false);
      if (result.status === "connected") {
        activeSessionIdRef.current = null;
        setWaiting(false);
        setManualCode("");
        setConnectedOverride({ connected: true });
        void invalidateProviderOAuthQueries(queryClient);
      } else if (result.status === "failed") {
        activeSessionIdRef.current = null;
        setWaiting(false);
        setError(result.error ?? "Couldn't complete OAuth sign-in.");
      }
    } catch (err) {
      setBusy(false);
      setError(
        err instanceof Error ? err.message : "Couldn't complete OAuth sign-in.",
      );
    }
  };

  const handleCancel = async () => {
    const pendingId = activeSessionIdRef.current;
    activeSessionIdRef.current = null;
    setRelaySession(null);
    setWaiting(false);
    setBusy(false);
    setManualCode("");
    if (pendingId) {
      await cancelProviderOAuthSession(pendingId).catch(() => {});
    }
  };

  const handleDisconnect = async () => {
    if (disconnectOAuth.isPending) return;
    setError(null);
    try {
      await disconnectOAuth.mutateAsync(providerId);
      setRelaySession(null);
      setWaiting(false);
      setConnectedOverride({ connected: false });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Couldn't disconnect OAuth.",
      );
    }
  };

  const isConnected =
    connectedOverride !== null
      ? connectedOverride.connected
      : status.connected || relaySession?.status === "connected";
  const email = connectedOverride?.email ?? status.email;

  return (
    <div className="flex flex-col gap-3" data-oauth-provider={providerId}>
      {isConnected ? (
        <div className="flex flex-col gap-2.5">
          <div
            className="flex items-center justify-between gap-2.5 rounded-[14px] border border-foreground/[0.08] bg-foreground/[0.03] px-3.5 py-2.5 dark:bg-white/[0.04]"
            role="status"
          >
            <div className="flex min-w-0 items-center gap-2">
              <IconCircleCheckFilled
                aria-hidden="true"
                className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
              />
              <span className="truncate font-medium text-[13px] text-foreground">
                {email
                  ? `${OAUTH_CONNECTED_LABEL[providerId]} · ${email}`
                  : OAUTH_CONNECTED_LABEL[providerId]}
              </span>
            </div>
            <Button
              className="shrink-0 rounded-full text-destructive hover:text-destructive"
              disabled={disconnectOAuth.isPending || busy}
              onClick={() => void handleDisconnect()}
              size="xs"
              type="button"
              variant="outline"
            >
              {disconnectOAuth.isPending ? "Disconnecting…" : "Disconnect"}
            </Button>
          </div>
          <p className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <IconLock
              aria-hidden="true"
              className="size-3.5 shrink-0"
              stroke={1.75}
            />
            Encrypted in Vault and refreshed automatically.
          </p>
        </div>
      ) : relaySession?.status === "waiting" ? (
        <div className="flex flex-col gap-3">
          {relaySession.userCode ? (
            <div className="flex items-center justify-between gap-2 rounded-[14px] border border-foreground/[0.08] bg-foreground/[0.03] px-3.5 py-2.5 dark:bg-white/[0.04]">
              <div className="min-w-0">
                <p className="text-[11.5px] text-muted-foreground">
                  One-time device code
                </p>
                <p className="font-mono font-semibold text-base tracking-wider text-foreground">
                  {relaySession.userCode}
                </p>
              </div>
              <Button
                className="rounded-full"
                onClick={() => {
                  if (!relaySession.userCode) return;
                  void navigator.clipboard
                    ?.writeText(relaySession.userCode)
                    .then(() => {
                      setCopiedCode(true);
                      setTimeout(() => setCopiedCode(false), 2000);
                    })
                    .catch(() => {});
                }}
                size="xs"
                type="button"
                variant="outline"
              >
                <IconCopy
                  aria-hidden="true"
                  className="size-3.5"
                  stroke={1.75}
                />
                {copiedCode ? "Copied" : "Copy code"}
              </Button>
            </div>
          ) : null}

          {relaySession.authorizationUrl &&
          isSafeHttpsUrl(relaySession.authorizationUrl) ? (
            <div>
              <a
                className={cn(
                  buttonVariants({ size: "sm", variant: "outline" }),
                  "rounded-full",
                )}
                href={relaySession.authorizationUrl}
                rel="noopener noreferrer"
                target="_blank"
              >
                Open sign-in page
                <IconExternalLink
                  aria-hidden="true"
                  className="size-3.5"
                  stroke={1.75}
                />
              </a>
            </div>
          ) : null}

          {relaySession.flow === "manual-code" ? (
            <Field>
              <FieldLabel htmlFor={`oauth-code-${providerId}`}>
                Redirect URL or authorization code
              </FieldLabel>
              <div className="flex gap-2">
                <Input
                  autoComplete="off"
                  disabled={busy}
                  id={`oauth-code-${providerId}`}
                  onChange={(event) => {
                    setError(null);
                    setManualCode(event.target.value);
                  }}
                  placeholder="Paste the redirect URL from your browser"
                  spellCheck={false}
                  value={manualCode}
                />
                <PrimaryButton
                  disabled={!manualCode.trim() || busy}
                  onClick={() => void handleSubmitManualCode()}
                  size="sm"
                  type="button"
                >
                  {busy ? "Finishing…" : "Finish"}
                </PrimaryButton>
              </div>
              <FieldDescription>
                After approving sign-in, copy the browser URL (even if localhost
                says it can&apos;t connect) and paste it here.
              </FieldDescription>
            </Field>
          ) : (
            <p className="text-[12.5px] text-muted-foreground">
              {relaySession.progress ?? "Waiting for approval in GitHub…"}
            </p>
          )}

          <div>
            <Button
              className="rounded-full"
              onClick={() => void handleCancel()}
              size="xs"
              type="button"
              variant="ghost"
            >
              Cancel sign-in
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <p className="text-[12.5px] text-muted-foreground leading-relaxed">
            {OAUTH_DESCRIPTION[providerId]}
          </p>

          {providerId === "github-copilot" ? (
            <Field>
              <FieldLabel htmlFor="copilot-enterprise-domain">
                GitHub Enterprise domain (optional)
              </FieldLabel>
              <Input
                autoComplete="off"
                disabled={busy}
                id="copilot-enterprise-domain"
                onChange={(event) => setEnterpriseDomain(event.target.value)}
                placeholder="Leave blank for github.com"
                spellCheck={false}
                value={enterpriseDomain}
              />
            </Field>
          ) : null}

          {waiting ? (
            <div className="flex items-center gap-3">
              <span className="text-[12.5px] text-muted-foreground">
                Waiting for authorization in the popup window…
              </span>
              <Button
                className="rounded-full"
                onClick={() => void handleCancel()}
                size="xs"
                type="button"
                variant="ghost"
              >
                Cancel
              </Button>
            </div>
          ) : (
            <div>
              <PrimaryButton
                disabled={busy || !status.available}
                onClick={() => void handleStart()}
                size="sm"
                type="button"
              >
                {busy ? "Starting…" : OAUTH_BUTTON_LABEL[providerId]}
              </PrimaryButton>
            </div>
          )}
        </div>
      )}

      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Builds the `renderProviderOAuth` and `renderPiProviderOAuth` slot callbacks for
 * `AiModelsSettings` whenever the server reports any available Web OAuth provider.
 */
export function createWebProviderOAuthRenderers(
  oauthStatus: WebOAuthStatusResponse | null | undefined,
): {
  renderProviderOAuth?: (
    provider: MediaProviderStatus,
    onClose: () => void,
  ) => ReactNode;
  renderPiProviderOAuth?: (
    provider: PiProviderSpec,
    onClose: () => void,
  ) => ReactNode;
} {
  if (!oauthStatus) return {};

  const hasCoreOAuth = Object.values(CORE_OAUTH_PROVIDER_MAP).some(
    (id) => id && oauthStatus.providers[id]?.available,
  );
  const hasPiOAuth = Object.values(PI_OAUTH_PROVIDER_MAP).some(
    (id) => oauthStatus.providers[id]?.available,
  );

  return {
    ...(hasCoreOAuth
      ? {
          renderProviderOAuth: (provider: MediaProviderStatus) => {
            const oauthId = CORE_OAUTH_PROVIDER_MAP[provider.id];
            if (!oauthId) return null;
            const status = oauthStatus.providers[oauthId];
            if (!status?.available && !status?.connected) return null;
            return <ProviderOAuthPanel providerId={oauthId} status={status} />;
          },
        }
      : {}),
    ...(hasPiOAuth
      ? {
          renderPiProviderOAuth: (spec: PiProviderSpec) => {
            const oauthId = PI_OAUTH_PROVIDER_MAP[spec.id];
            if (!oauthId) return null;
            const status = oauthStatus.providers[oauthId];
            if (!status?.available && !status?.connected) return null;
            return <ProviderOAuthPanel providerId={oauthId} status={status} />;
          },
        }
      : {}),
  };
}
