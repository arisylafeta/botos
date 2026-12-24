import { cn } from "@/lib/utils";

export type VoiceButtonState = "idle" | "listening" | "responding";

/**
 * Clean 32px white circle Voice button:
 * Crisp `#FFFFFF` solid circle with 3 dark `#14151D` rounded vertical waveform bars
 * (medium-left, tall-center, short-right) + dark 4-point sparkle in the top-right.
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
        "ab-voice-btn relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#14151D] transition-transform duration-fast ease-out",
        "border border-black/10 shadow-[0_1px_4px_rgb(0_0_0/0.14)] dark:border-white/15 dark:shadow-[0_1px_6px_rgb(0_0_0/0.35)]",
        "hover:scale-[1.05] active:scale-[0.95] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background",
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
          fill="#14151D"
          height="7.5"
          rx="1.25"
          width="2.3"
          x="5.6"
          y="10.4"
        />
        <rect
          className="ab-voice-bar ab-voice-bar-2"
          fill="#14151D"
          height="11.2"
          rx="1.25"
          width="2.3"
          x="9.5"
          y="8.5"
        />
        <rect
          className="ab-voice-bar ab-voice-bar-3"
          fill="#14151D"
          height="5.2"
          rx="1.25"
          width="2.3"
          x="13.4"
          y="11.8"
        />
        <path
          d="M17.4 4.1C17.65 6.05 18.45 6.85 20.4 7.1C18.45 7.35 17.65 8.15 17.4 10.1C17.15 8.15 16.35 7.35 14.4 7.1C16.35 6.85 17.15 6.05 17.4 4.1Z"
          fill="#14151D"
        />
      </svg>
    </button>
  );
}
