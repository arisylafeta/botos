import { and, eq, isNull, sql } from "drizzle-orm";
import { type AuditStore, recordAuditEvent } from "../../audit";
import type { Database } from "../../db/client";
import {
  brokeredConnections,
  mcpServers,
  pendingAuthorizations,
} from "../../db/schema";
import { type BrokerProvider, toolkitOfFor } from "../access";
import type { ComposioBroker, SchemeKind } from "../broker";
import type { AccountRef } from "../shared-accounts";
import { connectionSiblings } from "./tool-helpers";
import { createTransactionAuditStore } from "./tx-audit";
import type { BrokeredDisconnectReason, ConnectionFootprint } from "./types";

export function createSiblingHelpers(deps: {
  database: Database;
  auditStore: AuditStore;
  broker: ComposioBroker | undefined;
  brokerProvider: BrokerProvider;
  accountRow: (toolkit: string, account: AccountRef) => ReturnType<typeof and>;
  brokeredAppKind: (toolkit: string) => Promise<SchemeKind>;
}) {
  const {
    database,
    auditStore,
    broker,
    brokerProvider,
    accountRow,
    brokeredAppKind,
  } = deps;

  const closeAuthorizationAttempt = async (
    input: { actorId: string; authId: string },
    outcome: "failed" | "unreconciled" | "withdrawn",
  ) =>
    database.transaction(async (transaction) => {
      const [attempt] = await transaction
        .update(pendingAuthorizations)
        .set({
          completedAt: sql`date_trunc('milliseconds', now())`,
          outcome,
        })
        .where(
          and(
            eq(pendingAuthorizations.actorId, input.actorId),
            eq(pendingAuthorizations.authId, input.authId),
            isNull(pendingAuthorizations.completedAt),
          ),
        )
        .returning({
          serverId: pendingAuthorizations.serverId,
          action: pendingAuthorizations.action,
          holder: pendingAuthorizations.holder,
          createdAt: pendingAuthorizations.createdAt,
        });
      if (!attempt) return false;
      if (outcome === "unreconciled") {
        const [server] = await transaction
          .select({ url: mcpServers.url })
          .from(mcpServers)
          .where(eq(mcpServers.id, attempt.serverId))
          .limit(1);
        const toolkit = server
          ? toolkitOfFor(brokerProvider, server.url)
          : null;
        await recordAuditEvent(createTransactionAuditStore(transaction), {
          eventType: "mcp.authorization_unreconciled",
          targetType: "mcp_server",
          targetId: toolkit ?? attempt.serverId,
          payload: {
            actor: input.actorId,
            server: toolkit,
            serverId: attempt.serverId,
            action: attempt.action,
            holder: attempt.holder,
            attemptStartedAt: attempt.createdAt.toISOString(),
            outcome,
          },
        });
      }
      return true;
    });

  async function resolveSiblings(
    input: { toolkit: string; account: AccountRef },
    memo?: Map<string, Promise<string | null>>,
  ): Promise<{ siblings: string[]; unanswered: number }> {
    if (!broker) return { siblings: [], unanswered: 0 };
    const vendor = broker;
    const authProviderOf = (toolkit: string): Promise<string | null> => {
      if (!memo) return vendor.authProviderOf(toolkit);
      const asked = memo.get(toolkit);
      if (asked) return asked;
      const asking = vendor.authProviderOf(toolkit);
      memo.set(toolkit, asking);
      return asking;
    };
    const authProvider = await authProviderOf(input.toolkit);
    const held = await database
      .select({
        app: brokeredConnections.app,
        vendorUserId: brokeredConnections.vendorUserId,
      })
      .from(brokeredConnections)
      .where(
        and(
          eq(brokeredConnections.provider, brokerProvider),
          eq(brokeredConnections.vendorUserId, input.account.vendorUserId),
        ),
      );
    if (!authProvider) {
      const others = new Set(
        held.map((row) => row.app).filter((app) => app !== input.toolkit),
      );
      return { siblings: [], unanswered: others.size };
    }
    const footprints: ConnectionFootprint[] = [];
    const unanswered = new Set<string>();
    for (const row of held) {
      const rowProvider = await authProviderOf(row.app);
      if (rowProvider) footprints.push({ ...row, authProvider: rowProvider });
      else if (row.app !== input.toolkit) unanswered.add(row.app);
    }
    return {
      siblings: connectionSiblings(
        {
          app: input.toolkit,
          vendorUserId: input.account.vendorUserId,
          authProvider,
        },
        footprints,
      ),
      unanswered: unanswered.size,
    };
  }

  async function consentRevokeReaches(app: string): Promise<boolean> {
    return (await brokeredAppKind(app)) !== "key";
  }

  async function vendorRevocationClaim(
    app: string,
  ): Promise<(answered: boolean) => { vendorRevocationRequested: boolean }> {
    const reaches = await consentRevokeReaches(app);
    return (answered) => ({ vendorRevocationRequested: reaches && answered });
  }

  async function siblingsEndedBy(input: {
    siblings: readonly string[];
    endedWith: string;
    revoked: boolean;
  }): Promise<string[]> {
    if (!input.revoked) return [];
    const ended: string[] = [];
    for (const app of new Set(input.siblings)) {
      if (app === input.endedWith) continue;
      if (!(await consentRevokeReaches(app))) continue;
      ended.push(app);
    }
    return ended;
  }

  async function clearEndedSiblings(input: {
    siblings: readonly string[];
    account: AccountRef;
    endedWith: string;
    revoked: boolean;
    unanswered: number;
    by: string;
    reason: BrokeredDisconnectReason;
  }): Promise<string[]> {
    const ended = await siblingsEndedBy(input);
    const cleared: string[] = [];
    for (const app of ended) {
      const [deleted] = await database
        .delete(brokeredConnections)
        .where(accountRow(app, input.account))
        .returning({ app: brokeredConnections.app });
      if (!deleted) continue;
      cleared.push(app);
      await recordAuditEvent(auditStore, {
        eventType: "mcp.account_disconnected",
        targetType: "mcp_server",
        targetId: app,
        payload: {
          actor: input.by,
          server: app,
          owner:
            input.account.holder === "person"
              ? input.account.userId
              : "deployment",
          reason: input.reason,
          vendorRevocationRequested: true,
          unansweredSiblings: input.unanswered,
          endedWith: input.endedWith,
        },
      });
    }
    return cleared;
  }

  return {
    closeAuthorizationAttempt,
    resolveSiblings,
    consentRevokeReaches,
    vendorRevocationClaim,
    siblingsEndedBy,
    clearEndedSiblings,
  };
}
