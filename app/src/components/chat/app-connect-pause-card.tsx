import {
  IconAlertCircle,
  IconCheck,
  IconPlugConnected,
  IconPlugOff,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppAccessAction,
  appAccessSentence,
} from "@/components/plugins/app-access-action";
import { AppMark } from "@/components/plugins/plugin-logo";
import { Button } from "@/components/ui/button";
import { agentQueryOptions } from "@/lib/agents/queries";
import {
  type AppAccess,
  appAccessKeys,
  botAppQueryOptions,
} from "@/lib/app-access/queries";
import type {
  SubmitToolOutputPayload,
  SubmitToolOutputResult,
} from "@/lib/chat/types";
import { useDeclaredBotId } from "@/lib/copilot/active-bot";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  subscribeAppConnected,
  subscribeOAuthComplete,
} from "@/lib/plugins/app-connect-handoff";
import { confirmBrokeredConnectionMutationOptions } from "@/lib/plugins/mutations";

export type AppConnectPauseToolPart = {
  type: string;
  toolCallId: string;
  state:
    | "input-streaming"
    | "input-available"
    | "output-available"
    | "output-error"
    | "output-denied";
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

export type AppConnectPauseCardProps = {
  part: AppConnectPauseToolPart;
  agentId?: string;
  runId?: string | null;
  /** True only when this card is still the latest item in the thread. */
  isLatest?: boolean;
  onSubmitToolOutput?: (
    payload: SubmitToolOutputPayload,
  ) => Promise<SubmitToolOutputResult>;
};

const POLL_INTERVAL_MS = 2_000;

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * In-chat pause card for `request_app_connect`.
 *
 * - Reuses `AppAccessAction` so Personal owners, Team admins, Team owners, and non-admin members
 *   all follow the exact 8-state app access flow.
 * - Polls DB-backed `botAppQueryOptions` every 2s while waiting (never polls broker confirm).
 * - Calls `confirmBrokeredConnectionMutationOptions` ONLY for brokered consent apps, at most once
 *   in-flight per `BroadcastChannel("supabots-app-connect")` or `window.focus` event.
 * - Auto-resumes ONLY when `state === "ready"` AND the card is still the latest item in the thread;
 *   otherwise renders a manual `Continue` button. Treats HTTP 409 as already-settled.
 */
export function AppConnectPauseCard({
  part,
  agentId: agentIdProp,
  runId,
  isLatest = true,
  onSubmitToolOutput,
}: AppConnectPauseCardProps) {
  const declaredBotId = useDeclaredBotId();
  const effectiveAgentId = agentIdProp ?? declaredBotId ?? "";
  const queryClient = useQueryClient();

  const args = asObject(part.input);
  const output = asObject(part.output);

  const app = asString(args.app) || asString(output.app);
  const reason = asString(args.reason);
  const requestId =
    typeof args.requestId === "string" ? args.requestId : undefined;

  const waiting = part.state === "input-available";
  const streaming = part.state === "input-streaming";
  const done =
    part.state === "output-available" ||
    part.state === "output-error" ||
    part.state === "output-denied";

  const live = useQuery({
    ...botAppQueryOptions(effectiveAgentId, app),
    enabled: Boolean(effectiveAgentId && app) && (waiting || done),
    refetchOnMount: waiting ? "always" : true,
    refetchOnWindowFocus: true,
    refetchInterval: waiting ? POLL_INTERVAL_MS : false,
  });

  const botName = useQuery({
    ...agentQueryOptions(effectiveAgentId),
    enabled: Boolean(effectiveAgentId),
  }).data?.name;
  const edition =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition ?? "team";

  const confirmBrokered = useMutation(
    confirmBrokeredConnectionMutationOptions(queryClient),
  );
  const confirmingRef = useRef(false);
  const accessRef = useRef<AppAccess | undefined>(undefined);
  accessRef.current = live.data;

  const triggerBrokeredConfirm = useCallback(async () => {
    const current = accessRef.current;
    if (!waiting || !current) return;
    if (current.state === "ready") return;
    // Only brokered consent apps require vendor-side confirmation.
    if (current.source !== "directory" || current.connect !== "consent") {
      return;
    }
    if (confirmingRef.current) return;
    confirmingRef.current = true;
    try {
      await confirmBrokered.mutateAsync(current.key);
    } catch {
      // Quietly fall back to the DB-backed poll state.
    } finally {
      confirmingRef.current = false;
      if (effectiveAgentId && app) {
        void queryClient.invalidateQueries({
          queryKey: appAccessKeys.app(effectiveAgentId, app),
        });
      }
    }
  }, [waiting, confirmBrokered, queryClient, effectiveAgentId, app]);

  // Event-driven wakeup on same-origin popup postMessage, BroadcastChannel, and window focus.
  useEffect(() => {
    if (!waiting || !effectiveAgentId || !app) return;

    const refreshAndConfirm = (serverId?: string) => {
      const currentKey = accessRef.current?.key;
      if (
        serverId &&
        currentKey &&
        serverId !== currentKey &&
        serverId !== app
      ) {
        return;
      }
      void queryClient.invalidateQueries({
        queryKey: appAccessKeys.app(effectiveAgentId, app),
      });
      void triggerBrokeredConfirm();
    };

    const unsubscribePostMessage = subscribeOAuthComplete((message) => {
      if (message.status === "connected") {
        refreshAndConfirm(message.appId);
      } else {
        void queryClient.invalidateQueries({
          queryKey: appAccessKeys.app(effectiveAgentId, app),
        });
      }
    });
    const unsubscribeBroadcast = subscribeAppConnected((serverId) => {
      refreshAndConfirm(serverId);
    });
    const onFocus = () => {
      refreshAndConfirm();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      unsubscribePostMessage();
      unsubscribeBroadcast();
      window.removeEventListener("focus", onFocus);
    };
  }, [waiting, effectiveAgentId, app, queryClient, triggerBrokeredConfirm]);

  const submittedRef = useRef(false);
  const autoResumedRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submitIntent = useCallback(
    async (intent: "check" | "requested" | "cancelled") => {
      if (!runId || !onSubmitToolOutput || submittedRef.current) return;
      submittedRef.current = true;
      setSubmitting(true);
      setConflictNotice(null);
      setError(null);
      try {
        const res = await onSubmitToolOutput({
          runId,
          toolCallId: part.toolCallId,
          output: { intent, app },
          ...(requestId ? { requestId } : {}),
        });
        if (!res.ok) {
          submittedRef.current = false;
          if (res.status === 409) {
            // 409 may mean either RunAlreadyActiveError (busy) or already settled in another tab.
            // Keep the card retryable until refetched `part.state` confirms settlement.
            setConflictNotice(
              "Another action is in progress or this step already settled. Click Continue to retry if needed.",
            );
            return;
          }
          setError(res.error);
        }
      } catch (err) {
        submittedRef.current = false;
        setError(
          err instanceof Error && err.message.trim()
            ? err.message
            : "Couldn't continue right now. Please try again.",
        );
      } finally {
        setSubmitting(false);
      }
    },
    [runId, onSubmitToolOutput, part.toolCallId, app, requestId],
  );

  const isReady = live.data?.state === "ready";
  const canInteract = waiting && Boolean(runId && onSubmitToolOutput);
  const hasPendingRequest = Boolean(live.data?.request);
  const isUnactionableByUser =
    live.data?.state === "shared_not_approved" ||
    (live.data?.state === "reconnect" && live.data.accountHolder === "owner");
  const showContinueButton =
    isReady ||
    hasPendingRequest ||
    isUnactionableByUser ||
    (!live.isPending && !live.data);
  const continueIntent: "check" | "requested" =
    !isReady && hasPendingRequest ? "requested" : "check";

  // Auto-resume at most once automatically when state === "ready" AND this card is the latest item.
  useEffect(() => {
    if (!canInteract || !isReady || !isLatest || autoResumedRef.current) return;
    autoResumedRef.current = true;
    void submitIntent("check");
  }, [canInteract, isReady, isLatest, submitIntent]);

  const displayName = live.data?.displayName || app || "App";
  const appKey = live.data?.key || app;

  if (done) {
    const status = asString(output.status);
    const unavailableReason = asString(output.reason);
    return (
      <div
        className="my-0.5 flex min-w-0 items-center gap-1.5 py-1 text-[12.5px] leading-5"
        data-app-connect-status={status || "settled"}
      >
        {status === "connected" ? (
          <>
            <IconCheck
              aria-hidden="true"
              className="size-3.5 shrink-0 text-success"
              stroke={2.25}
            />
            <span className="inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-[4px] text-muted-foreground [&>img]:size-3.5 [&>span]:text-[10px] [&>svg]:size-3.5">
              <AppMark
                appKey={appKey}
                logo={live.data?.logo}
                name={displayName}
              />
            </span>
            <span className="min-w-0 truncate font-medium text-foreground/85">
              Connected {displayName}
            </span>
          </>
        ) : status === "requested" ? (
          <>
            <IconPlugConnected
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 truncate font-medium text-foreground/85">
              {isReady
                ? `${displayName} is ready now`
                : `Requested access to ${displayName}`}
            </span>
          </>
        ) : status === "cancelled" || part.state === "output-denied" ? (
          <>
            <IconPlugOff
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 truncate text-muted-foreground">
              Cancelled connecting {displayName}
            </span>
          </>
        ) : status === "unknown_app" ? (
          <>
            <IconAlertCircle
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 truncate text-muted-foreground">
              {displayName} wasn't found in available apps
            </span>
          </>
        ) : (
          <>
            <IconAlertCircle
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 text-muted-foreground">
              {unavailableReason || `${displayName} isn't available yet`}
            </span>
          </>
        )}
      </div>
    );
  }

  const showExtraAccessSentence =
    Boolean(live.data) &&
    !isReady &&
    (!reason || live.data?.state !== "not_connected");

  return (
    <div
      className="my-1"
      data-app-connect-card={app}
      data-state={live.data?.state ?? (live.isPending ? "loading" : "unknown")}
    >
      <div className="liquid-card w-full max-w-xl rounded-card px-3.5 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div className="liquid-inset flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-[7px] text-muted-foreground [&>img]:size-4 [&>span]:text-xs [&>svg]:size-4">
              <AppMark
                appKey={appKey}
                logo={live.data?.logo}
                name={displayName}
              />
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <h3 className="min-w-0 truncate font-medium text-foreground text-sm leading-tight">
                {displayName}
              </h3>
              {streaming ? (
                <p className="text-muted-foreground text-xs leading-snug">
                  Preparing connection…
                </p>
              ) : isReady ? (
                <p className="text-muted-foreground text-xs leading-snug">
                  {isLatest && submitting
                    ? `${displayName} is connected. Continuing…`
                    : `${displayName} is ready now.`}
                </p>
              ) : (
                <>
                  {reason ? (
                    <p className="text-muted-foreground text-xs leading-snug">
                      {reason}
                    </p>
                  ) : null}
                  {live.isPending ? null : live.data ? (
                    showExtraAccessSentence ? (
                      <p className="text-muted-foreground text-xs leading-snug">
                        {appAccessSentence(live.data, botName, edition)}
                      </p>
                    ) : null
                  ) : (
                    <p
                      className="text-muted-foreground text-xs leading-snug"
                      role="alert"
                    >
                      {displayName}'s status couldn't be loaded.
                    </p>
                  )}
                </>
              )}
            </div>
          </div>

          {canInteract ? (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
              {live.data && !isReady && effectiveAgentId ? (
                <AppAccessAction
                  access={live.data}
                  agentId={effectiveAgentId}
                  fromChat
                  onRequestSuccess={() => {
                    void submitIntent("requested");
                  }}
                />
              ) : null}

              {showContinueButton ? (
                <Button
                  disabled={submitting}
                  onClick={() => void submitIntent(continueIntent)}
                  size="sm"
                  type="button"
                  variant={isReady ? "default" : "outline"}
                >
                  {submitting ? "Continuing…" : "Continue"}
                </Button>
              ) : null}

              <Button
                className="text-muted-foreground hover:text-foreground"
                disabled={submitting}
                onClick={() => void submitIntent("cancelled")}
                size="sm"
                type="button"
                variant="ghost"
              >
                Skip
              </Button>
            </div>
          ) : waiting ? (
            <p className="text-muted-foreground text-xs">
              Waiting for your response…
            </p>
          ) : null}
        </div>

        {conflictNotice ? (
          <p className="mt-1.5 text-muted-foreground text-xs" role="status">
            {conflictNotice}
          </p>
        ) : null}

        {error ? (
          <p className="mt-1.5 text-destructive text-xs" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
