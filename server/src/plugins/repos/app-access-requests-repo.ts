import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, isNull, type SQL } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import { agents, appAccessRequests, users } from "../../db/schema";
import type { AppAccessRequestKind } from "../app-access";
import type { StoreContext } from "./context";
import { iso } from "./tool-helpers";

export type AppAccessRequestStatus =
  | "pending"
  | "approved"
  | "dismissed"
  | "cancelled";

export type AppAccessRequestRecord = {
  id: string;
  appKey: string;
  appTitle: string;
  kind: AppAccessRequestKind;
  status: AppAccessRequestStatus;
  agentId: string | null;
  botName: string | null;
  requestedBy: string;
  requesterEmail: string | null;
  requesterName: string | null;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
};

function isUniqueViolation(error: unknown): boolean {
  type Driver = { errno?: unknown };
  return [
    error as Driver | null | undefined,
    (error as { cause?: Driver } | null | undefined)?.cause,
  ].some((candidate) => candidate?.errno === "23505");
}

export class AppAccessRequestsRepo {
  constructor(private readonly ctx: StoreContext) {}

  private async requestRows(
    where: SQL | undefined,
  ): Promise<AppAccessRequestRecord[]> {
    const rows = await this.ctx.database
      .select({
        request: appAccessRequests,
        botName: agents.name,
        requesterEmail: users.email,
        requesterName: users.name,
      })
      .from(appAccessRequests)
      .leftJoin(agents, eq(agents.id, appAccessRequests.agentId))
      .leftJoin(users, eq(users.id, appAccessRequests.requestedBy))
      .where(where)
      .orderBy(desc(appAccessRequests.createdAt), asc(appAccessRequests.id));
    return rows.map((row) => ({
      id: row.request.id,
      appKey: row.request.appKey,
      appTitle: row.request.appTitle,
      kind: row.request.kind,
      status: row.request.status,
      agentId: row.request.agentId,
      botName: row.botName,
      requestedBy: row.request.requestedBy,
      requesterEmail: row.requesterEmail,
      requesterName: row.requesterName,
      createdAt: iso(row.request.createdAt) ?? "",
      resolvedAt: iso(row.request.resolvedAt),
      resolvedBy: row.request.resolvedBy,
    }));
  }

  async fileAppAccessRequest(input: {
    requestedBy: string;
    agentId: string | null;
    appKey: string;
    appTitle: string;
    kind: AppAccessRequestKind;
  }): Promise<{ request: AppAccessRequestRecord; created: boolean }> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const id = randomUUID();
      const inserted = await this.ctx.database
        .insert(appAccessRequests)
        .values({ id, ...input })
        .onConflictDoNothing()
        .returning({ id: appAccessRequests.id });
      const [request] = await this.requestRows(
        inserted.length > 0
          ? eq(appAccessRequests.id, id)
          : and(
              eq(appAccessRequests.requestedBy, input.requestedBy),
              eq(appAccessRequests.appKey, input.appKey),
              eq(appAccessRequests.kind, input.kind),
              eq(appAccessRequests.status, "pending"),
              input.agentId === null
                ? isNull(appAccessRequests.agentId)
                : eq(appAccessRequests.agentId, input.agentId),
            ),
      );
      if (request) {
        if (inserted.length > 0) {
          await recordAuditEvent(this.ctx.auditStore, {
            eventType: "app_access.requested",
            targetType: "mcp_server",
            targetId: input.appKey,
            actorUserId: input.requestedBy,
            payload: {
              request: id,
              app: input.appKey,
              bot: input.agentId,
              kind: input.kind,
            },
          });
        }
        return { request, created: inserted.length > 0 };
      }
    }
    throw new Error(
      `A request for ${input.appKey} was neither filed nor found pending.`,
    );
  }

  async countPendingAppAccessRequests(requestedBy: string): Promise<number> {
    const [row] = await this.ctx.database
      .select({ count: count() })
      .from(appAccessRequests)
      .where(
        and(
          eq(appAccessRequests.requestedBy, requestedBy),
          eq(appAccessRequests.status, "pending"),
        ),
      );
    return row?.count ?? 0;
  }

  claimAppAccessRequest(input: {
    id: string;
    by: string;
  }): Promise<AppAccessRequestRecord | null> {
    return this.closeAppAccessRequest({
      id: input.id,
      status: "approved",
      by: input.by,
    });
  }

  async releaseAppAccessRequest(input: { id: string; by: string }) {
    const claimed = and(
      eq(appAccessRequests.id, input.id),
      eq(appAccessRequests.status, "approved"),
      eq(appAccessRequests.resolvedBy, input.by),
    );
    try {
      await this.ctx.database
        .update(appAccessRequests)
        .set({ status: "pending", resolvedAt: null, resolvedBy: null })
        .where(claimed);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      await this.ctx.database
        .update(appAccessRequests)
        .set({ status: "cancelled", resolvedAt: new Date() })
        .where(claimed);
    }
  }

  async appAccessRequest(id: string): Promise<AppAccessRequestRecord | null> {
    const [request] = await this.requestRows(eq(appAccessRequests.id, id));
    return request ?? null;
  }

  pendingAppAccessRequests(filter: {
    requestedBy?: string;
    appKey?: string;
  }): Promise<AppAccessRequestRecord[]> {
    return this.requestRows(
      and(
        eq(appAccessRequests.status, "pending"),
        filter.requestedBy
          ? eq(appAccessRequests.requestedBy, filter.requestedBy)
          : undefined,
        filter.appKey ? eq(appAccessRequests.appKey, filter.appKey) : undefined,
      ),
    );
  }

  async closeAppAccessRequest(input: {
    id: string;
    status: Exclude<AppAccessRequestStatus, "pending">;
    by: string;
    requestedBy?: string;
  }): Promise<AppAccessRequestRecord | null> {
    const [closed] = await this.ctx.database
      .update(appAccessRequests)
      .set({
        status: input.status,
        resolvedAt: new Date(),
        resolvedBy: input.by,
      })
      .where(
        and(
          eq(appAccessRequests.id, input.id),
          eq(appAccessRequests.status, "pending"),
          input.requestedBy
            ? eq(appAccessRequests.requestedBy, input.requestedBy)
            : undefined,
        ),
      )
      .returning({ id: appAccessRequests.id });
    if (!closed) return null;
    const [record] = await this.requestRows(
      eq(appAccessRequests.id, closed.id),
    );
    return record ?? null;
  }
}
