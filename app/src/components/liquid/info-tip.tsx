import { IconHelpCircle } from "@tabler/icons-react";
import type * as React from "react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type InfoTipProps = {
  /** The trigger's accessible name. */
  label?: string;
  /** The explanation: a sentence or two, and it may hold an inline link. */
  children: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  className?: string;
};

/**
 * A quiet `?` beside a heading that opens the heading's explanation.
 *
 * A popover rather than a tooltip: a tooltip is a one-line capsule that only hover reaches, while
 * an explanation can run to a few lines and carry a link, and has to open on a tap and from the
 * keyboard too. Base UI closes it on Escape or a press outside and returns focus to the trigger.
 * Focus stays on the trigger when it opens, so a keyboard reader hears the trigger and can Tab
 * into a link inside.
 */
export function InfoTip({
  align = "start",
  children,
  className,
  label = "More info",
  side = "bottom",
}: InfoTipProps) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={label}
        className={cn(
          "liquid-press relative inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors after:absolute after:-inset-1 after:content-[''] hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-(--focus-ring) focus-visible:ring-[3px] data-[popup-open]:bg-foreground/[0.06] data-[popup-open]:text-foreground max-md:after:-inset-2.5",
          className,
        )}
        data-slot="info-tip"
        type="button"
      >
        <IconHelpCircle aria-hidden="true" className="size-3.5" stroke={1.75} />
      </PopoverTrigger>
      <PopoverContent
        align={align}
        aria-label={label}
        className="w-auto max-w-[280px] gap-0 rounded-[12px] p-3 font-normal text-[12.5px] text-popover-foreground/90 leading-[18px] [&_a:hover]:text-foreground [&_a]:underline [&_a]:underline-offset-[3px]"
        initialFocus={false}
        side={side}
        sideOffset={6}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
