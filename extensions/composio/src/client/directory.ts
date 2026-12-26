import type {
  AuthConfigOutcome,
  BrokerApp,
  ComposioBroker,
} from "../../../../server/src/plugins/broker";
import { BrokerRefusalError } from "../../../../server/src/plugins/connector-types";
import {
  DEPLOYMENT_CLIENT_SCHEME,
  deploymentClientOf,
  deploymentClientVariables,
} from "../../../../server/src/plugins/deployment-clients";
import {
  askVendor,
  everyRefusal,
  sent,
  textOf,
  VENDOR_SHAPE_REMEDY,
} from "../vendor-errors";
import type { ClientContext } from "./context";
import { CONFIG_SUFFIX, copyOf, DIRECTORY_TTL_MS } from "./model";

export function directoryMethods(context: ClientContext) {
  const { vendor, now, configsFor, askForEach, fetchDirectory } = context;
  let heldDirectory: { at: number; apps: Promise<BrokerApp[]> } | null = null;
  return {
    async listApps(): Promise<BrokerApp[]> {
      const held = heldDirectory;
      if (held && now() - held.at < DIRECTORY_TTL_MS) return copyOf(held.apps);
      const entry = { at: now(), apps: fetchDirectory() };
      heldDirectory = entry;
      entry.apps.catch(() => {
        if (heldDirectory === entry) heldDirectory = null;
      });
      return copyOf(entry.apps);
    },
    async ensureAuthConfig({
      toolkit,
      name,
      connection,
    }): Promise<AuthConfigOutcome> {
      if (connection.kind === "no-auth") return "not-needed";
      if (connection.kind === "unsupported") {
        throw new BrokerRefusalError(
          `${toolkit} was not enabled: ${connection.reason}`,
        );
      }
      const { ours, unreadable } = await configsFor(toolkit);
      if (ours.length > 0) return "standing";
      if (unreadable.length > 0) {
        throw new BrokerRefusalError(
          `Composio described ${unreadable.length} of its authorization configs for ${toolkit} in a way this deployment cannot read, so whether one of them is already its own is not something it can tell — and the app was not enabled, rather than a second config being created beside one that may already be there. ${VENDOR_SHAPE_REMEDY}`,
          { cause: everyRefusal(unreadable) },
        );
      }
      const configName = `${name} ${CONFIG_SUFFIX}`;
      const s2s =
        connection.kind === "fields" &&
        connection.authScheme === DEPLOYMENT_CLIENT_SCHEME;
      const client = s2s ? deploymentClientOf(toolkit) : null;
      if (s2s && client === null) {
        const { id, secret } = deploymentClientVariables(toolkit);
        throw new BrokerRefusalError(
          `${toolkit} connects with a server-to-server grant on this deployment's own OAuth client, and this deployment no longer holds one, so no authorization config was created and the app is not enabled. Set ${id} and ${secret} on this deployment and enable it again.`,
        );
      }
      const options =
        connection.kind === "consent"
          ? ({ type: "use_composio_managed_auth", name: configName } as const)
          : ({
              type: "use_custom_auth",
              authScheme:
                connection.kind === "self-registering"
                  ? ("DCR_OAUTH" as const)
                  : connection.authScheme,
              name: configName,
              credentials: client ?? {},
            } as const);
      const created = await askVendor(
        {
          outcome: `the app is not enabled, and whether an authorization config for ${toolkit} now stands at Composio is not something this deployment can tell`,
          app: toolkit,
        },
        () => vendor.authConfigs.create(toolkit, options),
      );
      if (textOf(created?.id) === null) {
        throw new BrokerRefusalError(
          `Composio answered the creation of an authorization config for ${toolkit} with ${sent(created?.id)} where the new config's id belongs, so this deployment cannot show that the config it just asked for exists and the app is not enabled. The request went out and Composio replied to it, so one may well be standing there: enabling ${toolkit} again finds it rather than making a second, because a config whose name ends with ${CONFIG_SUFFIX} is one this deployment claims. ${VENDOR_SHAPE_REMEDY}`,
        );
      }
      return "created";
    },
    async deleteAuthConfig(toolkit): Promise<void> {
      const { held, ours, unreadable } = await configsFor(toolkit);
      if (ours.length === 0 && held.length > 0) {
        const alsoUnreadable =
          unreadable.length > 0
            ? ` Composio also described ${unreadable.length} more of its ${toolkit} authorization configs with no id or no name, so one of those may be this deployment's own under an answer it could not read: until those are read in Composio's own dashboard too, neither reading settles what is standing and the removal does not go through on the strength of the one above alone.`
            : "";
        throw new BrokerRefusalError(
          `Removing ${toolkit} found none of this deployment's own authorization configs at Composio, and Composio holds ${held.length} for ${toolkit} whose name does not carry ${CONFIG_SUFFIX} — so nothing was deleted and the app has not been withdrawn, rather than a config this deployment cannot show is its own being deleted along with every account connected against it. Nothing here can tell one of ours, renamed in Composio's dashboard, from an operator's own work. If it is this deployment's, the grants made against it are still live, and renaming it to end with ${CONFIG_SUFFIX} lets removing the app again withdraw them. If it is an operator's, only taking it out of that dashboard leaves this app with nothing standing, after which the removal goes through.${alsoUnreadable}`,
          unreadable.length > 0
            ? { cause: everyRefusal(unreadable) }
            : undefined,
        );
      }
      if (ours.length === 0 && unreadable.length > 0) {
        throw new BrokerRefusalError(
          `Composio described ${unreadable.length} of its authorization configs for ${toolkit} in a way this deployment cannot read and none of the rest is one it made, so whether any of them is this deployment's own is not something it can tell and nothing was deleted. The app has not been withdrawn, rather than a config this deployment cannot show is its own being deleted along with every account connected against it: reading those rows in Composio's own dashboard is what says whether anything this deployment made is still standing. ${VENDOR_SHAPE_REMEDY}`,
          { cause: everyRefusal(unreadable) },
        );
      }
      const refused = await askForEach(ours, (config) =>
        askVendor(
          {
            outcome: `one of this deployment's authorization configs for ${toolkit} was not removed`,
            app: toolkit,
          },
          () =>
            vendor.authConfigs.delete(config.id, { revoke_on_delete: true }),
        ),
      );
      if (refused.length > 0 || unreadable.length > 0) {
        const removed = ours.length - refused.length;
        const left: string[] = [];
        if (refused.length > 0) {
          left.push("Removing it again asks only for what is left.");
        }
        if (unreadable.length > 0) {
          left.push(
            `Composio described ${unreadable.length} more of its ${toolkit} authorization configs with no id or no name, so nothing here can tell whether one of those is this deployment's own under an answer it could not read: reading them in Composio's own dashboard is what says whether anything this deployment made is still standing.`,
          );
        }
        throw new BrokerRefusalError(
          `Composio removed ${removed} of this deployment's ${ours.length} authorization configs for ${toolkit} and the app has not been fully withdrawn. ${left.join(" ")}`,
          { cause: everyRefusal([...refused, ...unreadable]) },
        );
      }
    },
  } satisfies Pick<
    ComposioBroker,
    "listApps" | "ensureAuthConfig" | "deleteAuthConfig"
  >;
}
