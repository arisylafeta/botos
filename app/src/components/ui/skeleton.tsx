import { Shimmer } from "@/components/liquid/shimmer";
import { cn } from "@/lib/utils";

/**
 * shadcn's `Skeleton` API on the app's one shimmer engine (`Shimmer`). Size it with classes
 * (`h-4 w-32`); a `role` or `aria-label` makes it announced content instead of decoration.
 */
function Skeleton({
  className,
  style,
  ...props
}: Omit<React.ComponentProps<"span">, "children">) {
  const named = Boolean(props.role || props["aria-label"]);
  return (
    <Shimmer
      data-slot="skeleton"
      {...props}
      aria-hidden={named ? undefined : true}
      className={cn("rounded-xs", className)}
      h={null}
      style={style}
    />
  );
}

export { Skeleton };
