import { itsAppPage } from "../../../../server/src/edition";
import type {
  ComposioBroker,
  GrantState,
} from "../../../../server/src/plugins/broker";
import { BrokerRefusalError } from "../../../../server/src/plugins/connector-types";
import type { AccountRef } from "../../../../server/src/plugins/shared-accounts";
import { type ComposioActions, LISTING_LIMIT } from "../transport";
import {
  askVendor,
  everyRefusal,
  named,
  sent,
  textOf,
  VENDOR_SHAPE_REMEDY,
  whose,
} from "../vendor-errors";
import {
  configIdOf,
  statusOf,
  withdrawableAccounts,
  withdrawalDeclined,
} from "../vendor-parse";
import type { ClientContext } from "./context";
import { CONFIG_SUFFIX, CONNECTED, REVOCABLE, STATUSES_NAMED } from "./model";

export function consentMethods(
  context: ClientContext,
  actions: ComposioActions,
) {
  const { vendor, accountsFor, configsFor, askForEach } = context;
  return {
    grantIsLocal: true,
    authorizations: null,
    authProviderOf: async (toolkit: string) => toolkit,
    async grantsFor({
      toolkit,
      account,
    }: {
      toolkit: string;
      account: AccountRef;
    }): Promise<GrantState[]> {
      const connected = await accountsFor(
        account.vendorUserId,
        toolkit,
        CONNECTED,
      );
      const state = connected.length > 0 ? "authorized" : "needs-consent";
      const { held, ours } = await configsFor(toolkit);
      const mintedOn = new Set(
        connected.map(configIdOf).filter((id) => id !== null),
      );
      const granting =
        state === "authorized"
          ? held.filter((config) => mintedOn.has(config.id))
          : ours;
      const scopes = [
        ...new Set(granting.flatMap((config) => config.scopes)),
      ].sort();
      const published = await actions.listActions(toolkit, {
        limit: LISTING_LIMIT,
      });
      return published.map(
        (action): GrantState =>
          state === "authorized"
            ? {
                action: action.slug,
                state,
                scopes: [...scopes],
                authorization: "held",
              }
            : { action: action.slug, state, scopes: [...scopes] },
      );
    },
    async authorize({
      account,
      toolkit,
      returnUrl,
      another,
    }): Promise<{ redirectUrl: string; authorizationId: string | null }> {
      const userId = account.vendorUserId;
      const { ours, unreadable } = await configsFor(toolkit);
      if (ours.length === 0) {
        if (unreadable.length > 0) {
          throw new BrokerRefusalError(
            `Composio described ${unreadable.length} of its authorization configs for ${toolkit} in a way this deployment cannot read and none of the rest is one it made, so there is nothing it can show is its own to connect an account against and nobody was sent anywhere. ${VENDOR_SHAPE_REMEDY}`,
            { cause: everyRefusal(unreadable) },
          );
        }
        throw new BrokerRefusalError(
          `This deployment has no authorization config at Composio for ${toolkit}, so there is nothing to connect an account against. An administrator removing the app on ${itsAppPage()} and adding it again creates one.`,
        );
      }
      const config = ours.find((held) => statusOf(held) === "ENABLED");
      if (!config) {
        const unsettled = ours.filter((held) => statusOf(held) !== "DISABLED");
        const left: string[] = [];
        const disabled = ours.length - unsettled.length;
        if (disabled > 0) {
          left.push(
            `Composio calls ${disabled} of this deployment's ${ours.length} authorization configs for ${toolkit} disabled, and an administrator can enable it in Composio's dashboard, or remove the app on ${itsAppPage()} and add it again.`,
          );
        }
        if (unsettled.length > 0) {
          const words = [
            ...new Set(unsettled.map((held) => named(held.status))),
          ];
          const shown = words.slice(0, STATUSES_NAMED);
          const unnamed = words.length - shown.length;
          const said =
            unnamed > 0
              ? `${shown.join(", ")} and ${unnamed} other word${unnamed === 1 ? "" : "s"}`
              : shown.join(", ");
          left.push(
            `Composio describes ${unsettled.length} of this deployment's ${ours.length} authorization configs for ${toolkit} as ${said}, which ${words.length === 1 ? "is" : "are"} neither ENABLED nor DISABLED, so whether a connection begun against one could complete is not something this deployment can tell. ${VENDOR_SHAPE_REMEDY}`,
          );
        }
        if (unreadable.length > 0) {
          left.push(
            `Composio described ${unreadable.length} of its authorization configs for ${toolkit} in a way this deployment cannot read, so whether one of THOSE is a config of this deployment's that Composio calls enabled is outside what either reading settles: reading those rows in Composio's own dashboard is what says whether there is one here to connect against at all. ${VENDOR_SHAPE_REMEDY}`,
          );
        }
        throw new BrokerRefusalError(
          `No authorization config this deployment holds at Composio for ${toolkit} could be shown to be enabled, so no link was made: consent spent against a config that turns out to be disabled attaches nothing and cannot be spent again without sending ${whose(account)} round the loop a second time. ${left.join(" ")}`,
          unreadable.length > 0
            ? { cause: everyRefusal(unreadable) }
            : undefined,
        );
      }
      const request = await askVendor(
        {
          outcome: `this person's connection to ${toolkit} was not begun`,
          app: toolkit,
        },
        () =>
          vendor.connectedAccounts.link(userId, config.id, {
            callbackUrl: returnUrl,
            ...(another ? { allowMultiple: true } : {}),
          }),
      );
      const redirectUrl = request.redirectUrl;
      if (
        redirectUrl !== undefined &&
        redirectUrl !== null &&
        typeof redirectUrl !== "string"
      ) {
        throw new BrokerRefusalError(
          `Composio sent ${sent(redirectUrl)} where the page to send ${whose(account)} to for ${toolkit} belongs, so nobody was sent anywhere. ${VENDOR_SHAPE_REMEDY}`,
        );
      }
      const page = textOf(redirectUrl);
      if (page === null) {
        throw new BrokerRefusalError(
          `Composio began a connection to ${toolkit} but answered with no page to visit, so there is nothing to send ${whose(account)} to. An app that is connected by entering a credential rather than by visiting a page cannot be connected from here.`,
        );
      }
      return { redirectUrl: page, authorizationId: null };
    },
    async isConnected({ account, toolkit }): Promise<boolean> {
      return (
        (
          await accountsFor(account.vendorUserId, toolkit, CONNECTED, {
            enough: (rows) => rows.length > 0,
          })
        ).length > 0
      );
    },
    async revoke({ account, toolkit }): Promise<boolean> {
      const userId = account.vendorUserId;
      const { held, ours, unreadable } = await configsFor(toolkit);
      if (ours.length === 0 && held.length > 0) {
        const alsoUnreadable =
          unreadable.length > 0
            ? ` Composio also described ${unreadable.length} of its ${toolkit} authorization configs in a way this deployment cannot read, so any grant of theirs on one of those is outside the question either reading settles, and renaming the config above is not on its own enough to end everything they hold: reading those rows in Composio's own dashboard is what says whether anything is left.`
            : "";
        throw new BrokerRefusalError(
          `Disconnecting ${toolkit} found none of this deployment's own authorization configs at Composio, and Composio holds ${held.length} for ${toolkit} whose name does not carry ${CONFIG_SUFFIX} — so nothing was withdrawn and ${whose(account)}'s access has not ended, rather than their connection being forgotten here while their grant stands. Nothing here can tell one of ours, renamed in Composio's dashboard, from an operator's own work. If it is this deployment's, ${whose(account)}'s grants on it are live, and renaming it to end with ${CONFIG_SUFFIX} lets disconnecting again withdraw them. If it is an operator's, this deployment granted nothing through it and only that dashboard can end what it holds.${alsoUnreadable}`,
          unreadable.length > 0
            ? { cause: everyRefusal(unreadable) }
            : undefined,
        );
      }
      if (ours.length === 0 && unreadable.length > 0) {
        throw new BrokerRefusalError(
          `Composio described ${unreadable.length} of its authorization configs for ${toolkit} in a way this deployment cannot read and none of the rest is one it made, so whether ${whose(account)} holds a grant on one of this deployment's own could not be told and nothing was withdrawn. Their access has not been shown to end. ${VENDOR_SHAPE_REMEDY}`,
          { cause: everyRefusal(unreadable) },
        );
      }
      if (ours.length === 0) return false;
      const accounts = await accountsFor(userId, toolkit, REVOCABLE, {
        configs: ours.map((config) => config.id),
      });
      const { ids, nameless } = withdrawableAccounts(accounts, toolkit);
      if (ids.length === 0 && nameless.length === 0 && unreadable.length > 0) {
        throw new BrokerRefusalError(
          `Composio described ${unreadable.length} of its authorization configs for ${toolkit} in a way this deployment cannot read, and ${whose(account)} holds no account on any of the ones it could read, so nothing was withdrawn and their access has not been shown to end. Whether they hold a grant on one of THOSE is outside what either reading settles and disconnecting again meets the same answer: reading those rows in Composio's own dashboard is what says whether anything is left. ${VENDOR_SHAPE_REMEDY}`,
          { cause: everyRefusal(unreadable) },
        );
      }
      const refused = await askForEach(ids, async (id) => {
        const answer = await askVendor(
          {
            outcome: `one of this person's ${toolkit} accounts was not withdrawn`,
            app: toolkit,
          },
          () => vendor.connectedAccounts.delete(id, { revoke_on_delete: true }),
        );
        const declined = withdrawalDeclined(answer, toolkit);
        if (declined !== null) throw declined;
      });
      if (refused.length > 0 || nameless.length > 0 || unreadable.length > 0) {
        const accountsHeld = ids.length + nameless.length;
        const left: string[] = [];
        if (refused.length > 0) {
          left.push(
            "Disconnecting again asks only for the accounts that are left.",
          );
        }
        if (nameless.length > 0) {
          left.push(
            `Composio described ${nameless.length} of them with no id at all, so this deployment has no way to name those in a withdrawal and disconnecting again meets them unchanged: removing them in Composio's own dashboard is what ends them.`,
          );
        }
        if (unreadable.length > 0) {
          left.push(
            `Composio also described ${unreadable.length} of its authorization configs for ${toolkit} in a way this deployment cannot read, so any grant of theirs on one of those was never in the question and disconnecting again meets the same answer: reading those configs in Composio's own dashboard is what says whether anything is left.`,
          );
        }
        throw new BrokerRefusalError(
          `Composio withdrew ${ids.length - refused.length} of ${whose(account)}'s ${accountsHeld} accounts for ${toolkit} and their access to it has not been shown to end. ${left.join(" ")}`,
          { cause: everyRefusal([...refused, ...nameless, ...unreadable]) },
        );
      }
      return ids.length > 0;
    },
  } satisfies Pick<
    ComposioBroker,
    | "grantIsLocal"
    | "authorizations"
    | "authProviderOf"
    | "grantsFor"
    | "authorize"
    | "isConnected"
    | "revoke"
  >;
}
