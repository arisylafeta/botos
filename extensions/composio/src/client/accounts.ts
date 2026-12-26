import type {
  BrokerAccount,
  ComposioBroker,
} from "../../../../server/src/plugins/broker";
import { BrokerRefusalError } from "../../../../server/src/plugins/connector-types";
import { askVendor, sent, textOf, VENDOR_SHAPE_REMEDY } from "../vendor-errors";
import type { AccountRow } from "../vendor-parse";
import type { ClientContext } from "./context";
import { CONNECTED } from "./model";

function displayNameOf(row: AccountRow): string | null {
  const named = (value: unknown): string | null =>
    value && typeof value === "object" && "displayName" in value
      ? textOf((value as { displayName?: unknown }).displayName)
      : null;
  const state = (row as { state?: unknown }).state;
  const val =
    state && typeof state === "object"
      ? (state as { val?: unknown }).val
      : undefined;
  return named(row.data) ?? named(val);
}

function connectedAtOf(row: AccountRow): string | null {
  const shaped = row as { createdAt?: unknown; created_at?: unknown };
  const when = textOf(shaped.createdAt) ?? textOf(shaped.created_at);
  return when !== null && !Number.isNaN(Date.parse(when)) ? when : null;
}

export function accountMethods(context: ClientContext) {
  const { vendor, accountsFor } = context;
  return {
    async revokeAccount(accountId): Promise<void> {
      const answer = await askVendor(
        {
          outcome:
            "the one account this call was handed was not withdrawn and may be standing at Composio",
          app: null,
        },
        () =>
          vendor.connectedAccounts.delete(accountId, {
            revoke_on_delete: true,
          }),
      );
      if (answer === null || answer === undefined) return;
      if (typeof answer !== "object" || Array.isArray(answer)) {
        throw new BrokerRefusalError(
          `Composio sent ${sent(answer)} where its reply to the withdrawal of the account this connection just made belongs, so there is no field in it saying whether the account was deleted at all. This deployment cannot tell a withdrawal that happened from one that did not, so the account is reported as still standing and the credential behind it as not withdrawn. ${VENDOR_SHAPE_REMEDY}`,
        );
      }
      const verdict = (answer as { success?: unknown }).success;
      if (verdict === true) return;
      if (verdict === false) {
        throw new BrokerRefusalError(
          "Composio answered the withdrawal of the account this connection just made with success: false, so it did not delete the account and started no revocation of the credential behind it. That account is still standing at Composio and the credential behind it is still live there.",
        );
      }
      throw new BrokerRefusalError(
        `Composio sent ${sent(verdict)} where its verdict on the withdrawal of the account this connection just made belongs, and that field is the only thing in the reply that says whether the account was deleted at all. This deployment cannot tell a withdrawal that happened from one that did not, so the account is reported as still standing and the credential behind it as not withdrawn. ${VENDOR_SHAPE_REMEDY}`,
      );
    },
    async accountName({ account, toolkit }) {
      const rows = await accountsFor(account.vendorUserId, toolkit, CONNECTED, {
        enough: (found) => found.length > 0,
      });
      for (const row of rows) {
        const data = row.data;
        if (data && typeof data === "object" && "displayName" in data) {
          const name = textOf((data as { displayName?: unknown }).displayName);
          if (name) return name;
        }
      }
      return null;
    },
    async accountsOf({ account, toolkit }) {
      const rows = await accountsFor(account.vendorUserId, toolkit, CONNECTED);
      const listed = new Map<string, BrokerAccount>();
      for (const row of rows) {
        const id = textOf(row.id);
        if (id === null || listed.has(id)) continue;
        listed.set(id, {
          accountId: id,
          identity: displayNameOf(row),
          connectedAt: connectedAtOf(row),
        });
      }
      return [...listed.values()].sort((left, right) =>
        (left.connectedAt ?? "") < (right.connectedAt ?? "")
          ? -1
          : (left.connectedAt ?? "") > (right.connectedAt ?? "")
            ? 1
            : 0,
      );
    },
  } satisfies Pick<
    ComposioBroker,
    "revokeAccount" | "accountName" | "accountsOf"
  >;
}
