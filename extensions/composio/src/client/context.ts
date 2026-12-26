import type { BrokerApp } from "../../../../server/src/plugins/broker";
import type { BrokerRefusalError } from "../../../../server/src/plugins/connector-types";
import { LISTING_LIMIT } from "../transport";
import { askVendor, everyRowOf, type Listing, pageOf } from "../vendor-errors";
import {
  type AccountRow,
  appOf,
  type CheckedAuthConfig,
  readableConfigs,
  type VendorAccountStatus,
  type VendorToolkit,
} from "../vendor-parse";
import { type ComposioVendor, madeHere, VENDOR_OWN_TOOLKITS } from "./model";

export function createClientContext(
  vendor: ComposioVendor,
  now: () => number = Date.now,
) {
  const accountsFor = async (
    userId: string,
    toolkit: string,
    statuses: VendorAccountStatus[],
    asked: {
      configs?: string[];
      enough?: (rows: AccountRow[]) => boolean;
    } = {},
  ): Promise<AccountRow[]> =>
    everyRowOf(
      {
        noun: `this person's ${toolkit} accounts`,
        consequence:
          "neither whether they are connected nor what there is to withdraw could be read",
      },
      (cursor) =>
        askVendor(
          {
            outcome: `this person's ${toolkit} accounts were not read`,
            app: toolkit,
          },
          () =>
            vendor.connectedAccounts.list({
              userIds: [userId],
              toolkitSlugs: [toolkit],
              statuses: [...statuses],
              accountType: "ALL",
              ...(asked.configs === undefined
                ? {}
                : { authConfigIds: asked.configs }),
              limit: LISTING_LIMIT,
              ...(cursor === undefined ? {} : { cursor }),
            }),
        ),
      asked.enough,
    );

  const configsFor = async (
    toolkit: string,
  ): Promise<{
    held: CheckedAuthConfig[];
    ours: CheckedAuthConfig[];
    unreadable: BrokerRefusalError[];
  }> => {
    const rows = await everyRowOf(
      {
        noun: `this deployment's authorization configs for ${toolkit}`,
        consequence:
          "whether one exists is not something this deployment can tell",
      },
      (cursor) =>
        askVendor(
          {
            outcome: `this deployment's authorization configs for ${toolkit} were not read`,
            app: toolkit,
          },
          () =>
            vendor.authConfigs.list({
              toolkit,
              limit: LISTING_LIMIT,
              showDisabled: true,
              ...(cursor === undefined ? {} : { cursor }),
            }),
        ),
    );
    const { configs, unreadable } = readableConfigs(rows, toolkit);
    const held = configs.sort((one, other) =>
      one.id < other.id ? -1 : one.id > other.id ? 1 : 0,
    );
    return { held, ours: held.filter(madeHere), unreadable };
  };

  const askForEach = async <T>(
    items: T[],
    ask: (item: T) => Promise<unknown>,
  ): Promise<unknown[]> => {
    const refused: unknown[] = [];
    for (const item of items) {
      try {
        await ask(item);
      } catch (error) {
        refused.push(error);
      }
    }
    return refused;
  };

  const fetchDirectory = async (): Promise<BrokerApp[]> => {
    const listing: Listing = {
      noun: "Composio's app catalogue",
      consequence: "the directory was not shown",
    };
    const toolkits = await everyRowOf<VendorToolkit>(listing, (cursor) =>
      pageOf(listing, () =>
        askVendor(
          { outcome: "the app catalogue was not read", app: null },
          () =>
            vendor.toolkits.list({
              limit: LISTING_LIMIT,
              sort_by: "usage",
              ...(cursor === undefined ? {} : { cursor }),
            }),
        ),
      ),
    );
    return toolkits
      .map(appOf)
      .filter((app) => !VENDOR_OWN_TOOLKITS.has(app.slug));
  };

  return { vendor, now, accountsFor, configsFor, askForEach, fetchDirectory };
}

export type ClientContext = ReturnType<typeof createClientContext>;
