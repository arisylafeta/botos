import { and, asc, eq, inArray } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  brokeredAccounts,
  brokeredConnections,
  credentials as credentialRows,
  mcpUserCredentials,
} from "../../db/schema";
import { BrokerUnconfiguredError } from "../broker";
import { type AccountRef, filedUnderPerson } from "../shared-accounts";
import type { StoreContext } from "./context";

export class BrokerRetireRepo {
  constructor(private readonly ctx: StoreContext) {}

  async disconnectBrokered(input: {
    toolkit: string;
    account: AccountRef;
    by: string;
    reason: "self" | "person_removed" | "admin" | "mode_switched";
  }): Promise<{ vendorRevocationRequested: boolean }> {
    const {
      database,
      auditStore,
      broker,
      brokerProvider,
      accountRow,
      resolveSiblings,
      vendorRevocationClaim,
      clearEndedSiblings,
    } = this.ctx;
    if (!broker) throw new BrokerUnconfiguredError(brokerProvider, "person");
    const { siblings, unanswered } = await resolveSiblings({
      toolkit: input.toolkit,
      account: input.account,
    });
    const claim = await vendorRevocationClaim(input.toolkit);
    const ended = await broker.revoke({
      account: input.account,
      toolkit: input.toolkit,
    });
    if (input.account.holder === "person") {
      const person = input.account;
      const further = await database
        .select({ vendorUserId: brokeredAccounts.vendorUserId })
        .from(brokeredAccounts)
        .where(
          and(
            eq(brokeredAccounts.provider, brokerProvider),
            eq(brokeredAccounts.app, input.toolkit),
            eq(brokeredAccounts.userId, person.userId),
          ),
        );
      for (const vendorUserId of new Set(
        further
          .map((row) => row.vendorUserId)
          .filter(
            (id) =>
              id !== person.vendorUserId &&
              filedUnderPerson(id, person.vendorUserId),
          ),
      )) {
        await broker.revoke({
          account: { ...person, vendorUserId },
          toolkit: input.toolkit,
        });
      }
      await database
        .delete(brokeredAccounts)
        .where(
          and(
            eq(brokeredAccounts.provider, brokerProvider),
            eq(brokeredAccounts.app, input.toolkit),
            eq(brokeredAccounts.userId, person.userId),
          ),
        );
    }
    const asked = claim(ended);
    const [deleted] = await database
      .delete(brokeredConnections)
      .where(accountRow(input.toolkit, input.account))
      .returning({ app: brokeredConnections.app });
    if (deleted || ended) {
      await recordAuditEvent(auditStore, {
        eventType: "mcp.account_disconnected",
        targetType: "mcp_server",
        targetId: input.toolkit,
        payload: {
          actor: input.by,
          server: input.toolkit,
          owner:
            input.account.holder === "person"
              ? input.account.userId
              : "deployment",
          reason: input.reason,
          ...asked,
          unansweredSiblings: unanswered,
        },
      });
    }
    await clearEndedSiblings({
      siblings,
      account: input.account,
      endedWith: input.toolkit,
      revoked: ended,
      unanswered,
      by: input.by,
      reason: input.reason,
    });
    return asked;
  }

  async clearWithdrawnAccount(input: {
    toolkit: string;
    account: AccountRef;
    siblings: string[];
    unanswered: number;
    by: string;
    reason: "context_changed";
  }): Promise<{ cleared: string[] }> {
    const {
      database,
      auditStore,
      accountRow,
      consentRevokeReaches,
      clearEndedSiblings,
    } = this.ctx;
    const cleared: string[] = [];
    if (await consentRevokeReaches(input.toolkit)) {
      const [deleted] = await database
        .delete(brokeredConnections)
        .where(accountRow(input.toolkit, input.account))
        .returning({ app: brokeredConnections.app });
      if (deleted) {
        cleared.push(input.toolkit);
        await recordAuditEvent(auditStore, {
          eventType: "mcp.account_disconnected",
          targetType: "mcp_server",
          targetId: input.toolkit,
          payload: {
            actor: input.by,
            server: input.toolkit,
            owner:
              input.account.holder === "person"
                ? input.account.userId
                : "deployment",
            reason: input.reason,
            vendorRevocationRequested: true,
          },
        });
      }
    }
    cleared.push(
      ...(await clearEndedSiblings({
        siblings: input.siblings,
        account: input.account,
        endedWith: input.toolkit,
        revoked: true,
        unanswered: input.unanswered,
        by: input.by,
        reason: input.reason,
      })),
    );
    return { cleared };
  }

  async retireConnectionsFor(
    userId: string,
    by: string,
  ): Promise<{ retired: number }> {
    if (!userId) return { retired: 0 };
    const {
      database,
      auditStore,
      credentials,
      broker,
      brokerProvider,
      personAccountOf,
      resolveSiblings,
      vendorRevocationClaim,
      siblingsEndedBy,
    } = this.ctx;
    const owned = await database
      .select({
        id: credentialRows.id,
        provider: credentialRows.provider,
        revokedAt: credentialRows.revokedAt,
      })
      .from(credentialRows)
      .where(
        and(
          eq(credentialRows.kind, "mcp_user_token"),
          eq(credentialRows.keyId, userId),
        ),
      );
    let retired = 0;
    for (const credential of owned) {
      if (credential.revokedAt) continue;
      await credentials.revoke(credential.id);
      retired += 1;
      await recordAuditEvent(auditStore, {
        eventType: "mcp.account_disconnected",
        targetType: "mcp_server",
        targetId: credential.provider,
        payload: {
          actor: by,
          server: credential.provider,
          owner: userId,
          reason: "person_removed",
          vendorRevocationRequested: false,
        },
      });
    }
    await database
      .delete(mcpUserCredentials)
      .where(eq(mcpUserCredentials.userId, userId));

    const brokered = await database
      .select({ toolkit: brokeredConnections.app })
      .from(brokeredConnections)
      .where(
        and(
          eq(brokeredConnections.provider, brokerProvider),
          eq(brokeredConnections.holder, "person"),
          eq(brokeredConnections.userId, userId),
        ),
      )
      .orderBy(asc(brokeredConnections.app));

    const account = await personAccountOf(userId);
    const authProviders = new Map<string, Promise<string | null>>();
    const endedBesides = new Map<
      string,
      { siblings: string[]; unanswered: number }
    >();
    if (broker) {
      for (const connection of brokered) {
        endedBesides.set(
          connection.toolkit,
          await resolveSiblings(
            { toolkit: connection.toolkit, account },
            authProviders,
          ),
        );
      }
    }

    const toRetire: {
      toolkit: string;
      claim: Awaited<ReturnType<typeof vendorRevocationClaim>>;
    }[] = [];
    for (const connection of brokered) {
      toRetire.push({
        toolkit: connection.toolkit,
        claim: await vendorRevocationClaim(connection.toolkit),
      });
    }

    const withdrawn: {
      toolkit: string;
      requested: boolean;
      claim: Awaited<ReturnType<typeof vendorRevocationClaim>>;
    }[] = [];
    const refusals: unknown[] = [];
    for (const connection of toRetire) {
      try {
        withdrawn.push({
          toolkit: connection.toolkit,
          claim: connection.claim,
          requested: broker
            ? await broker.revoke({ account, toolkit: connection.toolkit })
            : false,
        });
      } catch (error) {
        refusals.push(error);
      }
    }

    if (withdrawn.length > 0) {
      await database.delete(brokeredConnections).where(
        and(
          eq(brokeredConnections.provider, brokerProvider),
          eq(brokeredConnections.holder, "person"),
          eq(brokeredConnections.userId, userId),
          inArray(
            brokeredConnections.app,
            withdrawn.map((entry) => entry.toolkit),
          ),
        ),
      );
    }

    const endedWith = new Map<string, string>();
    for (const entry of withdrawn) {
      const ended = await siblingsEndedBy({
        siblings: endedBesides.get(entry.toolkit)?.siblings ?? [],
        endedWith: entry.toolkit,
        revoked: entry.requested,
      });
      for (const app of ended) {
        if (!endedWith.has(app)) endedWith.set(app, entry.toolkit);
      }
    }

    for (const connection of withdrawn) {
      retired += 1;
      const endedBy = connection.requested
        ? undefined
        : endedWith.get(connection.toolkit);
      const resolved = endedBesides.get(connection.toolkit);
      await recordAuditEvent(auditStore, {
        eventType: "mcp.account_disconnected",
        targetType: "mcp_server",
        targetId: connection.toolkit,
        payload: {
          actor: by,
          server: connection.toolkit,
          owner: userId,
          reason: "person_removed",
          ...connection.claim(connection.requested || Boolean(endedBy)),
          ...(endedBy
            ? {
                endedWith: endedBy,
                unansweredSiblings: resolved?.unanswered ?? 0,
              }
            : {}),
        },
      });
    }
    if (refusals.length > 0) throw refusals[0];
    return { retired };
  }
}
