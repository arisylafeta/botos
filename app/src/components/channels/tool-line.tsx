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
}) {
  const tone = refused
    ? "text-destructive"
    : failed
      ? "text-warning"
      : "text-muted-foreground";

  /*
   * A REFUSED OR FAILED STEP'S DETAIL IS THE REASON, AND A REASON CUT OFF SAYS NOTHING. Truncated,
   * "budget.xlsx can't be sent. Bots c..." left a person on a phone not knowing why, nor what would
   * work. So on those rows the detail wraps in full, and the row wraps too, putting it under the
   * label when it does not fit beside it. Every other row keeps one line, its detail truncated.
   */
  const saysWhy = (refused === true || failed === true) && Boolean(detail);

  const text = (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1.5 text-sm",
        tone,
        saysWhy && "flex-wrap",
      )}
    >
      {icon ? <span className="shrink-0 self-center">{icon}</span> : null}
      {/*
       * Free to shrink, so a long label (a folded run's "Read 1 file, searched for 2 patterns and
       * listed 1 directory") wraps in a phone-width column instead of running past it. The detail
       * shrinks a hundred times faster, but even a hundred times faster still took a few pixels from
       * the label, enough to break "Asked you" over two lines beside a long question. So a label of a
       * few words never shrinks at all, and only a long one is left free to wrap.
       */}
      <span
        className={cn(
          label.length <= SHORT_LABEL
            ? "shrink-0 whitespace-nowrap"
            : "min-w-0",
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
            saysWhy ? "min-w-0 break-words" : "min-w-0 shrink-[100] truncate"
          }
        >
          {detail}
        </span>
      ) : null}
    </span>
  );

  if (!children) return <div className="my-1.5">{text}</div>;

  return (
    <details className="tool-line my-1.5 min-w-0">
      {/*
       * Native <details> owns expansion because SDK tool renderers can be re-invoked independently
       * of this component's React state.
       */}
      {/*
       * A chip, the same card glass as the tool cards: the kinds, the words, and a chevron after them
       * that turns as it opens, all on one centre line (QA B-notes-1725 #4: a loose 10px triangle
       * before an icon stack sat off the text's line). 32px tall, 44px of hit area on a phone.
       */}
      <summary className="flex min-h-8 w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-full border border-hairline bg-(--glass-card-fill) py-1 pr-2.5 pl-1.5 shadow-glass-1 outline-none transition-colors duration-fast ease-out hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) max-md:min-h-11 [&::-webkit-details-marker]:hidden">
        {text}
        <IconChevronRight
          aria-hidden
          className="tool-line-chevron size-3.5 shrink-0 text-muted-foreground transition-transform duration-fast ease-out motion-reduce:transition-none"
          stroke={2}
        />
      </summary>
      {/*
       * Headings are cut down to the size of the surrounding text. A tool result is markdown a
       * server wrote for a model, so its `#` is a section marker rather than a page title.
       */}
      <div
        className={`liquid-inset mt-2 rounded-[8px] px-3 py-2 text-xs ${bare ? "" : "max-h-80 overflow-auto"} [&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_h4]:text-xs [&_h1]:font-medium [&_h2]:font-medium [&_h3]:font-medium`}
      >
        {children}
      </div>
    </details>
  );
}
