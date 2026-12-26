import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  brokeredConnections,
  credentials as credentialRows,
  mcpServers,
  pluginGrants,
} from "../../db/schema";
import { brokeredProvenance, toolkitOfFor } from "../access";
import { type AccountRef, asAccountRef } from "../shared-accounts";
import type { StoreContext } from "./context";
import { PluginInvariantError } from "./types";

export async function removeServerRecord(
  ctx: StoreContext,
  serverId: string,
  by: string,
): Promise<void> {
  const {
    database,
    auditStore,
    credentials,
    broker,
    brokerProvider,
    resolveSiblings,
    vendorRevocationClaim,
    clearEndedSiblings,
  } = ctx;

  const [existing] = await database
    .select({
      credentialId: mcpServers.credentialId,
      provenance: mcpServers.provenance,
      url: mcpServers.url,
      authScheme: mcpServers.authScheme,
    })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId));

  const [live] = existing?.credentialId
    ? await database
        .select({ id: credentialRows.id })
        .from(credentialRows)
        .where(
          and(
            eq(credentialRows.id, existing.credentialId),
            isNull(credentialRows.revokedAt),
          ),
        )
    : [];
  if (live) {
    await credentials.revoke(live.id);
    await recordAuditEvent(auditStore, {
      eventType: "credential.revoked",
      targetType: "credential",
      targetId: live.id,
      payload: { actor: by, reason: "mcp_server_removed", server: serverId },
    });
  }

  const held = await database
    .select({ id: credentialRows.id, keyId: credentialRows.keyId })
    .from(credentialRows)
    .where(
      and(
        eq(credentialRows.kind, "mcp_user_token"),
        eq(credentialRows.provider, serverId),
        isNull(credentialRows.revokedAt),
      ),
    )
    .orderBy(asc(credentialRows.keyId));
  for (const grant of held) {
    await credentials.revoke(grant.id);
    await recordAuditEvent(auditStore, {
      eventType: "mcp.account_disconnected",
      targetType: "mcp_server",
      targetId: serverId,
      payload: {
        actor: by,
        server: serverId,
        owner: grant.keyId,
        reason: "mcp_server_removed",
        vendorRevocationRequested: false,
      },
    });
  }

  const rowProvider =
    existing && brokeredProvenance(existing.provenance)
      ? existing.provenance
      : null;
  const toolkit =
    existing && rowProvider ? toolkitOfFor(rowProvider, existing.url) : null;
  const rowBroker = rowProvider === brokerProvider ? broker : null;

  if (rowProvider && toolkit) {
    const connected = await database
      .select({
        holder: brokeredConnections.holder,
        userId: brokeredConnections.userId,
        vendorUserId: brokeredConnections.vendorUserId,
      })
      .from(brokeredConnections)
      .where(
        and(
          eq(brokeredConnections.provider, rowProvider),
          eq(brokeredConnections.app, toolkit),
        ),
      )
      .orderBy(
        asc(brokeredConnections.holder),
        asc(brokeredConnections.userId),
      );

    const accounts = connected.map((connection): AccountRef => {
      const account = asAccountRef(connection);
      if (!account) {
        throw new PluginInvariantError(
          `${toolkit} holds a connection row whose holder and user id name no account, so the accounts standing for it cannot be ended.`,
        );
      }
      return account;
    });

    const revokeAnswers: boolean[] = [];
    const claim = await vendorRevocationClaim(toolkit);
    const endedBesides: { siblings: string[]; unanswered: number }[] = [];
    const authProviders = new Map<string, Promise<string | null>>();

    for (const account of accounts) {
      endedBesides.push(
        rowBroker
          ? await resolveSiblings({ toolkit, account }, authProviders)
          : { siblings: [], unanswered: 0 },
      );
      revokeAnswers.push(
        rowBroker ? await rowBroker.revoke({ account, toolkit }) : false,
      );
    }

    await database
      .delete(brokeredConnections)
      .where(
        and(
          eq(brokeredConnections.provider, rowProvider),
          eq(brokeredConnections.app, toolkit),
        ),
      );

    for (const [index, account] of accounts.entries()) {
      await recordAuditEvent(auditStore, {
        eventType: "mcp.account_disconnected",
        targetType: "mcp_server",
        targetId: toolkit,
        payload: {
          actor: by,
          server: toolkit,
          owner: account.holder === "person" ? account.userId : "deployment",
          reason: "mcp_server_removed",
          ...claim(revokeAnswers[index] ?? false),
        },
      });
    }

    for (const [index, account] of accounts.entries()) {
      const { siblings, unanswered } = endedBesides[index] ?? {
        siblings: [],
        unanswered: 0,
      };
      await clearEndedSiblings({
        siblings,
        account,
        endedWith: toolkit,
        revoked: revokeAnswers[index] ?? false,
        unanswered,
        by,
        reason: "mcp_server_removed",
      });
    }
    if (rowBroker) await rowBroker.deleteAuthConfig(toolkit);
  }

  const released = await database.transaction(async (transaction) => {
    const removed = await transaction
      .delete(pluginGrants)
      .where(
        and(
          eq(pluginGrants.kind, "mcp"),
          eq(sql`split_part(${pluginGrants.ref}, '/', 1)`, serverId),
        ),
      )
      .returning({ ref: pluginGrants.ref, agentId: pluginGrants.agentId });
    await transaction.delete(mcpServers).where(eq(mcpServers.id, serverId));
    return removed.sort((left, right) => left.ref.localeCompare(right.ref));
  });

  await recordAuditEvent(auditStore, {
    eventType: "configuration.changed",
    targetType: "mcp_server",
    targetId: serverId,
    payload: {
      actor: by,
      change: "mcp_server_removed",
      server: serverId,
      ...(released.length > 0
        ? {
            releasedGrants: released.map((grant) => grant.ref),
            bots: [...new Set(released.map((grant) => grant.agentId))],
          }
        : {}),
    },
  });
}
