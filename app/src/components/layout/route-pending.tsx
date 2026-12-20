import { ShimmerBar, ShimmerText } from "@/components/liquid";
import { useOptionalSidebar } from "@/components/ui/sidebar";
import { LoadingRows } from "./loading-rows";
import { PageColumn } from "./page-parts";

const COLD_SIDEBAR_ROWS = [
  { id: "row-1", title: "58%", subtitle: "82%" },
  { id: "row-2", title: "46%", subtitle: "70%" },
  { id: "row-3", title: "64%", subtitle: "76%" },
  { id: "row-4", title: "52%", subtitle: "66%" },
  { id: "row-5", title: "60%", subtitle: "74%" },
] as const;

/**
 * What the pane shows while a route is still loading its code or its data. Inside the app shell it
 * draws the page's title, description and three rows in the same column a loaded screen uses.
 * Before the shell exists (cold boot) it draws a quiet split-frame skeleton matching the workspace
 * chrome: sidebar roster on the left and a centered composer pill on the canvas.
 */
export function RoutePending() {
  // A sidebar provider is what every shell (app, Admin, Settings) wraps its panel in.
  const inShell = useOptionalSidebar() !== null;
  if (!inShell) {
    return (
      <div
        aria-busy="true"
        className="flex h-svh w-full overflow-hidden bg-background text-foreground"
        data-slot="route-pending"
        role="status"
      >
        <span className="sr-only">Loading</span>
        <aside
          aria-hidden="true"
          className="hidden w-64 shrink-0 flex-col border-r border-sidebar-border/60 bg-sidebar px-3 py-4 md:flex"
        >
          <div className="flex flex-col gap-1.5">
            {COLD_SIDEBAR_ROWS.map((row) => (
              <div className="flex items-center gap-2.5 px-2 py-2" key={row.id}>
                <ShimmerBar h={28} round w={28} />
                <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <ShimmerBar h={11} w={row.title} />
                  <ShimmerBar h={9} w={row.subtitle} />
                </span>
              </div>
            ))}
          </div>
        </aside>
        <main
          aria-hidden="true"
          className="flex min-w-0 flex-1 flex-col items-center justify-center bg-background px-4 pb-16 md:px-8"
        >
          <ShimmerBar className="w-full max-w-2xl" h={52} round />
        </main>
      </div>
    );
  }
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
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
