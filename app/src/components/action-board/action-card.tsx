import {
  type ActionCardDataRow,
  type ActionCard as ActionCardModel,
  type ResolveActionCardInput,
  resolveCardArchetype,
} from "@openbot/shared/action-card";
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronDown,
  IconLock,
  IconMessageCircle,
  IconRotate2,
  IconTerminal2,
  IconX,
} from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { useDictation } from "@/components/channels/composer/use-dictation";
import { InfoTip } from "@/components/liquid";
import type { LiveSteerState } from "@/lib/action-cards";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";
import { cn } from "@/lib/utils";
import {
  ApprovalCardBody,
  BriefingCardBody,
  BrowserControlCardBody,
  DecisionCardBody,
  MediaCardBody,
  MergeCardBody,
  QuestionsCardBody,
} from "./cards";
import { SwipeableActionCard } from "./swipeable-action-card";
import { type VoiceButtonState, VoiceSteerButton } from "./voice-steer-button";

function formatRelativeAge(isoDate: string): string {
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - parsed) / 1000));
  if (diffSec < 45) return "now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d`;
}

function cardStatusBadge(
  card: Pick<ActionCardWithBackgroundAgent, "status" | "stopReason">,
): { label: string; tone: "danger" | "warn" | "info" } | null {
  if (card.status === "failed" || card.stopReason === "failed") {
    return { label: "Failed", tone: "danger" };
  }
  if (card.stopReason === "blocked" || card.stopReason === "stalled") {
    return { label: "Blocked", tone: "danger" };
  }
  if (card.stopReason === "review") {
    return { label: "Review", tone: "warn" };
  }
  if (card.status === "needs_you") {
    return { label: "Needs you", tone: "warn" };
  }
  if (card.status === "working") {
    return { label: "Working", tone: "info" };
  }
  return null;
}

function rowExpandCount(row: ActionCardDataRow): number | null {
  if (row.details && row.details.length > 0) return row.details.length;
  if (row.table && row.table.rows.length > 0) return row.table.rows.length;
  if (row.body) return 1;
  return null;
}

function isRowExpandable(row: ActionCardDataRow): boolean {
  return Boolean(
    (row.details && row.details.length > 0) ||
      row.body ||
      (row.table && row.table.columns.length > 0),
  );
}

function cardHasExtraDetails(card: ActionCardWithBackgroundAgent): boolean {
  if (card.rows.length > 3) return true;
  if (card.rows.some(isRowExpandable)) return true;
  if (
    card.preview?.type === "draft" &&
    (card.preview.body.length > 180 || card.preview.body.split("\n").length > 3)
  ) {
    return true;
  }
  if (card.preview?.type === "steps" && card.preview.steps.length > 3) {
    return true;
  }
  if (card.preview?.type === "error" && card.preview.trace) {
    return true;
  }
  return false;
}

function DataRowItem({
  row,
  isOpen,
  onToggle,
}: {
  row: ActionCardDataRow;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const expandable = isRowExpandable(row);
  const count = rowExpandCount(row);

  const headContent = (
    <>
      <span className="max-w-[40%] shrink-0 truncate text-[11.5px] font-medium text-muted-foreground">
        {row.key}
      </span>
      <span className="flex min-w-0 flex-1 items-center justify-end gap-1.5 text-[12px]">
        <span
          className={cn(
            "min-w-0 truncate text-right tabular-nums",
            row.tone === "good" &&
              "font-medium text-emerald-700 dark:text-emerald-400",
            row.tone === "warn" &&
              "font-medium text-amber-700 dark:text-amber-400",
            row.tone === "danger" && "font-medium text-destructive",
            (!row.tone || row.tone === "neutral") && "text-foreground",
          )}
        >
          {row.lead}
        </span>
        {expandable ? (
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-0.5 rounded-full border-0 bg-[color-mix(in_oklab,var(--foreground)_7%,var(--card))] py-0.5 pr-1.5 pl-2 font-mono text-[10.5px] font-medium tabular-nums text-muted-foreground transition-colors",
              isOpen &&
                "bg-[color-mix(in_oklab,var(--foreground)_12%,var(--card))] text-foreground",
            )}
          >
            {count && count > 1 ? `+${count}` : null}
            <IconChevronDown
              className={cn(
                "size-3 transition-transform duration-200 ease-out",
                isOpen && "rotate-180",
              )}
              stroke={2.2}
            />
          </span>
        ) : null}
      </span>
    </>
  );

  return (
    <div
      className={cn(
        "rounded-[8px] transition-colors duration-fast",
        isOpen && "bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))]",
      )}
    >
      {expandable ? (
        <button
          aria-expanded={isOpen}
          className="flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[8px] px-2 py-1.5 text-left transition-colors duration-fast hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          onClick={onToggle}
          type="button"
        >
          {headContent}
        </button>
      ) : (
        <div className="flex items-center justify-between gap-2.5 rounded-[8px] px-2 py-1.5">
          {headContent}
        </div>
      )}

      {expandable ? (
        <div
          aria-hidden={!isOpen}
          className="ab-accordion"
          data-open={isOpen}
          inert={!isOpen}
        >
          <div className="ab-accordion-inner">
            <div className="mx-2 mt-0.5 mb-2 flex flex-col gap-2">
              {row.details && row.details.length > 0 ? (
                <div className="grid grid-cols-1 gap-x-3 gap-y-1.5 rounded-[8px] border border-[var(--glass-hairline)] bg-card px-2.5 py-2 sm:grid-cols-2">
                  {row.details.map((item) => (
                    <div
                      className={cn(
                        "flex min-w-0 flex-col gap-0.5",
                        item.full && "sm:col-span-2",
                      )}
                      key={`${item.k}-${item.v}`}
                    >
                      <span className="text-[10.5px] font-medium text-muted-foreground">
                        {item.k}
                      </span>
                      <span className="break-words text-[12px] tabular-nums text-foreground">
                        {item.v}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}

              {row.body ? (
                <div className="whitespace-pre-wrap rounded-[8px] border border-[var(--glass-hairline)] bg-card px-3 py-2 text-[12px] leading-[1.5] text-muted-foreground">
                  {row.body}
                </div>
              ) : null}

              {row.table ? (
                <div className="overflow-x-auto rounded-[8px] border border-[var(--glass-hairline)] bg-card">
                  <table className="w-full border-collapse text-left text-[11.5px]">
                    <thead>
                      <tr className="border-b border-[var(--glass-hairline)]">
                        {row.table.columns.map((col) => (
                          <th
                            className="px-2.5 py-1.5 font-medium text-muted-foreground"
                            key={col}
                          >
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {row.table.rows.map((cells) => {
                        const rowSig = cells.join("|");
                        return (
                          <tr
                            className="border-b border-[var(--glass-hairline)] last:border-b-0"
                            key={`${row.key}-r-${rowSig}`}
                          >
                            {row.table?.columns.map((col, colPos) => (
                              <td
                                className="px-2.5 py-1.5 tabular-nums text-foreground"
                                key={`${row.key}-${rowSig}-${col}`}
                              >
                                {cells[colPos] ?? ""}
                              </td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export type ActionCardSourceKindWithBg =
  | ActionCardModel["sourceKind"]
  | "background_agent";

export type ActionCardWithBackgroundAgent = Omit<
  ActionCardModel,
  "sourceKind"
> & {
  sourceKind: ActionCardSourceKindWithBg;
};

/** Returns true for cards originated by a Background Agent (`sourceKind: "background_agent"` or `BGA` ref prefix). */
export function isBackgroundAgentCard(
  card: Pick<ActionCardWithBackgroundAgent, "sourceKind" | "ref" | "sourceRef">,
): boolean {
  return (
    card.sourceKind === "background_agent" ||
    card.ref.toUpperCase().startsWith("BGA") ||
    Boolean(card.sourceRef?.startsWith("bg-"))
  );
}

/** Runtime Tier-2 permission cards (`bg-perm:...`) are non-undoable once resolved, matching approvals. */
export function isNonUndoableActionCard(
  card: Pick<ActionCardWithBackgroundAgent, "sourceKind" | "sourceRef">,
): boolean {
  return (
    card.sourceKind === "approval" ||
    (card.sourceKind === "background_agent" &&
      Boolean(card.sourceRef?.startsWith("bg-perm:")))
  );
}

export interface ActionCardBotMeta {
  name: string;
  avatarSeed: string;
  avatarDesign?: BotAvatarDesign | null;
}

export interface ActionCardProps {
  card: ActionCardWithBackgroundAgent;
  bot?: ActionCardBotMeta;
  liveSteer?: LiveSteerState;
  defaultExpanded?: boolean;
  highlighted?: boolean;
  resolving?: boolean;
  onResolve: (cardId: string, input: ResolveActionCardInput) => void;
  onSteer: (cardId: string, prompt: string) => void;
  onOpenChat?: (channelId: string) => void;
  onOpenBotChat?: (botId: string) => void;
  onOpenMissionControl?: () => void;
}

function SenderAttribution({
  botId,
  bot,
  topic,
  isBga,
  isDancing,
  attentionTone,
}: {
  botId: string;
  bot?: ActionCardBotMeta;
  topic?: string;
  isBga: boolean;
  isDancing: boolean;
  attentionTone?: "danger" | "warn";
}) {
  const botName = bot?.name ?? "Bot";
  const botSeed = bot?.avatarSeed ?? botId;
  const subagentRole = topic ?? (isBga ? "Subagent" : null);

  return (
    <div
      className="flex min-w-0 items-center gap-2"
      data-slot="action-card-sender-single"
    >
      <div className="relative shrink-0">
        <BotOSAvatar
          avatarDesign={bot?.avatarDesign}
          botId={botId}
          danceOnly
          name={botName}
          seed={botSeed}
          size={20}
          working={isDancing}
        />
        {attentionTone ? (
          <span
            aria-hidden="true"
            className={cn(
              "absolute -top-0.5 -right-0.5 size-[7px] rounded-full ring-2 ring-card",
              attentionTone === "danger" ? "bg-destructive" : "bg-amber-500",
            )}
          />
        ) : null}
      </div>
      <span className="min-w-0 truncate text-[12px] font-medium text-muted-foreground">
        {botName}
      </span>
      {subagentRole ? (
        <span
          className="inline-flex max-w-[120px] shrink-0 items-center gap-1 truncate rounded-full border-0 bg-[color-mix(in_oklab,var(--foreground)_7%,var(--card))] px-2 py-0.5 text-[10.5px] leading-none font-medium text-muted-foreground"
          data-slot={isBga ? "action-card-bga-badge" : "action-card-role-pill"}
        >
          {isBga ? (
            <IconTerminal2 className="size-2.5 shrink-0" stroke={2} />
          ) : null}
          <span className="truncate">{subagentRole}</span>
        </span>
      ) : null}
    </div>
  );
}

export function ActionCard({
  card,
  bot,
  liveSteer,
  defaultExpanded = false,
  highlighted = false,
  resolving = false,
  onResolve,
  onSteer,
  onOpenChat,
  onOpenBotChat,
  onOpenMissionControl,
}: ActionCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  useEffect(() => {
    if (defaultExpanded) {
      setExpanded(true);
    }
  }, [defaultExpanded]);

  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const [interimSpeech, setInterimSpeech] = useState<string | null>(null);
  const [showTextFallback, setShowTextFallback] = useState(false);
  const [draftPrompt, setDraftPrompt] = useState("");

  const rollingRef = useRef<HTMLDivElement | null>(null);
  const draftInputRef = useRef<HTMLInputElement | null>(null);
  const liveTranscriptRef = useRef("");
  const wasLiveActiveRef = useRef(false);
  const sendOnLiveEndRef = useRef(false);
  const lastSteerErrorRef = useRef<string | undefined>(undefined);

  const archetype = resolveCardArchetype(card);
  const isBga = isBackgroundAgentCard(card);
  const botName = bot?.name ?? "Bot";
  const dictationDisabled = card.status === "done" || resolving;

  const dispatchPrompt = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      setInterimSpeech(null);
      setShowTextFallback(false);
      setDraftPrompt("");
      if (archetype === "questions" && isBga) {
        onResolve(card.id, { outcome: "approved", note: trimmed });
        return;
      }
      onSteer(card.id, trimmed);
    },
    [archetype, card.id, isBga, onResolve, onSteer],
  );

  // Restore user's prompt into the text input if a steer request fails.
  useEffect(() => {
    const err = liveSteer?.error;
    if (!err || liveSteer?.active) {
      if (!err) lastSteerErrorRef.current = undefined;
      return;
    }
    if (lastSteerErrorRef.current === err) return;
    lastSteerErrorRef.current = err;
    if (liveSteer.prompt) {
      setDraftPrompt(liveSteer.prompt);
    }
    setShowTextFallback(true);
  }, [liveSteer?.active, liveSteer?.error, liveSteer?.prompt]);

  const dictation = useDictation(
    {
      onTranscript: (transcript, intent) => {
        const trimmed = transcript.trim();
        if (intent === "send" && trimmed) {
          dispatchPrompt(trimmed);
          return;
        }
        if (trimmed) {
          setDraftPrompt(trimmed);
        }
        setShowTextFallback(true);
      },
      onLiveStart: () => {
        sendOnLiveEndRef.current = false;
        liveTranscriptRef.current = "";
        setInterimSpeech(null);
      },
      onLiveText: (transcript) => {
        liveTranscriptRef.current = transcript;
        setInterimSpeech(transcript.trim() ? transcript : null);
      },
      onPreempt: () => {
        const shouldFlush = sendOnLiveEndRef.current;
        const pendingTranscript = liveTranscriptRef.current.trim();
        sendOnLiveEndRef.current = false;
        wasLiveActiveRef.current = false;
        liveTranscriptRef.current = "";
        setInterimSpeech(null);
        if (shouldFlush && pendingTranscript && !dictationDisabled) {
          dispatchPrompt(pendingTranscript);
        }
      },
    },
    dictationDisabled,
  );

  useEffect(() => {
    if (dictation.live.active) {
      wasLiveActiveRef.current = true;
      return;
    }

    if (dictation.live.state.phase === "error") {
      wasLiveActiveRef.current = false;
      sendOnLiveEndRef.current = false;
      const partial = liveTranscriptRef.current.trim();
      liveTranscriptRef.current = "";
      setInterimSpeech(null);
      if (partial && !dictationDisabled) {
        setDraftPrompt(partial);
      }
      return;
    }

    if (!wasLiveActiveRef.current) return;
    wasLiveActiveRef.current = false;

    const shouldSend = sendOnLiveEndRef.current;
    sendOnLiveEndRef.current = false;
    const transcript = liveTranscriptRef.current.trim();
    liveTranscriptRef.current = "";
    setInterimSpeech(null);

    if (dictationDisabled) return;

    if (shouldSend && transcript) {
      dispatchPrompt(transcript);
    } else if (transcript) {
      setDraftPrompt(transcript);
      setShowTextFallback(true);
    } else if (shouldSend) {
      setShowTextFallback(true);
    }
  }, [
    dictation.live.active,
    dictation.live.state.phase,
    dictationDisabled,
    dispatchPrompt,
  ]);

  const isDictationListening =
    dictation.state.phase === "requesting" ||
    dictation.state.phase === "recording" ||
    dictation.live.state.phase === "preparing" ||
    dictation.live.state.phase === "listening";

  const isDictationTranscribing =
    dictation.state.phase === "transcribing" ||
    dictation.live.state.phase === "stopping";

  const listening = isDictationListening || isDictationTranscribing;

  const dictationError =
    dictation.state.phase === "error"
      ? {
          message:
            dictation.state.error ?? "Transcription failed. Please retry.",
          canRetry: dictation.state.canRetry,
          kind: "recording" as const,
        }
      : dictation.live.state.phase === "error"
        ? {
            message: dictation.live.state.error,
            canRetry: false,
            kind: "live" as const,
          }
        : null;

  const cancelDictation = useCallback(() => {
    sendOnLiveEndRef.current = false;
    wasLiveActiveRef.current = false;
    liveTranscriptRef.current = "";
    setInterimSpeech(null);
    dictation.session.cancel();
    dictation.live.session.release();
  }, [dictation.live.session, dictation.session]);

  useEffect(() => {
    if (!listening) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      cancelDictation();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [cancelDictation, listening]);

  const voiceState: VoiceButtonState = isDictationListening
    ? "listening"
    : isDictationTranscribing
      ? "transcribing"
      : liveSteer?.active
        ? "responding"
        : "idle";

  const voiceAriaLabel =
    voiceState === "listening"
      ? "Stop recording"
      : voiceState === "transcribing"
        ? "Cancel transcription"
        : `Speak to steer ${botName} on ${card.headline}`;

  const rollingOpen =
    listening ||
    showTextFallback ||
    Boolean(dictationError) ||
    Boolean(liveSteer?.active) ||
    Boolean(liveSteer?.text) ||
    Boolean(liveSteer?.error);

  // Keep the 2-line borderless rolling viewport scrolled to the newest words.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on live transcript changes
  useEffect(() => {
    const el = rollingRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
  }, [interimSpeech, liveSteer?.prompt, liveSteer?.text]);

  const handleVoiceClick = () => {
    if (showTextFallback) {
      setShowTextFallback(false);
      return;
    }

    if (dictation.mode === "recording") {
      if (dictation.state.phase === "recording") {
        void dictation.session.finish("send");
        return;
      }
      if (
        dictation.state.phase === "requesting" ||
        dictation.state.phase === "transcribing"
      ) {
        cancelDictation();
        return;
      }
      if (dictation.state.phase === "error") {
        dictation.session.cancel();
      }
      if (!dictation.supported) {
        setShowTextFallback(true);
        return;
      }
      void dictation.session.start();
      return;
    }

    if (dictation.mode === "live") {
      if (
        dictation.live.state.phase === "preparing" ||
        dictation.live.state.phase === "stopping"
      ) {
        cancelDictation();
        return;
      }
      if (dictation.live.state.phase === "listening") {
        sendOnLiveEndRef.current = true;
        dictation.live.session.stop();
        return;
      }
      if (dictation.live.state.phase === "error") {
        dictation.live.session.release();
      }
      void dictation.live.session.start();
      return;
    }

    setShowTextFallback(true);
  };

  const toggleRow = (key: string) => {
    setOpenRows((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  if (card.status === "done") {
    const isRejected = card.resolution?.outcome === "rejected";
    return (
      <article
        className="ab-action-card rounded-[16px] bg-card/[0.97] px-3.5 py-2.5 shadow-sm"
        data-card-id={card.id}
        data-resolved="true"
      >
        <div className="flex items-center justify-between gap-2.5 text-[12px]">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 font-medium",
                isRejected
                  ? "text-muted-foreground"
                  : "text-emerald-700 dark:text-emerald-400",
              )}
            >
              <IconCheck className="size-3.5" stroke={2.4} />
              {card.resolution?.verb ?? (isRejected ? "Dismissed" : "Done")}
            </span>
            <span className="truncate text-muted-foreground">
              {card.headline}
            </span>
          </div>
          {!isNonUndoableActionCard(card) &&
          !(
            card.kind === "merge" && card.resolution?.outcome === "approved"
          ) ? (
            <button
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50 max-md:min-h-11"
              disabled={resolving}
              onClick={() => onResolve(card.id, { outcome: "undo" })}
              type="button"
            >
              <IconRotate2 className="size-3.5" />
              Undo
            </button>
          ) : null}
        </div>
      </article>
    );
  }

  const isDancing =
    card.status === "working" || listening || Boolean(liveSteer?.active);
  const attentionTone =
    card.status === "failed" || card.stopReason === "blocked"
      ? "danger"
      : card.status === "needs_you"
        ? "warn"
        : undefined;
  const statusBadge = cardStatusBadge(card);
  const hasExtraDetails = cardHasExtraDetails(card);

  const approveLabel =
    card.ctaLabel && card.ctaLabel !== "Slide to confirm"
      ? card.ctaLabel
      : "Approve";

  const briefingOpenAction =
    card.channelId && onOpenChat
      ? {
          label:
            card.preview?.type === "artifact" ? "Open artifact" : "Open chat",
          handler: () => {
            if (card.channelId) onOpenChat(card.channelId);
          },
        }
      : isBga && onOpenMissionControl
        ? {
            label: "Mission Control",
            handler: onOpenMissionControl,
          }
        : null;

  const browserTakeControlHandler =
    card.channelId && onOpenChat
      ? () => {
          if (card.channelId) onOpenChat(card.channelId);
        }
      : onOpenBotChat
        ? () => onOpenBotChat(card.botId)
        : undefined;

  const bodyRendersChatAction =
    archetype === "briefing" ||
    archetype === "browser_control" ||
    (archetype === "media" &&
      card.status !== "needs_you" &&
      Boolean(briefingOpenAction));

  const canSwipeApprove =
    archetype === "approval" &&
    !card.safetyFloor &&
    !isNonUndoableActionCard(card) &&
    card.preview?.type !== "command";

  const swipeRejectLabel =
    archetype === "approval"
      ? "Reject"
      : archetype === "merge"
        ? "Request changes"
        : archetype === "browser_control"
          ? "Cancel"
          : "Dismiss";

  return (
    <SwipeableActionCard
      approveLabel={approveLabel}
      canApprove={canSwipeApprove}
      disabled={resolving || listening || showTextFallback}
      onApprove={() => onResolve(card.id, { outcome: "approved" })}
      onReject={() => onResolve(card.id, { outcome: "rejected" })}
      rejectLabel={swipeRejectLabel}
    >
      <article
        className={cn(
          "ab-action-card flex min-w-0 flex-col gap-3 rounded-[16px] bg-card/[0.97] p-3.5 shadow-sm",
          highlighted && "ring-2 ring-[var(--focus-ring)]",
        )}
        data-archetype={archetype}
        data-card-id={card.id}
        data-expanded={expanded}
      >
        {/* Multi-sender attribution row + status + timestamp */}
        <div className="flex min-w-0 items-center justify-between gap-2">
          <SenderAttribution
            attentionTone={attentionTone}
            bot={bot}
            botId={card.botId}
            isBga={isBga}
            isDancing={isDancing}
            topic={card.topic}
          />

          <div className="flex shrink-0 items-center gap-1.5">
            {statusBadge ? (
              <span
                className={cn(
                  "inline-flex shrink-0 items-center rounded-full border-0 px-2 py-0.5 text-[10.5px] leading-none font-medium",
                  statusBadge.tone === "danger" &&
                    "bg-destructive/12 text-destructive",
                  statusBadge.tone === "warn" &&
                    "bg-amber-500/14 text-amber-700 dark:text-amber-400",
                  statusBadge.tone === "info" &&
                    "bg-[var(--ring)]/14 text-[var(--ring)]",
                )}
              >
                {statusBadge.label}
              </span>
            ) : null}
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
              {formatRelativeAge(card.updatedAt)}
            </span>
          </div>
        </div>

        {/* Crisp headline + tooltip-hidden summary */}
        <div className="flex min-w-0 items-start gap-1.5">
          <h3 className="m-0 min-w-0 flex-1 text-[14px] leading-snug font-semibold tracking-[-0.01em] text-foreground">
            {card.headline}
          </h3>
          {card.summary?.trim() ? (
            <InfoTip label={`Details for ${card.headline}`}>
              <span className="whitespace-pre-wrap">{card.summary}</span>
            </InfoTip>
          ) : null}
        </div>

        {/* Verification & recommendation micro-strip */}
        {card.recommendation || card.verification ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
            {card.verification ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border-0 px-2 py-0.5 font-medium",
                  card.verification.passed
                    ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
                    : "bg-amber-500/12 text-amber-700 dark:text-amber-400",
                )}
              >
                {card.verification.passed ? (
                  <IconCheck className="size-3" stroke={2.4} />
                ) : (
                  <IconAlertTriangle className="size-3" stroke={2.1} />
                )}
                <span>{card.verification.summary}</span>
              </span>
            ) : null}
            {card.recommendation ? (
              <span className="min-w-0 max-w-full truncate text-muted-foreground">
                {card.recommendation}
              </span>
            ) : null}
          </div>
        ) : null}

        {/* Inline Archetype Body (rendered directly on the card face — no forced accordion) */}
        {archetype === "approval" ? (
          <ApprovalCardBody
            approveLabel={approveLabel}
            card={card}
            onApprove={() => onResolve(card.id, { outcome: "approved" })}
            onReject={() => onResolve(card.id, { outcome: "rejected" })}
            resolving={resolving}
          />
        ) : archetype === "decision" ? (
          <DecisionCardBody
            card={card}
            confirmLabel={
              card.ctaLabel && card.ctaLabel !== "Slide to confirm"
                ? card.ctaLabel
                : "Confirm"
            }
            onResolve={(outcome, choiceId) =>
              onResolve(card.id, {
                outcome,
                ...(choiceId ? { choiceId } : {}),
              })
            }
            resolving={resolving}
          />
        ) : archetype === "questions" ? (
          <QuestionsCardBody card={card} />
        ) : archetype === "merge" ? (
          <MergeCardBody
            card={card}
            onApprove={() => onResolve(card.id, { outcome: "approved" })}
            onReject={() => onResolve(card.id, { outcome: "rejected" })}
            resolving={resolving}
          />
        ) : archetype === "media" ? (
          <MediaCardBody
            card={card}
            onApprove={
              card.status === "needs_you"
                ? () => onResolve(card.id, { outcome: "approved" })
                : undefined
            }
            onOpen={briefingOpenAction?.handler}
            openLabel={briefingOpenAction?.label}
            resolving={resolving}
          />
        ) : archetype === "browser_control" ? (
          <BrowserControlCardBody
            card={card}
            onCancel={() => onResolve(card.id, { outcome: "rejected" })}
            onTakeControl={browserTakeControlHandler}
            resolving={resolving}
          />
        ) : (
          <BriefingCardBody
            card={card}
            onOpen={briefingOpenAction?.handler}
            openLabel={briefingOpenAction?.label}
            resolving={resolving}
          />
        )}

        {/* Safety floor for non-approval archetypes (ApprovalCardBody already renders it inline) */}
        {archetype !== "approval" && card.safetyFloor ? (
          <div className="flex items-start gap-2 rounded-[8px] border border-amber-500/25 bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] px-2.5 py-2 text-[11.5px] leading-[1.4] text-amber-700 dark:text-amber-300">
            <IconLock className="mt-0.5 size-3.5 shrink-0" />
            <span>{card.safetyFloor}</span>
          </div>
        ) : null}

        {/* Optional expandable extra details — ONLY when card has extra long rows/body */}
        {hasExtraDetails ? (
          <div
            aria-hidden={!expanded}
            className="ab-accordion"
            data-open={expanded}
            inert={!expanded}
          >
            <div className="ab-accordion-inner">
              <div className="flex flex-col gap-2 pt-0.5">
                {card.rows.length > 0 ? (
                  <div className="flex flex-col gap-0.5 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-1.5">
                    {card.rows.map((row) => (
                      <DataRowItem
                        isOpen={Boolean(openRows[row.key])}
                        key={`${card.id}-row-${row.key}`}
                        onToggle={() => toggleRow(row.key)}
                        row={row}
                      />
                    ))}
                  </div>
                ) : null}

                {card.preview?.type === "draft" &&
                (card.preview.body.length > 180 ||
                  card.preview.body.split("\n").length > 3) ? (
                  <div className="whitespace-pre-wrap rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-3 text-[12px] leading-[1.5] text-foreground">
                    {card.preview.body}
                  </div>
                ) : null}

                {card.preview?.type === "steps" &&
                card.preview.steps.length > 3 ? (
                  <ol className="m-0 flex list-none flex-col gap-1.5 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-3">
                    {card.preview.steps.map((step, idx) => (
                      <li
                        className="flex items-baseline gap-2 text-[12px]"
                        key={`${step.title}-${step.meta}`}
                      >
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                          {idx + 1}.
                        </span>
                        <span className="min-w-0 flex-1 font-medium text-foreground">
                          {step.title}
                        </span>
                        {step.meta ? (
                          <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                            {step.meta}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                ) : null}

                {card.preview?.type === "error" && card.preview.trace ? (
                  <pre className="m-0 max-h-40 overflow-auto rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] px-3 py-2 font-mono text-[11.5px] leading-[1.5] text-muted-foreground">
                    {card.preview.trace}
                  </pre>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}

        {/* Borderless 2-line rolling voice / steer transcript */}
        <div
          aria-hidden={!rollingOpen}
          className="ab-accordion"
          data-open={rollingOpen}
          inert={!rollingOpen}
        >
          <div className="ab-accordion-inner">
            {dictationError ? (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-destructive/10 px-2.5 py-1.5 text-[12px] text-destructive"
                role="alert"
              >
                <span className="min-w-0 flex-1 leading-snug">
                  {dictationError.message}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  {dictationError.canRetry ? (
                    <button
                      className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border-0 bg-destructive/15 px-2 text-[11.5px] font-medium text-destructive transition-colors hover:bg-destructive/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      onClick={() => {
                        void dictation.session.retry();
                      }}
                      type="button"
                    >
                      <IconRotate2 className="size-3" />
                      <span>Retry</span>
                    </button>
                  ) : null}
                  <button
                    className="inline-flex h-6 cursor-pointer items-center rounded-full border-0 px-2 text-[11.5px] font-medium text-foreground/85 transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    onClick={() => {
                      if (dictationError.kind === "recording") {
                        dictation.session.cancel();
                      } else {
                        dictation.live.session.release();
                      }
                      setShowTextFallback(true);
                    }}
                    type="button"
                  >
                    Type instead
                  </button>
                  <button
                    aria-label="Dismiss dictation error"
                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded-full border-0 text-destructive/80 transition-colors hover:bg-destructive/15 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    onClick={() => {
                      if (dictationError.kind === "recording") {
                        dictation.session.cancel();
                      } else {
                        dictation.live.session.release();
                      }
                    }}
                    type="button"
                  >
                    <IconX className="size-3.5" />
                  </button>
                </div>
              </div>
            ) : showTextFallback ? (
              <div className="flex flex-col gap-1">
                {liveSteer?.error ? (
                  <p
                    className="m-0 px-0.5 text-[11.5px] text-destructive"
                    role="alert"
                  >
                    {liveSteer.error}
                  </p>
                ) : null}
                <form
                  className="flex items-center gap-2 px-0.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    dispatchPrompt(draftPrompt);
                  }}
                >
                  <input
                    aria-label={`Steer ${botName}`}
                    className="w-full border-0 bg-transparent py-1 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none max-md:text-base"
                    onChange={(event) => setDraftPrompt(event.target.value)}
                    placeholder={`Steer ${botName}…`}
                    ref={draftInputRef}
                    type="text"
                    value={draftPrompt}
                  />
                  {draftPrompt.trim() ? (
                    <button
                      className="shrink-0 cursor-pointer rounded-full border-0 px-2.5 py-0.5 text-[12px] font-medium text-foreground hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] max-md:min-h-11"
                      type="submit"
                    >
                      Send
                    </button>
                  ) : null}
                </form>
              </div>
            ) : (
              <div
                aria-live="polite"
                className="ab-rolling-viewport px-0.5 text-sm leading-[1.45] text-muted-foreground"
                ref={rollingRef}
              >
                <div className="py-1">
                  {dictation.state.phase === "requesting" ||
                  dictation.live.state.phase === "preparing" ? (
                    <span className="chat-shimmer-label">
                      Requesting microphone…
                    </span>
                  ) : null}
                  {dictation.state.phase === "recording" ? (
                    <span className="chat-shimmer-label">
                      {dictation.state.seconds > 0
                        ? `Listening… ${Math.floor(dictation.state.seconds / 60)}:${String(dictation.state.seconds % 60).padStart(2, "0")}`
                        : "Listening…"}
                    </span>
                  ) : null}
                  {dictation.live.state.phase === "listening" &&
                  !interimSpeech ? (
                    <span className="chat-shimmer-label">Listening…</span>
                  ) : null}
                  {isDictationTranscribing ? (
                    <span className="chat-shimmer-label">Transcribing…</span>
                  ) : null}
                  {interimSpeech ? (
                    <p className="m-0 text-foreground/80">“{interimSpeech}”</p>
                  ) : null}
                  {!listening && liveSteer?.prompt ? (
                    <p className="m-0 text-foreground/80">
                      “{liveSteer.prompt}”
                    </p>
                  ) : null}
                  {liveSteer?.active && !liveSteer.text ? (
                    <span className="chat-shimmer-label">
                      {botName} is working…
                    </span>
                  ) : null}
                  {liveSteer?.text ? (
                    <p className="m-0 mt-0.5 text-muted-foreground">
                      {liveSteer.text}
                    </p>
                  ) : null}
                  {liveSteer?.error ? (
                    <p className="m-0 mt-0.5 text-destructive">
                      {liveSteer.error}
                    </p>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Clean Footer Row: optional stage / deep-link on left, optional Details + VoiceSteerButton on right */}
        <div className="mt-auto flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 text-[11.5px] text-muted-foreground">
            {card.stage ? (
              <div
                aria-label={`Stage ${card.stage.step} of ${card.stage.total}: ${card.stage.label}`}
                aria-valuemax={card.stage.total}
                aria-valuemin={1}
                aria-valuenow={card.stage.step}
                className="inline-flex items-center gap-1.5"
                role="progressbar"
              >
                <div className="inline-flex items-center gap-[2px]">
                  {Array.from(
                    { length: card.stage.total },
                    (_, n) => n + 1,
                  ).map((stepNum) => (
                    <span
                      className={cn(
                        "h-[3px] w-[8px] rounded-full transition-colors duration-200",
                        stepNum <= (card.stage?.step ?? 0)
                          ? "bg-[var(--ring)]"
                          : "bg-foreground/12",
                      )}
                      key={`${card.id}-seg-${stepNum}`}
                    />
                  ))}
                </div>
                <span className="truncate text-[10.5px] font-medium tabular-nums text-muted-foreground">
                  {card.stage.label}
                </span>
              </div>
            ) : null}

            {!bodyRendersChatAction && card.channelId && onOpenChat ? (
              <button
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 px-2 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] max-md:min-h-11"
                onClick={() => {
                  if (card.channelId) onOpenChat(card.channelId);
                }}
                type="button"
              >
                <IconMessageCircle className="size-3.5" />
                <span>Chat</span>
              </button>
            ) : null}

            {archetype !== "briefing" && isBga && onOpenMissionControl ? (
              <button
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 px-2 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] max-md:min-h-11"
                onClick={onOpenMissionControl}
                type="button"
              >
                <IconTerminal2 className="size-3.5" />
                <span>Mission Control</span>
              </button>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {hasExtraDetails ? (
              <button
                aria-expanded={expanded}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] max-md:min-h-11"
                onClick={() => setExpanded((prev) => !prev)}
                type="button"
              >
                <span>{expanded ? "Hide" : "Details"}</span>
                <IconChevronDown
                  className={cn(
                    "size-3 transition-transform duration-200 ease-out",
                    expanded && "rotate-180",
                  )}
                  stroke={2}
                />
              </button>
            ) : null}

            {archetype === "questions" && !showTextFallback && !listening ? (
              <button
                aria-label={`Type answer for ${card.headline}`}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full border-0 px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
                disabled={resolving}
                onClick={() => {
                  setShowTextFallback(true);
                  requestAnimationFrame(() => {
                    draftInputRef.current?.focus();
                  });
                }}
                type="button"
              >
                Type
              </button>
            ) : null}

            {(archetype === "decision" ||
              archetype === "questions" ||
              archetype === "briefing" ||
              archetype === "media") &&
            !listening ? (
              <button
                aria-label={`Dismiss ${card.headline}`}
                className="relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 text-muted-foreground transition-colors hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 before:pointer-events-auto before:absolute before:-inset-1.5 before:rounded-full before:content-[''] md:before:hidden"
                disabled={resolving}
                onClick={() => onResolve(card.id, { outcome: "rejected" })}
                title="Dismiss"
                type="button"
              >
                <IconX className="size-3.5" stroke={2} />
              </button>
            ) : null}

            {listening ? (
              <button
                aria-label="Cancel dictation"
                className="relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-foreground/[0.06] text-muted-foreground transition-colors hover:bg-foreground/[0.12] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] before:pointer-events-auto before:absolute before:-inset-1.5 before:rounded-full before:content-[''] md:before:hidden"
                onClick={cancelDictation}
                title="Cancel dictation (Esc)"
                type="button"
              >
                <IconX className="size-3.5" stroke={2} />
              </button>
            ) : null}

            <VoiceSteerButton
              ariaLabel={voiceAriaLabel}
              onClick={handleVoiceClick}
              state={voiceState}
            />
          </div>
        </div>
      </article>
    </SwipeableActionCard>
  );
}
