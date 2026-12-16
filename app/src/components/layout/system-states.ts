import type { ErrorComponentProps } from "@tanstack/react-router";
import type { ReactNode } from "react";

/**
 * The app-wide system states (a route that threw, an address that does not exist, no connection),
 * which live in `components/states` and are wired into the router here.
 *
 * They are looked up rather than imported by name so the shell builds with or without that folder:
 * the shell and the states were built side by side. With the folder present this is exactly a
 * static import (Vite resolves the glob at build time and bundles the module eagerly); without it
 * every entry is `undefined` and the router keeps its old behaviour. Outside Vite (the test runner)
 * there is no `import.meta.glob`, which is the same as the folder being absent.
 */
type SystemStates = {
  RouteError?: (props: ErrorComponentProps) => ReactNode;
  NotFound?: () => ReactNode;
  useOnline?: () => boolean;
};

function load(): SystemStates {
  try {
    const found = import.meta.glob<SystemStates>("../states/index.ts", {
      eager: true,
    });
    return Object.values(found)[0] ?? {};
  } catch {
    return {};
  }
}

export const systemStates: SystemStates = load();
