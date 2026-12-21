import { IconChevronRight } from "@tabler/icons-react";
import { Link, type LinkProps } from "@tanstack/react-router";
import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Something that happened beside the conversation rather than in it — a voice call, a background
 * job finishing — drawn as one quiet centred line in the timeline.
 *
 * At rest it is just muted text: no card, no border, so a transcript full of them still reads as the
 * conversation. Only when it can be acted on does it answer the pointer, and then as a whisper of a
 * frosted pill. It does ONE of two things:
 *
 * - **Navigate** — `to` (+ `search`) for an app route, `href` for anything else, `onClick` for a
 *   handler, or `render` to supply the element yourself. A trailing chevron nudges on hover.
 * - **Disclose** — `children` (with `defaultOpen`) expand inline beneath the line. The chevron turns
 *   down while open.
 *
 * With neither it is a plain status line.
 */

export type BackgroundEventTone = "muted" | "attention" | "danger";

const TONE: Record<BackgroundEventTone, string> = {
  muted: "text-muted-foreground",
  attention: "text-amber-600 dark:text-amber-400",
  danger: "text-destructive",
};

const PILL =
  "inline-flex max-w-full items-center gap-1.5 rounded-full border border-transparent px-3 py-1 text-[12px] leading-4 transition-all duration-150 ease-out motion-reduce:transition-none";

const INTERACTIVE = cn(
  "group relative cursor-pointer outline-none select-none",
  "hover:border-hairline hover:bg-card/65 hover:text-foreground hover:shadow-[var(--glass-highlight)]",
  "focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
  "active:scale-[0.98] motion-reduce:active:scale-100",
  // A 24px line, but a 40px target under a thumb.
  "after:absolute after:inset-x-0 after:-inset-y-2 md:after:hidden",
  "aria-expanded:border-hairline aria-expanded:bg-card/65 aria-expanded:text-foreground",
);

type Common = {
  icon?: React.ReactNode;
  label: React.ReactNode;
  /** One line after the label; hidden on narrow screens and truncated to the line. */
  detail?: React.ReactNode;
  /** Trailing figure, e.g. a duration. Tabular, so it never shifts as it changes. */
  meta?: React.ReactNode;
  tone?: BackgroundEventTone;
  className?: string;
  /** For the pill, when the visible line alone would be ambiguous to a screen reader. */
  "aria-label"?: string;
};

type Navigate = {
  to?: LinkProps["to"];
  search?: LinkProps["search"];
  href?: string;
  onClick?: React.MouseEventHandler<HTMLElement>;
  /** Supply the element yourself; receives the pill's className and children. */
  render?: (props: {
    className: string;
    children: React.ReactNode;
    "aria-label"?: string;
  }) => React.ReactElement;
  children?: never;
  defaultOpen?: never;
};

type Disclose = {
  children: React.ReactNode;
  defaultOpen?: boolean;
  to?: never;
  search?: never;
  href?: never;
  onClick?: never;
  render?: never;
};

export type BackgroundEventProps = Common & (Navigate | Disclose);

export function BackgroundEvent(props: BackgroundEventProps) {
  const {
    icon,
    label,
    detail,
    meta,
    tone = "muted",
    className,
    "aria-label": ariaLabel,
  } = props;
  const disclosure = props.children !== undefined;
  const [open, setOpen] = React.useState(
    disclosure ? (props.defaultOpen ?? false) : false,
  );
  const panelId = React.useId();
  const navigates =
    !disclosure &&
    (props.to !== undefined ||
      props.href !== undefined ||
      props.onClick !== undefined ||
      props.render !== undefined);
  const interactive = disclosure || navigates;

  const line = (
    <>
      {icon ? (
        <span
          aria-hidden
          className="flex shrink-0 opacity-75 [&_svg]:size-3.5 [&_svg]:shrink-0"
        >
          {icon}
        </span>
      ) : null}
      <span className="shrink-0 font-medium">{label}</span>
      {detail ? (
        <span className="hidden min-w-0 truncate opacity-70 sm:inline">
          · {detail}
        </span>
      ) : null}
      {meta ? (
        <span className="shrink-0 text-[11px] tabular-nums opacity-60">
          {meta}
        </span>
      ) : null}
      {interactive ? (
        <IconChevronRight
          aria-hidden
          className={cn(
            "size-3 shrink-0 opacity-50 transition-transform duration-150 ease-out motion-reduce:transition-none",
            disclosure
              ? open && "rotate-90"
              : "group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0",
          )}
          stroke={2}
        />
      ) : null}
    </>
  );

  const pillClass = cn(PILL, TONE[tone], interactive && INTERACTIVE);

  let pill: React.ReactNode;
  if (disclosure) {
    pill = (
      <button
        aria-controls={open ? panelId : undefined}
        aria-expanded={open}
        aria-label={ariaLabel}
        className={pillClass}
        onClick={() => setOpen((was) => !was)}
        type="button"
      >
        {line}
      </button>
    );
  } else if (props.render) {
    pill = props.render({
      className: pillClass,
      children: line,
      ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
    });
  } else if (props.to !== undefined) {
    pill = (
      <Link
        aria-label={ariaLabel}
        className={pillClass}
        onClick={props.onClick}
        search={props.search}
        to={props.to}
      >
        {line}
      </Link>
    );
  } else if (props.href !== undefined) {
    pill = (
      <a
        aria-label={ariaLabel}
        className={pillClass}
        href={props.href}
        onClick={props.onClick}
      >
        {line}
      </a>
    );
  } else if (props.onClick) {
    pill = (
      <button
        aria-label={ariaLabel}
        className={pillClass}
        onClick={props.onClick}
        type="button"
      >
        {line}
      </button>
    );
  } else {
    pill = <span className={pillClass}>{line}</span>;
  }

  return (
    <div
      className={cn("flex flex-col items-center py-1", className)}
      data-slot="background-event"
      data-tone={tone}
    >
      {/*
       * The live region is the line alone: a status is atomic, so wrapping the panel too would read
       * a whole expanded transcript aloud. The line changing (Saving… → saved) is what to announce.
       */}
      <div className="flex max-w-full justify-center" role="status">
        {pill}
      </div>
      {disclosure && open ? (
        <div
          className="liquid-fade-in mt-1.5 w-full max-w-xl rounded-[14px] border border-foreground/[0.07] bg-card/60 p-3 text-left text-sm dark:bg-white/[0.03]"
          data-slot="background-event-panel"
          id={panelId}
        >
          {props.children}
        </div>
      ) : null}
    </div>
  );
}
