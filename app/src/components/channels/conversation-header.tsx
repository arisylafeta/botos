import { IconChevronRight } from "@tabler/icons-react";
import type { ComponentProps, ReactNode } from "react";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { SecondaryGlassButton } from "@/components/liquid";
import { cn } from "@/lib/utils";

/**
 * THE PILL IS EXACTLY AS TALL AS THE ICON BUTTONS BESIDE IT. `GlassIconButton` is `size-8` (32px),
 * so the pill is locked to `h-8` and nothing inside it may grow it: the avatar's box is capped at the
 * pill's height and allowed to overflow, so a topper (a crown, a santa hat, a sprout) rises a little
 * above the rim instead of making the whole pill taller than the buttons next to it.
 */
const HEADER_PILL_HEIGHT = "h-8 max-h-8 min-h-8";
const HEADER_PILL_CONTENT =
  "flex h-full min-w-0 items-center gap-1.5 overflow-visible [&>*:first-child]:max-h-8 [&>*:first-child]:overflow-visible";

/**
 * The quiet row at the top of every conversation: who it is with on the left, its few controls on
 * the right. No rule under it. The transcript below fades out as it reaches this row (see
 * `.chat-fade-top` on the scroller), so the split is soft rather than a line across the panel.
 *
 * One component for the channel, the group, a conversation still being started and the Bot's own
 * chat, so the name sits at the same height in all four.
 */
export function ConversationHeader({
  className,
  children,
  actions,
  onPillClick,
  pillPending = false,
  pillPressed,
  pillLabel,
  ...props
}: ComponentProps<"header"> & {
  /** The controls at the right end: 32px icon buttons. */
  actions?: ReactNode;
  /** When set, the centered header pill acts as a button (e.g. toggling the Bot detail pane). */
  onPillClick?: () => void;
  /**
   * The pill will be a button once what it opens has loaded: draw it as that button (glass and
   * padding) from the first frame, inert until then, so it does not swap shape when it arrives. Its
   * chevron stays folded away until it can actually be pressed.
   */
  pillPending?: boolean;
  pillPressed?: boolean;
  pillLabel?: string;
}) {
  return (
    <header
      className={cn(
        "relative z-10 grid min-h-14 shrink-0 grid-cols-[minmax(2rem,auto)_minmax(0,1fr)_minmax(2rem,auto)] items-center gap-2 px-3 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] pb-2 md:h-14 md:grid-cols-[1fr_auto_1fr] md:px-4 md:py-0",
        className,
      )}
      data-slot="conversation-header"
      {...props}
    >
      <div className="flex min-w-0 items-center justify-start gap-2">
        <SidebarToggle />
      </div>
      {children ? (
        onPillClick || pillPending ? (
          <SecondaryGlassButton
            aria-busy={onPillClick ? undefined : true}
            aria-label={pillLabel}
            aria-pressed={pillPressed}
            className={cn(
              HEADER_PILL_HEIGHT,
              "w-fit max-w-[min(100%,13.5rem)] justify-self-center overflow-visible pl-1! pr-2.5! font-medium text-[13px] md:max-w-[17rem]",
              onPillClick ? "group/pill" : "cursor-default",
            )}
            onClick={onPillClick}
            size="sm"
          >
            <span className="flex h-full min-w-0 items-center overflow-visible">
              <span className={HEADER_PILL_CONTENT}>{children}</span>
              {/*
               * THE CHEVRON ONLY SHOWS ONCE THE PILL IS REACHED FOR. At rest it takes no room, so the
               * pill's ends are balanced around the name; on hover or keyboard focus it opens
               * sideways and the pill grows to say it can be clicked. It stays open while the pane it
               * toggles is open, turned down, as the one sign of what the press did. Collapsed while
               * the pill is still pending, so it does not flash before there is anything to open.
               */}
              <span
                aria-hidden="true"
                className={cn(
                  "inline-grid shrink-0 grid-cols-[0fr] overflow-hidden opacity-0 transition-[grid-template-columns,opacity,margin] duration-200 ease-out motion-reduce:transition-none",
                  onPillClick &&
                    (pillPressed
                      ? "ml-1.5 grid-cols-[1fr] opacity-100"
                      : "group-hover/pill:ml-1.5 group-hover/pill:grid-cols-[1fr] group-hover/pill:opacity-100 group-focus-visible/pill:ml-1.5 group-focus-visible/pill:grid-cols-[1fr] group-focus-visible/pill:opacity-100"),
                )}
                data-slot="conversation-header-chevron"
              >
                <span className="min-w-0 overflow-hidden">
                  <IconChevronRight
                    className={cn(
                      "size-3.5 shrink-0 text-muted-foreground transition-transform duration-fast ease-out motion-reduce:transition-none",
                      pillPressed && "rotate-90 text-foreground",
                    )}
                    stroke={2}
                  />
                </span>
              </span>
            </span>
          </SecondaryGlassButton>
        ) : (
          <div
            className={cn(
              HEADER_PILL_HEIGHT,
              "chat-glass flex w-fit min-w-0 max-w-[min(100%,13.5rem)] items-center justify-center justify-self-center overflow-visible rounded-full pl-1 pr-2.5 text-[13px] backdrop-blur-md md:max-w-[17rem]",
            )}
          >
            <span className={HEADER_PILL_CONTENT}>{children}</span>
          </div>
        )
      ) : (
        <div />
      )}
      {actions ? (
        /*
         * Hugs its buttons at the row's end rather than stretching across the `1fr` column: stretched,
         * its box moved every time the centred pill changed width (a shimmer becoming a name), even
         * though the buttons inside it held still.
         */
        <div className="flex shrink-0 flex-row items-center justify-end gap-1.5 justify-self-end">
          {actions}
        </div>
      ) : (
        <div />
      )}
    </header>
  );
}

/** The conversation's name in the header. */
export function ConversationTitle({
  className,
  ...props
}: ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "min-w-0 truncate font-medium text-sm tracking-[-0.01em]",
        className,
      )}
      {...props}
    />
  );
}

/**
 * A notice that belongs to the whole conversation (history missing, a turn that stopped): a
 * rounded card inset in the column, never a strip ruled across the panel.
 */
export function ConversationNotice({
  className,
  tone = "destructive",
  ...props
}: ComponentProps<"p"> & { tone?: "destructive" | "muted" }) {
  return (
    <p
      className={cn(
        "liquid-card mx-3 mb-2 rounded-row px-3 py-2 text-sm md:mx-4",
        tone === "destructive" ? "text-destructive" : "text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The fill of a tinted glass control in the header: the card's own tone, so the kit's rim and
 * highlight read on the flat panel in both themes. For `GlassIconButton material="tinted"`.
 */
export const HEADER_GLASS =
  "bg-card text-muted-foreground hover:text-foreground dark:bg-[color-mix(in_oklab,var(--card),var(--foreground)_10%)]";
