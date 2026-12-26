import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import { brokeredAccounts, mcpServers } from "../../db/schema";
import { toolkitOfFor } from "../access";
import { BrokerUnconfiguredError } from "../broker";
import { type AccountRef, filedUnderPerson } from "../shared-accounts";
import {
  accountBook,
  type BrokeredAccountRecord,
  type BrokeredAccountRow,
  type PersonAccount,
  type PinnedAccount,
  recordsOf,
} from "./accounts-book";
import type { StoreContext } from "./context";

export { accountBook, type BrokeredAccountRecord, type PinnedAccount };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AccountsRepo {
  readonly book: ReturnType<typeof accountBook>;

  constructor(private readonly ctx: StoreContext) {
    this.book = accountBook(ctx);
  }

  async syncBrokeredAccounts(input: {
    toolkit: string;
    account: AccountRef;
  }): Promise<BrokeredAccountRecord[]> {
    return this.book.sync(input);
  }

  async accountChoicesFor(
    userId: string,
    toolkits: string[],
  ): Promise<Map<string, BrokeredAccountRecord[]>> {
    const choices = new Map<string, BrokeredAccountRecord[]>();
    if (!userId || toolkits.length === 0) return choices;
    const rows = await this.ctx.database
      .select()
      .from(brokeredAccounts)
      .where(
        and(
          eq(brokeredAccounts.provider, this.ctx.brokerProvider),
          eq(brokeredAccounts.userId, userId),
          inArray(brokeredAccounts.app, [...new Set(toolkits)]),
        ),
      )
      .orderBy(asc(brokeredAccounts.createdAt));
    const byApp = new Map<string, BrokeredAccountRow[]>();
    for (const row of rows) {
      byApp.set(row.app, [...(byApp.get(row.app) ?? []), row]);
    }
    for (const [app, held] of byApp) choices.set(app, recordsOf(held));
    return choices;
  }

  async accountChoicesForServers(
    userId: string,
    serverIds: string[],
  ): Promise<Map<string, { title: string; choices: BrokeredAccountRecord[] }>> {
    const answer = new Map<
      string,
      { title: string; choices: BrokeredAccountRecord[] }
    >();
    if (!userId || serverIds.length === 0) return answer;
    const servers = await this.ctx.database
      .select({
        id: mcpServers.id,
        title: mcpServers.title,
        url: mcpServers.url,
        accountMode: mcpServers.accountMode,
      })
      .from(mcpServers)
      .where(
        and(
          inArray(mcpServers.id, [...new Set(serverIds)]),
          eq(mcpServers.provenance, this.ctx.brokerProvider),
        ),
      );
    const apps = new Map<string, { id: string; title: string }[]>();
    for (const server of servers) {
      if (server.accountMode === "shared") continue;
      const app = toolkitOfFor(this.ctx.brokerProvider, server.url);
      if (!app) continue;
      apps.set(app, [
        ...(apps.get(app) ?? []),
        { id: server.id, title: server.title },
      ]);
    }
    if (apps.size === 0) return answer;
    const rows = await this.ctx.database
      .select()
      .from(brokeredAccounts)
      .where(
        and(
          eq(brokeredAccounts.provider, this.ctx.brokerProvider),
          eq(brokeredAccounts.userId, userId),
          inArray(brokeredAccounts.app, [...apps.keys()]),
        ),
      );
    const byApp = new Map<string, BrokeredAccountRow[]>();
    for (const row of rows) {
      byApp.set(row.app, [...(byApp.get(row.app) ?? []), row]);
    }
    for (const [app, held] of byApp) {
      const choices = recordsOf(held);
      for (const server of apps.get(app) ?? []) {
        answer.set(server.id, { title: server.title, choices });
      }
    }
    return answer;
  }

  async setDefaultBrokeredAccount(input: {
    toolkit: string;
    userId: string;
    id: string;
  }): Promise<boolean> {
    if (!UUID.test(input.id)) return false;
    return this.ctx.database.transaction(async (transaction) => {
      const mine = and(
        eq(brokeredAccounts.provider, this.ctx.brokerProvider),
        eq(brokeredAccounts.app, input.toolkit),
        eq(brokeredAccounts.userId, input.userId),
      );
      const [row] = await transaction
        .select({ id: brokeredAccounts.id })
        .from(brokeredAccounts)
        .where(and(mine, eq(brokeredAccounts.id, input.id)));
      if (!row) return false;
      await transaction
        .update(brokeredAccounts)
        .set({ isDefault: false })
        .where(and(mine, sql`${brokeredAccounts.isDefault}`));
      await transaction
        .update(brokeredAccounts)
        .set({ isDefault: true })
        .where(eq(brokeredAccounts.id, row.id));
      return true;
    });
  }

  async disconnectBrokeredAccount(input: {
    toolkit: string;
    account: PersonAccount;
    id: string;
    by: string;
  }): Promise<{ only: true } | { remaining: number } | null> {
    const { broker, brokerProvider, database, auditStore } = this.ctx;
    if (!broker) throw new BrokerUnconfiguredError(brokerProvider, "person");
    const rows = (
      await this.book.rowsFor(input.toolkit, input.account.userId)
    ).filter((row) =>
      filedUnderPerson(row.vendorUserId, input.account.vendorUserId),
    );
    const row = rows.find((candidate) => candidate.id === input.id);
    if (!row) return null;
    if (rows.length === 1) return { only: true };
    if (row.accountId !== "") await broker.revokeAccount(row.accountId);
    else {
      await broker.revoke({
        account: { ...input.account, vendorUserId: row.vendorUserId },
        toolkit: input.toolkit,
      });
    }
    await database
      .delete(brokeredAccounts)
      .where(eq(brokeredAccounts.id, row.id));
    await this.book.settleDefault(input.toolkit, input.account.userId);
    const remaining = rows.length - 1;
    await recordAuditEvent(auditStore, {
      eventType: "mcp.account_disconnected",
      targetType: "mcp_server",
      targetId: input.toolkit,
      payload: {
        actor: input.by,
        server: input.toolkit,
        owner: input.account.userId,
        reason: "self",
        vendorRevocationRequested: true,
        scope: "one_account",
        remaining,
      },
    });
    return { remaining };
  }

  async forgetBrokeredAccounts(input: {
    toolkit: string;
    userId: string;
  }): Promise<void> {
    await this.ctx.database
      .delete(brokeredAccounts)
      .where(
        and(
          eq(brokeredAccounts.provider, this.ctx.brokerProvider),
          eq(brokeredAccounts.app, input.toolkit),
          eq(brokeredAccounts.userId, input.userId),
        ),
      );
  }
}
