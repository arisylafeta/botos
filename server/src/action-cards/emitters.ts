import {
  ACTION_CARD_LIMITS,
  type ActionCard,
  SafeHttpUrlSchema,
  SafeMediaUrlSchema,
} from "@openbot/shared/action-card";
import {
  classifyRunError,
  redactSecrets,
  sanitizeRunError,
} from "@openbot/shared/run-error";
import type { ActionCardEventHub } from "./events";
import type { ChannelPresenceTracker } from "./presence";
import { ActionCardConflictError, type ActionCardStore } from "./store";
import type { ActionCardPushNotifier } from "./tools";

export type ActionCardEmitterName =
  | "failed_run"
  | "approval"
  | "routine"
  | "browser_control";

export type ActionCardEmittersDeps = {
  store: ActionCardStore;
  events: ActionCardEventHub;
  presence?: ChannelPresenceTracker;
  notifyPush?: ActionCardPushNotifier;
  logError?: (event: {
    type: "action-card-emitter-failed";
    emitter: ActionCardEmitterName;
    error: string;
  }) => void;
};

export type EmitFailedRunInput = {
  ownerUserId: string;
  botId: string;
  channelId?: string | null;
  runId: string;
  rawError: unknown;
  botName?: string;
};

export type EmitApprovalPendingInput = {
  ownerUserId: string;
  botId: string;
  channelId?: string | null;
  approvalId: string;
  actionPhrase: string;
  botName?: string;
  targetSummary?: string;
  safetyFloor?: string;
  handOff?: boolean;
};

export type EmitRoutineCompletedInput = {
  ownerUserId: string;
  botId: string;
  channelId?: string | null;
  routineId: string;
  routineRunId: string;
  routineName?: string;
  instruction: string;
  replyText: string;
};

export type EmitBrowserControlRequestedInput = {
  ownerUserId: string;
  botId: string;
  channelId?: string | null;
  requestId: string;
  mode?: "takeover" | "secret" | "sign_in";
  reason: string;
  url?: string;
  site?: string;
  fieldLabel?: string;
  screenshotUrl?: string;
  botName?: string;
};

export type SyncBrowserControlSettledInput = {
  ownerUserId: string;
  requestId: string;
  outcome: "approved" | "rejected";
};

/**
 * Truncate to at most `max` UTF-16 code units (matching Zod `.max()` string length checks)
 * without splitting a UTF-16 surrogate pair.
 */
export function truncateUtf16(text: string, max: number): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned || max <= 0) return "";
  if (cleaned.length <= max) return cleaned;
  if (max === 1) return "…";
  let end = max - 1;
  // If the last kept code unit is a high surrogate (0xD800..0xDBFF), back up by 1 so we never split a pair.
  const lastCode = cleaned.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return `${cleaned.slice(0, end)}…`;
}

const truncate = truncateUtf16;

function shortRef(prefix: string, id: string): string {
  const tail =
    id
      .replace(/[^a-zA-Z0-9]/g, "")
      .slice(-6)
      .toUpperCase() || "01";
  return `${prefix}-${tail}`.slice(0, ACTION_CARD_LIMITS.refMax);
}

export function createActionCardEmitters(deps: ActionCardEmittersDeps) {
  const logError =
    deps.logError ??
    ((event) => {
      console.error(JSON.stringify(event));
    });

  const safeRun = (
    emitter: ActionCardEmitterName,
    work: () => Promise<void>,
  ): void => {
    void work().catch((error: unknown) => {
      logError({
        type: "action-card-emitter-failed",
        emitter,
        error: sanitizeRunError(
          error instanceof Error ? error.message : String(error),
        ),
      });
    });
  };

  const maybeNotifyPush = (
    ownerUserId: string,
    card: ActionCard,
    emitter: ActionCardEmitterName,
  ): void => {
    if (!deps.notifyPush) return;
    if (deps.presence?.isUserViewingChannel(ownerUserId, card.channelId)) {
      return;
    }
    try {
      deps.notifyPush(card, ownerUserId);
    } catch (error) {
      logError({
        type: "action-card-emitter-failed",
        emitter,
        error: sanitizeRunError(
          error instanceof Error ? error.message : String(error),
        ),
      });
    }
  };

  return {
    emitFailedRun(input: EmitFailedRunInput): void {
      safeRun("failed_run", async () => {
        const classified = classifyRunError(input.rawError);
        const headline = truncate(
          `${input.botName ? `${input.botName} run failed` : "Bot run failed"}: ${classified.summary}`,
          ACTION_CARD_LIMITS.headlineMax,
        );
        const summary = truncate(
          `Run failed — ${classified.summary}. Inspect the sanitized trace or slide to clear.`,
          ACTION_CARD_LIMITS.summaryMax,
        );

        const { card, created } = await deps.store.upsertCard({
          ownerUserId: input.ownerUserId,
          botId: input.botId,
          channelId: input.channelId ?? null,
          sourceKind: "failed_run",
          sourceRef: input.runId,
          ref: shortRef("RUN", input.runId),
          topic: classified.category.replace(/_/g, " "),
          status: "failed",
          stopReason: "failed",
          kind: "error",
          icons: ["error"],
          headline,
          summary,
          recommendation:
            classified.category === "auth"
              ? "Reconnect or refresh credentials before retrying."
              : "Retry the run once the upstream issue clears.",
          rows: [
            {
              key: "Category",
              lead: classified.category.replace(/_/g, " "),
              tone: "danger",
            },
            {
              key: "Reason",
              lead: truncate(classified.summary, ACTION_CARD_LIMITS.rowLeadMax),
              tone: "warn",
            },
          ],
          preview: {
            type: "error",
            summary: truncate(classified.summary, 300),
            trace: truncate(classified.sanitizedMessage, 4000),
            retryable: classified.category !== "auth",
          },
          ctaLabel: "Slide to clear",
        });

        deps.events.publish(input.ownerUserId, {
          type: created ? "card.created" : "card.updated",
          card,
        });
        maybeNotifyPush(input.ownerUserId, card, "failed_run");
      });
    },

    emitApprovalPending(input: EmitApprovalPendingInput): void {
      safeRun("approval", async () => {
        const actor = input.botName?.trim() || "Your Bot";
        const phrase = truncate(input.actionPhrase, 80) || "run a gated action";
        const headline = truncate(
          `${actor} wants to ${phrase}`,
          ACTION_CARD_LIMITS.headlineMax,
        );
        const summary = truncate(
          input.targetSummary?.trim() ||
            `${actor} paused before executing "${phrase}". Review the details and approve or dismiss.`,
          ACTION_CARD_LIMITS.summaryMax,
        );
        const isHandOff = Boolean(input.handOff);
        const safetyFloor = truncate(
          input.safetyFloor?.trim() ||
            (isHandOff
              ? "Hand-off action — complete this yourself, then mark it done."
              : "Guarded action — requires explicit human confirmation."),
          ACTION_CARD_LIMITS.safetyFloorMax,
        );

        const { card, created } = await deps.store.upsertCard({
          ownerUserId: input.ownerUserId,
          botId: input.botId,
          channelId: input.channelId ?? null,
          sourceKind: "approval",
          sourceRef: input.approvalId,
          ref: shortRef("APR", input.approvalId),
          topic: isHandOff ? "Hand-off" : "Approval",
          status: "needs_you",
          stopReason: "decision",
          kind: "draft",
          icons: ["approval"],
          headline,
          summary,
          recommendation: isHandOff
            ? "Complete this yourself, then slide to mark done."
            : "Approve only if this matches your intent.",
          rows: [
            {
              key: "Action",
              lead: truncate(phrase, ACTION_CARD_LIMITS.rowLeadMax),
              tone: "warn",
            },
          ],
          ctaLabel: isHandOff ? "Slide to mark done" : "Slide to approve",
          safetyFloor,
        });

        deps.events.publish(input.ownerUserId, {
          type: created ? "card.created" : "card.updated",
          card,
        });
        maybeNotifyPush(input.ownerUserId, card, "approval");
      });
    },

    emitRoutineCompleted(input: EmitRoutineCompletedInput): void {
      safeRun("routine", async () => {
        const label =
          input.routineName?.trim() ||
          truncate(input.instruction, 60) ||
          "Scheduled routine";
        const headline = truncate(
          `${label} finished`,
          ACTION_CARD_LIMITS.headlineMax,
        );
        const crispSummary =
          truncate(input.replyText, ACTION_CARD_LIMITS.summaryMax) ||
          "Routine completed with no text output.";

        const { card, created } = await deps.store.upsertCard({
          ownerUserId: input.ownerUserId,
          botId: input.botId,
          channelId: input.channelId ?? null,
          sourceKind: "routine",
          sourceRef: input.routineRunId,
          ref: shortRef("RTN", input.routineRunId),
          topic: "Routine",
          status: "ready",
          stopReason: "review",
          kind: "steps",
          icons: ["calendar", "bot"],
          headline,
          summary: crispSummary,
          verification: {
            passed: true,
            summary: "Scheduled routine run succeeded",
          },
          rows: [
            {
              key: "Routine",
              lead: truncate(label, ACTION_CARD_LIMITS.rowLeadMax),
              tone: "good",
            },
          ],
          preview: {
            type: "steps",
            note: truncate(input.instruction, 300) || "Routine output",
            steps: [
              {
                title: "Result",
                meta: truncate(crispSummary, 120),
              },
            ],
          },
          ctaLabel: "Slide to clear",
        });

        deps.events.publish(input.ownerUserId, {
          type: created ? "card.created" : "card.updated",
          card,
        });
        maybeNotifyPush(input.ownerUserId, card, "routine");
      });
    },

    emitBrowserControlRequested(input: EmitBrowserControlRequestedInput): void {
      safeRun("browser_control", async () => {
        const cleanRequestId = truncate(input.requestId, 128);
        if (!cleanRequestId) return;
        const mode = input.mode ?? "takeover";
        const actor = input.botName?.trim() || "Your Bot";
        const parsedUrl = input.url
          ? SafeHttpUrlSchema.max(500).safeParse(input.url)
          : null;
        const validUrl = parsedUrl?.success ? parsedUrl.data : undefined;
        let derivedHost: string | undefined;
        if (validUrl) {
          try {
            derivedHost = new URL(validUrl).hostname || undefined;
          } catch {
            derivedHost = undefined;
          }
        }
        const cleanSite = input.site?.trim()
          ? truncate(input.site, 160)
          : derivedHost
            ? truncate(derivedHost, 160)
            : undefined;
        const cleanFieldLabel = input.fieldLabel?.trim()
          ? truncate(redactSecrets(input.fieldLabel), 120)
          : undefined;
        const cleanReason =
          truncate(redactSecrets(input.reason), 300) ||
          "Browser session needs your attention.";
        const parsedScreenshot = input.screenshotUrl
          ? SafeMediaUrlSchema.safeParse(input.screenshotUrl)
          : null;
        const validScreenshotUrl = parsedScreenshot?.success
          ? parsedScreenshot.data
          : undefined;

        const headline = truncate(
          mode === "secret"
            ? `${actor} needs ${cleanFieldLabel ?? "a secret"}`
            : mode === "sign_in"
              ? `${actor} needs sign-in${cleanSite ? ` on ${cleanSite}` : ""}`
              : `${actor} needs browser control${cleanSite ? ` on ${cleanSite}` : ""}`,
          ACTION_CARD_LIMITS.headlineMax,
        );
        const summary = truncate(cleanReason, ACTION_CARD_LIMITS.summaryMax);
        const ctaLabel =
          mode === "secret"
            ? "Enter secret"
            : mode === "sign_in"
              ? "Sign in"
              : "Take control";
        const topic =
          mode === "secret"
            ? "Secret entry"
            : mode === "sign_in"
              ? "Sign in"
              : "Browser";
        const sourceRef = truncate(
          `computer-control:${cleanRequestId}`,
          ACTION_CARD_LIMITS.sourceRefMax,
        );

        const rows: ActionCard["rows"] = [];
        if (cleanSite) {
          rows.push({
            key: "Site",
            lead: truncate(cleanSite, ACTION_CARD_LIMITS.rowLeadMax),
            tone: "warn",
          });
        }
        if (cleanFieldLabel) {
          rows.push({
            key: "Field",
            lead: truncate(cleanFieldLabel, ACTION_CARD_LIMITS.rowLeadMax),
            tone: "warn",
          });
        }

        const { card, created } = await deps.store.upsertCard({
          ownerUserId: input.ownerUserId,
          botId: input.botId,
          channelId: input.channelId ?? null,
          sourceKind: "trigger",
          sourceRef,
          ref: shortRef("BRW", cleanRequestId),
          topic,
          status: "needs_you",
          stopReason: "blocked",
          kind: "browser_control",
          icons: ["browser"],
          headline,
          summary,
          rows,
          preview: {
            type: "browser_control",
            mode,
            requestId: cleanRequestId,
            ...(validUrl ? { url: validUrl } : {}),
            ...(cleanSite ? { site: cleanSite } : {}),
            reason: cleanReason,
            ...(cleanFieldLabel ? { fieldLabel: cleanFieldLabel } : {}),
            ...(validScreenshotUrl
              ? { screenshotUrl: validScreenshotUrl }
              : {}),
          },
          ctaLabel,
        });

        deps.events.publish(input.ownerUserId, {
          type: created ? "card.created" : "card.updated",
          card,
        });
        maybeNotifyPush(input.ownerUserId, card, "browser_control");
      });
    },

    syncBrowserControlSettled(input: SyncBrowserControlSettledInput): void {
      safeRun("browser_control", async () => {
        const cleanRequestId = truncate(input.requestId, 128);
        if (!cleanRequestId) return;
        const sourceRef = truncate(
          `computer-control:${cleanRequestId}`,
          ACTION_CARD_LIMITS.sourceRefMax,
        );
        const card = await deps.store.findBySource(
          input.ownerUserId,
          "trigger",
          sourceRef,
        );
        if (!card) return;
        if (
          card.status === "done" &&
          card.resolution?.outcome === input.outcome
        ) {
          return;
        }
        let resolved: ActionCard;
        try {
          resolved = await deps.store.resolveCard(input.ownerUserId, card.id, {
            outcome: input.outcome,
          });
        } catch (error) {
          if (error instanceof ActionCardConflictError) {
            const latest = await deps.store.getForOwner(
              input.ownerUserId,
              card.id,
            );
            if (latest?.status === "done") {
              return;
            }
          }
          throw error;
        }
        deps.events.publish(input.ownerUserId, {
          type: "card.resolved",
          card: resolved,
        });
      });
    },
  };
}

export type ActionCardEmitters = ReturnType<typeof createActionCardEmitters>;
