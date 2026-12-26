import { and, asc, eq, isNull, sql } from "drizzle-orm";
import {
  brokeredConnections,
  credentials as credentialRows,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  users,
  vendorNameOf,
} from "../../db/schema";
import { BROKERED_PROFILE, toolkitOfFor } from "../access";
import { mightDestroy } from "../catalogue";
import { asksForArguments } from "../composio";
import type { AccountRef } from "../shared-accounts";
import type { StoreContext } from "./context";
import { iso } from "./tool-helpers";
import { IDENTITY_ACTION } from "./types";

export class BrokerConnectionQueries {
  constructor(private readonly ctx: StoreContext) {}

  async brokeredConnectionsFor(userId: string): Promise<
    {
      serverId: string;
      scope: string;
      connectedAt: string;
      verified: boolean;
      verifiedAt: string | null;
      probe: string | null;
      checkable: boolean;
    }[]
  > {
    const { database, brokerProvider, brokeredAppRowsAt } = this.ctx;
    const connections = await database
      .select({
        toolkit: brokeredConnections.app,
        connectedAt: brokeredConnections.connectedAt,
        verified: brokeredConnections.verified,
        verifiedAt: brokeredConnections.verifiedAt,
        probeAction: brokeredConnections.probeAction,
      })
      .from(brokeredConnections)
      .where(
        and(
          eq(brokeredConnections.provider, brokerProvider),
          eq(brokeredConnections.holder, "person"),
          eq(brokeredConnections.userId, userId),
        ),
      );
    const canonical = (toolkit: string) =>
      `${BROKERED_PROFILE[brokerProvider].scheme}${toolkit}`;
    const named = await brokeredAppRowsAt(
      connections.map((row) => canonical(row.toolkit)),
    );
    const rows = connections
      .flatMap((row) => {
        const serverId = named.get(canonical(row.toolkit))?.id;
        return serverId === undefined ? [] : [{ ...row, serverId }];
      })
      .sort((left, right) =>
        left.serverId < right.serverId
          ? -1
          : left.serverId > right.serverId
            ? 1
            : 0,
      );
    return Promise.all(
      rows.map(async (row) => ({
        serverId: row.serverId,
        scope: "",
        connectedAt: iso(row.connectedAt) ?? "",
        verified: row.verified,
        verifiedAt: iso(row.verifiedAt),
        probe: row.probeAction,
        checkable: (await this.probeActionFor(row.serverId)) !== null,
      })),
    );
  }

  async ownConnections(userId: string): Promise<Set<string>> {
    if (!userId) return new Set();
    const { database, brokerProvider } = this.ctx;
    const granted = await database
      .select({ serverId: mcpUserCredentials.serverId })
      .from(mcpUserCredentials)
      .innerJoin(
        credentialRows,
        eq(credentialRows.id, mcpUserCredentials.credentialId),
      )
      .where(
        and(
          eq(mcpUserCredentials.userId, userId),
          isNull(credentialRows.revokedAt),
        ),
      );
    const apps = new Set(
      (
        await database
          .select({ app: brokeredConnections.app })
          .from(brokeredConnections)
          .where(
            and(
              eq(brokeredConnections.provider, brokerProvider),
              eq(brokeredConnections.holder, "person"),
              eq(brokeredConnections.userId, userId),
            ),
          )
      ).map((row) => row.app),
    );
    const brokered =
      apps.size === 0
        ? []
        : (
            await database
              .select({ id: mcpServers.id, url: mcpServers.url })
              .from(mcpServers)
              .where(eq(mcpServers.provenance, brokerProvider))
          ).filter((row) => {
            const app = toolkitOfFor(brokerProvider, row.url);
            return app !== null && apps.has(app);
          });
    return new Set([
      ...granted.map((row) => row.serverId),
      ...brokered.map((row) => row.id),
    ]);
  }

  async deploymentConnectionFor(serverId: string): Promise<{
    connectedAt: string;
    connectedBy: string | null;
    verified: boolean;
    verifiedAt: string | null;
    probe: string | null;
    displayName: string | null;
  } | null> {
    const { database, broker, brokerProvider } = this.ctx;
    const [server] = await database
      .select({ url: mcpServers.url })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId))
      .limit(1);
    const toolkit = server ? toolkitOfFor(brokerProvider, server.url) : null;
    if (!toolkit) return null;
    const [row] = await database
      .select({
        vendorUserId: brokeredConnections.vendorUserId,
        connectedBy: brokeredConnections.connectedBy,
        connectedByEmail: users.email,
        connectedAt: brokeredConnections.connectedAt,
        verified: brokeredConnections.verified,
        verifiedAt: brokeredConnections.verifiedAt,
        probeAction: brokeredConnections.probeAction,
      })
      .from(brokeredConnections)
      .leftJoin(users, eq(users.id, brokeredConnections.connectedBy))
      .where(
        and(
          eq(brokeredConnections.provider, brokerProvider),
          eq(brokeredConnections.app, toolkit),
          eq(brokeredConnections.holder, "deployment"),
        ),
      )
      .limit(1);
    if (!row) return null;
    const displayName = broker
      ? await broker
          .accountName({
            account: { holder: "deployment", vendorUserId: row.vendorUserId },
            toolkit,
          })
          .catch(() => null)
      : null;
    return {
      connectedAt: iso(row.connectedAt) ?? "",
      connectedBy: row.connectedByEmail ?? row.connectedBy,
      verified: row.verified,
      verifiedAt: iso(row.verifiedAt),
      probe: row.probeAction,
      displayName,
    };
  }

  async sharedConnections(): Promise<
    {
      serverId: string;
      scope: "";
      holder: "deployment";
      connected: boolean;
      connectedAt: string | null;
      connectedBy: string | null;
      verified: boolean;
      verifiedAt: string | null;
      probe: string | null;
      checkable: boolean;
      displayName: string | null;
    }[]
  > {
    const { database, brokerProvider, brokeredAppRowsAt, brokeredAppKind } =
      this.ctx;
    const marked = await database
      .select({ id: mcpServers.id, url: mcpServers.url })
      .from(mcpServers)
      .where(eq(mcpServers.accountMode, "shared"))
      .orderBy(asc(mcpServers.id));
    const answering = await brokeredAppRowsAt(
      marked
        .filter((row) => toolkitOfFor(brokerProvider, row.url) !== null)
        .map((row) => row.url),
    );
    const shared = marked.filter(
      (row) => answering.get(row.url)?.id === row.id,
    );
    return Promise.all(
      shared.map(async (server) => {
        const toolkit = toolkitOfFor(brokerProvider, server.url);
        const [connection, kind] = await Promise.all([
          this.deploymentConnectionFor(server.id),
          toolkit ? brokeredAppKind(toolkit) : null,
        ]);
        return {
          serverId: server.id,
          scope: "" as const,
          holder: "deployment" as const,
          connected: connection !== null,
          connectedAt: connection?.connectedAt ?? null,
          connectedBy: connection?.connectedBy ?? null,
          verified: connection?.verified ?? false,
          verifiedAt: connection?.verifiedAt ?? null,
          probe: connection?.probe ?? null,
          checkable:
            connection !== null &&
            kind === "key" &&
            (await this.probeActionFor(server.id)) !== null,
          displayName: connection?.displayName ?? null,
        };
      }),
    );
  }

  async brokeredConnection(input: {
    toolkit: string;
    account: AccountRef;
  }): Promise<{ connectedAt: string } | null> {
    const [row] = await this.ctx.database
      .select({ connectedAt: brokeredConnections.connectedAt })
      .from(brokeredConnections)
      .where(this.ctx.accountRow(input.toolkit, input.account))
      .limit(1);
    return row ? { connectedAt: iso(row.connectedAt) ?? "" } : null;
  }

  async probeActionFor(
    serverId: string,
  ): Promise<{ name: string; version: string } | null> {
    const actions = await this.ctx.database
      .select({
        name: vendorNameOf(),
        inputSchema: mcpTools.inputSchema,
        effect: mcpTools.effect,
        destructive: mcpTools.destructive,
        unclassified: mcpTools.unclassified,
        version: mcpTools.version,
      })
      .from(mcpTools)
      .where(eq(mcpTools.serverId, serverId))
      .orderBy(asc(mcpTools.name));
    const safe = actions.flatMap((action) => {
      if (action.effect !== "read" || mightDestroy(action)) return [];
      const version = action.version?.trim();
      if (!version) return [];
      if (asksForArguments(action.inputSchema)) return [];
      return [{ name: action.name, version }];
    });
    const identity = safe.find((action) => IDENTITY_ACTION.test(action.name));
    return identity ?? safe[0] ?? null;
  }

  async recordBrokeredConnection(input: {
    toolkit: string;
    account: AccountRef;
    connectedBy?: string;
    verified: boolean;
    probeAction: string | null;
    only?: "a row that is still there";
  }): Promise<{ verifiedAt: Date | null; wrote: boolean }> {
    const { database, brokerProvider, accountRow } = this.ctx;
    const verifiedAt = input.verified ? new Date() : null;
    const set = {
      verified: input.verified,
      verifiedAt,
      probeAction: input.probeAction,
      updatedAt: new Date(),
    };
    if (input.only === "a row that is still there") {
      const written = await database
        .update(brokeredConnections)
        .set(set)
        .where(accountRow(input.toolkit, input.account))
        .returning({ vendorUserId: brokeredConnections.vendorUserId });
      return { verifiedAt, wrote: written.length > 0 };
    }
    const connectedAs = input.account.vendorUserId;
    await database
      .insert(brokeredConnections)
      .values({
        provider: brokerProvider,
        app: input.toolkit,
        holder: input.account.holder,
        userId: input.account.holder === "person" ? input.account.userId : null,
        vendorUserId: input.account.vendorUserId,
        connectedBy:
          input.account.holder === "deployment"
            ? (input.connectedBy ?? null)
            : null,
        verified: input.verified,
        verifiedAt,
        probeAction: input.probeAction,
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
              set: { ...set, vendorUserId: connectedAs },
            }
          : {
              target: [brokeredConnections.provider, brokeredConnections.app],
              targetWhere: sql`${brokeredConnections.holder} = 'deployment'`,
              set: input.connectedBy
                ? {
                    ...set,
                    vendorUserId: connectedAs,
                    connectedBy: input.connectedBy,
                  }
                : { ...set, vendorUserId: connectedAs },
            },
      );
    return { verifiedAt, wrote: true };
  }
}
