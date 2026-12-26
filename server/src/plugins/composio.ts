/**
 * Opt-in adapter hook shim delegating Composio transport to `extensions/composio`.
 * Zero direct `@composio/*` imports in core; self-registers with `./transport`.
 */
import * as self from "./composio";
import { registerTransport } from "./transport";

export {
  type ActionAnswer,
  askAction,
  asksForArguments,
  type ComposioAction,
  type ComposioActions,
  type ComposioResult,
  callTool,
  effectOf,
  LISTING_LIMIT,
  listNeedsCredential,
  listTools,
  toolkitOf,
  unexplained,
  useComposioClient,
  VENDOR_PLACEHOLDER,
  VENDOR_RESPONSE_DUMP,
  VERSION_ARG,
  vendorSentence,
  withheldArguments,
} from "../../../extensions/composio/src/transport";

registerTransport("composio", self);
