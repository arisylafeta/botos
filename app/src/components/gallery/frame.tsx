import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function GalleryFrame({
  title,
  caption,
  action,
  children,
}: {
  title?: string;
  /** One line under the title. The Bot's reason for showing this, not a description of the widget. */
  caption?: string;
  /** Buttons that act on what is shown, drawn beside the title rather than under the body. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <figure
      data-slot="gallery-frame"
      className="liquid-card my-2 w-full max-w-2xl overflow-hidden rounded-card"
    >
      {(title || action) && (
        <figcaption className="flex items-start justify-between gap-4 px-4 pt-3">
          <div className="min-w-0">
            {title ? (
              <p className="truncate text-sm font-medium" title={title}>
                {title}
              </p>
            ) : null}
            {caption ? (
              <p className="mt-0.5 text-xs text-muted-foreground">{caption}</p>
            ) : null}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </figcaption>
      )}
      <div className="px-4 py-3">{children}</div>
    </figure>
  );
}

/** Fixed semantic tone vocabulary for model-filled components. */
export type Tone = "neutral" | "positive" | "caution" | "negative";

const TONES: Record<Tone, string> = {
  neutral: "bg-surface-pressed text-muted-foreground",
  positive: "bg-success/12 text-success",
  caution: "bg-warning/12 text-warning",
  negative: "bg-destructive/12 text-destructive",
};

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: Tone;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-xs px-1.5 py-0.5 text-xs font-medium ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

/** Only web addresses become links. Anything else the model wrote is shown as text. */
export function isWebAddress(url: unknown): url is string {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

/**
 * A figure that opens where it came from, when the Bot gave a web address for it.
 *
 * Optional: with no address, or with anything but http(s), this is exactly what was drawn before,
 * `wrap` deciding whether that was a `div` with `className` or the children alone. With one, it is
 * an ordinary link opened the way a source under a chart is: a new tab, no referrer, which OpenBot
 * Desktop hands to the person's own browser. Named by `name`, the figure's label and value, since a
 * bar or a row read alone says neither.
 */
export function FigureLink({
  href,
  name,
  className,
  wrap = true,
  children,
}: {
  href: unknown;
  name: string;
  className?: string;
  wrap?: boolean;
  children: ReactNode;
}) {
  if (!isWebAddress(href))
    return wrap ? <div className={className}>{children}</div> : children;
  return (
    <a
      aria-label={name}
      className={cn(
        className ?? "-m-1 block p-1",
        "rounded-[8px] transition-colors duration-fast ease-out hover:bg-surface-hover active:bg-surface-pressed outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) motion-reduce:transition-none",
      )}
      href={href}
      rel="noreferrer noopener"
      target="_blank"
    >
      {children}
    </a>
  );
}
