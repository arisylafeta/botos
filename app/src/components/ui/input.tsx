import { Input as InputPrimitive } from "@base-ui/react/input";
import type * as React from "react";

import { cn } from "@/lib/utils";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "liquid-field h-10 w-full min-w-0 border border-foreground/[0.09] bg-card/65 px-3 py-1 text-base shadow-[inset_0_1px_0_rgb(255_255_255/0.65),0_1px_2px_rgb(0_0_0/0.04)] backdrop-blur-md transition-[background-color,border-color,box-shadow] file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:bg-card/85 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:h-9 md:text-sm dark:bg-white/[0.06] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.12),0_1px_3px_rgb(0_0_0/0.2)] dark:focus-visible:bg-white/[0.09]",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
