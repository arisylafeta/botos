/**
 * Opt-in adapter hook shim delegating Arcade transport to `extensions/arcade`.
 * Zero direct `@arcadeai/*` imports in core; self-registers with `./transport`.
 */
import * as self from "./arcade";
import { registerTransport } from "./transport";

export {
  type ArcadeActions,
  type ArcadeFailure,
  ArcadeFailureError,
  type ArcadeListedTool,
  type AuthorizationRequirement,
  authorizationRequirementOf,
  callTool,
  classify,
  isAuthorizationRequired,
  listNeedsCredential,
  listTools,
  requiredScopesOf,
  type ScopesRequirement,
  shapeOf,
  toolkitOf,
  useArcadeClient,
  type VendorStatus,
  vendorStatusOf,
} from "../../../extensions/arcade/src/transport";

registerTransport("arcade", self);
