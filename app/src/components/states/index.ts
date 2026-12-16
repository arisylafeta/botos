// System states, one layout for all of them. A wires `RouteError` and `NotFound` into the router
// (`defaultErrorComponent`, `notFoundComponent`); a screen uses `InlineNotice` for a section that
// failed. See docs/liquid-ui/PLAN.md §1.10.
import "./layer-order";

// The shared notice, under the name E's screens were written against before it landed.
export { Notice as InlineNotice } from "@/components/liquid";
export { Forbidden } from "./forbidden";
export { NotFound } from "./not-found";
export { isOfflineError, Offline, useOnline } from "./offline";
export { RouteError } from "./route-error";
export { type StateLayout, StatePage } from "./state-page";
export { useThemeKey } from "./use-theme-key";
