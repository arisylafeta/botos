import { IconCheck, IconMicrophone, IconX } from "@tabler/icons-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { CSSProperties } from "react";
import { useBotAvatarColor } from "@/components/agents/bot-avatar";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  MessageContent,
  MessageFooter,
  Message as MessageRow,
} from "@/components/ui/message";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { cn } from "@/lib/utils";
import type { LiveVoiceTurn } from "@/lib/voice/live-turns";
import { BOT_PROSE, MINE_BUBBLE } from "./bubble-styles";

/** The same settle the working strip above the composer uses: quick, no overshoot. */
const GLIDE = { type: "spring", duration: 0.36, bounce: 0 } as const;
const FADE = { duration: 0.16, ease: [0.23, 1, 0.32, 1] } as const;

/**
 * The running voice call, drawn into the conversation as it happens.
 *
 * NOT TRANSCRIPT ROWS, deliberately, for the reason `Stopped` is not one: these have no stored id,
 * are never anchored, and the conversation is sent back to the model. They sit in the `working`
 * slot at the end of the transcript and go away when the call ends (the voice archive takes over)
 * or when the thread already holds the same answer (`visibleLiveTurns`), so nothing shows twice.
 *
 * The bubbles are the transcript's own: a person's words in their bubble, a Bot's as open prose.
 * Work under way is one small pill tinted in the Bot's own avatar colour (`--bot-accent`), with
 * the tools it has finished as chips beside it. Each turn glides up as it starts; with reduced
 * motion everything only fades.
 */
export function LiveVoiceTurns({
  turns,
  accentSeed,
}: {
  turns: readonly LiveVoiceTurn[];
  /** The Bot's avatar seed: its colour tints the working pill and chips. */
  accentSeed: string;
}) {
  const accent = useBotAvatarColor(accentSeed);
  if (turns.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-6"
      data-testid="live-voice-turns"
      // Announced politely as it streams, the way a reply arriving in the log is.
      aria-live="polite"
      style={{ "--bot-accent": accent } as CSSProperties}
    >
      {/* No exit: a finished turn leaves as its stored message arrives in the same place, and
          fading the old copy out under the new one would show the answer twice. */}
      {turns.map((turn) => (
        <LiveVoiceTurnRows key={turn.id} turn={turn} />
      ))}
    </div>
  );
}

function LiveVoiceTurnRows({ turn }: { turn: LiveVoiceTurn }) {
  const reduced = useReducedMotion();
  const said = turn.userText.trim();
  const answer = turn.text.trim();
  const streaming = turn.phase === "PARTIAL" || turn.phase === "THINKING";
  const botShown =
    Boolean(answer) ||
    Boolean(turn.activity) ||
    turn.doneTools.length > 0 ||
    turn.phase === "INTERRUPTED" ||
    turn.phase === "ERROR";
  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-col gap-6"
      initial={{ opacity: 0, y: reduced ? 0 : 8 }}
      transition={GLIDE}
    >
      {said ? (
        <MessageRow align="end" data-live-voice="user">
          <MessageContent>
            <Bubble align="end" variant="muted">
              <BubbleContent className={MINE_BUBBLE}>
                {/* Shown as heard, like a typed message is shown as typed. */}
                <span className="whitespace-pre-wrap">{said}</span>
              </BubbleContent>
            </Bubble>
            <MessageFooter className="justify-end text-muted-foreground text-xs">
              <span className="inline-flex items-center gap-1">
                <IconMicrophone aria-hidden="true" className="size-3" />
                {turn.phase === "LISTENING" ? "Listening…" : "Said on call"}
              </span>
            </MessageFooter>
          </MessageContent>
        </MessageRow>
      ) : null}
      <AnimatePresence initial={false}>
        {botShown ? (
          <motion.div
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: FADE }}
            initial={{ opacity: 0, y: reduced ? 0 : 6 }}
            key="bot"
            transition={GLIDE}
          >
            <MessageRow align="start" data-live-voice="assistant">
              <MessageContent>
                {answer ? (
                  <Bubble
                    align="start"
                    aria-busy={streaming}
                    className="w-full"
                    variant="ghost"
                  >
                    <BubbleContent className={cn("w-full", BOT_PROSE)}>
                      <BotMarkdown
                        components={markdownComponents}
                        mode={streaming ? "streaming" : "static"}
                        plugins={markdownPlugins}
                        remarkPlugins={replyRemarkPlugins}
                      >
                        {answer}
                      </BotMarkdown>
                    </BubbleContent>
                  </Bubble>
                ) : null}
                <LiveTurnStatus turn={turn} />
              </MessageContent>
            </MessageRow>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}

function LiveTurnStatus({ turn }: { turn: LiveVoiceTurn }) {
  const reduced = useReducedMotion();
  const working = turn.activity !== undefined;
  const settledNote =
    turn.phase === "INTERRUPTED" ? (
      <p className="text-muted-foreground text-xs" role="status">
        Interrupted
      </p>
    ) : turn.phase === "ERROR" ? (
      <p className="text-destructive text-sm" role="alert">
        Something went wrong while thinking. Ask again to retry.
      </p>
    ) : null;
  if (!working && turn.doneTools.length === 0) return settledNote;
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <AnimatePresence initial={false} mode="popLayout">
          {working ? (
            <motion.p
              animate={{ opacity: 1, scale: 1 }}
              className="live-voice-pill"
              data-testid="live-voice-activity"
              exit={{ opacity: 0, scale: reduced ? 1 : 0.96 }}
              initial={{ opacity: 0, scale: reduced ? 1 : 0.96 }}
              key="activity"
              // `status` rather than `alert`: progress, not an interruption.
              role="status"
              transition={FADE}
            >
              <span aria-hidden="true" className="live-voice-dot" />
              <span className="relative min-w-0 overflow-hidden">
                <AnimatePresence initial={false} mode="wait">
                  <motion.span
                    animate={{ opacity: 1, y: 0 }}
                    className="block truncate"
                    exit={{ opacity: 0, y: reduced ? 0 : -3 }}
                    initial={{ opacity: 0, y: reduced ? 0 : 3 }}
                    key={turn.activity}
                    transition={FADE}
                  >
                    {turn.activity}
                  </motion.span>
                </AnimatePresence>
              </span>
            </motion.p>
          ) : null}
          {/* Inline, not a component: `popLayout` measures each child through its own ref. Each
              chip keys on its `seq`, which the turn never reuses. */}
          {turn.doneTools.map((tool) => (
            <motion.span
              animate={{ opacity: 1, scale: 1 }}
              className="live-voice-chip"
              data-failed={tool.failed ? "" : undefined}
              data-testid="live-voice-tool"
              exit={{ opacity: 0 }}
              initial={{ opacity: 0, scale: reduced ? 1 : 0.92 }}
              key={tool.seq}
              layout={reduced ? false : "position"}
              transition={FADE}
            >
              {tool.failed ? (
                <IconX aria-hidden="true" className="size-3" />
              ) : (
                <IconCheck aria-hidden="true" className="size-3" />
              )}
              <span className="truncate">{tool.name}</span>
              {tool.failed ? <span className="sr-only">(failed)</span> : null}
            </motion.span>
          ))}
        </AnimatePresence>
      </div>
      {settledNote}
    </>
  );
}
