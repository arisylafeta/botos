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
} from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import type { LiveSteerState } from "@/lib/action-cards";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";
import { cn } from "@/lib/utils";
import {
  ApprovalCardBody,
  BriefingCardBody,
  DecisionCardBody,
  QuestionsCardBody,
} from "./cards";
import { SwipeableActionCard } from "./swipeable-action-card";
import { type VoiceButtonState, VoiceSteerButton } from "./voice-steer-button";

interface BrowserSpeechRecognitionEvent {
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [altIndex: number]: { transcript: string };
    };
  };
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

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
              "font-medium text-emerald-600 dark:text-emerald-400",
            row.tone === "warn" &&
              "font-medium text-amber-600 dark:text-amber-400",
            row.tone === "danger" && "font-medium text-destructive",
            (!row.tone || row.tone === "neutral") && "text-foreground",
          )}
        >
          {row.lead}
        </span>
        {expandable ? (
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] py-0.5 pr-1.5 pl-2 font-mono text-[10.5px] font-medium tabular-nums text-muted-foreground transition-colors",
              isOpen &&
                "border-foreground/20 bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] text-foreground",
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
  /** Optional group/swarm participants for multi-sender avatar stack attribution. */
  participants?: ActionCardBotMeta[];
  liveSteer?: LiveSteerState;
  defaultExpanded?: boolean;
  highlighted?: boolean;
  resolving?: boolean;
  onResolve: (cardId: string, input: ResolveActionCardInput) => void;
  onSteer: (cardId: string, prompt: string) => void;
  onOpenChat?: (channelId: string) => void;
  onOpenMissionControl?: () => void;
}

function SenderAttribution({
  botId,
  bot,
  participants,
  topic,
  isBga,
  isDancing,
  attentionTone,
}: {
  botId: string;
  bot?: ActionCardBotMeta;
  participants?: ActionCardBotMeta[];
  topic?: string;
  isBga: boolean;
  isDancing: boolean;
  attentionTone?: "danger" | "warn";
}) {
  const botName = bot?.name ?? "Bot";
  const botSeed = bot?.avatarSeed ?? botId;
  const isGroup = Boolean(participants && participants.length > 1);

  if (isGroup && participants) {
    const visible = participants.slice(0, 3);
    const overflow = participants.length - visible.length;
    const groupLabel =
      participants.length <= 2
        ? participants.map((p) => p.name).join(" & ")
        : `${participants[0]?.name ?? botName} +${participants.length - 1}`;

    return (
      <div
        className="flex min-w-0 items-center gap-2"
        data-slot="action-card-sender-group"
      >
        <div className="flex shrink-0 items-center -space-x-1.5">
          {visible.map((participant, index) => (
            <div
              className="relative rounded-full ring-2 ring-card"
              key={`${participant.avatarSeed}-${participant.name}`}
            >
              <BotOSAvatar
                avatarDesign={participant.avatarDesign}
                botId={`${botId}-${index}`}
                danceOnly
                name={participant.name}
                seed={participant.avatarSeed}
                size={20}
                working={isDancing && index === 0}
              />
            </div>
          ))}
          {overflow > 0 ? (
            <span className="inline-flex size-5 items-center justify-center rounded-full bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] font-mono text-[9.5px] font-semibold tabular-nums text-muted-foreground ring-2 ring-card">
              +{overflow}
            </span>
          ) : null}
        </div>
        <span className="min-w-0 truncate text-[12px] font-medium text-muted-foreground">
          {groupLabel}
        </span>
        {topic ? (
          <span className="max-w-[112px] shrink-0 truncate rounded-full bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] px-2 py-0.5 text-[10.5px] leading-none font-medium text-muted-foreground">
            {topic}
          </span>
        ) : null}
      </div>
    );
  }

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
          className="inline-flex max-w-[120px] shrink-0 items-center gap-1 truncate rounded-full bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] px-2 py-0.5 text-[10.5px] leading-none font-medium text-muted-foreground"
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
  participants,
  liveSteer,
  defaultExpanded = false,
  highlighted = false,
  resolving = false,
  onResolve,
  onSteer,
  onOpenChat,
  onOpenMissionControl,
}: ActionCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  useEffect(() => {
    if (defaultExpanded) {
      setExpanded(true);
    }
  }, [defaultExpanded]);

  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const [listening, setListening] = useState(false);
  const [interimSpeech, setInterimSpeech] = useState<string | null>(null);
  const [showTextFallback, setShowTextFallback] = useState(false);
  const [draftPrompt, setDraftPrompt] = useState("");

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const rollingRef = useRef<HTMLDivElement | null>(null);

  const botName = bot?.name ?? "Bot";

  const stopSpeechRecognition = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // Ignore if already stopped.
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      stopSpeechRecognition();
    };
  }, [stopSpeechRecognition]);

  const voiceState: VoiceButtonState = listening
    ? "listening"
    : liveSteer?.active
      ? "responding"
      : "idle";

  const rollingOpen =
    listening ||
    showTextFallback ||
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

  const dispatchPrompt = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setListening(false);
    setInterimSpeech(null);
    setShowTextFallback(false);
    setDraftPrompt("");
    onSteer(card.id, trimmed);
  };

  const handleVoiceClick = () => {
    if (listening || showTextFallback) {
      stopSpeechRecognition();
      setListening(false);
      setInterimSpeech(null);
      setShowTextFallback(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setShowTextFallback(true);
      return;
    }

    try {
      const rec = new Ctor();
      rec.continuous = false;
      rec.interimResults = true;
      rec.lang = "en-US";
      setListening(true);
      setInterimSpeech(null);

      rec.onresult = (event) => {
        let interim = "";
        let finalText = "";
        for (let i = 0; i < event.results.length; i += 1) {
          const result = event.results[i];
          const text = result?.[0]?.transcript ?? "";
          if (result?.isFinal) finalText += text;
          else interim += text;
        }
        if (interim) setInterimSpeech(interim);
        if (finalText.trim()) {
          stopSpeechRecognition();
          dispatchPrompt(finalText);
        }
      };

      rec.onerror = () => {
        stopSpeechRecognition();
        setListening(false);
        setShowTextFallback(true);
      };

      rec.onend = () => {
        if (recognitionRef.current === rec) {
          recognitionRef.current = null;
        }
        setListening(false);
      };

      recognitionRef.current = rec;
      rec.start();
    } catch {
      setListening(false);
      setShowTextFallback(true);
    }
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
                  : "text-emerald-600 dark:text-emerald-400",
              )}
            >
              <IconCheck className="size-3.5" stroke={2.4} />
              {card.resolution?.verb ?? (isRejected ? "Dismissed" : "Done")}
            </span>
            <span className="truncate text-muted-foreground">
              {card.headline}
            </span>
          </div>
          {!isNonUndoableActionCard(card) ? (
            <button
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50 max-md:min-h-11"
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

  const archetype = resolveCardArchetype(card);
  const isBga = isBackgroundAgentCard(card);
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

  const bodyRendersSummary =
    archetype === "briefing" ||
    (archetype === "approval" && !card.preview && card.rows.length === 0) ||
    (archetype === "questions" &&
      !(card.preview?.type === "questions" && card.preview.items.length > 0) &&
      !(card.preview?.type === "steps" && card.preview.steps.length > 0) &&
      card.rows.length === 0);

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

  return (
    <SwipeableActionCard
      approveLabel={approveLabel}
      canApprove={archetype === "approval"}
      disabled={resolving || listening || showTextFallback}
      onApprove={() => onResolve(card.id, { outcome: "approved" })}
      onReject={() => onResolve(card.id, { outcome: "rejected" })}
      rejectLabel={archetype === "approval" ? "Reject" : "Dismiss"}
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
            participants={participants}
            topic={card.topic}
          />

          <div className="flex shrink-0 items-center gap-1.5">
            {statusBadge ? (
              <span
                className={cn(
                  "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10.5px] leading-none font-medium",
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

        {/* Crisp headline + optional non-duplicated summary */}
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="m-0 text-[14px] leading-snug font-semibold tracking-[-0.01em] text-foreground">
            {card.headline}
          </h3>
          {card.summary && !bodyRendersSummary ? (
            <p className="m-0 line-clamp-2 text-[12px] leading-[1.45] text-muted-foreground">
              {card.summary}
            </p>
          ) : null}
        </div>

        {/* Verification & recommendation micro-strip */}
        {card.recommendation || card.verification ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
            {card.verification ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium",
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
              <span className="min-w-0 truncate text-muted-foreground">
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
          <QuestionsCardBody
            card={card}
            onSubmit={(answers) =>
              onResolve(card.id, { outcome: "approved", answers })
            }
            resolving={resolving}
            submitLabel={
              card.ctaLabel && card.ctaLabel !== "Slide to confirm"
                ? card.ctaLabel
                : "Submit"
            }
          />
        ) : (
          <BriefingCardBody
            card={card}
            onDismiss={() => onResolve(card.id, { outcome: "rejected" })}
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
            {showTextFallback ? (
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
                  type="text"
                  value={draftPrompt}
                />
                {draftPrompt.trim() ? (
                  <button
                    className="shrink-0 cursor-pointer rounded-full px-2.5 py-0.5 text-[12px] font-medium text-foreground hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] max-md:min-h-11"
                    type="submit"
                  >
                    Send
                  </button>
                ) : null}
              </form>
            ) : (
              <div
                aria-live="polite"
                className="ab-rolling-viewport px-0.5 text-sm leading-[1.45] text-muted-foreground"
                ref={rollingRef}
              >
                <div className="py-1">
                  {listening && !interimSpeech ? (
                    <span className="chat-shimmer-label">Listening…</span>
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

            {archetype !== "briefing" && card.channelId && onOpenChat ? (
              <button
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] max-md:min-h-11"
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
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] max-md:min-h-11"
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
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] max-md:min-h-11"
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

            <VoiceSteerButton
              ariaLabel={`Speak to steer ${botName} on ${card.headline}`}
              onClick={handleVoiceClick}
              state={voiceState}
            />
          </div>
        </div>
      </article>
    </SwipeableActionCard>
  );
}
