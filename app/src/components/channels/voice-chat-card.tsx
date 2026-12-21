import { IconLoader2 } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { IconWaveform } from "@/components/icons/waveform";
import { BackgroundEvent } from "@/components/ui/background-event";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  formatVoiceDuration,
  saveVoiceSession,
  type VoiceChatEntry,
  voiceSessionInput,
} from "@/lib/voice/archive";

/** One clean line: the summary's first sentence-ish, cut on a word near `max` characters. */
function oneLine(text: string, max = 56): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/, "")}…`;
}

/**
 * A voice call in the conversation's timeline.
 *
 * Saved, it is one quiet line that opens the call in Voice chats. Until it is saved — or when its
 * summary could not be written — the line expands in place instead, holding the transcript and the
 * retry, so nothing said on a call is ever out of reach while it is at risk.
 */
export function VoiceChatCard({ call }: { call: VoiceChatEntry }) {
  const saving = call.saveState === "saving";
  const unsaved = call.saveState === "unsaved";
  const summaryFailed = !saving && !unsaved && call.summaryStatus === "failed";
  const duration = formatVoiceDuration(call.durationSeconds);
  const detail = call.summary
    ? oneLine(call.summary)
    : saving
      ? "Saving…"
      : unsaved
        ? "Not saved yet"
        : "Transcript saved";

  if (!saving && !unsaved && !summaryFailed)
    return (
      <BackgroundEvent
        aria-label={`Voice chat, ${duration}${call.summary ? `: ${call.summary}` : ""}. Open in Voice chats`}
        detail={detail}
        icon={<IconWaveform />}
        label="Voice chat"
        meta={duration}
        search={{ session: call.id }}
        to="/voice-chats"
      />
    );

  return (
    <BackgroundEvent
      detail={detail}
      icon={
        saving ? (
          <IconLoader2
            aria-label="Saving voice chat"
            className="motion-safe:animate-spin"
          />
        ) : (
          <IconWaveform />
        )
      }
      label="Voice chat"
      meta={duration}
      tone={unsaved ? "attention" : "muted"}
    >
      <p
        className="text-[13px] text-muted-foreground leading-snug"
        aria-live="polite"
      >
        {call.summary ??
          (saving
            ? "Saving your conversation and preparing a summary…"
            : unsaved
              ? "Couldn’t confirm this voice chat was saved."
              : "Transcript saved. A summary couldn’t be generated.")}
      </p>
      <div className="mt-2.5 max-h-72 space-y-3 overflow-y-auto pr-1">
        {call.transcript.map((entry) => (
          <div key={entry.id}>
            <p className="mb-0.5 font-medium text-muted-foreground text-xs">
              {entry.role === "user" ? "You" : "Bot"}
            </p>
            <p className="whitespace-pre-wrap text-pretty text-sm leading-relaxed">
              {entry.text}
            </p>
          </div>
        ))}
      </div>
      {unsaved || summaryFailed ? (
        <div className="mt-3 flex items-center justify-between gap-2">
          <span className="min-w-0 text-muted-foreground text-xs">
            {call.saveError ??
              (unsaved
                ? "You can still read the transcript here."
                : "The transcript is safe in Voice chats.")}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {summaryFailed ? (
              <Link
                className={buttonVariants({ variant: "ghost", size: "xs" })}
                search={{ session: call.id }}
                to="/voice-chats"
              >
                Open
              </Link>
            ) : null}
            <Button
              onClick={() => saveVoiceSession(voiceSessionInput(call))}
              size="xs"
              variant="ghost"
            >
              {unsaved ? "Retry save" : "Retry summary"}
            </Button>
          </div>
        </div>
      ) : null}
    </BackgroundEvent>
  );
}
