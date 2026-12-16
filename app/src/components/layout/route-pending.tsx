import { ShimmerText } from "@/components/liquid";
import { useOptionalSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { LoadingRows } from "./loading-rows";
import { PageColumn } from "./page-parts";

/**
 * What the pane shows while a route is still loading its code or its data: the page's title and
 * description as glass bars, and three rows under them, in the same column and at the same
 * distances a loaded configuration screen uses. The router draws it in place of the route
 * (`defaultPendingComponent` in `router.tsx`), so the shell around it stays put and no route ever
 * opens on an empty pane.
 *
 * A route that loads inside the shell gets it inside the panel; one that loads before the shell
 * exists (the sign-in gate on a cold load) gets it on the window's own backdrop, the washes every
 * shell sits on, so the first frame is never a bare grey page.
 *
 * One status for the whole screen, from `LoadingRows`; the bars are hidden from a screen reader.
 */
export function RoutePending() {
  // A sidebar provider is what every shell (app, Admin, Settings) wraps its panel in.
  const inShell = useOptionalSidebar() !== null;
  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        !inShell && "glass-backdrop h-svh overflow-hidden text-foreground",
      )}
      data-slot="route-pending"
    >
      <PageColumn bar={false}>
        <header className="flex flex-col gap-2">
          {/* The title (24px type at 30px on a wide window, 20px at 25px on a phone). */}
          <ShimmerText className="md:hidden" h={14} lineHeight={25} w="42%" />
          <ShimmerText
            className="max-md:hidden"
            h={16}
            lineHeight={30}
            w="34%"
          />
          {/* The description, at the 14px text's 23px lines. */}
          <ShimmerText h={9} lineHeight={23} w="72%" />
        </header>
        <LoadingRows label="Loading" rows={3} />
      </PageColumn>
    </div>
  );
}
