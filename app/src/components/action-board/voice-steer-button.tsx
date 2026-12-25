import { cn } from "@/lib/utils";

export type VoiceButtonState = "idle" | "listening" | "responding";

/**
 * Theme-matched 32px circular Voice steering button:
 * Active/listening uses primary fill; idle uses subtle theme-matched secondary fill
 * with 3 rounded vertical waveform bars + 4-point sparkle in currentColor.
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
      data-voice-state={state}
      onClick={onClick}
      title={isActive ? "Stop voice steering" : "Speak to steer"}
      type="button"
    >
      <svg
        aria-hidden="true"
        className="size-[19px] overflow-visible"
        fill="none"
        viewBox="0 0 24 24"
      >
        <rect
          className="ab-voice-bar ab-voice-bar-1"
          fill="currentColor"
          height="7.5"
          rx="1.25"
          width="2.3"
          x="5.6"
          y="10.4"
        />
        <rect
          className="ab-voice-bar ab-voice-bar-2"
          fill="currentColor"
          height="11.2"
          rx="1.25"
          width="2.3"
          x="9.5"
          y="8.5"
        />
        <rect
          className="ab-voice-bar ab-voice-bar-3"
          fill="currentColor"
          height="5.2"
          rx="1.25"
          width="2.3"
          x="13.4"
          y="11.8"
        />
        <path
          d="M17.4 4.1C17.65 6.05 18.45 6.85 20.4 7.1C18.45 7.35 17.65 8.15 17.4 10.1C17.15 8.15 16.35 7.35 14.4 7.1C16.35 6.85 17.15 6.05 17.4 4.1Z"
          fill="currentColor"
        />
      </svg>
    </button>
  );
}
