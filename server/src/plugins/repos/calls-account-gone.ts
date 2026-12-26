import { connectAppRefusal } from "@openbot/shared/connect-prompt";
import { and, eq } from "drizzle-orm";
import { brokeredAccounts, brokeredConnections } from "../../db/schema";
import type { ServerAccess } from "../access";
import type { AccountMode } from "../shared-accounts";
import { withVendorDeadline } from "../vendor-deadline";
import type { AccountsRepo, PinnedAccount } from "./accounts-repo";
import type { StoreContext } from "./context";
import { PluginRefusedError } from "./types";

export async function handleDisconnectedCallAccount(
  ctx: StoreContext,
  accountsRepo: AccountsRepo,
  input: {
    row: { id: string; title: string };
    access: ServerAccess;
    refused: "account" | "action";
    reachedVendorAs: string | undefined;
    gatedMode: AccountMode | null;
    pinned: PinnedAccount | null;
    opensAs: string;
    actorId: string;
    credentialActorId?: string;
  },
): Promise<never> {
  const { database, broker, brokerProvider } = ctx;
  const {
    row,
    access,
    refused,
    reachedVendorAs,
    gatedMode,
    pinned,
    opensAs,
    actorId,
    credentialActorId,
  } = input;

  const toolkit = access.toolkit;
  const gone =
    refused === "account" ||
    (broker !== undefined &&
      broker !== null &&
      toolkit !== null &&
      toolkit !== undefined &&
      reachedVendorAs !== undefined &&
      (await withVendorDeadline(() =>
        broker.isConnected({
          account:
            gatedMode === "shared"
              ? { holder: "deployment", vendorUserId: reachedVendorAs }
              : {
                  holder: "person",
                  userId: credentialActorId ?? actorId,
                  vendorUserId: reachedVendorAs,
                },
          toolkit,
        }),
      ).catch(() => true)) === false);

  let othersRemain = false;
  if (gone && pinned && access.toolkit && gatedMode !== "shared") {
    const held = await accountsRepo.book.rowsFor(access.toolkit, opensAs);
    const ended = held.find(
      (candidate) =>
        candidate.vendorUserId === pinned.vendorUserId &&
        candidate.accountId === (pinned.accountId ?? ""),
    );
    othersRemain = held.length > 1 && ended !== undefined;
    if (othersRemain && ended) {
      await database
        .delete(brokeredAccounts)
        .where(eq(brokeredAccounts.id, ended.id));
      await accountsRepo.book.settleDefault(access.toolkit, opensAs);
    }
  }
  if (
    gone &&
    !othersRemain &&
    access.credential === "brokered" &&
    access.toolkit
  ) {
    await database
      .delete(brokeredConnections)
      .where(
        gatedMode === "shared"
          ? and(
              eq(brokeredConnections.provider, brokerProvider),
              eq(brokeredConnections.app, access.toolkit),
              eq(brokeredConnections.holder, "deployment"),
            )
          : and(
              eq(brokeredConnections.provider, brokerProvider),
              eq(brokeredConnections.app, access.toolkit),
              eq(brokeredConnections.holder, "person"),
              eq(brokeredConnections.userId, credentialActorId ?? actorId),
            ),
      );
  }
  throw new PluginRefusedError(
    connectAppRefusal({
      serverId: row.id,
      title: row.title,
      message: gone
        ? gatedMode === "shared"
          ? `The shared ${row.title} account is no longer connected, so this wasn't done. Ask an admin to reconnect it.`
          : othersRemain && pinned
            ? `Your ${row.title} account ${pinned.label} is no longer connected, so this wasn't done. Reconnect it, or ask again with another account.`
            : `Your ${row.title} account is no longer connected, so this wasn't done. Reconnect it and ask again.`
        : gatedMode === "shared"
          ? `The shared ${row.title} account doesn't allow this yet, so this wasn't done. Ask an admin to reconnect it.`
          : `Your ${row.title} account doesn't allow this yet, so this wasn't done. Reconnect it and ask again.`,
      reason: gatedMode === "shared" ? "shared" : "reconnect",
      at: new Date().toISOString(),
    }),
    null,
  );
}
