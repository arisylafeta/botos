import { createRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { useEffect } from "react";
import { RoutePending } from "./components/layout/route-pending";
import { systemStates } from "./components/layout/system-states";
import { ReportedErrorComponent, reportAppError } from "./lib/error-reporting";
import {
  installSwipeBackGuard,
  resolveViewTransitionTypes,
  supportsViewTransitions,
} from "./lib/route-transition";
import { parseSearchText } from "./lib/search-text";
import type { RouterContext } from "./router-context";
import { routeTree } from "./routeTree.gen";

/**
 * The app's own route error state, reporting the error it shows once (lib/error-reporting.tsx).
 * Where the states folder is absent, the router's own error screen, which reports it itself.
 */
function RouteError(props: ErrorComponentProps) {
  const { error } = props;
  useEffect(() => {
    if (systemStates.RouteError) reportAppError("error_boundary", error);
  }, [error]);
  const Shown = systemStates.RouteError;
  return Shown ? <Shown {...props} /> : <ReportedErrorComponent {...props} />;
}

installSwipeBackGuard();

export const router = createRouter({
  routeTree,
  context: {} as RouterContext,
  defaultPreload: "intent",
  defaultPreloadStaleTime: 30_000,
  defaultViewTransition: supportsViewTransitions()
    ? {
        types: ({ fromLocation, toLocation, pathChanged }) =>
          resolveViewTransitionTypes({
            fromLocation,
            toLocation,
            pathChanged,
          }),
      }
    : false,
  /*
   * The router's own search parsing, minus the numbers it cannot render back: see
   * `parseSearchText`. Every route that reads a parameter as text reads it through `searchText`,
   * which needs what arrives to be something that text can be recovered from.
   */
  parseSearch: parseSearchText,
  // A route that throws says so on the page, with a way to try again, and tells OpenBot what it caught.
  defaultErrorComponent: RouteError,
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
