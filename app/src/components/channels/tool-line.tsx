import { IconChevronRight } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * One line for one thing a Bot did.
 *
 * Every tool call in the transcript draws through this, so a browser action, an MCP call and a
 * refusal read as the same kind of event. Detail stays behind a disclosure so the transcript keeps a
 * single-line action rhythm.
 *
 * While it is still running the text shimmers, which is the only signal that the Bot is working on
 * something with nothing to show yet.
 */
/** A label this short stays on one line: "Asked you", "Searched the web", "Fetch". */
const SHORT_LABEL = 32;

export function ToolLine({
  icon,
  label,
  attempted,
  detail,
  running,
  refused,
  failed,
  failedLabel,
  notYet,
  interrupted,
  byYou,
  bare,
  truncateDetail,
  children,
}: {
  /** Drawn before the label, small and muted. A group of steps puts its kinds here. */
  icon?: ReactNode;
  /** What was done, in a couple of words: "Searched Slack", "Filled in", "Read the page". */
  label: string;
  /**
   * What was tried, for a step that was refused: "Save file", not "Saved file". A refused step did
   * not happen, so its line says what was attempted. Without it the label is used.
   */
  attempted?: string;
  /**
   * What it was done to. Muted, and truncated rather than wrapped, except on a refused or failed
   * step, where it is the reason and wraps in full.
   */
  detail?: string;
  running?: boolean;
  /** A policy or a boundary said no. Final: nothing the Bot does differently will help. */
  refused?: boolean;
  /** It was permitted and did not work. A different request might. */
  failed?: boolean;
  /**
   * What a failed step says in place of "<label>, didn't work", where the label would claim the step
   * happened: a file that was not saved reads "Didn't save a file", not "Saved a file, didn't work".
   */
  failedLabel?: string;
  /**
   * Nothing was done yet, for an ordinary reason: a computer still starting turned the call away
   * before it reached anything. Muted like a success, because nothing went wrong, and labelled so it
   * does not read as one.
   */
  notYet?: boolean;
  /**
   * The step was under way when its run was cut off, so nobody knows how it ended. Muted, because
   * nothing is known to have gone wrong, and labelled with what was tried so it reads neither as
   * done nor as still happening.
   */
  interrupted?: boolean;
  /**
   * The step was handed to the person and they did it themselves. Muted like a success, because it
   * was done, and labelled so it does not read as the Bot having done it.
   */
  byYou?: boolean;
  /** Shown when the line is expanded. Without it the line is not expandable. */
  children?: ReactNode;
  /**
   * The expanded part grows with what it holds instead of scrolling, for children that bound
   * themselves: a group's list of steps, each of which folds its own result. One scrolling box
   * inside another left two scrollbars side by side.
   */
  bare?: boolean;
  /**
   * Keep the detail truncated on a single line even when `failed` is true (e.g. a shell command
   * preview rather than a human-readable refusal reason).
   */
  truncateDetail?: boolean;
}) {
  const tone = refused || failed ? "text-destructive" : "text-muted-foreground";

  /*
   * A REFUSED OR FAILED STEP'S DETAIL IS THE REASON, AND A REASON CUT OFF SAYS NOTHING. Truncated,
   * "budget.xlsx can't be sent. Bots c..." left a person on a phone not knowing why, nor what would
   * work. So on those rows the detail wraps in full, and the row wraps too, putting it under the
   * label when it does not fit beside it. Every other row keeps one line, its detail truncated.
   */
  const saysWhy =
    (refused === true || failed === true) && Boolean(detail) && !truncateDetail;

  const text = (
    <span
      className={cn(
        "flex min-w-0 flex-1 items-center gap-2 text-[12.5px] leading-5",
        tone,
        saysWhy && "flex-wrap",
      )}
    >
      {icon ? (
        <span
          className={cn(
            "flex min-h-4 min-w-4 shrink-0 items-center justify-center transition-colors duration-fast ease-out",
            !refused &&
              !failed &&
              "text-muted-foreground/75 group-hover/summary:text-foreground",
          )}
        >
          {icon}
        </span>
      ) : null}
      {/*
       * Free to shrink, so a long label (a folded run's "Read 1 file, searched for 2 patterns and
       * listed 1 directory") wraps in a phone-width column instead of running past it. Short labels
       * hold a clean columnar minimum width beside a detail so stacked trace rows align vertically.
       */}
      <span
        className={cn(
          label.length <= SHORT_LABEL
            ? "shrink-0 whitespace-nowrap"
            : "min-w-0",
          label.length <= SHORT_LABEL &&
            detail &&
            !saysWhy &&
            "sm:min-w-[5.75rem]",
          "font-medium",
          !refused && !failed && "text-foreground/85",
          // The words shimmer while the step runs; the icon beside them keeps its own colour.
          running && "tool-line-running",
        )}
      >
        {refused
          ? `Blocked: ${attempted ?? label}`
          : failed
            ? (failedLabel ?? `${label}, didn't work`)
            : interrupted
              ? `${attempted ?? label}, interrupted`
              : notYet
                ? `${label}, not done yet`
                : byYou
                  ? `${label}, done by you`
                  : label}
      </span>
      {detail ? (
        <span
          className={
            saysWhy
              ? "min-w-0 break-words"
              : cn(
                  "min-w-0 shrink-[100] truncate font-mono text-[12px]",
                  refused || failed
                    ? "text-destructive/80"
                    : "text-muted-foreground",
                )
          }
        >
          {detail}
        </span>
      ) : null}
    </span>
  );

  if (!children) {
    return (
      <div
        className="my-0.5 flex min-w-0 items-center py-0.5"
        data-failed={failed || undefined}
      >
        {text}
      </div>
    );
  }

  return (
    <details
      className="tool-line my-0.5 min-w-0"
      data-failed={failed || undefined}
    >
      {/*
       * Native <details> owns expansion because SDK tool renderers can be re-invoked independently
       * of this component's React state. Bubble-free minimal columnar row: quiet hover tint, hover-
       * and focus-revealed chevron (always visible on touch devices & while open), 44px touch floor
       * on phones.
       */}
      <summary className="group/summary -ml-2 flex min-h-7 w-[calc(100%+0.5rem)] cursor-pointer list-none items-center gap-2 rounded-[7px] px-2 py-1 outline-none transition-colors duration-fast ease-out hover:bg-surface-hover/70 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) max-md:min-h-11 [&::-webkit-details-marker]:hidden">
        {text}
        <IconChevronRight
          aria-hidden
          className={cn(
            "tool-line-chevron ml-auto size-3.5 shrink-0 opacity-0 transition-[opacity,transform] duration-200 ease-out group-hover/summary:opacity-90 group-focus-visible/summary:opacity-90 motion-reduce:transition-none [[open]>summary>&]:opacity-90 [@media(hover:none)]:opacity-65",
            refused || failed ? "text-destructive/75" : "text-muted-foreground",
          )}
          stroke={2}
        />
      </summary>
      {/*
       * Headings are cut down to the size of the surrounding text. A tool result is markdown a
       * server wrote for a model, so its `#` is a section marker rather than a page title.
       */}
      <div
        className={`tool-line-body liquid-inset mt-1 mb-1.5 rounded-[8px] px-3 py-2 text-xs ${bare ? "" : "max-h-80 overflow-auto"} [&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:text-xs [&_h1]:font-medium [&_h2]:font-medium [&_h3]:font-medium`}
      >
        {children}
      </div>
    </details>
  );
}
