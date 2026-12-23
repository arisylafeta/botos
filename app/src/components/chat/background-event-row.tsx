import { readResponsibilityTurn } from "@openbot/shared/responsibility-turn";
import { readFiring } from "@openbot/shared/routine-firing";
import { IconChevronRight, IconClock, IconRepeat } from "@tabler/icons-react";
import { useId, useState } from "react";
import { cn } from "@/lib/utils";

export type BackgroundEventKind = "routine" | "follow-up";

export type ParsedBackgroundEvent = {
  kind: BackgroundEventKind;
  /** Concise 1-line summary shown in the collapsed centered row. */
  summary: string;
  /** Full human-readable instruction shown when the accordion is expanded. */
  detail: string;
};

const WAKE_UP_RE =
  /^You scheduled this follow-up for yourself on ([^\n]+?)\. Your reason: ([^\n]+)(?:\n([\s\S]*))?$/;

const WAKE_UP_CLOSING_LINE =
  "Pick it up now. Tell the person what you found or did, in a sentence or two.";

function firstNonEmptyLine(text: string): string {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

/**
 * Detects whether a persisted user-role message is actually a system-generated
 * routine firing or scheduled follow-up, and extracts a concise 1-line summary
 * plus clean detail text (stripping model-only scaffolding).
 */
export function parseBackgroundEvent(
  text: string,
): ParsedBackgroundEvent | null {
  const firingBody = readFiring(text);
  const candidate = firingBody !== null ? firingBody : text;

  const wakeUpMatch = WAKE_UP_RE.exec(candidate.trim());
  if (wakeUpMatch) {
    const reason = (wakeUpMatch[2] ?? "").trim();
    const rest = (wakeUpMatch[3] ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && line !== WAKE_UP_CLOSING_LINE)
      .map((line) => line.replace(/^What you meant to do:\s*/i, ""))
      .join("\n");

    const detail = rest ? `${reason}\n\n${rest}` : reason;
    return {
      kind: "follow-up",
      summary: reason || "Scheduled follow-up",
      detail,
    };
  }

  if (firingBody !== null) {
    const responsibility = readResponsibilityTurn(firingBody);
    const cleanInstruction = (
      responsibility ? responsibility.instruction : firingBody
    ).trim();
    const summary = firstNonEmptyLine(cleanInstruction) || "Scheduled routine";
    return {
      kind: "routine",
      summary,
      detail: cleanInstruction || summary,
    };
  }

  return null;
}

/**
 * Centered, borderless muted accordion for fired routines and scheduled follow-ups
 * in the chat transcript — replaces giant right-aligned user bubbles with a quiet
 * expandable event line.
 */
export function BackgroundEventRow({
  event,
  className,
}: {
  event: ParsedBackgroundEvent;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const Icon = event.kind === "follow-up" ? IconClock : IconRepeat;

  const prefixLabel = event.kind === "follow-up" ? "Follow-up" : "Scheduled";

  return (
    <div
      className={cn("flex w-full flex-col py-1", className)}
      data-background-event={event.kind}
      data-open={open || undefined}
      data-slot="background-event-row"
    >
      <div className="flex w-full items-center gap-3">
        <span
          aria-hidden
          className="h-px flex-1 bg-gradient-to-r from-transparent to-border/60 dark:to-white/12"
        />
        <button
          aria-controls={detailId}
          aria-expanded={open}
          className="inline-flex max-w-[min(82%,34rem)] cursor-pointer items-center gap-1.5 rounded-full px-2 py-1 text-[12px] text-muted-foreground/85 outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) max-md:min-h-9"
          onClick={() => setOpen((prev) => !prev)}
          type="button"
        >
          <Icon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground/70"
            stroke={1.75}
          />
          <span className="truncate">
            <span className="text-muted-foreground/70">{prefixLabel} · </span>
            {event.summary}
          </span>
          <IconChevronRight
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-muted-foreground/60 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
              open && "rotate-90",
            )}
            stroke={2}
          />
        </button>
        <span
          aria-hidden
          className="h-px flex-1 bg-gradient-to-l from-transparent to-border/60 dark:to-white/12"
        />
      </div>

      <div
        aria-hidden={!open || undefined}
        className={cn(
          "grid w-full transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
        id={detailId}
        inert={!open || undefined}
      >
        <div className="overflow-hidden">
          <div
            className="liquid-inset mt-2 mb-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-[10px] px-3.5 py-2.5 text-left text-muted-foreground text-xs leading-relaxed select-text"
            data-slot="background-event-detail"
          >
            {event.detail}
          </div>
        </div>
      </div>
    </div>
  );
}
