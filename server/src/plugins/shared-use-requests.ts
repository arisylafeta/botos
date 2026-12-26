import { randomUUID } from "node:crypto";
import { and, eq, type SQL, sql } from "drizzle-orm";
import type { AuditInitiator } from "../audit";
import { type AuditStore, recordAuditEvent } from "../audit";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents,
  mcpServers,
  sharedUseRequests,
} from "../db/schema";
import {
  type ActorFacts,
  admits,
  type BotFacts,
  covers,
  exposureOf,
  type SharedUseApproval,
  steeringOf,
} from "./shared-use";

export type SharedUseTx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export class SharedUseRequestDecidedError extends Error {
  constructor() {
    super("That request has already been decided.");
    this.name = "SharedUseRequestDecidedError";
  }
}

export type SharedUseRequestRow = {
  id: string;
  botId: string;
  botName: string;
  ownerUserId: string | null;
  serverId: string;
  title: string;
  proposed: SharedUseApproval;
  current: SharedUseApproval | null;
  reason: string;
  requestedBy: string;
  status: string;
  createdAt: string;
};

export type SharedUseGate = (input: {
  botId: string;
  serverId: string;
  title: string;
  actorId: string;
  initiator?: AuditInitiator;
}) => Promise<
  | { allowed: true }
  | {
      allowed: false;
      message: string;
      refusal?: "shared_audience" | "shared_steering";
    }
>;

export type SharedUseApprovalInput = {
  botId: string;
  serverId: string;
  approval: SharedUseApproval;
  by: string;
  as?: "admin" | "owner";
};

const sameApproval = (left: SharedUseApproval, right: SharedUseApproval) =>
  covers(left, right) && covers(right, left);

export function createSharedUseRequestHelpers(deps: {
  database: Database;
  appIdOf: (
    serverId: string,
    executor?: Database | SharedUseTx,
  ) => Promise<string>;
  approvalFor: (
    botId: string,
    serverId: string,
  ) => Promise<SharedUseApproval | null>;
  lockApproval: (
    tx: SharedUseTx,
    botId: string,
    serverId: string,
  ) => Promise<string>;
  writeApproval: (
    tx: SharedUseTx,
    input: SharedUseApprovalInput,
  ) => Promise<boolean>;
}) {
  const { database, appIdOf, approvalFor, lockApproval, writeApproval } = deps;

  async function fileRequest(input: {
    botId: string;
    serverId: string;
    reason: "publish" | "trigger" | "grant" | "refused_call";
    requestedBy: string;
    proposed: SharedUseApproval;
  }): Promise<{ id: string; created: boolean }> {
    const serverId = await appIdOf(input.serverId);
    return database.transaction(async (tx) => {
      const [pending] = await tx
        .select()
        .from(sharedUseRequests)
        .where(
          and(
            eq(sharedUseRequests.agentId, input.botId),
            eq(sharedUseRequests.serverId, serverId),
            eq(sharedUseRequests.status, "pending"),
          ),
        )
        .for("update")
        .limit(1);
      if (pending) {
        const proposed = {
          audience: pending.proposedAudience,
          outsideInput: pending.proposedOutsideInput,
          members: pending.proposedMembers,
        };
        if (sameApproval(proposed, input.proposed)) {
          return { id: pending.id, created: false };
        }
        await tx
          .update(sharedUseRequests)
          .set({ status: "superseded" })
          .where(eq(sharedUseRequests.id, pending.id));
      }
      const id = randomUUID();
      await tx.insert(sharedUseRequests).values({
        id,
        agentId: input.botId,
        serverId,
        reason: input.reason,
        requestedBy: input.requestedBy,
        proposedAudience: input.proposed.audience,
        proposedOutsideInput: input.proposed.outsideInput,
        proposedMembers: input.proposed.members,
      });
      return { id, created: true };
    });
  }

  async function rows(where?: SQL): Promise<SharedUseRequestRow[]> {
    const baseQuery = database
      .select({
        request: sharedUseRequests,
        botName: agents.name,
        ownerUserId: agentProfiles.ownerUserId,
        title: mcpServers.title,
      })
      .from(sharedUseRequests)
      .innerJoin(agents, eq(agents.id, sharedUseRequests.agentId))
      .leftJoin(
        agentProfiles,
        eq(agentProfiles.agentId, sharedUseRequests.agentId),
      )
      .innerJoin(mcpServers, eq(mcpServers.id, sharedUseRequests.serverId));
    const found = await (where ? baseQuery.where(where) : baseQuery).orderBy(
      sql`${sharedUseRequests.createdAt} desc`,
    );
    return Promise.all(
      found.map(async ({ request, botName, ownerUserId, title }) => ({
        id: request.id,
        botId: request.agentId,
        botName,
        ownerUserId: ownerUserId ?? null,
        serverId: request.serverId,
        title,
        proposed: {
          audience: request.proposedAudience,
          outsideInput: request.proposedOutsideInput,
          members: request.proposedMembers,
        },
        current: await approvalFor(request.agentId, request.serverId),
        reason: request.reason,
        requestedBy: request.requestedBy,
        status: request.status,
        createdAt: request.createdAt.toISOString(),
      })),
    );
  }

  const listRequests = (status?: "pending") =>
    rows(status ? eq(sharedUseRequests.status, status) : undefined);

  const pendingFor = (botId: string) =>
    rows(
      and(
        eq(sharedUseRequests.agentId, botId),
        eq(sharedUseRequests.status, "pending"),
      ),
    );

  async function decide(input: {
    id: string;
    by: string;
    decision: "approve" | "decline";
  }) {
    await database.transaction(async (tx) => {
      const [request] = await tx
        .select({
          botId: sharedUseRequests.agentId,
          serverId: sharedUseRequests.serverId,
        })
        .from(sharedUseRequests)
        .where(
          and(
            eq(sharedUseRequests.id, input.id),
            eq(sharedUseRequests.status, "pending"),
          ),
        )
        .limit(1);
      if (!request) throw new SharedUseRequestDecidedError();
      const serverId = await lockApproval(tx, request.botId, request.serverId);
      const [claimed] = await tx
        .update(sharedUseRequests)
        .set({
          status: input.decision === "approve" ? "approved" : "declined",
          decidedBy: input.by,
          decidedAt: new Date(),
        })
        .where(
          and(
            eq(sharedUseRequests.id, input.id),
            eq(sharedUseRequests.status, "pending"),
          ),
        )
        .returning();
      if (!claimed) throw new SharedUseRequestDecidedError();
      if (input.decision === "approve") {
        await writeApproval(tx, {
          botId: claimed.agentId,
          serverId,
          by: input.by,
          approval: {
            audience: claimed.proposedAudience,
            outsideInput: claimed.proposedOutsideInput,
            members: claimed.proposedMembers,
          },
        });
      }
    });
    const [row] = await rows(eq(sharedUseRequests.id, input.id));
    if (!row) {
      throw new Error(
        `Shared-account request ${input.id} was ${input.decision}d, but its Bot or its app is no longer here to read it back.`,
      );
    }
    return row;
  }

  return { fileRequest, listRequests, pendingFor, decide };
}

export type SharedUseGateStore = {
  sourcesOf: (responsibilityId: string) => Promise<string[]>;
  botFacts: (botId: string) => Promise<BotFacts>;
  approvalFor: (
    botId: string,
    serverId: string,
  ) => Promise<SharedUseApproval | null>;
  actorFacts: (actorId: string) => Promise<ActorFacts>;
  fileRequest: (input: {
    botId: string;
    serverId: string;
    reason: "publish" | "trigger" | "grant" | "refused_call";
    requestedBy: string;
    proposed: SharedUseApproval;
  }) => Promise<{ id: string; created: boolean }>;
};

export function createSharedUseGate(
  store: SharedUseGateStore,
  audit: AuditStore,
): SharedUseGate {
  return async ({ botId, serverId, title, actorId, initiator }) => {
    const message = `This Bot reaches more people than an admin approved for the shared ${title} account. An admin has been asked to approve it.`;
    const steering = await steeringOf(initiator, store.sourcesOf);
    if (steering.kind === "refuse") {
      return {
        allowed: false,
        refusal: "shared_steering",
        message: `The shared ${title} account was not used, because ${steering.why}.`,
      };
    }
    const facts = await store.botFacts(botId);
    const approval = await store.approvalFor(botId, serverId);
    if (approval) {
      if (
        admits(
          approval,
          facts.ownerUserId,
          await store.actorFacts(actorId),
          steering,
        )
      ) {
        return { allowed: true };
      }
    }
    const filed = await store.fileRequest({
      botId,
      serverId,
      reason: "refused_call",
      requestedBy: actorId,
      proposed: exposureOf(facts),
    });
    if (filed.created) {
      await recordAuditEvent(audit, {
        eventType: "shared_use.requested",
        targetType: "mcp_server",
        targetId: serverId,
        actorUserId: actorId,
        ...(initiator ? { initiator } : {}),
        payload: {
          bot: botId,
          server: serverId,
          reason: "refused_call",
          request: filed.id,
        },
      });
    }
    return { allowed: false, message };
  };
}
