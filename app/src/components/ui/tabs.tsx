import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cva, type VariantProps } from "@/lib/cva";
import { cn } from "@/lib/utils";

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      className={cn(
        "group/tabs flex gap-2 data-horizontal:flex-col",
        className,
      )}
      {...props}
    />
  );
}

/*
 * A capsule track with a raised capsule for the active tab; no underline, no rule under the list.
 * `line` keeps its name for callers and drops only the track: its active tab is the same capsule.
 */
const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center p-0.5 text-muted-foreground group-data-horizontal/tabs:h-9 group-data-horizontal/tabs:rounded-full group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col group-data-vertical/tabs:items-stretch group-data-vertical/tabs:gap-0.5 group-data-vertical/tabs:rounded-lg",
  {
    variants: {
      variant: {
        default: "liquid-tab-track",
        line: "gap-1 bg-transparent",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function TabsList({
  className,
  variant = "default",
  children,
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(
        tabsListVariants({ variant }),
        "relative isolate",
        className,
      )}
      {...props}
    >
      {children}
      {/*
       * The lens: one capsule of glass that travels to the active tab and stretches to its width,
       * as the kit's `GlassTabs` lens does. Behind the labels, so they are never dimmed by it.
       */}
      <TabsPrimitive.Indicator
        data-slot="tabs-indicator"
        className="liquid-tabs-lens absolute top-(--active-tab-top) left-0 -z-10 h-(--active-tab-height) w-(--active-tab-width) translate-x-(--active-tab-left) rounded-full group-data-vertical/tabs:rounded-sm"
      />
    </TabsPrimitive.List>
  );
}

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-sm font-medium whitespace-nowrap text-[color-mix(in_oklab,var(--muted-foreground)_82%,var(--foreground))] outline-none transition-[color,scale] duration-fast ease-out select-none group-data-vertical/tabs:w-full group-data-vertical/tabs:flex-none group-data-vertical/tabs:justify-start group-data-vertical/tabs:rounded-sm hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-active:text-primary-foreground data-active:hover:text-primary-foreground active:scale-[0.97] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn("flex-1 text-sm outline-none", className)}
      {...props}
    />
  );
}

export { Tabs, TabsContent, TabsList, TabsTrigger, tabsListVariants };
