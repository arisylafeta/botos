import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      // Decoration unless the caller names it: a placeholder given a role or a label is content.
      aria-hidden={props.role || props["aria-label"] ? undefined : true}
      className={cn("glass-shimmer-bar rounded-xs", className)}
      {...props}
    />
  );
}

export { Skeleton };
