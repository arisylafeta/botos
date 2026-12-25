import { IconArrowUp, IconAt, IconLoader2, IconX } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChannelAvatar } from "@/components/channels/avatar";
import "@/components/channels/chat-liquid.css";
import { IconWaveform } from "@/components/icons/waveform";
import { toast } from "@/components/ui/toast";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { channelKeys } from "@/lib/channels/queries";
import {
  dispatchPromptToThread,
  resolveOrCreateDirectChannel,
} from "@/lib/chat/dispatch-prompt";
import { isComposing } from "@/lib/composing";
import { cn } from "@/lib/utils";

const TEXTAREA_MIN_HEIGHT = 24;
const TEXTAREA_MAX_HEIGHT = 180;

export type MentionTrigger = {
  start: number;
  end: number;
  query: string;
};

/**
 * Detects an active `@query` trigger immediately before `cursor` (at start of text or after
 * whitespace, containing no whitespace).
 */
export function findAtMentionTrigger(
  value: string,
  cursor: number,
): MentionTrigger | null {
  if (cursor < 1 || cursor > value.length) return null;
  const before = value.slice(0, cursor);
  const atIndex = before.lastIndexOf("@");
  if (atIndex === -1) return null;
  if (atIndex > 0 && !/\s/.test(before[atIndex - 1] ?? "")) return null;
  const query = before.slice(atIndex + 1);
  if (/\s/.test(query)) return null;
  return { start: atIndex, end: cursor, query };
}

export function filterBotsByQuery(
  bots: readonly AgentProfile[],
  query: string,
): AgentProfile[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...bots];
  return bots.filter((bot) => {
    const name = bot.name.toLowerCase();
    const title = (bot.title ?? "").toLowerCase();
    const role = (bot.roleDescription ?? "").toLowerCase();
    return (
      name.includes(normalized) ||
      title.includes(normalized) ||
      role.includes(normalized)
    );
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Resolves which Bot should receive a Home composer submission:
 * 1. Explicitly selected Bot pill (from `@` picker)
 * 2. Inline `@BotName` mention in the prompt text (longest name match first)
 * 3. First available workspace Bot
 */
export function resolveBotForSubmission(
  text: string,
  selectedBot: AgentProfile | null,
  bots: readonly AgentProfile[],
): { bot: AgentProfile | null; prompt: string } {
  const trimmed = text.trim();
  if (selectedBot) {
    return { bot: selectedBot, prompt: trimmed };
  }

  const sortedByNameLength = [...bots].sort(
    (a, b) => b.name.length - a.name.length,
  );
  for (const bot of sortedByNameLength) {
    const name = bot.name.trim();
    if (!name) continue;
    const pattern = new RegExp(
      `(^|\\s)@${escapeRegExp(name)}(?=$|\\s|[.,!?:;])`,
      "i",
    );
    if (pattern.test(trimmed)) {
      return { bot, prompt: trimmed };
    }
  }

  return { bot: bots[0] ?? null, prompt: trimmed };
}

function truncatePreview(text: string, max = 72): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= max) return singleLine;
  return `${singleLine.slice(0, max - 1)}…`;
}

export interface HomeComposerProps {
  /** Optional Bot list override (useful for tests); defaults to `agentListQueryOptions()`. */
  bots?: readonly AgentProfile[];
  /** Optional custom dispatch handler (useful for tests). */
  onDispatch?: (bot: AgentProfile, prompt: string) => Promise<void>;
  /** Optional callback after a successful background dispatch. */
  onDispatched?: (bot: AgentProfile, prompt: string) => void;
  /** Optional callback when the user clicks "Open" on the sent confirmation toast. */
  onOpenBotChat?: (botId: string) => void;
  /** Optional callback when the user clicks the circular Voice button. */
  onOpenVoice?: () => void;
  className?: string;
}

export function HomeComposer({
  bots: botsProp,
  onDispatch,
  onDispatched,
  onOpenBotChat,
  onOpenVoice,
  className,
}: HomeComposerProps) {
  const queryClient = useQueryClient();
  const listboxId = useId();
  const agentsQuery = useQuery({
    ...agentListQueryOptions(),
    enabled: botsProp === undefined,
  });

  const bots = botsProp ?? agentsQuery.data ?? [];

  const [value, setValue] = useState("");
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [mentionTrigger, setMentionTrigger] = useState<MentionTrigger | null>(
    null,
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [sending, setSending] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const submitInFlightRef = useRef(false);

  const selectedBot = useMemo(
    () => bots.find((b) => b.id === selectedBotId) ?? null,
    [bots, selectedBotId],
  );

  const filteredBots = useMemo(
    () => filterBotsByQuery(bots, mentionTrigger?.query ?? ""),
    [bots, mentionTrigger?.query],
  );

  const isMenuOpen = mentionTrigger !== null;
  const activeOptionId =
    isMenuOpen && filteredBots[activeIndex]
      ? `${listboxId}-option-${filteredBots[activeIndex].id}`
      : undefined;

  const resizeTextarea = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = "auto";
    const next = Math.min(
      TEXTAREA_MAX_HEIGHT,
      Math.max(TEXTAREA_MIN_HEIGHT, el.scrollHeight),
    );
    el.style.height = `${next}px`;
  }, []);

  useEffect(() => {
    if (activeIndex >= filteredBots.length) {
      setActiveIndex(0);
    }
  }, [activeIndex, filteredBots.length]);

  useEffect(() => {
    if (!isMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        rootRef.current &&
        !rootRef.current.contains(event.target as Node | null)
      ) {
        setMentionTrigger(null);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [isMenuOpen]);

  const handleSelectBot = useCallback(
    (bot: AgentProfile) => {
      setSelectedBotId(bot.id);
      if (mentionTrigger) {
        const before = value.slice(0, mentionTrigger.start);
        const after = value.slice(mentionTrigger.end);
        const nextValue = `${before}${after.replace(/^\s+/, "")}`;
        setValue(nextValue);
        setMentionTrigger(null);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            resizeTextarea(el);
            el.focus();
            const pos = before.length;
            el.setSelectionRange(pos, pos);
          }
        });
      } else {
        requestAnimationFrame(() => {
          textareaRef.current?.focus();
        });
      }
    },
    [mentionTrigger, resizeTextarea, value],
  );

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = event.target.value;
    const rawCursor = event.target.selectionStart;
    const cursor =
      rawCursor === null || (rawCursor === 0 && nextValue.length > value.length)
        ? nextValue.length
        : rawCursor;
    setValue(nextValue);
    resizeTextarea(event.target);

    const trigger = findAtMentionTrigger(nextValue, cursor);
    setMentionTrigger(trigger);
    if (trigger) {
      setActiveIndex(0);
    }
  };

  const handleSubmit = useCallback(async () => {
    const trimmed = value.trim();
    if (!trimmed || sending || submitInFlightRef.current) return;

    const { bot, prompt } = resolveBotForSubmission(trimmed, selectedBot, bots);
    if (!bot) {
      toast.add({
        title: "No Bot available",
        description: "Create or pick a Bot before sending.",
        type: "info",
      });
      return;
    }

    submitInFlightRef.current = true;
    setSending(true);
    setMentionTrigger(null);

    try {
      if (onDispatch) {
        await onDispatch(bot, prompt);
      } else {
        const { threadId, created } = await resolveOrCreateDirectChannel(
          bot.id,
          { queryClient },
        );
        if (created) {
          void queryClient.invalidateQueries({ queryKey: channelKeys.all });
        }
        await dispatchPromptToThread(threadId, prompt);
      }

      setValue("");
      setSelectedBotId(null);
      if (textareaRef.current) {
        textareaRef.current.style.height = `${TEXTAREA_MIN_HEIGHT}px`;
      }

      if (onDispatched) {
        onDispatched(bot, prompt);
      } else {
        toast.add({
          title: `Sent to ${bot.name}`,
          description: truncatePreview(prompt),
          type: "success",
          ...(onOpenBotChat
            ? {
                actionProps: {
                  children: "Open",
                  onClick: () => onOpenBotChat(bot.id),
                },
              }
            : {}),
        });
      }
    } catch (error) {
      toast.add({
        title: `Couldn't send to ${bot.name}`,
        description:
          error instanceof Error ? error.message : "Please try again.",
        type: "error",
      });
    } finally {
      submitInFlightRef.current = false;
      setSending(false);
    }
  }, [
    bots,
    onDispatch,
    onDispatched,
    onOpenBotChat,
    queryClient,
    selectedBot,
    sending,
    value,
  ]);

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleSubmit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposing(event)) return;

    if (isMenuOpen && filteredBots.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((prev) => (prev + 1) % filteredBots.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex(
          (prev) => (prev - 1 + filteredBots.length) % filteredBots.length,
        );
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const picked = filteredBots[activeIndex] ?? filteredBots[0];
        if (picked) handleSelectBot(picked);
        return;
      }
    }

    if (event.key === "Escape" && isMenuOpen) {
      event.preventDefault();
      setMentionTrigger(null);
      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSubmit();
    }
  };

  const canSend = value.trim().length > 0 && !sending;

  return (
    <div
      className={cn("relative mx-auto w-full max-w-2xl", className)}
      ref={rootRef}
    >
      {isMenuOpen ? (
        <div
          aria-label="Choose a Bot"
          className="liquid-float absolute bottom-full left-0 z-30 mb-2 max-h-[264px] w-full max-w-[320px] overflow-y-auto rounded-[16px] p-1.5"
          id={listboxId}
          role="listbox"
        >
          {filteredBots.length === 0 ? (
            <div className="px-3 py-2.5 text-[12.5px] text-muted-foreground">
              {bots.length === 0
                ? "No Bots in this workspace yet."
                : "No matching Bots."}
            </div>
          ) : (
            filteredBots.map((bot, index) => {
              const isActive = index === activeIndex;
              return (
                <button
                  aria-selected={isActive}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring)",
                    isActive
                      ? "bg-foreground/[0.08] text-foreground"
                      : "text-foreground/90 hover:bg-foreground/[0.05]",
                  )}
                  id={`${listboxId}-option-${bot.id}`}
                  key={bot.id}
                  onClick={() => handleSelectBot(bot)}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActiveIndex(index)}
                  role="option"
                  type="button"
                >
                  <ChannelAvatar participantIds={[bot.id]} size={24} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[13px] leading-tight">
                      {bot.name}
                    </div>
                    {bot.title || bot.roleDescription ? (
                      <div className="truncate text-[11.5px] text-muted-foreground leading-tight">
                        {bot.title || bot.roleDescription}
                      </div>
                    ) : null}
                  </div>
                </button>
              );
            })
          )}
        </div>
      ) : null}

      <form
        className="chat-glass chat-glass-focus rounded-[22px] border border-hairline shadow-lg"
        onSubmit={handleFormSubmit}
      >
        <div className="px-3.5 pt-2.5 pb-1">
          <textarea
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            aria-controls={isMenuOpen ? listboxId : undefined}
            aria-expanded={isMenuOpen}
            aria-label="Ask anything, @ to invoke a Bot"
            className="block max-h-[180px] min-h-[24px] w-full resize-none bg-transparent text-[15px] text-foreground leading-[1.45] placeholder:text-muted-foreground/75 focus:outline-none disabled:opacity-60 max-md:text-base"
            disabled={sending}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            placeholder="Ask anything, @ to invoke a Bot"
            ref={textareaRef}
            role="combobox"
            rows={1}
            value={value}
          />
        </div>

        <div className="flex items-center justify-between gap-2 px-2.5 pt-0.5 pb-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              aria-controls={isMenuOpen ? listboxId : undefined}
              aria-expanded={isMenuOpen}
              aria-haspopup="listbox"
              aria-label="Mention a Bot"
              className={cn(
                "relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-fast hover:bg-foreground/[0.07] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:after:absolute max-md:after:-inset-1.5 max-md:after:content-['']",
                isMenuOpen && "bg-foreground/[0.09] text-foreground",
              )}
              onClick={() => {
                if (isMenuOpen) {
                  setMentionTrigger(null);
                  textareaRef.current?.focus();
                  return;
                }
                const el = textareaRef.current;
                const start = el?.selectionStart ?? value.length;
                const end = el?.selectionEnd ?? start;
                const before = value.slice(0, start);
                const after = value.slice(end);
                const needsSpace = before.length > 0 && !/\s$/.test(before);
                const inserted = needsSpace ? " @" : "@";
                const nextValue = `${before}${inserted}${after}`;
                const nextCursor = before.length + inserted.length;
                setValue(nextValue);
                setMentionTrigger(findAtMentionTrigger(nextValue, nextCursor));
                setActiveIndex(0);
                requestAnimationFrame(() => {
                  const target = textareaRef.current;
                  if (!target) return;
                  target.focus();
                  target.setSelectionRange(nextCursor, nextCursor);
                  resizeTextarea(target);
                });
              }}
              type="button"
            >
              <IconAt className="size-4" stroke={1.9} />
            </button>

            {selectedBot ? (
              <span className="inline-flex max-w-[200px] items-center gap-1.5 rounded-full border border-[var(--glass-hairline)] bg-[var(--glass-inset-fill)] py-0.5 pr-1 pl-1.5 text-[12px] font-medium text-foreground">
                <ChannelAvatar participantIds={[selectedBot.id]} size={18} />
                <span className="truncate">{selectedBot.name}</span>
                <button
                  aria-label={`Remove ${selectedBot.name}`}
                  className="relative inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:after:absolute max-md:after:-inset-3.5 max-md:after:content-['']"
                  onClick={() => setSelectedBotId(null)}
                  type="button"
                >
                  <IconX className="size-3" stroke={2} />
                </button>
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {onOpenVoice ? (
              <button
                aria-label="Voice chat"
                className="relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-foreground/[0.06] text-muted-foreground transition-colors duration-fast hover:bg-foreground/[0.1] hover:text-foreground active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:after:absolute max-md:after:-inset-1.5 max-md:after:content-['']"
                onClick={onOpenVoice}
                type="button"
              >
                <IconWaveform className="size-4" stroke={1.85} />
              </button>
            ) : null}

            <button
              aria-label={sending ? "Sending" : "Send message"}
              className={cn(
                "relative inline-flex size-8 shrink-0 items-center justify-center rounded-full transition-all duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) max-md:after:absolute max-md:after:-inset-1.5 max-md:after:content-['']",
                canSend
                  ? "cursor-pointer bg-foreground text-background hover:opacity-90 active:scale-[0.97]"
                  : "cursor-not-allowed bg-foreground/10 text-muted-foreground/60",
              )}
              disabled={!canSend}
              type="submit"
            >
              {sending ? (
                <IconLoader2 className="size-4 animate-spin" stroke={2} />
              ) : (
                <IconArrowUp className="size-4" stroke={2.2} />
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
