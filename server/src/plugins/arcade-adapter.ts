/**
 * Opt-in adapter hook shim delegating Arcade client creation to `extensions/arcade`.
 * Zero direct `@arcadeai/*` imports in core.
 */
export {
  createArcadeClient,
  normalizeArcadeError,
} from "../../../extensions/arcade/src/adapter";
