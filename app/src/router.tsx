import { createRouter } from "@tanstack/react-router";
import { RoutePending } from "./components/layout/route-pending";
import { systemStates } from "./components/layout/system-states";
import { parseSearchText } from "./lib/search-text";
import type { RouterContext } from "./router-context";
import { routeTree } from "./routeTree.gen";

export const router = createRouter({
  routeTree,
  context: {} as RouterContext,
  /*
   * The router's own search parsing, minus the numbers it cannot render back: see
   * `parseSearchText`. Every route that reads a parameter as text reads it through `searchText`,
   * which needs what arrives to be something that text can be recovered from.
   */
  parseSearch: parseSearchText,
  // A route that throws says so on the page, with a way to try again, instead of a blank panel.
  defaultErrorComponent: systemStates.RouteError,
  /*
   * A route still loading its code or its data draws the page's shape in glass (a title and three
   * rows) inside the shell, instead of an empty pane. After 150ms, so a quick load never flashes
   * it; once shown it stays 200ms, so it never blinks.
   */
  defaultPendingComponent: RoutePending,
  defaultPendingMs: 150,
  defaultPendingMinMs: 200,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
