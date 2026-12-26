import {
  IconArrowUp,
  IconAt,
  IconHome,
  IconLayoutGrid,
  IconLoader2,
  IconX,
} from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type TouchEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChannelAvatar } from "@/components/channels/avatar";
import "@/components/channels/chat-liquid.css";
import {
  DictationButton,
  DictationSurface,
  LiveDictationNotice,
} from "@/components/channels/composer/dictation-controls";
import {
  COMPOSER_CONTROL_HIT,
  COMPOSER_FROSTED_SHELL,
  COMPOSER_ICON_BTN,
  COMPOSER_PRIMARY_BTN,
  DOCK_MORPH_SPRING,
} from "@/components/channels/composer/frosted-shell";
import { useDictation } from "@/components/channels/composer/use-dictation";
import { IconWaveform } from "@/components/icons/waveform";
import {
  readClampedScrollTop,
  useMobileChatDock,
} from "@/components/navigation/mobile-tab-bar";
import { toast } from "@/components/ui/toast";
import { useIsMobile } from "@/hooks/use-mobile";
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
const SCROLL_COLLAPSE_PX = 48;
const SCROLL_EXPAND_PX = 24;
const SCROLL_TOP_RESET_PX = 24;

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

function appendDictatedText(current: string, transcript: string): string {
  const words = transcript.trim();
  if (!words) return current;
  if (current.length === 0) return words;
  const separator = /\s$/.test(current) ? "" : " ";
  return `${current}${separator}${words}`;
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

export interface HomeComposerProps {
  /** Optional Bot list override (useful for tests); defaults to `agentListQueryOptions()`. */
  bots?: readonly AgentProfile[];
  /** Optional custom dispatch handler (useful for tests). */
  onDispatch?: (bot: AgentProfile, prompt: string) => Promise<void>;
  /** Optional callback after a successful background dispatch. */
  onDispatched?: (bot: AgentProfile, prompt: string) => void;
  /** @deprecated No longer used — sent confirmations render as a minimal pill toast without an action button. */
  onOpenBotChat?: (botId: string) => void;
  /** Optional callback when the user clicks the circular Voice button. */
  onOpenVoice?: () => void;
  className?: string;
}

export function HomeComposer({
  bots: botsProp,
  onDispatch,
  onDispatched,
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
  const [scrollCollapsed, setScrollCollapsed] = useState(false);

  const isMobile = useIsMobile();
  const mobileDock = useMobileChatDock();
  const reduceMotion = useReducedMotion();
  const morphActive = isMobile && Boolean(mobileDock?.isComposerRoute);
  const navExpanded = morphActive && Boolean(mobileDock?.navExpanded);
  const orbActive = morphActive && !navExpanded && scrollCollapsed;
  const morphTransition = reduceMotion ? { duration: 0 } : DOCK_MORPH_SPRING;

  const rootRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const navMorphButtonRef = useRef<HTMLButtonElement>(null);
  const orbButtonRef = useRef<HTMLButtonElement>(null);
  const focusComposerOnExpandRef = useRef(false);
  const prevNavExpanded = useRef(false);
  const grabberTouchStartY = useRef<number | null>(null);
  const submitInFlightRef = useRef(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const liveBaseRef = useRef("");
  const sendDictatedDraftRef = useRef(false);
  const handleSubmitRef = useRef<() => Promise<void>>(async () => {});
  const dictation = useDictation(
    {
      onTranscript: (transcript, intent) => {
        const nextValue = appendDictatedText(valueRef.current, transcript);
        if (intent === "send" && nextValue.trim().length > 0) {
          sendDictatedDraftRef.current = true;
        }
        setValue(nextValue);
        if (nextValue === valueRef.current && sendDictatedDraftRef.current) {
          sendDictatedDraftRef.current = false;
          void handleSubmitRef.current();
        }
      },
      onLiveStart: () => {
        liveBaseRef.current = valueRef.current;
      },
      onLiveText: (transcript) => {
        setValue(appendDictatedText(liveBaseRef.current, transcript));
      },
    },
    sending || navExpanded || orbActive,
  );
  const scrollStateRef = useRef<{
    target: EventTarget | null;
    lastTop: number;
    anchorTop: number;
    direction: "down" | "up" | null;
  }>({ target: null, lastTop: 0, anchorTop: 0, direction: null });
  const canCollapseRef = useRef(false);
  canCollapseRef.current =
    morphActive &&
    !navExpanded &&
    !sending &&
    !dictation.busy &&
    !dictation.live.active &&
    value.trim().length === 0 &&
    mentionTrigger === null;

  useEffect(() => {
    if (!orbActive && focusComposerOnExpandRef.current) {
      focusComposerOnExpandRef.current = false;
      requestAnimationFrame(() => {
        navMorphButtonRef.current?.focus();
      });
    } else if (
      orbActive &&
      typeof document !== "undefined" &&
      rootRef.current?.contains(document.activeElement) &&
      document.activeElement !== orbButtonRef.current
    ) {
      requestAnimationFrame(() => {
        orbButtonRef.current?.focus();
      });
    }
  }, [orbActive]);

  useEffect(() => {
    if (!morphActive || navExpanded) {
      setScrollCollapsed(false);
      return;
    }

    const onScroll = (event: Event) => {
      const top = readClampedScrollTop(event.target);
      if (top === null) return;

      const state = scrollStateRef.current;
      if (state.target !== event.target) {
        state.target = event.target;
        state.lastTop = top;
        state.anchorTop = top;
        state.direction = null;
        return;
      }

      if (
        !canCollapseRef.current ||
        document.documentElement.hasAttribute("data-keyboard-open") ||
        document.activeElement === textareaRef.current
      ) {
        state.lastTop = top;
        state.anchorTop = top;
        state.direction = null;
        setScrollCollapsed(false);
        return;
      }

      if (top <= SCROLL_TOP_RESET_PX) {
        state.lastTop = top;
        state.anchorTop = top;
        state.direction = null;
        setScrollCollapsed(false);
        return;
      }

      const delta = top - state.lastTop;
      state.lastTop = top;
      if (delta === 0) return;

      const dir: "down" | "up" = delta > 0 ? "down" : "up";
      if (state.direction !== dir) {
        state.direction = dir;
        state.anchorTop = top - delta;
      }

      if (dir === "down" && top - state.anchorTop >= SCROLL_COLLAPSE_PX) {
        setScrollCollapsed(true);
      } else if (dir === "up" && state.anchorTop - top >= SCROLL_EXPAND_PX) {
        setScrollCollapsed(false);
      }
    };

    document.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [morphActive, navExpanded]);

  useEffect(() => {
    if (mobileDock?.navExpanded) {
      setMentionTrigger(null);
    }
  }, [mobileDock?.navExpanded]);

  useEffect(() => {
    const expanded = Boolean(mobileDock?.navExpanded);
    if (prevNavExpanded.current && !expanded) {
      const keyboardOpen =
        typeof document !== "undefined" &&
        document.documentElement.hasAttribute("data-keyboard-open");
      const activeInEditor =
        typeof document !== "undefined" &&
        document.activeElement === textareaRef.current;
      if (!keyboardOpen && !activeInEditor) {
        navMorphButtonRef.current?.focus();
      }
    }
    prevNavExpanded.current = expanded;
  }, [mobileDock?.navExpanded]);

  const handleTouchStart = useCallback(
    (event: TouchEvent<HTMLElement>) => {
      if (
        dictation.busy ||
        dictation.live.active ||
        document.documentElement.hasAttribute("data-keyboard-open")
      ) {
        grabberTouchStartY.current = null;
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        target instanceof HTMLTextAreaElement &&
        target.scrollHeight > target.clientHeight
      ) {
        grabberTouchStartY.current = null;
        return;
      }
      grabberTouchStartY.current = event.touches[0]?.clientY ?? null;
    },
    [dictation.busy, dictation.live.active],
  );

  const handleTouchEnd = useCallback(
    (event: TouchEvent<HTMLElement>) => {
      const startY = grabberTouchStartY.current;
      grabberTouchStartY.current = null;
      if (
        startY === null ||
        dictation.busy ||
        dictation.live.active ||
        !mobileDock?.isComposerRoute ||
        document.documentElement.hasAttribute("data-keyboard-open")
      ) {
        return;
      }
      const endY = event.changedTouches[0]?.clientY;
      if (endY !== undefined && endY - startY < -28) {
        mobileDock.setNavExpanded(true);
      }
    },
    [dictation.busy, dictation.live.active, mobileDock],
  );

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

  // biome-ignore lint/correctness/useExhaustiveDependencies: resize textarea whenever controlled value changes (including dictation transcripts)
  useEffect(() => {
    resizeTextarea(textareaRef.current);
  }, [value, resizeTextarea]);

  const wasDictatingRef = useRef(false);
  useEffect(() => {
    const finishedDictating = wasDictatingRef.current && !dictation.busy;
    wasDictatingRef.current = dictation.busy;
    if (finishedDictating && !sending) {
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        resizeTextarea(el);
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);
      });
    }
  }, [dictation.busy, resizeTextarea, sending]);

  const focusForDictation = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange(end, end);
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
      dictation.live.session.release();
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
    [dictation.live.session, mentionTrigger, resizeTextarea, value],
  );

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    dictation.live.session.release();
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
    if (dictation.live.session.active) {
      dictation.live.session.stop();
      return;
    }
    if (dictation.busy) return;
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
          type: "success",
          timeout: 2600,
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
    dictation.busy,
    dictation.live.session,
    onDispatch,
    onDispatched,
    queryClient,
    selectedBot,
    sending,
    value,
  ]);
  handleSubmitRef.current = handleSubmit;

  useEffect(() => {
    if (!sendDictatedDraftRef.current) return;
    sendDictatedDraftRef.current = false;
    void handleSubmit();
  }, [handleSubmit]);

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
      if (dictation.live.session.active) {
        dictation.live.session.stop();
        return;
      }
      void handleSubmit();
    }
  };

  const canSend =
    value.trim().length > 0 &&
    !sending &&
    !dictation.busy &&
    !dictation.live.active;
  const canSendRecording = !sending && bots.length > 0;
  const showLiveVoice =
    value.trim().length === 0 &&
    Boolean(onOpenVoice) &&
    !sending &&
    !dictation.busy &&
    !dictation.live.active;
  const placeholder =
    dictation.live.state.phase === "listening"
      ? "Listening…"
      : "Ask anything, @ to invoke a Bot";

  return (
    <div
      className={cn(
        "relative mx-auto w-full max-w-2xl",
        navExpanded || orbActive
          ? "pointer-events-none"
          : "pointer-events-auto",
        className,
      )}
      inert={navExpanded || undefined}
      ref={rootRef}
    >
      {orbActive ? (
        <div className="flex justify-start">
          <motion.button
            aria-expanded={false}
            aria-label="Open Home composer"
            className="chat-glass pointer-events-auto relative isolate inline-flex size-12 shrink-0 cursor-pointer touch-manipulation select-none items-center justify-center rounded-full text-foreground outline-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none] transition-[scale] duration-fast ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.94] active:duration-instant motion-reduce:scale-100!"
            data-slot="home-composer-orb"
            layoutId="mobile-dock-shell"
            onClick={() => {
              scrollStateRef.current.direction = null;
              scrollStateRef.current.anchorTop = scrollStateRef.current.lastTop;
              focusComposerOnExpandRef.current = true;
              setScrollCollapsed(false);
            }}
            ref={orbButtonRef}
            style={{ borderRadius: 9999 }}
            transition={morphTransition}
            type="button"
          >
            <IconHome className="size-5 shrink-0" stroke={1.75} />
          </motion.button>
        </div>
      ) : null}

      {isMenuOpen && !orbActive ? (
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

      {!orbActive && !navExpanded ? (
        <LiveDictationNotice dictation={dictation} />
      ) : null}

      <form
        className={cn(
          morphActive
            ? "relative isolate rounded-[22px] [-webkit-tap-highlight-color:transparent] [&_button]:touch-manipulation"
            : COMPOSER_FROSTED_SHELL,
          orbActive && "pointer-events-none hidden",
        )}
        inert={orbActive || undefined}
        onSubmit={handleFormSubmit}
        onTouchEnd={morphActive ? handleTouchEnd : undefined}
        onTouchStart={morphActive ? handleTouchStart : undefined}
      >
        {morphActive && !navExpanded && !orbActive ? (
          <motion.div
            aria-hidden="true"
            className="chat-glass pointer-events-none absolute inset-0 -z-10"
            layoutId="mobile-dock-shell"
            style={{ borderRadius: 22 }}
            transition={morphTransition}
          />
        ) : null}
        <div
          className={cn(
            "min-w-0 transition-[opacity,transform] duration-[180ms] ease-out motion-reduce:transition-none",
            navExpanded && "pointer-events-none scale-[0.96] opacity-0",
          )}
        >
          <DictationSurface
            canSend={canSendRecording}
            className="px-2.5 pt-2.5 pb-2"
            dictation={dictation}
          >
            <div className="px-1 pb-1">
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
                placeholder={placeholder}
                ref={textareaRef}
                role="combobox"
                rows={1}
                value={value}
              />
            </div>

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <div className="flex min-w-0 items-center gap-1.5">
                {morphActive && mobileDock ? (
                  <button
                    aria-expanded={mobileDock.navExpanded}
                    aria-label="Open navigation"
                    className={cn(
                      COMPOSER_CONTROL_HIT,
                      "inline-flex shrink-0 cursor-pointer items-center justify-center transition-[color,background-color,transform] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) active:scale-95 disabled:pointer-events-none disabled:opacity-50 [[data-keyboard-open]_&]:hidden",
                      COMPOSER_ICON_BTN,
                    )}
                    data-slot="composer-nav-morph"
                    onClick={() => mobileDock.setNavExpanded(true)}
                    ref={navMorphButtonRef}
                    type="button"
                  >
                    <IconLayoutGrid className="size-[18px]" stroke={1.75} />
                  </button>
                ) : null}

                <button
                  aria-controls={isMenuOpen ? listboxId : undefined}
                  aria-expanded={isMenuOpen}
                  aria-haspopup="listbox"
                  aria-label="Mention a Bot"
                  className={cn(
                    COMPOSER_CONTROL_HIT,
                    "inline-flex shrink-0 cursor-pointer items-center justify-center transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring)",
                    COMPOSER_ICON_BTN,
                    isMenuOpen && "bg-foreground/[0.09] text-foreground",
                  )}
                  onClick={() => {
                    dictation.live.session.release();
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
                    setMentionTrigger(
                      findAtMentionTrigger(nextValue, nextCursor),
                    );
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
                  <span className="inline-flex max-w-[200px] items-center gap-1.5 rounded-full border-0 bg-[var(--glass-inset-fill)] py-0.5 pr-1 pl-1.5 text-[12px] font-medium text-foreground">
                    <ChannelAvatar
                      participantIds={[selectedBot.id]}
                      size={18}
                    />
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
                <DictationButton
                  dictation={dictation}
                  disabled={sending}
                  onStarted={focusForDictation}
                />

                {showLiveVoice ? (
                  <button
                    aria-label="Start voice chat"
                    className={cn(
                      COMPOSER_CONTROL_HIT,
                      "inline-flex shrink-0 cursor-pointer items-center justify-center transition-all duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:opacity-50",
                      COMPOSER_PRIMARY_BTN,
                    )}
                    disabled={
                      sending || dictation.busy || dictation.live.active
                    }
                    onClick={onOpenVoice}
                    title="Start voice chat"
                    type="button"
                  >
                    <IconWaveform className="size-4" stroke={1.85} />
                  </button>
                ) : (
                  <button
                    aria-label={sending ? "Sending" : "Send message"}
                    className={cn(
                      COMPOSER_CONTROL_HIT,
                      "inline-flex shrink-0 items-center justify-center transition-all duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring)",
                      canSend ? "cursor-pointer" : "cursor-not-allowed",
                      COMPOSER_PRIMARY_BTN,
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
                )}
              </div>
            </div>
          </DictationSurface>
        </div>
      </form>
    </div>
  );
}
