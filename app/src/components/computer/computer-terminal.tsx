import { useRef, useState } from "react";
import { useComputerControl } from "@/lib/computers/use-control";
import { cn } from "@/lib/utils";
import { ComputerControlButton } from "./computer-controls";
import { LiveTerminal, type LiveTerminalHandle } from "./live-terminal";
import { TERMINAL_BACKGROUND } from "./terminal-theme";

/**
 * The Terminal tab's live shell, sized cleanly to fill the Artifact Pane with a slim status and
 * takeover footer. Taking control here takes the whole computer (terminal and screen both).
 */
export function ComputerTerminal({
  computerId,
  className,
}: {
  computerId: string;
  className?: string;
}) {
  const { control, someoneElse } = useComputerControl(computerId);
  /** The signed-in person holds the wheel. Someone else holding it on a shared Bot is not them typing. */
  const driving =
    control?.holder === "human" && !control.transitioning && !someoneElse;
  const terminal = useRef<LiveTerminalHandle>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  return (
    <figure
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-hidden rounded-card border border-sidebar-border/80",
        className,
      )}
      style={{ background: TERMINAL_BACKGROUND }}
    >
      <div className="relative min-h-[14rem] flex-1 p-2.5">
        <LiveTerminal
          computerId={computerId}
          driving={driving}
          onProblem={setProblem}
          onReconnecting={setReconnecting}
          ref={terminal}
          retryKey={retryKey}
        />
        {reconnecting && !problem ? (
          <span
            className="absolute top-2.5 right-2.5 inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/75 px-2.5 py-1 font-medium text-[11.5px] text-white/90"
            role="status"
          >
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full bg-warning motion-safe:animate-pulse"
            />
            Reconnecting…
          </span>
        ) : null}
        {problem ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#0c0c0f]/92 p-5 text-center">
            <p className="max-w-xs text-pretty text-sm text-white/75">
              {problem}
            </p>
            <button
              className="inline-flex h-7.5 cursor-pointer items-center rounded-full border border-white/15 bg-white/10 px-3.5 font-medium text-white text-xs outline-none transition-colors hover:bg-white/15 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
              onClick={() => {
                setProblem(null);
                setRetryKey((value) => value + 1);
              }}
              type="button"
            >
              Retry
            </button>
          </div>
        ) : null}
      </div>
      <figcaption
        className={cn(
          "flex min-h-10 shrink-0 items-center justify-between gap-3 border-t px-3 py-1.5",
          driving
            ? "border-warning/25 bg-warning/[0.12] text-white/90"
            : "border-white/[0.07] bg-white/[0.03] text-white/65",
        )}
      >
        {driving ? (
          <span className="min-w-0 text-xs leading-snug">
            <strong className="font-medium text-white">You have control</strong>{" "}
            of the terminal and the screen. Click the terminal and type. The Bot
            waits until you hand it back.
          </span>
        ) : (
          <span className="flex min-w-0 items-center gap-2 truncate text-xs">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                reconnecting
                  ? "bg-warning motion-safe:animate-pulse"
                  : !control || control.transitioning
                    ? "bg-white/35"
                    : "bg-ring",
              )}
            />
            <span className="truncate">
              {!control
                ? "Checking who has control…"
                : control.transitioning
                  ? "Finishing the current action…"
                  : someoneElse
                    ? "Someone else has control."
                    : "The Bot has control."}
            </span>
          </span>
        )}
        <ComputerControlButton
          compact
          computerId={computerId}
          darkSurface
          onTakeControl={() => terminal.current?.focus()}
          problemElsewhere
        />
      </figcaption>
    </figure>
  );
}
