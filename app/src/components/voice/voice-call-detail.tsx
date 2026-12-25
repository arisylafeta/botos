import {
  IconArrowUpRight,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconCopy,
  IconRefresh,
} from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { CRISP_CARD_SURFACE } from "@/components/connections/liquid-parts";
import { IconWaveform } from "@/components/icons/waveform";
import { InfoTip, Pill } from "@/components/liquid";
import { copyText } from "@/components/settings/linked-accounts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import {
  formatVoiceDuration,
  retryVoiceSessionSummary,
  type VoiceSessionArchiveEntry,
} from "@/lib/voice/archive";

export type VoiceCall = VoiceSessionArchiveEntry;

const TRANSCRIPT_FOLD_LIMIT = 20;

/* ───────────────────────── shared helpers ───────────────────────── */

export function nameOf(call: VoiceCall): string {
  return call.botName ?? call.channelTitle ?? "Voice chat";
}

export function speakerOf(call: VoiceCall, role: string): string {
  return role === "user" ? "You" : (call.botName ?? "Bot");
}

export function longWhen(iso: string): string {
  const at = new Date(iso);
  const sameYear = at.getFullYear() === new Date().getFullYear();
  return at.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatTimeRange(startedAt: string, endedAt: string): string {
  const start = new Date(startedAt);
  const end = new Date(endedAt);
  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate();
  const timeOpts: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    minute: "2-digit",
  };
  if (sameDay) {
    return `${longWhen(startedAt)}–${end.toLocaleTimeString(undefined, timeOpts)}`;
  }
  return `${longWhen(startedAt)} – ${longWhen(endedAt)}`;
}

function noteText(call: VoiceCall): string {
  const sections: string[] = [
    `${nameOf(call)} · ${formatTimeRange(call.startedAt, call.endedAt)} (${formatVoiceDuration(call.durationSeconds)})`,
  ];
  if (call.summary) {
    sections.push(`Summary:\n${call.summary}`);
  }
  if (call.transcript.length > 0) {
    const lines = call.transcript
      .map((turn) => `${speakerOf(call, turn.role)}: ${turn.text}`)
      .join("\n\n");
    sections.push(`Transcript:\n${lines}`);
  }
  return sections.join("\n\n");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Wraps every case-insensitive occurrence of `query` in a primary-tinted `<mark>`. */
export function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const parts = text.split(new RegExp(`(${escapeRegExp(query)})`, "gi"));
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <mark
            className="rounded-[3px] bg-[color-mix(in_oklab,var(--primary)_22%,transparent)] px-0.5 text-inherit"
            // biome-ignore lint/suspicious/noArrayIndexKey: split parts are positional and stable.
            key={index}
          >
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

export function CallAvatar({
  call,
  size = 32,
}: {
  call: VoiceCall;
  size?: number;
}) {
  if (call.botAvatarSeed) {
    return (
      <BotOSAvatar
        botId={call.botId ?? undefined}
        className="shrink-0"
        name={nameOf(call)}
        seed={call.botAvatarSeed}
        size={size}
      />
    );
  }
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-full bg-foreground/[0.06] text-muted-foreground"
      style={{ width: size, height: size }}
    >
      <IconWaveform className={size >= 36 ? "size-4.5" : "size-4"} />
    </span>
  );
}

/** Copies, toasts, and remembers which item was just copied briefly so its icon ticks. */
function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback(async (key: string, text: string, what: string) => {
    const ok = await copyText(text, navigator.clipboard);
    toast.add(
      ok
        ? { title: `${what} copied`, type: "success" }
        : {
            title: `Couldn't copy the ${what.toLowerCase()}`,
            description:
              "Your browser didn't allow it. Select the text instead.",
            type: "error",
          },
    );
    if (!ok) return;
    clearTimeout(timer.current);
    setCopied(key);
    timer.current = setTimeout(() => setCopied(null), 1600);
  }, []);
  return { copied, copy };
}

/* ───────────────────────── waveform scrubber ───────────────────────── */

function TurnCadenceScrubber({
  call,
  needle,
  activeTurnId,
  onSelectTurn,
}: {
  call: VoiceCall;
  needle: string;
  activeTurnId: string | null;
  onSelectTurn: (turnId: string, index: number) => void;
}) {
  const bars = useMemo(() => {
    const lengths = call.transcript.map((turn) =>
      Math.max(1, turn.text.trim().length),
    );
    const maxLen = Math.max(1, ...lengths);
    return call.transcript.map((turn, index) => {
      // Logarithmic-ish damping so one long monologue doesn't flatten short replies.
      const ratio = Math.sqrt((lengths[index] ?? 1) / maxLen);
      const heightPct = Math.round(22 + ratio * 78);
      const isMatch =
        needle.length > 0 && turn.text.toLocaleLowerCase().includes(needle);
      return {
        id: turn.id,
        index,
        isUser: turn.role === "user",
        speaker: speakerOf(call, turn.role),
        heightPct,
        isMatch,
        chars: lengths[index] ?? 0,
      };
    });
  }, [call, needle]);

  const [focusedIndex, setFocusedIndex] = useState(0);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Reset roving focus when switching to a different call.
  // biome-ignore lint/correctness/useExhaustiveDependencies: call.id is the intentional reset key.
  useEffect(() => {
    setFocusedIndex(0);
  }, [call.id]);

  if (bars.length === 0) return null;

  const rovingIndex = Math.min(focusedIndex, bars.length - 1);

  const moveFocus = (nextIndex: number) => {
    const clamped = Math.max(0, Math.min(bars.length - 1, nextIndex));
    setFocusedIndex(clamped);
    buttonRefs.current[clamped]?.focus();
  };

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="font-medium">Turn cadence</span>
        <span className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full bg-muted-foreground/45"
            />
            You
          </span>
          <span className="inline-flex items-center gap-1">
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full bg-primary"
            />
            {call.botName ?? "Bot"}
          </span>
        </span>
      </div>
      <div
        aria-label="Turn cadence waveform scrubber"
        aria-orientation="horizontal"
        className="flex h-11 w-full min-w-0 items-end gap-[2px] overflow-x-auto rounded-[10px] border border-border/70 bg-foreground/[0.025] px-2 py-1.5"
        role="toolbar"
      >
        {bars.map((bar) => {
          const isActive = activeTurnId === bar.id;
          return (
            <button
              aria-label={`Jump to turn ${bar.index + 1}, ${bar.speaker} (${bar.chars} characters)`}
              className="group/bar flex h-full min-w-[4px] flex-1 cursor-pointer items-end rounded-[2px] py-0.5 outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring)"
              key={bar.id}
              onClick={() => {
                setFocusedIndex(bar.index);
                onSelectTurn(bar.id, bar.index);
              }}
              onFocus={() => setFocusedIndex(bar.index)}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight") {
                  event.preventDefault();
                  moveFocus(bar.index + 1);
                } else if (event.key === "ArrowLeft") {
                  event.preventDefault();
                  moveFocus(bar.index - 1);
                } else if (event.key === "Home") {
                  event.preventDefault();
                  moveFocus(0);
                } else if (event.key === "End") {
                  event.preventDefault();
                  moveFocus(bars.length - 1);
                }
              }}
              ref={(node) => {
                buttonRefs.current[bar.index] = node;
              }}
              tabIndex={bar.index === rovingIndex ? 0 : -1}
              title={`Turn ${bar.index + 1} · ${bar.speaker}`}
              type="button"
            >
              <span
                className={cn(
                  "block w-full rounded-full transition-[background-color,transform] duration-150 ease-out group-hover/bar:scale-y-105 motion-reduce:transition-none",
                  isActive
                    ? "bg-primary shadow-[0_0_0_1px_color-mix(in_oklab,var(--primary)_45%,transparent)]"
                    : bar.isMatch
                      ? "bg-[color-mix(in_oklab,var(--primary)_85%,var(--foreground))]"
                      : bar.isUser
                        ? "bg-muted-foreground/35 group-hover/bar:bg-muted-foreground/65"
                        : "bg-primary/55 group-hover/bar:bg-primary/85",
                )}
                style={{ height: `${bar.heightPct}%` }}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ───────────────────────── detail panel ───────────────────────── */

export function VoiceCallDetail({
  call,
  query,
  inSheet = false,
}: {
  call: VoiceCall;
  query: string;
  /** True when rendered inside the mobile Sheet drawer (omits outer card chrome). */
  inSheet?: boolean;
}) {
  const { copied, copy } = useCopy();
  const [expanded, setExpanded] = useState(false);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const turnRefs = useRef(new Map<string, HTMLLIElement>());
  const pendingJumpRef = useRef<string | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Reset fold & active-turn state when switching calls.
  // biome-ignore lint/correctness/useExhaustiveDependencies: call.id is the intentional reset key.
  useEffect(() => {
    setExpanded(false);
    setActiveTurnId(null);
    pendingJumpRef.current = null;
  }, [call.id]);

  useEffect(() => () => clearTimeout(highlightTimerRef.current), []);

  const retryMutation = useMutation({
    mutationFn: () => retryVoiceSessionSummary(call),
    onSuccess: (updated) => {
      if (updated.summaryStatus === "failed") {
        toast.add({
          title: "Summary still unavailable",
          description:
            "The transcript is saved, but a summary couldn't be generated yet.",
          type: "error",
        });
      } else {
        toast.add({ title: "Summary updated", type: "success" });
      }
    },
    onError: (error) => {
      toast.add({
        title: "Couldn't retry summary",
        description:
          error instanceof Error ? error.message : "Please try again.",
        type: "error",
      });
    },
  });

  const scrollToTurn = useCallback((turnId: string) => {
    const node = turnRefs.current.get(turnId);
    if (!node) return;
    node.scrollIntoView({ behavior: "smooth", block: "nearest" });
    setActiveTurnId(turnId);
    clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      setActiveTurnId((current) => (current === turnId ? null : current));
    }, 2200);
  }, []);

  // Complete a deferred jump after expanding a folded transcript.
  useEffect(() => {
    if (!expanded || !pendingJumpRef.current) return;
    const targetId = pendingJumpRef.current;
    pendingJumpRef.current = null;
    requestAnimationFrame(() => scrollToTurn(targetId));
  }, [expanded, scrollToTurn]);

  const handleSelectTurn = useCallback(
    (turnId: string, index: number) => {
      if (index >= TRANSCRIPT_FOLD_LIMIT && !expanded) {
        pendingJumpRef.current = turnId;
        setExpanded(true);
        return;
      }
      scrollToTurn(turnId);
    },
    [expanded, scrollToTurn],
  );

  const name = nameOf(call);
  const needle = query.trim().toLocaleLowerCase();
  const channelNote =
    call.channelTitle && call.channelTitle !== name ? call.channelTitle : null;

  const totalTurns = call.transcript.length;
  const userTurns = useMemo(
    () => call.transcript.filter((t) => t.role === "user").length,
    [call.transcript],
  );
  const botTurns = totalTurns - userTurns;

  const isFoldable = totalTurns > TRANSCRIPT_FOLD_LIMIT;
  const visibleTurns =
    isFoldable && !expanded
      ? call.transcript.slice(0, TRANSCRIPT_FOLD_LIMIT)
      : call.transcript;
  const hiddenCount = totalTurns - visibleTurns.length;

  const pillBtn = "rounded-full text-muted-foreground hover:text-foreground";

  return (
    <article
      aria-label={`${name}, ${longWhen(call.startedAt)}`}
      className={cn(
        "flex min-w-0 flex-col",
        inSheet
          ? "min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-6"
          : cn(CRISP_CARD_SURFACE, "p-5"),
      )}
    >
      {/* Header: avatar, title, time range, duration Pill, turn-count InfoTip */}
      <div className="flex items-start gap-3">
        <CallAvatar call={call} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              className="min-w-0 truncate font-semibold text-[15px] leading-5 tracking-[-0.01em]"
              title={name}
            >
              {name}
            </h2>
            <Pill className="tabular-nums" tone="neutral">
              <span className="sr-only">Duration </span>
              {formatVoiceDuration(call.durationSeconds)}
            </Pill>
            <InfoTip label="Turn count">
              <p className="tabular-nums">
                {totalTurns} {totalTurns === 1 ? "turn" : "turns"} in this call
                {totalTurns > 0
                  ? ` (${userTurns} from you, ${botTurns} from ${call.botName ?? "Bot"}).`
                  : "."}
              </p>
            </InfoTip>
          </div>
          <p className="mt-1 text-[12px] text-muted-foreground tabular-nums leading-4">
            {formatTimeRange(call.startedAt, call.endedAt)}
            {channelNote ? ` · ${channelNote}` : ""}
          </p>
        </div>
      </div>

      {/* Actions */}
      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        <Link
          className={cn(
            buttonVariants({ variant: "outline", size: "xs" }),
            pillBtn,
          )}
          params={{ channelId: call.channelId }}
          to="/channel/$channelId"
        >
          Open chat
          <IconArrowUpRight data-icon="inline-end" />
        </Link>
        <Button
          className={pillBtn}
          onClick={() => void copy("note", noteText(call), "Call note")}
          size="xs"
          variant="outline"
        >
          {copied === "note" ? (
            <IconCheck data-icon="inline-start" />
          ) : (
            <IconCopy data-icon="inline-start" />
          )}
          {copied === "note" ? "Copied" : "Copy note"}
        </Button>
      </div>

      {/* Turn-cadence waveform scrubber */}
      {totalTurns > 0 ? (
        <div className="mt-4">
          <TurnCadenceScrubber
            activeTurnId={activeTurnId}
            call={call}
            needle={needle}
            onSelectTurn={handleSelectTurn}
          />
        </div>
      ) : null}

      <Separator className="my-4" />

      {/* Summary block */}
      <section aria-label="Summary">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium text-[12px] text-muted-foreground tracking-[0.01em]">
            Summary
          </h3>
          {call.summaryStatus === "failed" ? (
            <div className="flex items-center gap-2">
              <Pill dot tone="warning">
                Summary failed
              </Pill>
              <Button
                className="rounded-full"
                disabled={retryMutation.isPending}
                onClick={() => retryMutation.mutate()}
                size="xs"
                variant="outline"
              >
                <IconRefresh
                  className={cn(
                    retryMutation.isPending &&
                      "animate-spin motion-reduce:animate-none",
                  )}
                  data-icon="inline-start"
                />
                {retryMutation.isPending ? "Retrying…" : "Retry summary"}
              </Button>
            </div>
          ) : null}
        </div>
        {call.summary ? (
          <p className="mt-2 max-w-[65ch] text-pretty text-[13px] leading-[20px]">
            <Highlight query={query} text={call.summary} />
          </p>
        ) : call.summaryStatus === "failed" ? (
          <p className="mt-2 text-[12.5px] text-muted-foreground leading-[18px]">
            A summary couldn't be generated when this call ended. Retry to
            generate one from the saved transcript.
          </p>
        ) : (
          <p className="mt-2 text-[13px] text-muted-foreground leading-[20px]">
            No summary.
          </p>
        )}
      </section>

      <Separator className="my-4" />

      {/* Transcript */}
      <section aria-label="Transcript">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium text-[12px] text-muted-foreground tracking-[0.01em]">
            Transcript
          </h3>
          {totalTurns > 0 ? (
            <span className="text-[11.5px] text-muted-foreground/80 tabular-nums">
              {totalTurns} {totalTurns === 1 ? "turn" : "turns"}
            </span>
          ) : null}
        </div>

        {totalTurns === 0 ? (
          <p className="mt-2 text-[13px] text-muted-foreground">
            No transcript.
          </p>
        ) : (
          <>
            <ol aria-label="Transcript" className="mt-2 flex flex-col gap-0.5">
              {visibleTurns.map((turn, index) => {
                const user = turn.role === "user";
                const speaker = speakerOf(call, turn.role);
                const key = `turn:${turn.id}`;
                const isActive = activeTurnId === turn.id;
                return (
                  <li
                    className={cn(
                      "group/turn -mx-2 rounded-[10px] px-2 py-1.5 transition-colors duration-150 hover:bg-foreground/[0.025] motion-reduce:transition-none",
                      isActive &&
                        "bg-[color-mix(in_oklab,var(--primary)_12%,transparent)]",
                    )}
                    key={turn.id}
                    ref={(node) => {
                      if (node) {
                        turnRefs.current.set(turn.id, node);
                      } else {
                        turnRefs.current.delete(turn.id);
                      }
                    }}
                  >
                    <div className="flex h-5 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          user ? "bg-muted-foreground/45" : "bg-primary",
                        )}
                      />
                      <span
                        className={cn(
                          "min-w-0 truncate font-medium text-[12px] leading-4",
                          user ? "text-muted-foreground" : "text-foreground",
                        )}
                      >
                        {speaker}
                      </span>
                      <span className="text-[11px] text-muted-foreground/60 tabular-nums">
                        #{index + 1}
                      </span>
                      <Button
                        aria-label={`Copy turn ${index + 1}`}
                        className="ml-auto text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/turn:opacity-100 [@media(hover:none)]:opacity-100"
                        onClick={() =>
                          void copy(key, `${speaker}: ${turn.text}`, "Turn")
                        }
                        size="icon-xs"
                        variant="ghost"
                      >
                        {copied === key ? <IconCheck /> : <IconCopy />}
                      </Button>
                    </div>
                    <p className="mt-0.5 whitespace-pre-wrap text-pretty break-words pl-3.5 text-[13px] leading-[20px]">
                      <Highlight query={query} text={turn.text} />
                    </p>
                  </li>
                );
              })}
            </ol>

            {isFoldable ? (
              <div className="mt-3 flex justify-center">
                <Button
                  className="rounded-full"
                  onClick={() => setExpanded((prev) => !prev)}
                  size="xs"
                  variant="outline"
                >
                  {expanded ? (
                    <>
                      <IconChevronUp data-icon="inline-start" />
                      Show fewer turns
                    </>
                  ) : (
                    <>
                      <IconChevronDown data-icon="inline-start" />
                      Show {hiddenCount} more{" "}
                      {hiddenCount === 1 ? "turn" : "turns"}
                    </>
                  )}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </section>
    </article>
  );
}
