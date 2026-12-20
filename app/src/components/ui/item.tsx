import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { Children } from "react";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";

function ItemGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      role="list"
      data-slot="item-group"
      className={cn(
        "group/item-group flex w-full flex-col gap-4 has-data-[size=sm]:gap-2.5 has-data-[size=xs]:gap-2",
        className,
      )}
      {...props}
    />
  );
}

function ItemSeparator({
  className,
  ...props
}: React.ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="item-separator"
      orientation="horizontal"
      className={cn("my-2", className)}
      {...props}
    />
  );
}

const itemVariants = cva(
  "group/item flex w-full flex-wrap items-center rounded-[10px] text-[13px] transition-[background-color,scale] duration-fast ease-out outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:opacity-50 [a]:hover:bg-foreground/[0.04] [a]:active:bg-foreground/[0.06] [a]:active:duration-instant [button]:hover:bg-foreground/[0.04] [button]:active:bg-foreground/[0.06] [button]:active:duration-instant data-[interactive]:hover:bg-foreground/[0.04] data-[interactive]:active:bg-foreground/[0.06] data-[interactive]:active:duration-instant",
  {
    variants: {
      variant: {
        default: "",
        outline: "liquid-card",
        muted: "liquid-inset",
      },
      /*
       * macOS System Settings row geometry: 14px horizontal padding, 10px vertical padding,
       * 12px gap between media, text and actions, at least 44px tall (48px on mobile).
       */
      size: {
        default: "min-h-[44px] gap-3 px-3.5 py-2.5 max-md:min-h-12",
        sm: "min-h-[44px] gap-3 px-3.5 py-2.5 max-md:min-h-12",
        xs: "gap-2 px-2.5 py-2 in-data-[slot=dropdown-menu-content]:p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Item({
  className,
  variant = "default",
  size = "default",
  render,
  ...props
}: useRender.ComponentProps<"div"> & VariantProps<typeof itemVariants>) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(itemVariants({ variant, size, className })),
      },
      props,
    ),
    render,
    state: {
      slot: "item",
      variant,
      size,
    },
  });
}

const itemMediaVariants = cva(
  "flex shrink-0 items-center justify-center gap-2 group-has-data-[slot=item-description]/item:translate-y-0.5 group-has-data-[slot=item-description]/item:self-start [&_svg]:pointer-events-none",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        // A 26px macOS squircle badge behind a 14.5px glyph.
        icon: "size-[26px] rounded-[7px] bg-foreground/[0.07] text-foreground/75 group-data-[size=xs]/item:size-6 [&_svg:not([class*='size-'])]:size-[14.5px]",
        image:
          "size-10 overflow-hidden rounded-sm group-data-[size=sm]/item:size-8 group-data-[size=xs]/item:size-6 [&_img]:size-full [&_img]:object-cover",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function ItemMedia({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof itemMediaVariants>) {
  return (
    <div
      data-slot="item-media"
      data-variant={variant}
      className={cn(itemMediaVariants({ variant, className }))}
      {...props}
    />
  );
}

function ItemContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-content"
      className={cn(
        "flex flex-1 flex-col gap-0.5 group-data-[size=xs]/item:gap-0 [&+[data-slot=item-content]]:flex-none",
        className,
      )}
      {...props}
    />
  );
}

/**
 * A title's words in one `truncate` span, and anything else (an icon, a badge) as it is. Words
 * written side by side (`Version {version}`) are one run of text and share one span, so they read as
 * one phrase rather than two items `gap-2` apart.
 */
function wrapTitleWords(children: React.ReactNode): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let words: string[] = [];
  const flush = () => {
    if (words.length === 0) return;
    out.push(
      <span className="min-w-0 truncate" key={`words-${out.length}`}>
        {words.join("")}
      </span>,
    );
    words = [];
  };
  for (const child of Children.toArray(children)) {
    if (typeof child === "string" || typeof child === "number") {
      words.push(String(child));
    } else {
      flush();
      out.push(child);
    }
  }
  flush();
  return out;
}

function ItemTitle({
  className,
  children,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-title"
      className={cn(
        // `min-w-0 max-w-full`: a long title gives way instead of pushing the row wide. It is a flex
        // row (an icon or a badge sits beside the words), where `line-clamp` does nothing, so its
        // words are wrapped in a `truncate` span here and end in an ellipsis on their own.
        "flex w-fit max-w-full min-w-0 items-center gap-2 text-[13px] leading-[18px] font-medium tracking-[-0.006em] underline-offset-4",
        className,
      )}
      {...props}
    >
      {wrapTitleWords(children)}
    </div>
  );
}

function ItemDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="item-description"
      className={cn(
        // A size below the title, so the two lines read as a label and its detail rather than two labels.
        "line-clamp-2 text-left text-[11.5px] leading-[15px] font-normal text-muted-foreground/85 max-sm:text-[13px] [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary",
        className,
      )}
      {...props}
    />
  );
}

function ItemActions({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-actions"
      className={cn("flex items-center gap-2", className)}
      {...props}
    />
  );
}

function ItemHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-header"
      className={cn(
        "flex basis-full items-center justify-between gap-2",
        className,
      )}
      {...props}
    />
  );
}

function ItemFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-footer"
      className={cn(
        "flex basis-full items-center justify-between gap-2",
        className,
      )}
      {...props}
    />
  );
}

export {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemHeader,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
};
