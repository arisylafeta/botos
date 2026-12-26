/**
 * Opt-in adapter hook shim delegating Composio client creation to `extensions/composio`.
 * Zero direct `@composio/*` imports in core.
 */
export {
  buildComposioClient,
  type ComposioVendor,
  createComposioClient,
} from "../../../extensions/composio/src/adapter";
