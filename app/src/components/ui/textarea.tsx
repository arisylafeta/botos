import type * as React from "react";

import { cn } from "@/lib/utils";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "liquid-field flex field-sizing-content min-h-20 w-full border border-foreground/[0.09] bg-card/65 px-3 py-2 text-base leading-relaxed shadow-[inset_0_1px_0_rgb(255_255_255/0.65),0_1px_2px_rgb(0_0_0/0.04)] backdrop-blur-md transition-[background-color,border-color,box-shadow] placeholder:text-muted-foreground focus-visible:bg-card/85 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-white/[0.06] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.12),0_1px_3px_rgb(0_0_0/0.2)] dark:focus-visible:bg-white/[0.09]",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
