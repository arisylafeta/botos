import { itsAppPage } from "../../../../server/src/edition";
import type {
  BrokerField,
  ComposioBroker,
} from "../../../../server/src/plugins/broker";
import {
  BrokerRefusalError,
  flagOf,
} from "../../../../server/src/plugins/connector-types";
import { DEPLOYMENT_CLIENT_SCHEME } from "../../../../server/src/plugins/deployment-clients";
import { vendorSentence } from "../transport-schema";
import {
  askVendor,
  named,
  sent,
  textOf,
  unreadableForm,
  VENDOR_SHAPE_REMEDY,
} from "../vendor-errors";
import { statusOf } from "../vendor-parse";
import type { ClientContext } from "./context";
import { STATUSES_NAMED } from "./model";

export function fieldMethods(context: ClientContext) {
  const { vendor, configsFor } = context;
  return {
    async connectionFields({ toolkit, authScheme }): Promise<BrokerField[]> {
      const detail = await askVendor(
        {
          outcome: `what ${toolkit} asks for could not be read, so there is nothing to show`,
          app: toolkit,
        },
        () => vendor.toolkits.retrieve(toolkit),
      );
      if (
        typeof detail !== "object" ||
        detail === null ||
        Array.isArray(detail)
      ) {
        throw unreadableForm(
          detail,
          `Composio's own description of ${toolkit}`,
        );
      }
      const listed = detail.auth_config_details ?? [];
      if (!Array.isArray(listed)) {
        throw unreadableForm(
          detail.auth_config_details,
          `the connection modes ${toolkit} publishes`,
        );
      }
      const unreadableModes: unknown[] = [];
      let mode: { mode?: unknown; fields?: unknown } | undefined;
      for (const [index, candidate] of listed.entries()) {
        if (candidate === undefined || candidate === null) continue;
        if (typeof candidate !== "object" || Array.isArray(candidate)) {
          unreadableModes.push({ index, candidate });
          continue;
        }
        const entry = candidate as { mode?: unknown; fields?: unknown };
        if (textOf(entry.mode) === null) {
          unreadableModes.push({ index, candidate });
          continue;
        }
        if (textOf(entry.mode) === authScheme) {
          mode = entry;
          break;
        }
      }
      if (mode === undefined && unreadableModes.length > 0) {
        throw unreadableForm(
          unreadableModes[0],
          `${unreadableModes.length} of the ways of connecting ${toolkit}, one of which may be the ${authScheme} one`,
        );
      }
      if (mode === undefined || mode === null) {
        throw new BrokerRefusalError(
          `Composio no longer publishes a ${authScheme} connection for ${toolkit}, and ${toolkit}'s authorization config here was created as ${authScheme}, so there is nothing to ask this person for — and an empty form is a box they cannot fill in and a connection carrying no credential at all. An administrator removing the app on ${itsAppPage()} and adding it again is what records the scheme Composio publishes for it now.`,
        );
      }
      const asked = mode.fields ?? {};
      if (typeof asked !== "object" || asked === null || Array.isArray(asked)) {
        throw unreadableForm(
          mode.fields,
          `the fields ${toolkit}'s ${authScheme} connection publishes`,
        );
      }
      const initiation =
        (asked as { connected_account_initiation?: unknown })
          .connected_account_initiation ?? {};
      if (
        typeof initiation !== "object" ||
        initiation === null ||
        Array.isArray(initiation)
      ) {
        throw unreadableForm(
          (asked as { connected_account_initiation?: unknown })
            .connected_account_initiation,
          `what ${toolkit} asks for when a connection to it is made`,
        );
      }
      const published = initiation as {
        required?: unknown;
        optional?: unknown;
      };
      const rowsOf = (value: unknown, which: "required" | "optional") => {
        const asRows = value ?? [];
        if (!Array.isArray(asRows)) {
          throw unreadableForm(
            value,
            `the ${which} fields ${toolkit} asks a person to fill in`,
          );
        }
        return asRows;
      };
      const rows = [
        ...rowsOf(published.required, "required"),
        ...rowsOf(published.optional, "optional"),
      ];
      const drawn = rows
        .filter((row, index) => {
          if (typeof row !== "object" || row === null || Array.isArray(row)) {
            throw unreadableForm(
              row,
              `field ${index + 1} of what ${toolkit}'s ${authScheme} connection asks a person to fill in`,
            );
          }
          const visible = flagOf(row?.user_visible, true);
          if (visible === null) {
            throw new BrokerRefusalError(
              `${toolkit} describes ${textOf(row?.displayName) ?? textOf(row?.name) ?? "one of the values it asks for"} with ${sent(row?.user_visible)} where the flag saying whether that field is shown to the person filling the form in belongs. A field Composio hides is one Composio fills in itself, so a flag this deployment cannot read is the difference between a form and a form with a box nobody can answer. ${VENDOR_SHAPE_REMEDY}`,
            );
          }
          return visible;
        })
        .map((row) => {
          const name = textOf(row?.name);
          if (textOf(row?.type) !== "string" || name === null) {
            throw new BrokerRefusalError(
              `${toolkit} asks for ${textOf(row?.displayName) ?? "a value"} as ${sent(row?.type)} under the name ${sent(row?.name)}, which cannot be filled in here: a box this deployment can draw is a string, and a box whose answer can be sent back has a name. Connecting this app is not something this deployment can offer yet.`,
            );
          }
          if (name === "status") {
            throw new BrokerRefusalError(
              `${toolkit} publishes a field called ${name}, which is the word this deployment uses to tell Composio what state a connection is being created in, so a value typed into it either overwrites that word or is never sent at all. Neither is a box worth drawing. ${VENDOR_SHAPE_REMEDY}`,
            );
          }
          const suggested = textOf(row.default);
          const required = flagOf(row.required, false);
          if (required === null) {
            throw new BrokerRefusalError(
              `${toolkit} describes ${name} with ${sent(row.required)} where the flag saying whether that field has to be filled in belongs. Read as a no — which is what a value this deployment cannot read would otherwise become — a field ${toolkit} requires is drawn as one a person may leave blank, and what they submit is an account Composio accepts with the credential missing out of it. ${VENDOR_SHAPE_REMEDY}`,
            );
          }
          const secret = flagOf(row.is_secret, false);
          if (secret === null) {
            throw new BrokerRefusalError(
              `${toolkit} describes ${name} with ${sent(row.is_secret)} where the flag saying whether that field holds a secret belongs. Read as a no, the box is drawn as ordinary text, so whatever goes in it — a key, a token — is typed in plain sight and left on the screen. ${VENDOR_SHAPE_REMEDY}`,
            );
          }
          return {
            name,
            label: textOf(row.displayName) ?? name,
            help: textOf(row.description) ?? "",
            required,
            secret,
            ...(suggested === null ? {} : { default: suggested }),
          };
        });
      const drawnNames = new Set<string>();
      return drawn.filter((field) => {
        if (drawnNames.has(field.name)) return false;
        drawnNames.add(field.name);
        return true;
      });
    },
    async connectionGuideUrl({ toolkit, authScheme }): Promise<string | null> {
      const detail = await askVendor(
        {
          outcome: `where to get ${toolkit}'s key could not be read`,
          app: toolkit,
        },
        () => vendor.toolkits.retrieve(toolkit),
      );
      if (typeof detail !== "object" || detail === null) return null;
      const modes = Array.isArray(detail.auth_config_details)
        ? detail.auth_config_details
        : [];
      const mode = modes.find(
        (entry: unknown) =>
          typeof entry === "object" &&
          entry !== null &&
          textOf((entry as { mode?: unknown }).mode) === authScheme,
      ) as { auth_hint_url?: unknown } | undefined;
      return (
        textOf(mode?.auth_hint_url) ?? textOf(detail.auth_guide_url) ?? null
      );
    },
    async connectWithFields({
      account,
      toolkit,
      authScheme,
      values,
    }): Promise<{ accountId: string }> {
      const userId = account.vendorUserId;
      const { ours, unreadable } = await configsFor(toolkit);
      if (ours.length === 0) {
        if (unreadable.length > 0) {
          throw new BrokerRefusalError(
            `Composio described ${unreadable.length} of its authorization configs for ${toolkit} in a way this deployment cannot read and none of the rest is one it made, so there is nothing it can show is its own to connect an account against and what was typed into the form was not sent anywhere. ${VENDOR_SHAPE_REMEDY}`,
          );
        }
        throw new BrokerRefusalError(
          `This deployment has no authorization config at Composio for ${toolkit}, so there is nothing to connect an account against and nothing was sent. An administrator removing the app on ${itsAppPage()} and adding it again creates one.`,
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
            `Composio describes ${unsettled.length} of this deployment's ${ours.length} authorization configs for ${toolkit} as ${said}, which ${words.length === 1 ? "is" : "are"} neither ENABLED nor DISABLED, so whether an account connected against one could work is not something this deployment can tell. ${VENDOR_SHAPE_REMEDY}`,
          );
        }
        if (unreadable.length > 0) {
          left.push(
            `Composio described ${unreadable.length} of its authorization configs for ${toolkit} in a way this deployment cannot read, so whether one of THOSE is a config of this deployment's that Composio calls enabled is outside what either reading settles: reading those rows in Composio's own dashboard is what says whether there is one here to connect against at all. ${VENDOR_SHAPE_REMEDY}`,
          );
        }
        throw new BrokerRefusalError(
          `No authorization config this deployment holds at Composio for ${toolkit} could be shown to be enabled, so nothing was sent and what was typed into the form did not leave this deployment. ${left.join(" ")}`,
        );
      }
      let created: { id?: unknown };
      try {
        created = await vendor.connectedAccounts.create({
          auth_config: { id: config.id },
          connection: {
            user_id: userId,
            state: {
              authScheme,
              val:
                authScheme === DEPLOYMENT_CLIENT_SCHEME
                  ? Object.fromEntries(
                      Object.entries(values).filter(
                        ([name]) => name !== "status",
                      ),
                    )
                  : { ...values, status: "ACTIVE" },
            },
          },
        });
      } catch (error) {
        const said = vendorSentence(error);
        throw new BrokerRefusalError(
          said === null
            ? `Composio did not accept the connection to ${toolkit} and said nothing this deployment can pass on. The failure arrived through this deployment's @composio/core with no sentence of Composio's on it, which is what an outage, a cancelled request and a reply the package could not read all look like from here — and the failure itself was dropped rather than recorded, because on this one call the object carrying it also carries what was typed into the form. Nothing was attached. Composio's own dashboard logs the attempt, and asking again is what settles whether the request ever landed.`
            : `${toolkit} didn't accept what you entered: ${said} Nothing was connected. Check what you entered and try again.`,
        );
      }
      const accountId = textOf(created?.id);
      if (accountId === null) {
        throw new BrokerRefusalError(
          `Composio answered the connection to ${toolkit} with no account id, so this deployment cannot name the account it just asked for and cannot take it back. An account may be standing at Composio over this: ${toolkit} in Composio's own dashboard is where it can be seen and removed. ${VENDOR_SHAPE_REMEDY}`,
        );
      }
      return { accountId };
    },
  } satisfies Required<
    Pick<
      ComposioBroker,
      "connectionFields" | "connectionGuideUrl" | "connectWithFields"
    >
  >;
}
