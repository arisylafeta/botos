import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { IconCheck } from "@tabler/icons-react";

import { cn } from "@/lib/utils";

function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer relative flex size-[18px] shrink-0 items-center justify-center rounded-xs border border-[color-mix(in_oklch,var(--foreground)_22%,transparent)] bg-(--glass-field-fill) outline-none transition-[background-color,border-color,scale] duration-fast ease-out after:absolute after:-inset-2.5 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-90 motion-reduce:scale-100! aria-invalid:border-destructive aria-invalid:ring-[3px] aria-invalid:ring-destructive/25 data-checked:border-accent-glass data-checked:bg-accent-glass data-checked:text-white data-indeterminate:border-accent-glass data-indeterminate:bg-accent-glass data-indeterminate:text-white data-checked:shadow-[inset_0_1px_0_rgb(255_255_255/0.25)] data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="flex items-center justify-center text-current transition-[opacity,scale] duration-fast ease-spring data-starting-style:scale-50 data-starting-style:opacity-0"
      >
        <IconCheck className="size-3.5" stroke={2.5} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
