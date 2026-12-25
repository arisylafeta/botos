import type {
  ActionCardDataRow,
  ActionCardIcon,
  ActionCard as ActionCardModel,
  ActionCardPreview,
  ResolveActionCardInput,
} from "@openbot/shared/action-card";
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconCalendar,
  IconCheck,
  IconChevronDown,
  IconCode,
  IconCreditCard,
  IconDatabase,
  IconFileText,
  IconGitPullRequest,
  IconLock,
  IconMail,
  IconMessage,
  IconMessageCircle,
  IconRobot,
  IconRotate2,
  IconSearch,
  IconShieldCheck,
  IconTerminal2,
} from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import type { LiveSteerState } from "@/lib/action-cards";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";
import { cn } from "@/lib/utils";
import { SlideToConfirm } from "./slide-to-confirm";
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

function StepIcon({ kind }: { kind: ActionCardIcon }) {
  const map: Record<
    ActionCardIcon,
    { bg: string; fg: string; icon: React.ReactNode }
  > = {
    email: {
      bg: "bg-foreground/8",
      fg: "text-foreground",
      icon: <IconMail className="size-3.5" stroke={2} />,
    },
    message: {
      bg: "bg-teal-500/14",
      fg: "text-teal-600 dark:text-teal-400",
      icon: <IconMessage className="size-3.5" stroke={2} />,
    },
    code: {
      bg: "bg-sky-500/14",
      fg: "text-sky-600 dark:text-sky-400",
      icon: <IconCode className="size-3.5" stroke={2} />,
    },
    pr: {
      bg: "bg-sky-500/14",
      fg: "text-sky-600 dark:text-sky-400",
      icon: <IconGitPullRequest className="size-3.5" stroke={2} />,
    },
    terminal: {
      bg: "bg-foreground/8",
      fg: "text-foreground",
      icon: <IconTerminal2 className="size-3.5" stroke={2} />,
    },
    artifact: {
      bg: "bg-indigo-500/14",
      fg: "text-indigo-600 dark:text-indigo-400",
      icon: <IconFileText className="size-3.5" stroke={2} />,
    },
    approval: {
      bg: "bg-emerald-500/14",
      fg: "text-emerald-600 dark:text-emerald-400",
      icon: <IconShieldCheck className="size-3.5" stroke={2} />,
    },
    database: {
      bg: "bg-violet-500/14",
      fg: "text-violet-600 dark:text-violet-400",
      icon: <IconDatabase className="size-3.5" stroke={2} />,
    },
    search: {
      bg: "bg-sky-500/14",
      fg: "text-sky-600 dark:text-sky-400",
      icon: <IconSearch className="size-3.5" stroke={2} />,
    },
    calendar: {
      bg: "bg-teal-500/14",
      fg: "text-teal-600 dark:text-teal-400",
      icon: <IconCalendar className="size-3.5" stroke={2} />,
    },
    payment: {
      bg: "bg-emerald-500/14",
      fg: "text-emerald-600 dark:text-emerald-400",
      icon: <IconCreditCard className="size-3.5" stroke={2} />,
    },
    warning: {
      bg: "bg-amber-500/15",
      fg: "text-amber-600 dark:text-amber-400",
      icon: <IconAlertTriangle className="size-3.5" stroke={2} />,
    },
    error: {
      bg: "bg-destructive/15",
      fg: "text-destructive",
      icon: <IconAlertCircle className="size-3.5" stroke={2} />,
    },
    bot: {
      bg: "bg-[var(--ring)]/14",
      fg: "text-[var(--ring)]",
      icon: <IconRobot className="size-3.5" stroke={2} />,
    },
  };

  const spec = map[kind];
  return (
    <span
      className={cn(
        "relative grid size-[26px] shrink-0 place-items-center rounded-full ring-2 ring-background dark:ring-card",
        spec.bg,
        spec.fg,
      )}
    >
      {spec.icon}
    </span>
  );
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
      <span className="w-[62px] shrink-0 truncate text-[11.5px] font-medium text-muted-foreground">
        {row.key}
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px]">
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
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
              "ml-auto inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--glass-hairline)] bg-background/70 py-0.5 pr-1.5 pl-2 font-mono text-[10.5px] font-medium text-muted-foreground transition-colors",
              isOpen && "border-foreground/20 bg-secondary text-foreground",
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
        isOpen && "bg-background/50 dark:bg-white/[0.03]",
      )}
    >
      {expandable ? (
        <button
          aria-expanded={isOpen}
          className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-1.5 py-[5px] text-left transition-colors duration-fast hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          onClick={onToggle}
          type="button"
        >
          {headContent}
        </button>
      ) : (
        <div className="flex items-center gap-2.5 rounded-[8px] px-1.5 py-[5px]">
          {headContent}
        </div>
      )}

      {expandable ? (
        <div className="ab-accordion" data-open={isOpen}>
          <div className="ab-accordion-inner">
            <div className="mx-1.5 mt-0.5 mb-2 flex flex-col gap-2 sm:ml-[74px]">
              {row.details && row.details.length > 0 ? (
                <div className="grid grid-cols-1 gap-x-3.5 gap-y-1.5 rounded-[8px] border border-[var(--glass-hairline)] bg-background/85 px-2.5 py-2 sm:grid-cols-2 dark:bg-background/55">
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
                      <span className="break-words text-[12px] text-foreground">
                        {item.v}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}

              {row.body ? (
                <div className="whitespace-pre-wrap rounded-[8px] border border-[var(--glass-hairline)] bg-background/85 px-3 py-2 text-[12px] leading-[1.5] text-muted-foreground dark:bg-background/55">
                  {row.body}
                </div>
              ) : null}

              {row.table ? (
                <div className="overflow-x-auto rounded-[8px] border border-[var(--glass-hairline)] bg-background/85 dark:bg-background/55">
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
                                className="px-2.5 py-1.5 text-foreground tabular-nums"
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

function PreviewBlock({
  preview,
  selectedChoiceId,
  onSelectChoice,
  channelId,
  onOpenChat,
}: {
  preview: ActionCardPreview;
  selectedChoiceId?: string;
  onSelectChoice: (choiceId: string) => void;
  channelId: string | null;
  onOpenChat?: (channelId: string) => void;
}) {
  if (preview.type === "draft") {
    return (
      <div className="flex flex-col gap-2.5 rounded-[14px] border border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] p-2.5">
        <div className="flex flex-col gap-1 px-1 text-[11.5px]">
          <div className="flex items-baseline gap-2">
            <span className="w-12 shrink-0 text-muted-foreground">To</span>
            <span className="truncate text-foreground">{preview.to}</span>
          </div>
          {preview.subject ? (
            <div className="flex items-baseline gap-2">
              <span className="w-12 shrink-0 text-muted-foreground">
                Subject
              </span>
              <span className="truncate font-medium text-foreground">
                {preview.subject}
              </span>
            </div>
          ) : null}
        </div>
        <div
          className={cn(
            "whitespace-pre-wrap rounded-[11px] px-4 py-3 text-[12.5px] leading-[1.55]",
            preview.channel === "email"
              ? "bg-white text-zinc-900 shadow-xs"
              : "bg-background/90 text-foreground border border-[var(--glass-hairline)]",
          )}
        >
          {preview.body}
        </div>
      </div>
    );
  }

  if (preview.type === "steps") {
    return (
      <div className="flex flex-col rounded-[14px] border border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] p-3.5">
        <div className="mb-3 text-[11.5px] text-muted-foreground">
          {preview.note}
        </div>
        <div className="flex flex-col">
          {preview.steps.map((step, idx) => (
            <div className="grid grid-cols-[24px_1fr] gap-2.5" key={step.title}>
              <div className="flex flex-col items-center">
                <span className="grid size-[22px] shrink-0 place-items-center rounded-full bg-[var(--ring)]/14 font-mono text-[11px] font-semibold text-[var(--ring)]">
                  {idx + 1}
                </span>
                {idx < preview.steps.length - 1 ? (
                  <span className="my-1 min-h-4 w-[1.5px] flex-1 rounded-full bg-[var(--glass-hairline)]" />
                ) : null}
              </div>
              <div
                className={cn(
                  "min-w-0",
                  idx < preview.steps.length - 1 && "pb-3",
                )}
              >
                <div className="text-[12.5px] leading-[22px] font-semibold text-foreground">
                  {step.title}
                </div>
                {step.meta ? (
                  <div className="text-[12px] text-muted-foreground">
                    {step.meta}
                  </div>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (preview.type === "choices") {
    return (
      <div className="flex flex-col gap-1.5">
        {preview.options.map((opt) => {
          const selected = selectedChoiceId === opt.id;
          return (
            <button
              aria-pressed={selected}
              className={cn(
                "flex cursor-pointer items-center gap-2.5 rounded-[10px] border px-3 py-2.5 text-left transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
                selected
                  ? "border-foreground/25 bg-secondary"
                  : "border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] hover:border-foreground/15",
              )}
              key={opt.id}
              onClick={() => onSelectChoice(opt.id)}
              type="button"
            >
              <span
                className={cn(
                  "grid size-4 shrink-0 place-items-center rounded-full border",
                  selected ? "border-foreground" : "border-muted-foreground/45",
                )}
              >
                {selected ? (
                  <span className="size-2 rounded-full bg-foreground" />
                ) : null}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px] font-medium text-foreground">
                  {opt.title}
                </span>
                {opt.meta ? (
                  <span className="block text-[11.5px] text-muted-foreground">
                    {opt.meta}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    );
  }

  if (preview.type === "artifact") {
    return (
      <div className="flex items-center justify-between gap-3 rounded-[12px] border border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] p-3">
        <div className="min-w-0">
          <div className="truncate text-[12.5px] font-medium text-foreground">
            {preview.title}
          </div>
          {preview.summary ? (
            <div className="mt-0.5 text-[12px] text-muted-foreground">
              {preview.summary}
            </div>
          ) : null}
        </div>
        {channelId && onOpenChat ? (
          <button
            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--glass-hairline)] bg-background/80 px-3 text-[12px] font-medium text-foreground transition-colors hover:bg-secondary"
            onClick={() => onOpenChat(channelId)}
            type="button"
          >
            <IconFileText className="size-3.5" />
            <span>Open artifact</span>
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 rounded-[12px] border border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] p-3">
      <div className="flex items-center justify-between text-[12px] font-medium text-destructive">
        <span>{preview.summary}</span>
        {preview.retryable ? (
          <span className="rounded-full border border-[var(--glass-hairline)] bg-background/70 px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground">
            retryable
          </span>
        ) : null}
      </div>
      {preview.trace ? (
        <pre className="m-0 max-h-40 overflow-auto rounded-[9px] border border-[var(--glass-hairline)] bg-background/80 px-3 py-2 font-mono text-[11.5px] leading-[1.5] text-muted-foreground">
          {preview.trace}
        </pre>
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
  onOpenMissionControl?: () => void;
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
  onOpenMissionControl,
}: ActionCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  useEffect(() => {
    if (defaultExpanded) {
      setExpanded(true);
    }
  }, [defaultExpanded]);
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const [selectedChoiceId, setSelectedChoiceId] = useState<string | undefined>(
    card.preview?.type === "choices" ? card.preview.options[0]?.id : undefined,
  );
  const [listening, setListening] = useState(false);
  const [interimSpeech, setInterimSpeech] = useState<string | null>(null);
  const [showTextFallback, setShowTextFallback] = useState(false);
  const [draftPrompt, setDraftPrompt] = useState("");

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const rollingRef = useRef<HTMLDivElement | null>(null);

  const botName = bot?.name ?? "Bot";
  const botSeed = bot?.avatarSeed ?? card.botId;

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
        className="ab-action-card rounded-[16px] px-[18px] py-[13px]"
        data-card-id={card.id}
        data-resolved="true"
      >
        <div className="flex items-center justify-between gap-3 text-[12.5px]">
          <div className="flex min-w-0 items-center gap-2.5">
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
            <span className="shrink-0 font-mono text-[11.5px] text-muted-foreground">
              {card.ref}
            </span>
            <span className="truncate text-muted-foreground">
              {card.headline}
            </span>
          </div>
          {!isNonUndoableActionCard(card) ? (
            <button
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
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

  return (
    <article
      className={cn(
        "ab-action-card flex min-w-0 flex-col rounded-[16px] px-[20px] pt-[18px] pb-[14px] sm:px-[22px]",
        highlighted && "ring-2 ring-[var(--focus-ring)]",
      )}
      data-card-id={card.id}
      data-expanded={expanded}
    >
      {/* Band 1: Borderless Top Meta Band */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 pb-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="relative shrink-0">
            <BotOSAvatar
              avatarDesign={bot?.avatarDesign}
              botId={card.botId}
              danceOnly
              name={botName}
              seed={botSeed}
              size={34}
              working={isDancing}
            />
            {attentionTone ? (
              <span
                aria-hidden="true"
                className={cn(
                  "absolute -top-0.5 -right-0.5 size-[9px] rounded-full ring-2 ring-background dark:ring-card",
                  attentionTone === "danger"
                    ? "bg-destructive"
                    : "bg-amber-500",
                )}
              />
            ) : null}
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="shrink-0 font-mono text-[11.5px] font-medium tracking-[-0.01em] text-foreground">
              {card.ref}
            </span>
            {isBackgroundAgentCard(card) ? (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--ring)_14%,transparent)] px-2 py-0.5 font-medium text-[11px] text-[color-mix(in_oklab,var(--ring)_76%,var(--foreground))] dark:bg-[color-mix(in_oklab,var(--ring)_18%,transparent)] dark:text-[color-mix(in_oklab,var(--ring)_78%,white)]"
                data-slot="action-card-bga-badge"
              >
                <IconTerminal2 className="size-3" stroke={2} />
                Background agent
              </span>
            ) : null}
            {card.topic ? (
              <span className="max-w-[165px] truncate rounded-full border border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] px-2 py-0.5 text-[11.5px] font-medium text-muted-foreground">
                {card.topic}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {card.stage ? (
            <div
              aria-label={`Stage ${card.stage.step} of ${card.stage.total}: ${card.stage.label}`}
              aria-valuemax={card.stage.total}
              aria-valuemin={1}
              aria-valuenow={card.stage.step}
              className="inline-flex items-center gap-1.5"
              role="progressbar"
            >
              <div className="inline-flex items-center gap-[3px]">
                {Array.from({ length: card.stage.total }, (_, n) => n + 1).map(
                  (stepNum) => (
                    <span
                      className={cn(
                        "h-[3.5px] w-[10px] rounded-full transition-colors duration-200",
                        stepNum <= (card.stage?.step ?? 0)
                          ? "bg-[var(--ring)]"
                          : "bg-foreground/12",
                      )}
                      key={`${card.id}-seg-${stepNum}`}
                    />
                  ),
                )}
              </div>
              <span className="hidden text-[11.5px] font-medium text-muted-foreground sm:inline">
                {card.stage.label}
              </span>
            </div>
          ) : null}

          <span className="font-mono text-[11.5px] tabular-nums text-muted-foreground">
            {formatRelativeAge(card.updatedAt)}
          </span>
        </div>
      </div>

      {/* Band 2: Headline Band + Summary + Optional Recommendation & Verification */}
      <div className="flex min-w-0 flex-col gap-1.5 pb-3.5">
        <div className="flex min-w-0 items-start gap-2.5">
          {card.icons && card.icons.length > 0 ? (
            <div className="inline-flex shrink-0 items-center pt-0.5 [&>span+span]:-ml-1.5">
              {Array.from(new Set(card.icons)).map((iconKind) => (
                <StepIcon key={`${card.id}-ic-${iconKind}`} kind={iconKind} />
              ))}
            </div>
          ) : null}
          <h3 className="m-0 min-w-0 text-[15.5px] leading-[1.32] font-medium tracking-[-0.015em] text-foreground">
            {card.headline}
          </h3>
        </div>
        <p className="m-0 line-clamp-2 text-[12.75px] leading-[1.45] text-muted-foreground">
          {card.summary}
        </p>

        {card.recommendation || card.verification ? (
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px]">
            {card.verification ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium",
                  card.verification.passed
                    ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                    : "bg-amber-500/12 text-amber-600 dark:text-amber-400",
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
      </div>

      {/* Band 3: Flexible Tonal Data Band (up to 8 rows with kv / body / table accordions) */}
      {card.rows.length > 0 ? (
        <div className="mb-3 flex flex-col gap-0.5 rounded-[12px] border border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] p-1.5">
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

      {/* Full-Card Smooth 0fr -> 1fr Accordion ("Open for details") */}
      <div className="ab-accordion" data-open={expanded}>
        <div className="ab-accordion-inner">
          <div className="flex flex-col gap-3 pt-0.5 pb-3">
            {card.safetyFloor ? (
              <div className="flex items-start gap-2 rounded-[10px] border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12px] leading-[1.45] text-amber-700 dark:text-amber-300">
                <IconLock className="mt-0.5 size-3.5 shrink-0" />
                <span>{card.safetyFloor}</span>
              </div>
            ) : null}

            {card.preview ? (
              <PreviewBlock
                channelId={card.channelId}
                onOpenChat={onOpenChat}
                onSelectChoice={setSelectedChoiceId}
                preview={card.preview}
                selectedChoiceId={selectedChoiceId}
              />
            ) : null}

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <SlideToConfirm
                disabled={resolving}
                label={card.ctaLabel}
                onConfirm={() =>
                  onResolve(card.id, {
                    outcome: "approved",
                    ...(card.preview?.type === "choices" && selectedChoiceId
                      ? { choiceId: selectedChoiceId }
                      : {}),
                  })
                }
              />
              <button
                className="inline-flex h-10 cursor-pointer items-center justify-center rounded-full border border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] px-4 text-[12.5px] font-medium text-muted-foreground transition-colors hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
                disabled={resolving}
                onClick={() => onResolve(card.id, { outcome: "rejected" })}
                type="button"
              >
                Reject
              </button>
              {isBackgroundAgentCard(card) && onOpenMissionControl ? (
                <button
                  className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] px-3.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:border-foreground/20 hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  onClick={onOpenMissionControl}
                  type="button"
                >
                  <IconTerminal2 className="size-3.5" />
                  <span>Mission Control</span>
                </button>
              ) : null}
              {card.channelId && onOpenChat ? (
                <button
                  className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] px-3.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:border-foreground/20 hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  onClick={() => {
                    if (card.channelId) onOpenChat(card.channelId);
                  }}
                  type="button"
                >
                  <IconMessageCircle className="size-3.5" />
                  <span>Open chat</span>
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Pure borderless 2-line rolling voice / steer transcript — zero boxed chrome */}
      <div className="ab-accordion" data-open={rollingOpen}>
        <div className="ab-accordion-inner">
          {showTextFallback ? (
            <form
              className="mb-1.5 flex items-center gap-2 px-0.5"
              onSubmit={(event) => {
                event.preventDefault();
                dispatchPrompt(draftPrompt);
              }}
            >
              <input
                aria-label={`Steer ${botName}`}
                className="w-full border-0 bg-transparent py-1 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
                onChange={(event) => setDraftPrompt(event.target.value)}
                placeholder={`Steer ${botName}…`}
                type="text"
                value={draftPrompt}
              />
              {draftPrompt.trim() ? (
                <button
                  className="shrink-0 cursor-pointer rounded-full px-2.5 py-0.5 text-[12px] font-medium text-foreground hover:bg-secondary"
                  type="submit"
                >
                  Send
                </button>
              ) : null}
            </form>
          ) : (
            <div
              aria-live="polite"
              className="ab-rolling-viewport mb-1.5 px-0.5 text-sm leading-[1.45] text-muted-foreground"
              ref={rollingRef}
            >
              <div className="py-1.5">
                {listening && !interimSpeech ? (
                  <span className="chat-shimmer-label">Listening…</span>
                ) : null}
                {interimSpeech ? (
                  <p className="m-0 text-foreground/80">“{interimSpeech}”</p>
                ) : null}
                {!listening && liveSteer?.prompt ? (
                  <p className="m-0 text-foreground/80">“{liveSteer.prompt}”</p>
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

      {/* Band 4: Quiet Footer + Clean 32px White Circle Voice Button */}
      <div className="mt-auto flex items-center justify-between gap-2.5 pt-1">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] text-muted-foreground">
          {card.safetyFloor ? (
            <IconLock className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          ) : null}
          <span className="truncate">{card.recipientLabel ?? botName}</span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            aria-expanded={expanded}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            onClick={() => setExpanded((prev) => !prev)}
            type="button"
          >
            <span>{expanded ? "Hide details" : "Open for details"}</span>
            <IconChevronDown
              className={cn(
                "size-3.5 transition-transform duration-200 ease-out",
                expanded && "rotate-180",
              )}
              stroke={2}
            />
          </button>

          <VoiceSteerButton
            ariaLabel={`Speak to steer ${botName} on ${card.ref}`}
            onClick={handleVoiceClick}
            state={voiceState}
          />
        </div>
      </div>
    </article>
  );
}
