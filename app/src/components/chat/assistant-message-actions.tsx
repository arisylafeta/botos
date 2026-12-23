import {
  IconCheck,
  IconCopy,
  IconRefresh,
  IconThumbDown,
  IconThumbDownFilled,
  IconThumbUp,
  IconThumbUpFilled,
} from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import type { BotChatMessage } from "@/lib/chat/types";
import { cn } from "@/lib/utils";

const COPIED_RESET_MS = 1800;

/** Join all non-empty text parts of an assistant reply for clipboard copy. */
export function extractAssistantText(
  parts: readonly BotChatMessage["parts"][number][],
): string {
  return parts
    .map((part) => (part.type === "text" ? part.text.trim() : ""))
    .filter(Boolean)
    .join("\n\n");
}

const ACTION_BTN =
  "flex size-7 cursor-pointer items-center justify-center rounded-[7px] text-muted-foreground/75 outline-none transition-[background-color,color,transform] duration-100 ease-out hover:bg-foreground/[0.06] hover:text-foreground active:scale-[0.94] focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:opacity-40 motion-reduce:transition-none motion-reduce:active:scale-100 max-md:size-9";

/**
 * Quiet action-button bar beneath a completed assistant message (inspired by beautifului.dev
 * Streaming Text): invisible while streaming, smoothly fades in once the reply settles, stays
 * quietly visible on the latest message and reveals on hover/focus for earlier turns.
 */
export function AssistantMessageActions({
  text,
  live,
  isLatest,
  onRetry,
}: {
  text: string;
  /** True while this message is actively streaming. */
  live: boolean;
  /** Latest message in the transcript stays quietly visible; older ones reveal on hover/focus. */
  isLatest: boolean;
  /** Re-runs the preceding user prompt when provided (latest completed turn only). */
  onRetry?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<"up" | "down" | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    },
    [],
  );

  if (!text) return null;

  const handleCopy = () => {
    if (!navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        if (timerRef.current !== undefined) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setCopied(false), COPIED_RESET_MS);
      },
      () => undefined,
    );
  };

  return (
    <div
      aria-hidden={live || undefined}
      className={cn(
        "mt-1.5 -ml-1 flex items-center gap-0.5 transition-opacity duration-300 ease-out motion-reduce:transition-none",
        live
          ? "pointer-events-none opacity-0"
          : isLatest || feedback !== null || copied
            ? "opacity-100"
            : "opacity-0 group-focus-within/assistant:opacity-100 group-hover/assistant:opacity-100 max-md:opacity-100",
      )}
      data-slot="assistant-message-actions"
    >
      <button
        aria-label={copied ? "Copied" : "Copy response"}
        className={cn(ACTION_BTN, copied && "text-success hover:text-success")}
        disabled={live}
        onClick={handleCopy}
        title={copied ? "Copied" : "Copy"}
        type="button"
      >
        {copied ? (
          <IconCheck aria-hidden className="size-[15px]" stroke={2} />
        ) : (
          <IconCopy aria-hidden className="size-[15px]" stroke={1.8} />
        )}
      </button>

      {isLatest && onRetry ? (
        <button
          aria-label="Retry response"
          className={ACTION_BTN}
          disabled={live}
          onClick={onRetry}
          title="Retry"
          type="button"
        >
          <IconRefresh aria-hidden className="size-[15px]" stroke={1.8} />
        </button>
      ) : null}

      <button
        aria-label="Good response"
        aria-pressed={feedback === "up"}
        className={cn(
          ACTION_BTN,
          feedback === "up" && "text-foreground hover:text-foreground",
        )}
        disabled={live}
        onClick={() => setFeedback((prev) => (prev === "up" ? null : "up"))}
        title="Good response"
        type="button"
      >
        {feedback === "up" ? (
          <IconThumbUpFilled aria-hidden className="size-[15px]" />
        ) : (
          <IconThumbUp aria-hidden className="size-[15px]" stroke={1.8} />
        )}
      </button>

      <button
        aria-label="Bad response"
        aria-pressed={feedback === "down"}
        className={cn(
          ACTION_BTN,
          feedback === "down" && "text-foreground hover:text-foreground",
        )}
        disabled={live}
        onClick={() => setFeedback((prev) => (prev === "down" ? null : "down"))}
        title="Bad response"
        type="button"
      >
        {feedback === "down" ? (
          <IconThumbDownFilled aria-hidden className="size-[15px]" />
        ) : (
          <IconThumbDown aria-hidden className="size-[15px]" stroke={1.8} />
        )}
      </button>
    </div>
  );
}
