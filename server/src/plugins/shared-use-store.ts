import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  mcpServers,
  sharedUseApprovalMembers,
  sharedUseApprovals,
  sharedUseRequests,
} from "../db/schema";
import type { BrokerProvider } from "./access";
import {
  type ApprovalMember,
  admits,
  covers,
  exposureOf,
  type SharedUseApproval,
} from "./shared-use";
import { createSharedUseFactQueries } from "./shared-use-facts";
import {
  createSharedUseGate,
  createSharedUseRequestHelpers,
  type SharedUseApprovalInput,
  type SharedUseGate,
  SharedUseRequestDecidedError,
  type SharedUseRequestRow,
  type SharedUseTx,
} from "./shared-use-requests";

export {
  createSharedUseGate,
  type SharedUseGate,
  SharedUseRequestDecidedError,
  type SharedUseRequestRow,
};

export function createSharedUseStore(
  database: Database,
  provider: BrokerProvider,
) {
  const facts = createSharedUseFactQueries(database, provider);
  const {
    rowsOfApp,
    appIdOf,
    sourcesOf,
    botForResponsibility,
    botFacts,
    actorFacts,
    sharedAppsHeldBy,
    botsHolding,
  } = facts;

  async function storedApproval(botId: string, serverId: string) {
    const [row] = await database
      .select({
        audience: sharedUseApprovals.audience,
        outsideInput: sharedUseApprovals.outsideInput,
        approvedAs: sharedUseApprovals.approvedAs,
        ownersDecide: sql<boolean>`coalesce(${mcpServers.ownerGrants} = 'any' and ${mcpServers.accountMode} = 'shared', false)`,
      })
      .from(sharedUseApprovals)
      .leftJoin(mcpServers, eq(mcpServers.id, sharedUseApprovals.serverId))
      .where(
        and(
          eq(sharedUseApprovals.agentId, botId),
          eq(sharedUseApprovals.serverId, serverId),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async function approvalSource(
    botId: string,
    anyServerId: string,
  ): Promise<"admin" | "owner" | null> {
    const row = await storedApproval(botId, await appIdOf(anyServerId));
    if (!row) return null;
    return row.approvedAs === "owner" ? "owner" : "admin";
  }

  async function approvalFor(
    botId: string,
    anyServerId: string,
  ): Promise<SharedUseApproval | null> {
    const serverId = await appIdOf(anyServerId);
    const row = await storedApproval(botId, serverId);
    if (!row) return null;
    if (row.approvedAs === "owner" && !row.ownersDecide) return null;
    const members = await database
      .select({
        kind: sharedUseApprovalMembers.kind,
        value: sharedUseApprovalMembers.value,
      })
      .from(sharedUseApprovalMembers)
      .where(
        and(
          eq(sharedUseApprovalMembers.agentId, botId),
          eq(sharedUseApprovalMembers.serverId, serverId),
        ),
      );
    return {
      audience: row.audience,
      outsideInput: row.outsideInput,
      members: members as ApprovalMember[],
    };
  }

  async function lockApproval(
    tx: SharedUseTx,
    botId: string,
    serverId: string,
  ) {
    const appId = await appIdOf(serverId, tx);
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${JSON.stringify(["shared-use-approval", botId, appId])}))`,
    );
    return appId;
  }

  async function writeApproval(tx: SharedUseTx, input: SharedUseApprovalInput) {
    const serverId = input.serverId;
    const approvedAs = input.as ?? "admin";
    const insertion = tx.insert(sharedUseApprovals).values({
      agentId: input.botId,
      serverId,
      audience: input.approval.audience,
      outsideInput: input.approval.outsideInput,
      approvedBy: input.by,
      approvedAs,
    });
    const target = [sharedUseApprovals.agentId, sharedUseApprovals.serverId];
    const written =
      approvedAs === "owner"
        ? await insertion
            .onConflictDoNothing({ target })
            .returning({ botId: sharedUseApprovals.agentId })
        : await insertion
            .onConflictDoUpdate({
              target,
              set: {
                audience: input.approval.audience,
                outsideInput: input.approval.outsideInput,
                approvedBy: input.by,
                approvedAs,
                approvedAt: new Date(),
              },
            })
            .returning({ botId: sharedUseApprovals.agentId });
    if (written.length === 0) return false;
    await tx
      .delete(sharedUseApprovalMembers)
      .where(
        and(
          eq(sharedUseApprovalMembers.agentId, input.botId),
          eq(sharedUseApprovalMembers.serverId, serverId),
        ),
      );
    if (
      input.approval.audience === "people" &&
      input.approval.members.length > 0
    ) {
      await tx
        .insert(sharedUseApprovalMembers)
        .values(
          input.approval.members.map((member) => ({
            agentId: input.botId,
            serverId,
            ...member,
          })),
        )
        .onConflictDoNothing({
          target: [
            sharedUseApprovalMembers.agentId,
            sharedUseApprovalMembers.serverId,
            sharedUseApprovalMembers.kind,
            sharedUseApprovalMembers.value,
          ],
        });
    }
    const pending = await tx
      .select()
      .from(sharedUseRequests)
      .where(
        and(
          eq(sharedUseRequests.agentId, input.botId),
          eq(sharedUseRequests.serverId, serverId),
          eq(sharedUseRequests.status, "pending"),
        ),
      );
    for (const request of pending) {
      const proposed = {
        audience: request.proposedAudience,
        outsideInput: request.proposedOutsideInput,
        members: request.proposedMembers,
      };
      if (covers(input.approval, proposed)) {
        await tx
          .update(sharedUseRequests)
          .set({
            status: "approved",
            decidedBy: input.by,
            decidedAt: new Date(),
          })
          .where(eq(sharedUseRequests.id, request.id));
      }
    }
    return true;
  }

  async function setApproval(input: SharedUseApprovalInput) {
    await database.transaction(async (tx) => {
      const serverId = await lockApproval(tx, input.botId, input.serverId);
      await writeApproval(tx, { ...input, serverId });
    });
  }

  async function deleteApprovalsFor(serverId: string) {
    const { ids } = await rowsOfApp(serverId);
    await database
      .delete(sharedUseApprovals)
      .where(inArray(sharedUseApprovals.serverId, ids));
  }

  async function approveOwnerGrant(input: {
    botId: string;
    serverId: string;
    by: string;
  }): Promise<SharedUseApproval | null> {
    const serverId = await appIdOf(input.serverId);
    const [app] = await database
      .select({
        accountMode: mcpServers.accountMode,
        ownerGrants: mcpServers.ownerGrants,
      })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId))
      .limit(1);
    if (app?.accountMode !== "shared" || app.ownerGrants !== "any") return null;
    if (await storedApproval(input.botId, serverId)) return null;
    const approval: SharedUseApproval = {
      ...exposureOf(await botFacts(input.botId)),
      outsideInput: false,
    };
    const written = await database.transaction(async (tx) => {
      const appId = await lockApproval(tx, input.botId, serverId);
      return writeApproval(tx, {
        botId: input.botId,
        serverId: appId,
        approval,
        by: input.by,
        as: "owner",
      });
    });
    return written ? approval : null;
  }

  async function withdrawOwnerApprovals(input: {
    serverId: string;
    botId?: string;
  }): Promise<string[]> {
    const { ids } = await rowsOfApp(input.serverId);
    const withdrawn = await database
      .delete(sharedUseApprovals)
      .where(
        and(
          inArray(sharedUseApprovals.serverId, ids),
          eq(sharedUseApprovals.approvedAs, "owner"),
          ...(input.botId ? [eq(sharedUseApprovals.agentId, input.botId)] : []),
        ),
      )
      .returning({ botId: sharedUseApprovals.agentId });
    return [...new Set(withdrawn.map((row) => row.botId))];
  }

  async function shortfall(botId: string) {
    const needed = exposureOf(await botFacts(botId));
    const held = await sharedAppsHeldBy(botId);
    const short: {
      serverId: string;
      title: string;
      needed: SharedUseApproval;
    }[] = [];
    for (const app of held) {
      if (!covers(await approvalFor(botId, app.serverId), needed)) {
        short.push({ ...app, needed });
      }
    }
    return short;
  }

  async function reapprove(botId: string, by: string) {
    const short = await shortfall(botId);
    for (const app of short) {
      await setApproval({
        botId,
        serverId: app.serverId,
        approval: app.needed,
        by,
      });
    }
    return short.map(({ serverId, title }) => ({ serverId, title }));
  }

  async function admitsPerson(input: {
    botId: string;
    serverId: string;
    actorId: string;
  }): Promise<boolean> {
    const approval = await approvalFor(input.botId, input.serverId);
    if (!approval) return false;
    const bot = await botFacts(input.botId);
    return admits(approval, bot.ownerUserId, await actorFacts(input.actorId), {
      outside: false,
    });
  }

  const requests = createSharedUseRequestHelpers({
    database,
    appIdOf,
    approvalFor,
    lockApproval,
    writeApproval,
  });

  return {
    appIdOf,
    approvalFor,
    approvalSource,
    admitsPerson,
    setApproval,
    approveOwnerGrant,
    withdrawOwnerApprovals,
    deleteApprovalsFor,
    botFacts,
    actorFacts,
    sourcesOf,
    botForResponsibility,
    sharedAppsHeldBy,
    botsHolding,
    shortfall,
    reapprove,
    ...requests,
  };
}

export type SharedUseStore = ReturnType<typeof createSharedUseStore>;
