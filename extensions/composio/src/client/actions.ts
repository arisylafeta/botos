import { itsAppPage } from "../../../../server/src/edition";
import type {
  ComposioAction,
  ComposioActions,
  ComposioResult,
} from "../transport";
import { withheldArguments } from "../transport-schema";
import {
  askVendor,
  everyRowOf,
  type Listing,
  pageOf,
  sent,
  textOf,
  VENDOR_SHAPE_REMEDY,
} from "../vendor-errors";
import { actionOf, type VendorToolRow } from "../vendor-parse";
import type { ClientContext } from "./context";

export function actionsFor(context: ClientContext): ComposioActions {
  const { vendor } = context;
  return {
    async listActions(toolkit, page): Promise<ComposioAction[]> {
      if (!Number.isInteger(page.limit) || page.limit < 1) {
        throw new Error(
          `A page of ${page.limit} rows is not a page Composio can be asked for, so ${toolkit}'s action list was not refreshed and the tools already held are untouched. The page a listing asks for is required on this seam so that no layer supplies one quietly, and a request for no rows is a fault to report rather than one to correct on a caller's behalf.`,
        );
      }
      const listing: Listing = {
        noun: `${toolkit}'s actions`,
        consequence: `${toolkit}'s action list was not refreshed and the tools already held are untouched`,
      };
      const tools = await everyRowOf<VendorToolRow>(listing, (cursor) =>
        pageOf(listing, () =>
          askVendor(
            {
              outcome: `${toolkit}'s action list was not refreshed and the tools already held are untouched`,
              app: toolkit,
            },
            () =>
              vendor.tools.list({
                toolkit_slug: toolkit,
                limit: page.limit,
                toolkit_versions: "latest",
                ...(cursor === undefined ? {} : { cursor }),
              }),
          ),
        ),
      );
      return tools.map((row, position) => actionOf(row, position, toolkit));
    },
    async execute(call, args): Promise<ComposioResult> {
      const resolved = await askVendor(
        {
          outcome: `${call.slug} was not resolved and nothing was run`,
          app: call.toolkit,
        },
        () =>
          vendor.tools.getRawComposioToolBySlug(call.slug, {
            version: call.version,
          }),
      );
      const answeredApp = resolved.toolkit ?? undefined;
      let ran: string | undefined;
      if (answeredApp !== undefined) {
        const answeredSlug = textOf(answeredApp.slug);
        if (answeredSlug === null) {
          throw new Error(
            `Composio sent ${sent(answeredApp.slug)} where the slug of the app ${call.slug} belongs to should be, so nothing was run: a name this deployment cannot read is not one it can compare with ${call.toolkit}. ${VENDOR_SHAPE_REMEDY}`,
          );
        }
        ran = answeredSlug;
      }
      if (ran !== call.toolkit) {
        throw new Error(
          `${call.slug} was not sent to Composio: this connection is for ${call.toolkit}, and Composio resolves that action to ${ran ?? "no app at all"}. Refreshing this app's tools on ${itsAppPage()} recovers it where the action was recorded against a url that has since changed.`,
        );
      }
      const withheld = withheldArguments(resolved.inputParameters, args);
      if (withheld.length > 0) {
        const named = withheld.join(", ");
        throw new Error(
          `${call.slug} was not run, because it included ${named}, which is a file. Supabots can't pass a file to this action, so any value there could only have been made up, and the action is offered without ${named} for that reason. Try again without ${named}.`,
        );
      }
      return askVendor(
        { outcome: `${call.slug} was not run`, app: call.toolkit },
        () =>
          vendor.tools.execute(call.slug, {
            arguments: args,
            userId: call.userId,
            version: call.version,
            ...(call.connectedAccountId === undefined
              ? {}
              : { connectedAccountId: call.connectedAccountId }),
          }),
      );
    },
  };
}
