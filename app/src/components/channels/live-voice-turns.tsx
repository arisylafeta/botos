import { IconMicrophone } from "@tabler/icons-react";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  MessageContent,
  MessageFooter,
  Message as MessageRow,
} from "@/components/ui/message";
import type { LiveVoiceTurn } from "@/lib/voice/live-turns";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { cn } from "@/lib/utils";
import { BOT_PROSE, MINE_BUBBLE } from "./bubble-styles";

/**
 * The running voice call, drawn into the conversation as it happens.
 *
 * NOT TRANSCRIPT ROWS, deliberately, for the reason `Stopped` is not one: these have no stored id,
 * are never anchored, and the conversation is sent back to the model. They sit in the `working`
 * slot at the end of the transcript and go away when the call ends (the voice archive takes over)
 * or when the thread already holds the same answer (`visibleLiveTurns`), so nothing shows twice.
 *
 * The bubbles are the transcript's own: a person's words in their bubble, a Bot's as open prose,
 * with a quiet tonal pill for work under way — no glass, since this is content, not chrome.
 */
export function LiveVoiceTurns({ turns }: { turns: readonly LiveVoiceTurn[] }) {
  if (turns.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-6"
      data-testid="live-voice-turns"
      // Announced politely as it streams, the way a reply arriving in the log is.
      aria-live="polite"
    >
      {turns.map((turn) => (
        <LiveVoiceTurnRows key={turn.id} turn={turn} />
      ))}
    </div>
  );
}

function LiveVoiceTurnRows({ turn }: { turn: LiveVoiceTurn }) {
  const said = turn.userText.trim();
  const answer = turn.text.trim();
  const streaming = turn.phase === "PARTIAL" || turn.phase === "THINKING";
  return (
    <>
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
      {answer ||
      turn.activity ||
      turn.phase === "INTERRUPTED" ||
      turn.phase === "ERROR" ? (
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
      ) : null}
    </>
  );
}

function LiveTurnStatus({ turn }: { turn: LiveVoiceTurn }) {
  if (turn.activity) {
    return (
      <p
        className="inline-flex w-fit items-center rounded-full bg-surface-selected px-3 py-1 text-muted-foreground text-xs"
        data-testid="live-voice-activity"
        // `status` rather than `alert`: progress, not an interruption.
        role="status"
      >
        <span className="tool-line-running">{turn.activity}</span>
      </p>
    );
  }
  if (turn.phase === "INTERRUPTED") {
    return (
      <p className="text-muted-foreground text-xs" role="status">
        Interrupted
      </p>
    );
  }
  if (turn.phase === "ERROR") {
    return (
      <p className="text-destructive text-sm" role="alert">
        Something went wrong while thinking. Ask again to retry.
      </p>
    );
  }
  return null;
}
