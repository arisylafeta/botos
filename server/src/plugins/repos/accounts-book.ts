import { and, eq, inArray } from "drizzle-orm";
import { brokeredAccounts } from "../../db/schema";
import { type AccountRef, filedUnderPerson } from "../shared-accounts";
import type { StoreContext } from "./context";
import { PluginRefusedError } from "./types";

export type BrokeredAccountRecord = {
  id: string;
  identity: string | null;
  label: string;
  isDefault: boolean;
  connectedAt: string | null;
};

export type PinnedAccount = {
  vendorUserId: string;
  accountId: string | null;
  label: string;
  among: number;
};

export type PersonAccount = Extract<AccountRef, { holder: "person" }>;
export type BrokeredAccountRow = typeof brokeredAccounts.$inferSelect;

const isoDate = (value: Date | null): string | null =>
  value ? value.toISOString() : null;

const ordered = (rows: BrokeredAccountRow[]): BrokeredAccountRow[] =>
  [...rows].sort((left, right) => {
    const a = left.connectedAt?.getTime() ?? Number.POSITIVE_INFINITY;
    const b = right.connectedAt?.getTime() ?? Number.POSITIVE_INFINITY;
    if (a !== b) return a < b ? -1 : 1;
    if (left.vendorUserId.length !== right.vendorUserId.length) {
      return left.vendorUserId.length - right.vendorUserId.length;
    }
    return left.createdAt.getTime() - right.createdAt.getTime();
  });

export function recordsOf(rows: BrokeredAccountRow[]): BrokeredAccountRecord[] {
  return ordered(rows).map((row, index) => ({
    id: row.id,
    identity: row.identity,
    label: row.identity ?? `account ${index + 1}`,
    isDefault: row.isDefault,
    connectedAt: isoDate(row.connectedAt),
  }));
}

const isUniqueViolation = (error: unknown): boolean => {
  const code =
    (error as { code?: unknown })?.code ??
    (error as { cause?: { code?: unknown } })?.cause?.code;
  return code === "23505";
};

export function accountBook(context: StoreContext) {
  const { database, broker, brokerProvider } = context;

  const rowsFor = (toolkit: string, userId: string) =>
    database
      .select()
      .from(brokeredAccounts)
      .where(
        and(
          eq(brokeredAccounts.provider, brokerProvider),
          eq(brokeredAccounts.app, toolkit),
          eq(brokeredAccounts.userId, userId),
        ),
      );

  const settleDefault = async (toolkit: string, userId: string) => {
    const rows = ordered(await rowsFor(toolkit, userId));
    if (rows.length === 0 || rows.some((row) => row.isDefault)) return;
    try {
      await database
        .update(brokeredAccounts)
        .set({ isDefault: true })
        .where(eq(brokeredAccounts.id, rows[0]?.id ?? ""));
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  };

  async function sync(input: {
    toolkit: string;
    account: AccountRef;
  }): Promise<BrokeredAccountRecord[]> {
    const { toolkit, account } = input;
    if (account.holder !== "person") return [];
    if (!broker?.accountsOf) {
      return recordsOf(await rowsFor(toolkit, account.userId));
    }
    const held = await rowsFor(toolkit, account.userId);
    const filedUnderIds = [
      ...new Set([
        account.vendorUserId,
        ...held
          .map((row) => row.vendorUserId)
          .filter((id) => filedUnderPerson(id, account.vendorUserId)),
      ]),
    ];
    const listed: {
      vendorUserId: string;
      accountId: string;
      identity: string | null;
      connectedAt: Date | null;
    }[] = [];
    for (const vendorUserId of filedUnderIds) {
      for (const found of await broker.accountsOf({
        account: { ...account, vendorUserId },
        toolkit,
      })) {
        listed.push({
          vendorUserId,
          accountId: found.accountId ?? "",
          identity: found.identity,
          connectedAt: found.connectedAt ? new Date(found.connectedAt) : null,
        });
      }
    }
    const key = (row: { vendorUserId: string; accountId: string }) =>
      `${row.vendorUserId}\u0000${row.accountId}`;
    const keep = new Set(listed.map(key));
    const gone = held.filter((row) => !keep.has(key(row)));
    if (gone.length > 0) {
      await database.delete(brokeredAccounts).where(
        inArray(
          brokeredAccounts.id,
          gone.map((row) => row.id),
        ),
      );
    }
    for (const found of listed) {
      await database
        .insert(brokeredAccounts)
        .values({
          provider: brokerProvider,
          app: toolkit,
          userId: account.userId,
          vendorUserId: found.vendorUserId,
          accountId: found.accountId,
          identity: found.identity,
          connectedAt: found.connectedAt,
        })
        .onConflictDoUpdate({
          target: [
            brokeredAccounts.provider,
            brokeredAccounts.app,
            brokeredAccounts.userId,
            brokeredAccounts.vendorUserId,
            brokeredAccounts.accountId,
          ],
          set: { identity: found.identity, connectedAt: found.connectedAt },
        });
    }
    await settleDefault(toolkit, account.userId);
    return recordsOf(await rowsFor(toolkit, account.userId));
  }

  async function pick(input: {
    toolkit: string;
    title: string;
    account: PersonAccount;
    named: unknown;
  }): Promise<PinnedAccount | null> {
    const { toolkit, title, account, named } = input;
    let rows = ordered(await rowsFor(toolkit, account.userId)).filter((row) =>
      filedUnderPerson(row.vendorUserId, account.vendorUserId),
    );
    const pinned = (row: BrokeredAccountRow, label: string): PinnedAccount => ({
      vendorUserId: row.vendorUserId,
      accountId: row.accountId === "" ? null : row.accountId,
      label,
      among: rows.length,
    });
    if (named === undefined || named === null || named === "") {
      const records = recordsOf(rows);
      const chosen = records.find((record) => record.isDefault) ?? records[0];
      const row =
        chosen && rows.find((candidate) => candidate.id === chosen.id);
      return row && chosen ? pinned(row, chosen.label) : null;
    }
    const wanted =
      typeof named === "string" ? named.trim().toLowerCase() : null;
    const find = () => {
      const records = recordsOf(rows);
      const match = records.find(
        (record) =>
          record.label.toLowerCase() === wanted ||
          (record.identity !== null &&
            record.identity.toLowerCase() === wanted),
      );
      const row = match && rows.find((candidate) => candidate.id === match.id);
      return { records, match, row };
    };
    let found = find();
    if (!found.row && rows.length === 0 && wanted !== null) {
      await sync({ toolkit, account }).catch(() => []);
      rows = ordered(await rowsFor(toolkit, account.userId)).filter((row) =>
        filedUnderPerson(row.vendorUserId, account.vendorUserId),
      );
      found = find();
    }
    if (found.row && found.match) return pinned(found.row, found.match.label);
    const yours = found.records.map((record) => record.label);
    throw new PluginRefusedError(
      yours.length > 0
        ? `That isn't one of your ${title} accounts, so nothing was done. Use one of: ${yours.join(", ")}.`
        : `You have no ${title} accounts to choose from, so nothing was done. Leave the account out to use the one you connected.`,
      null,
    );
  }

  return { rowsFor, sync, pick, settleDefault };
}
