import {
  IconLoader2,
  IconMicrophone,
  IconPlayerStopFilled,
} from "@tabler/icons-react";
import { cn } from "@/lib/utils";

export type VoiceButtonState =
  | "idle"
  | "listening"
  | "transcribing"
  | "responding";

/**
 * Theme-matched 32px circular speech-to-text microphone button:
 * Active/recording uses primary fill; idle uses subtle theme-matched secondary fill
 * with a crisp Tabler microphone icon (and stop/loader indicators while active).
 */
export function VoiceSteerButton({
  state,
  onClick,
  ariaLabel,
  className,
}: {
  state: VoiceButtonState;
  onClick: () => void;
  ariaLabel: string;
  className?: string;
}) {
  const isListening = state === "listening";
  const isBusy = state === "transcribing" || state === "responding";
  const isActive = state !== "idle";

  return (
    <button
      aria-label={ariaLabel}
      aria-pressed={isActive}
      className={cn(
        "ab-voice-btn relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-[transform,background-color,color] duration-fast ease-out before:pointer-events-auto before:absolute before:-inset-1.5 before:rounded-full before:content-[''] md:before:hidden",
        isActive
          ? "bg-primary text-primary-foreground shadow-xs"
          : "bg-foreground/[0.07] text-foreground hover:bg-foreground/[0.12]",
        "hover:scale-[1.05] active:scale-[0.95] motion-reduce:scale-100! focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        className,
      )}
      data-listening={isListening}
      data-slot="voice-steer-button"
      data-voice-state={state}
      onClick={onClick}
      title={
        isListening
          ? "Stop recording"
          : state === "transcribing"
            ? "Transcribing speech…"
            : state === "responding"
              ? "Stop voice steering"
              : "Speak to steer"
      }
      type="button"
    >
      {isListening ? (
        <IconPlayerStopFilled aria-hidden="true" className="size-3.5" />
      ) : isBusy ? (
        <IconLoader2
          aria-hidden="true"
          className="size-4 motion-safe:animate-spin"
          stroke={2}
        />
      ) : (
        <IconMicrophone aria-hidden="true" className="size-4" stroke={1.9} />
      )}
    </button>
  );
}
