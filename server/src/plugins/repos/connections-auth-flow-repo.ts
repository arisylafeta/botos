import { and, eq, isNull, sql } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  brokeredAccounts,
  brokeredConnections,
  mcpServers,
  pendingAuthorizations,
} from "../../db/schema";
import { toolkitOfFor } from "../access";
import { type AccountRef, filedUnderPerson } from "../shared-accounts";
import type { StoreContext } from "./context";
import { attemptNamed, pendingAuthorizationFromRow } from "./tool-helpers";
import { createTransactionAuditStore } from "./tx-audit";
import type { PendingAuthorization } from "./types";

export class AuthFlowRepo {
  constructor(private readonly ctx: StoreContext) {}

  async claimAuthorizationAttempt(input: {
    actorId: string;
    serverId: string;
    action: string | null;
    account: AccountRef;
  }): Promise<
    | { claimed: true; attempt: PendingAuthorization }
    | { claimed: false; live: PendingAuthorization | null }
  > {
    const rows = await this.ctx.database.execute(sql`
      WITH claimed AS (
        INSERT INTO pending_authorizations
          (actor_id, server_id, action, holder, user_id, vendor_user_id, created_at)
        VALUES (
          ${input.actorId}, ${input.serverId}, ${input.action}, ${input.account.holder},
          ${input.account.holder === "person" ? input.account.userId : null},
          ${input.account.vendorUserId}, date_trunc('milliseconds', now())
        )
        ON CONFLICT (actor_id) DO UPDATE SET
          server_id = EXCLUDED.server_id,
          action = EXCLUDED.action,
          holder = EXCLUDED.holder,
          user_id = EXCLUDED.user_id,
          vendor_user_id = EXCLUDED.vendor_user_id,
          auth_id = NULL,
          created_at = EXCLUDED.created_at,
          completed_at = NULL,
          outcome = NULL
        WHERE pending_authorizations.created_at < now() - interval '15 minutes'
          OR pending_authorizations.completed_at IS NOT NULL
        RETURNING *
      )
      SELECT true AS claimed, claimed.* FROM claimed
      UNION ALL
      SELECT false AS claimed, p.* FROM pending_authorizations p
      WHERE p.actor_id = ${input.actorId}
        AND NOT EXISTS (SELECT 1 FROM claimed)
    `);
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) return { claimed: false, live: null };
    const attempt = pendingAuthorizationFromRow(row);
    return row.claimed === true
      ? { claimed: true, attempt }
      : { claimed: false, live: attempt };
  }

  async recordAuthorizationMint(input: {
    actorId: string;
    createdAt: Date | string;
    authId: string | null;
  }): Promise<boolean> {
    const written = await this.ctx.database
      .update(pendingAuthorizations)
      .set({ authId: input.authId })
      .where(
        and(
          attemptNamed(input.actorId, input.createdAt),
          isNull(pendingAuthorizations.authId),
          isNull(pendingAuthorizations.completedAt),
        ),
      )
      .returning({ actorId: pendingAuthorizations.actorId });
    return written.length > 0;
  }

  async discardAuthorizationAttempt(input: {
    actorId: string;
    createdAt: Date | string;
  }): Promise<boolean> {
    const deleted = await this.ctx.database
      .delete(pendingAuthorizations)
      .where(
        and(
          attemptNamed(input.actorId, input.createdAt),
          isNull(pendingAuthorizations.completedAt),
        ),
      )
      .returning({ actorId: pendingAuthorizations.actorId });
    return deleted.length > 0;
  }

  async settledAuthorizationOutcome(input: {
    actorId: string;
    createdAt: Date | string;
  }): Promise<PendingAuthorization["outcome"]> {
    const [row] = await this.ctx.database
      .select({ outcome: pendingAuthorizations.outcome })
      .from(pendingAuthorizations)
      .where(attemptNamed(input.actorId, input.createdAt));
    return row?.outcome ?? null;
  }

  async completeAuthorizationAttempt(input: {
    actorId: string;
    authId: string;
    toolkit: string;
    account: AccountRef;
    action: string | null;
    scopes: string[];
    authProvider: string;
  }): Promise<{ claimed: boolean }> {
    const { brokerProvider, accountRow, personAccountOf, database } = this.ctx;
    const own =
      input.account.holder === "person"
        ? (await personAccountOf(input.account.userId)).vendorUserId
        : input.account.vendorUserId;
    const further =
      input.account.holder === "person" &&
      input.account.vendorUserId !== own &&
      filedUnderPerson(input.account.vendorUserId, own)
        ? input.account
        : null;
    const recorded: AccountRef = further
      ? { ...further, vendorUserId: own }
      : input.account;
    return database.transaction(async (transaction) => {
      const claimed = await transaction.execute(sql`
        UPDATE pending_authorizations
           SET completed_at = date_trunc('milliseconds', now()),
               outcome = 'completed'
         WHERE actor_id = ${input.actorId}
           AND auth_id = ${input.authId}
           AND completed_at IS NULL
        RETURNING actor_id
      `);
      if (claimed.length === 0) return { claimed: false };
      const [existing] = await transaction
        .select({ app: brokeredConnections.app })
        .from(brokeredConnections)
        .where(accountRow(input.toolkit, recorded));
      const verifiedAt = new Date();
      const set = {
        verified: true,
        verifiedAt,
        probeAction: null,
        updatedAt: verifiedAt,
      };
      const connectedBy =
        input.account.holder === "deployment" ? input.actorId : null;
      await transaction
        .insert(brokeredConnections)
        .values({
          provider: brokerProvider,
          app: input.toolkit,
          holder: input.account.holder,
          userId:
            input.account.holder === "person" ? input.account.userId : null,
          vendorUserId: recorded.vendorUserId,
          connectedBy,
          ...set,
        })
        .onConflictDoUpdate(
          input.account.holder === "person"
            ? {
                target: [
                  brokeredConnections.provider,
                  brokeredConnections.app,
                  brokeredConnections.userId,
                ],
                targetWhere: sql`${brokeredConnections.holder} = 'person'`,
                set: further
                  ? set
                  : {
                      ...set,
                      vendorUserId: recorded.vendorUserId,
                      connectedAt: verifiedAt,
                    },
              }
            : {
                target: [brokeredConnections.provider, brokeredConnections.app],
                targetWhere: sql`${brokeredConnections.holder} = 'deployment'`,
                set: {
                  ...set,
                  vendorUserId: input.account.vendorUserId,
                  connectedBy,
                  connectedAt: verifiedAt,
                },
              },
        );
      if (further) {
        await transaction
          .insert(brokeredAccounts)
          .values({
            provider: brokerProvider,
            app: input.toolkit,
            userId: further.userId,
            vendorUserId: further.vendorUserId,
            accountId: "",
          })
          .onConflictDoNothing();
      }
      await recordAuditEvent(createTransactionAuditStore(transaction), {
        eventType: "mcp.account_connected",
        targetType: "mcp_server",
        targetId: input.toolkit,
        payload: {
          actor: input.actorId,
          server: input.toolkit,
          scope: input.scopes.join(" "),
          action: input.action,
          authProvider: input.authProvider,
          reconnected: Boolean(existing),
          holder: input.account.holder,
        },
      });
      return { claimed: true };
    });
  }

  failAuthorizationAttempt(input: { actorId: string; authId: string }) {
    return this.ctx.closeAuthorizationAttempt(input, "failed");
  }

  markAuthorizationUnreconciled(input: { actorId: string; authId: string }) {
    return this.ctx.closeAuthorizationAttempt(input, "unreconciled");
  }

  markAuthorizationWithdrawn(input: { actorId: string; authId: string }) {
    return this.ctx.closeAuthorizationAttempt(input, "withdrawn");
  }

  async authorizationAttemptCompleted(input: {
    actorId: string;
    authId: string;
  }): Promise<boolean> {
    const [row] = await this.ctx.database
      .select({ actorId: pendingAuthorizations.actorId })
      .from(pendingAuthorizations)
      .where(
        and(
          eq(pendingAuthorizations.actorId, input.actorId),
          eq(pendingAuthorizations.authId, input.authId),
          eq(pendingAuthorizations.outcome, "completed"),
        ),
      );
    return row !== undefined;
  }

  async authorizationAttemptFor(
    actorId: string,
  ): Promise<PendingAuthorization | null> {
    const [row] = await this.ctx.database
      .select()
      .from(pendingAuthorizations)
      .where(
        and(
          eq(pendingAuthorizations.actorId, actorId),
          isNull(pendingAuthorizations.completedAt),
          sql`${pendingAuthorizations.createdAt} >= now() - interval '15 minutes'`,
        ),
      );
    return row ?? null;
  }

  async recordAuthorizationCancelled(input: {
    actorId: string;
    attempt: PendingAuthorization;
  }): Promise<void> {
    const [row] = await this.ctx.database
      .select({ url: mcpServers.url })
      .from(mcpServers)
      .where(eq(mcpServers.id, input.attempt.serverId))
      .limit(1);
    const toolkit = row ? toolkitOfFor(this.ctx.brokerProvider, row.url) : null;
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "mcp.authorization_cancelled",
      targetType: "mcp_server",
      targetId: toolkit ?? input.attempt.serverId,
      payload: {
        actor: input.actorId,
        server: toolkit,
        serverId: input.attempt.serverId,
        action: input.attempt.action,
        holder: input.attempt.holder,
        minted: input.attempt.authId !== null,
      },
    });
  }

  async recordCancelledGrantLeftLive(input: {
    actorId: string;
    attempt: PendingAuthorization;
    toolkit: string;
    why: string;
    siblings: readonly string[];
  }): Promise<void> {
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "mcp.cancelled_grant_left_live",
      targetType: "mcp_server",
      targetId: input.toolkit,
      payload: {
        actor: input.actorId,
        server: input.toolkit,
        serverId: input.attempt.serverId,
        action: input.attempt.action,
        holder: input.attempt.holder,
        why: input.why,
        siblings: [...input.siblings],
      },
    });
  }
}
