import {
  type ClassifiedRunError,
  classifyRunError,
} from "@openbot/shared/run-error";
import {
  IconAlertCircle,
  IconCheck,
  IconChevronDown,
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

/**
 * Calm, restrained error card for failed agent turns:
 * - Shows a crisp single-sentence summary (`Run failed — <clean reason>`)
 * - Keeps raw sanitized details collapsed by default behind a quiet `Details` pill
 * - Provides 1-click `Retry` and an optional subtle `Log` action for analytics
 * - Follows `DESIGN.md` tokens and strictly circular/pill (`rounded-full`) controls.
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
      className={cn(
        "w-full max-w-xl rounded-xl border border-destructive/25 bg-destructive/[0.04] px-3.5 py-2.5 dark:bg-destructive/[0.06]",
        className,
      )}
      data-error-category={classified.category}
      data-slot="run-error-card"
      role="alert"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <IconAlertCircle
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-destructive/85"
            stroke={1.85}
          />
          <p className="min-w-0 text-foreground text-sm leading-snug">
            <span className="font-medium">Run failed</span>
            <span className="text-foreground/80"> — {classified.summary}</span>
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <button
            aria-controls={detailsId}
            aria-expanded={detailsOpen}
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 font-medium text-muted-foreground text-xs outline-none transition-colors duration-150 hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
            onClick={() => setDetailsOpen((open) => !open)}
            type="button"
          >
            <span>Details</span>
            <IconChevronDown
              aria-hidden
              className={cn(
                "size-3.5 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
                detailsOpen && "rotate-180",
              )}
              stroke={2}
            />
          </button>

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
                "inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 font-medium text-xs outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:cursor-default",
                logState === "logged"
                  ? "text-foreground/75"
                  : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
              )}
              disabled={logState === "logging" || logState === "logged"}
              onClick={() => void handleLog()}
              type="button"
            >
              {logState === "logged" ? (
                <>
                  <IconCheck
                    aria-hidden
                    className="size-3.5 text-success"
                    stroke={2.2}
                  />
                  <span>Logged</span>
                </>
              ) : (
                <>
                  <IconFlag aria-hidden className="size-3.5" stroke={1.85} />
                  <span>{logState === "logging" ? "Logging…" : "Log"}</span>
                </>
              )}
            </button>
          ) : null}

          {onRetry ? (
            <button
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full bg-foreground px-3 font-medium text-background text-xs outline-none transition-[opacity,transform,background-color] duration-150 hover:bg-foreground/90 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.97] disabled:pointer-events-none disabled:opacity-55 motion-reduce:scale-100"
              disabled={retrying}
              onClick={() => void onRetry()}
              type="button"
            >
              <IconRefresh
                aria-hidden
                className={cn(
                  "size-3.5",
                  retrying && "animate-spin motion-reduce:animate-none",
                )}
                stroke={2}
              />
              <span>{retrying ? "Retrying…" : "Retry"}</span>
            </button>
          ) : null}
        </div>
      </div>

      {detailsOpen ? (
        <div
          className="mt-2.5 border-destructive/15 border-t pt-2"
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
          <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/70 bg-background/75 px-3 py-2 font-mono text-muted-foreground text-xs leading-relaxed select-text">
            {classified.sanitizedMessage}
          </pre>
        </div>
      ) : null}
    </div>
  );
}
