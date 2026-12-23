import {
  type ClassifiedRunError,
  classifyRunError,
} from "@openbot/shared/run-error";
import {
  IconAlertCircle,
  IconCheck,
  IconChevronRight,
  IconCopy,
  IconFlag,
  IconRefresh,
} from "@tabler/icons-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";

export type RunErrorCardProps = {
  /** Raw error string or Error instance surfaced by the failed chat turn. */
  error: string | Error;
  /** Re-runs the failed turn without duplicating the user's last message. */
  onRetry?: () => void | Promise<void>;
  /** True while a retry request is in flight. */
  retrying?: boolean;
  /** Optional callback to record a user-flagged error report for future analytics. */
  onLog?: (details: ClassifiedRunError) => void | Promise<void>;
  className?: string;
};

type LogState = "idle" | "logging" | "logged" | "failed";

/** Shared quiet icon-button chrome matching `AssistantMessageActions`. */
const ACTION_BTN =
  "flex size-7 cursor-pointer items-center justify-center rounded-[7px] text-muted-foreground/75 outline-none transition-[background-color,color,transform] duration-100 ease-out hover:bg-foreground/[0.06] hover:text-foreground active:scale-[0.94] focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:opacity-40 motion-reduce:transition-none motion-reduce:active:scale-100 max-md:size-9";

/**
 * Quiet, borderless failed-run disclosure matching `ToolLine`'s inline rhythm,
 * paired with the same restrained `AssistantMessageActions` icon strip (`Retry`, `Log`)
 * used beneath normal assistant turns.
 */
export function RunErrorCard({
  error,
  onRetry,
  retrying = false,
  onLog,
  className,
}: RunErrorCardProps) {
  const classified = useMemo(() => classifyRunError(error), [error]);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [logState, setLogState] = useState<LogState>("idle");
  const detailsId = useId();
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  // Reset per-error UI state when a fresh error replaces a previous one.
  const errorKey = classified.sanitizedMessage;
  const prevErrorKeyRef = useRef(errorKey);
  if (prevErrorKeyRef.current !== errorKey) {
    prevErrorKeyRef.current = errorKey;
    if (detailsOpen) setDetailsOpen(false);
    if (copied) setCopied(false);
    if (logState !== "idle") setLogState("idle");
  }

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== undefined) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard?.writeText(classified.sanitizedMessage);
      setCopied(true);
      if (copyTimerRef.current !== undefined) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
      }, 1_800);
    } catch {
      // Clipboard unavailable in restricted context; fail quietly.
    }
  }, [classified.sanitizedMessage]);

  const handleLog = useCallback(async () => {
    if (!onLog || logState === "logging" || logState === "logged") return;
    setLogState("logging");
    try {
      await onLog(classified);
      setLogState("logged");
    } catch {
      setLogState("failed");
    }
  }, [onLog, logState, classified]);

  return (
    <div
      className={cn("min-w-0", className)}
      data-error-category={classified.category}
      data-slot="run-error-card"
      role="alert"
    >
      <button
        aria-controls={detailsId}
        aria-expanded={detailsOpen}
        className="group/summary -ml-2 flex min-h-7 w-[calc(100%+0.5rem)] cursor-pointer items-center gap-2 rounded-[7px] px-2 py-1 text-left text-[12.5px] text-destructive leading-5 outline-none transition-colors duration-fast ease-out hover:bg-surface-hover/70 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) max-md:min-h-11"
        onClick={() => setDetailsOpen((open) => !open)}
        type="button"
      >
        <IconAlertCircle
          aria-hidden
          className="size-4 shrink-0 text-destructive/80"
          stroke={1.85}
        />
        <span className="min-w-0 flex-1 break-words">
          <span className="font-medium">Run failed</span>
          <span className="text-destructive/80"> — {classified.summary}</span>
        </span>
        <span className="sr-only">Details</span>
        <IconChevronRight
          aria-hidden
          className={cn(
            "ml-auto size-3.5 shrink-0 text-destructive/70 transition-transform duration-200 ease-out motion-reduce:transition-none",
            detailsOpen && "rotate-90",
          )}
          stroke={2}
        />
      </button>

      {detailsOpen ? (
        <div
          className="liquid-inset mt-1 mb-1.5 rounded-[8px] px-3 py-2 text-xs"
          data-slot="run-error-details"
          id={detailsId}
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-muted-foreground">
              {classified.category}
            </span>
            <button
              aria-label={
                copied ? "Copied error details" : "Copy error details"
              }
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none transition-colors duration-150 hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
              onClick={() => void handleCopy()}
              title={copied ? "Copied" : "Copy details"}
              type="button"
            >
              {copied ? (
                <IconCheck
                  aria-hidden
                  className="size-3.5 text-success"
                  stroke={2.2}
                />
              ) : (
                <IconCopy aria-hidden className="size-3.5" stroke={1.85} />
              )}
            </button>
          </div>
          <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words font-mono text-muted-foreground text-xs leading-relaxed select-text">
            {classified.sanitizedMessage}
          </pre>
        </div>
      ) : null}

      {onRetry || onLog ? (
        <div
          className="mt-1 -ml-1 flex items-center gap-0.5"
          data-slot="run-error-actions"
        >
          {onRetry ? (
            <button
              aria-label={retrying ? "Retrying" : "Retry"}
              className={ACTION_BTN}
              disabled={retrying}
              onClick={() => void onRetry()}
              title={retrying ? "Retrying…" : "Retry"}
              type="button"
            >
              <IconRefresh
                aria-hidden
                className={cn(
                  "size-[15px]",
                  retrying && "animate-spin motion-reduce:animate-none",
                )}
                stroke={1.8}
              />
            </button>
          ) : null}

          {onLog ? (
            <button
              aria-label={
                logState === "logged"
                  ? "Error logged"
                  : logState === "failed"
                    ? "Retry logging error"
                    : "Log error"
              }
              className={cn(
                ACTION_BTN,
                logState === "logged" &&
                  "w-auto gap-1 px-1.5 text-xs text-foreground/75",
              )}
              disabled={logState === "logging" || logState === "logged"}
              onClick={() => void handleLog()}
              title={
                logState === "logged"
                  ? "Logged"
                  : logState === "logging"
                    ? "Logging…"
                    : "Log error"
              }
              type="button"
            >
              {logState === "logged" ? (
                <>
                  <IconCheck
                    aria-hidden
                    className="size-[15px] text-success"
                    stroke={2}
                  />
                  <span>Logged</span>
                </>
              ) : (
                <IconFlag aria-hidden className="size-[15px]" stroke={1.8} />
              )}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
