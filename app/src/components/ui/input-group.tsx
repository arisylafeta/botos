import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/*
 * The group is the one `liquid-field`: it takes `ui/input`'s frosted surface (translucent card fill,
 * hairline, top specular inset) and (through `:has(:focus-visible)` in liquid.css) the focus lift.
 * The control inside is stripped to text, so there is never a field inside a field. Inside a
 * combobox popup, which is already frosted, it drops to a crisp, quiet inset well instead of
 * stacking glass on glass. The height is a variable so that a caller's `h-8` replaces both
 * breakpoints at once.
 */
const FROSTED =
  "border border-foreground/[0.09] bg-card/65 shadow-[inset_0_1px_0_rgb(255_255_255/0.65),0_1px_2px_rgb(0_0_0/0.04)] backdrop-blur-md dark:bg-white/[0.06] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.12),0_1px_3px_rgb(0_0_0/0.2)]";
const INSET_IN_FLOAT =
  "in-data-[slot=combobox-content]:rounded-[8px] in-data-[slot=combobox-content]:border-foreground/[0.07] in-data-[slot=combobox-content]:bg-foreground/[0.035] in-data-[slot=combobox-content]:shadow-[inset_0_1px_1.5px_rgb(0_0_0/0.05)] in-data-[slot=combobox-content]:backdrop-blur-none in-data-[slot=combobox-content]:focus-within:border-foreground/[0.14] in-data-[slot=combobox-content]:focus-within:bg-foreground/[0.05] in-data-[slot=combobox-content]:focus-within:shadow-[inset_0_1px_1.5px_rgb(0_0_0/0.05),0_0_0_3px_color-mix(in_oklch,var(--foreground)_5%,transparent)] in-data-[slot=combobox-content]:focus-within:transform-none dark:in-data-[slot=combobox-content]:border-white/[0.08] dark:in-data-[slot=combobox-content]:bg-white/[0.045] dark:in-data-[slot=combobox-content]:shadow-[inset_0_1px_1.5px_rgb(0_0_0/0.25)] dark:in-data-[slot=combobox-content]:focus-within:border-white/[0.16] dark:in-data-[slot=combobox-content]:focus-within:bg-white/[0.07]";
function InputGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="input-group"
      role="group"
      className={cn(
        "liquid-field group/input-group relative flex h-(--input-group-height) w-full min-w-0 items-center [--input-group-height:--spacing(10)] has-disabled:opacity-50 has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>textarea]:h-auto md:[--input-group-height:--spacing(9)] has-[>[data-align=block-end]]:[&>input]:pt-3 has-[>[data-align=block-start]]:[&>input]:pb-3 has-[>[data-align=inline-end]]:[&>input]:pr-2 has-[>[data-align=inline-start]]:[&>input]:pl-2",
        FROSTED,
        INSET_IN_FLOAT,
        className,
      )}
      {...props}
    />
  );
}

const inputGroupAddonVariants = cva(
  "flex h-auto cursor-text items-center justify-center gap-2 py-1.5 text-sm font-medium text-muted-foreground select-none group-data-[disabled=true]/input-group:opacity-50 [&>kbd]:rounded-xs [&>svg:not([class*='size-'])]:size-4",
  {
    variants: {
      align: {
        "inline-start":
          "order-first pl-3 has-[>button]:-ml-1.5 has-[>kbd]:-ml-1",
        "inline-end": "order-last pr-3 has-[>button]:-mr-1.5 has-[>kbd]:-mr-1",
        "block-start":
          "order-first w-full justify-start px-3 pt-2 group-has-[>input]/input-group:pt-2 [.border-b]:pb-2",
        "block-end":
          "order-last w-full justify-start px-3 pb-2 group-has-[>input]/input-group:pb-2 [.border-t]:pt-2",
      },
    },
    defaultVariants: {
      align: "inline-start",
    },
  },
);

function InputGroupAddon({
  className,
  align = "inline-start",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof inputGroupAddonVariants>) {
  return (
    <div
      role="group"
      data-slot="input-group-addon"
      data-align={align}
      className={cn(inputGroupAddonVariants({ align }), className)}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) {
          return;
        }
        e.currentTarget.parentElement?.querySelector("input")?.focus();
      }}
      {...props}
    />
  );
}

const inputGroupButtonVariants = cva(
  "flex items-center gap-2 text-sm shadow-none",
  {
    variants: {
      size: {
        xs: "h-6 gap-1 px-2 [&>svg:not([class*='size-'])]:size-3.5",
        sm: "",
        "icon-xs": "size-6 p-0 has-[>svg]:p-0",
        "icon-sm": "size-8 p-0 has-[>svg]:p-0",
      },
    },
    defaultVariants: {
      size: "xs",
    },
  },
);

function InputGroupButton({
  className,
  type = "button",
  variant = "ghost",
  size = "xs",
  ...props
}: Omit<React.ComponentProps<typeof Button>, "size" | "type"> &
  VariantProps<typeof inputGroupButtonVariants> & {
    type?: "button" | "submit" | "reset";
  }) {
  return (
    <Button
      type={type}
      data-size={size}
      variant={variant}
      className={cn(inputGroupButtonVariants({ size }), className)}
      {...props}
    />
  );
}

function InputGroupText({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "flex items-center gap-2 text-sm text-muted-foreground [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

function InputGroupInput({
  className,
  ...props
}: React.ComponentProps<"input">) {
  return (
    <Input
      data-slot="input-group-control"
      className={cn(
        "h-auto flex-1 self-stretch rounded-none border-0 bg-transparent shadow-none backdrop-blur-none transform-none focus-visible:bg-transparent focus-visible:shadow-none disabled:opacity-100 md:h-auto dark:bg-transparent dark:shadow-none dark:focus-visible:bg-transparent",
        className,
      )}
      {...props}
    />
  );
}

function InputGroupTextarea({
  className,
  ...props
}: React.ComponentProps<"textarea">) {
  return (
    <Textarea
      data-slot="input-group-control"
      className={cn(
        "min-h-16 flex-1 resize-none rounded-none border-0 bg-transparent py-2 shadow-none disabled:opacity-100",
        className,
      )}
      {...props}
    />
  );
}

export {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
  InputGroupTextarea,
};
