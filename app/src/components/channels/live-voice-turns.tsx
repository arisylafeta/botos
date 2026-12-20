import { IconMicrophone } from "@tabler/icons-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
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
import { BotWorkingStrip } from "./bot-working-strip";
import { BOT_PROSE, MINE_BUBBLE } from "./bubble-styles";

/** The same settle the working strip above the composer uses: quick, no overshoot. */
const GLIDE = { type: "spring", duration: 0.36, bounce: 0 } as const;
const FADE = { duration: 0.16, ease: [0.23, 1, 0.32, 1] } as const;

/**
 * The running voice call's Pi delegations, drawn into the conversation as they happen.
 *
 * Small talk with the voice model stays in the call widget and the call summary; only a request
 * Pi works on shows here, with Pi's own streamed answer (never the voice model's paraphrase of it).
 *
 * NOT TRANSCRIPT ROWS, deliberately, for the reason `Stopped` is not one: these have no stored id,
 * are never anchored, and the conversation is sent back to the model. They sit in the `working`
 * slot at the end of the transcript and go away when the call ends (the voice archive takes over)
 * or when the thread already holds the same answer (`visibleLiveTurns`), so nothing shows twice.
 *
 * The bubbles are the transcript's own: the spoken ask in the person's bubble, Pi's answer as prose.
 * Work under way is the same working strip a typed turn shows (the Bot's avatar beside what it is
 * doing), and nothing more: once the answer is stored, the thread's own "Used N tools" disclosure
 * carries the trace. Each turn glides up as it starts; with reduced motion everything only fades.
 */
export function LiveVoiceTurns({
  turns,
  accentSeed,
  botName,
}: {
  turns: readonly LiveVoiceTurn[];
  /** The Bot's avatar seed, for the avatar in the working strip. */
  accentSeed: string;
  /** The Bot's name, for the working strip's avatar. */
  botName?: string;
}) {
  if (turns.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-6"
      data-testid="live-voice-turns"
      // Announced politely as it streams, the way a reply arriving in the log is.
      aria-live="polite"
    >
      {/* No exit: a finished turn leaves as its stored message arrives in the same place, and
          fading the old copy out under the new one would show the answer twice. */}
      {turns.map((turn) => (
        <LiveVoiceTurnRows
          accentSeed={accentSeed}
          botName={botName ?? "Bot"}
          key={turn.id}
          turn={turn}
        />
      ))}
    </div>
  );
}

function LiveVoiceTurnRows({
  turn,
  accentSeed,
  botName,
}: {
  turn: LiveVoiceTurn;
  accentSeed: string;
  botName: string;
}) {
  const reduced = useReducedMotion();
  const said = turn.userText.trim();
  const answer = turn.text.trim();
  const streaming = turn.phase === "PARTIAL" || turn.phase === "THINKING";
  const botShown =
    Boolean(answer) ||
    turn.activity !== undefined ||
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
            <MessageFooter className="justify-end text-[11.5px] text-muted-foreground/75">
              <span className="inline-flex items-center gap-1">
                <IconMicrophone aria-hidden="true" className="size-3" />
                Said on call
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
                <LiveTurnStatus
                  accentSeed={accentSeed}
                  botName={botName}
                  turn={turn}
                />
              </MessageContent>
            </MessageRow>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}

function LiveTurnStatus({
  turn,
  accentSeed,
  botName,
}: {
  turn: LiveVoiceTurn;
  accentSeed: string;
  botName: string;
}) {
  const activity = turn.activity;
  return (
    <>
      {activity !== undefined ? (
        // The same strip a typed turn shows: the Bot's own avatar beside what it is doing. Flush
        // with the prose above it rather than inset like the strip over the composer.
        <div data-testid="live-voice-activity">
          <BotWorkingStrip
            avatarSeed={accentSeed}
            className="px-0 pb-0"
            label={activity}
            name={botName}
            status={activity === "Thinking…" ? "thinking" : "tool"}
          />
        </div>
      ) : null}
      {turn.phase === "INTERRUPTED" ? (
        <p className="text-muted-foreground text-xs" role="status">
          Interrupted
        </p>
      ) : turn.phase === "ERROR" ? (
        <p className="text-destructive text-sm" role="alert">
          Something went wrong while thinking. Ask again to retry.
        </p>
      ) : null}
    </>
  );
}
