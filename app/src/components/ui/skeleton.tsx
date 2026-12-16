import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden="true"
      className={cn("glass-shimmer-bar rounded-xs", className)}
      {...props}
    />
  );
}

export { Skeleton };
