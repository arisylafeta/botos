import { useOptionalSidebar } from "@/components/ui/sidebar";

/**
 * Calm, empty transition container while a route loads its code or data.
 * Avoids flashing gray skeleton cards or boxed rows during route transitions.
 */
export function RoutePending() {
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
      </div>
    );
  }
  return (
    <div
      aria-busy="true"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-slot="route-pending"
      role="status"
    >
      <span className="sr-only">Loading</span>
    </div>
  );
}
