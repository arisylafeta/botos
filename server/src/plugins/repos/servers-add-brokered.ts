import { and, eq, isNull } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import { brokeredConnections, mcpServers } from "../../db/schema";
import { BROKERED_PROFILE, toolkitOfFor } from "../access";
import {
  type BrokerConnection,
  BrokerUnconfiguredError,
  type Decides,
  schemeKind,
} from "../broker";
import type { StoreContext } from "./context";
import { schemeFor } from "./tool-helpers";
import {
  CatalogueEntryUnknownError,
  CustomServerRefusedError,
  type ServerRecord,
} from "./types";

export type AddServerCallbacks = {
  refreshTools: (
    serverId: string,
    actorId?: string,
  ) => Promise<{ tools: number }>;
  listServers: () => Promise<ServerRecord[]>;
};

export async function addBrokeredAppRecord(
  ctx: StoreContext,
  cb: AddServerCallbacks,
  input: {
    slug: string;
    title: string;
    logo?: string | null;
    by: string;
    connection: BrokerConnection;
  },
): Promise<ServerRecord> {
  const { broker, brokerProvider, database, auditStore } = ctx;
  if (!broker) throw new BrokerUnconfiguredError(brokerProvider, "operator");
  const profile = BROKERED_PROFILE[brokerProvider];
  const url = `${profile.scheme}${input.slug}`;
  const rowId = `${profile.idPrefix}${input.slug}`;
  if (toolkitOfFor(brokerProvider, url) !== input.slug) {
    throw new CustomServerRefusedError(
      `${input.slug} isn't a name an app can have. An app is named in letters, numbers, underscores and hyphens.`,
    );
  }
  const recorded = await ctx.brokeredAppScheme(input.slug);
  const configured = await broker.ensureAuthConfig({
    toolkit: input.slug,
    name: input.title,
    connection: input.connection,
  });
  const scheme =
    configured === "standing"
      ? (recorded ?? schemeFor(input.connection))
      : schemeFor(input.connection);
  await database
    .insert(mcpServers)
    .values({
      id: rowId,
      title: input.title,
      logo: input.logo ?? null,
      vendor: profile.vendor,
      url,
      provenance: brokerProvider,
      credentialId: null,
      authScheme: scheme,
      accountMode: input.connection.kind === "no-auth" ? null : "personal",
      addedBy: input.by,
    })
    .onConflictDoUpdate({
      target: mcpServers.id,
      set: {
        title: input.title,
        logo: input.logo ?? null,
        url,
        provenance: brokerProvider,
        vendor: profile.vendor,
        addedBy: input.by,
        updatedAt: new Date(),
      },
    });
  const answering = (await ctx.brokeredAppRow(input.slug))?.id ?? rowId;
  type _EnableNamesTheRow = Decides<
    "upsert" | "scheme" | "actions" | "trail" | "answer",
    {
      upsert: "minted";
      scheme: "answering";
      actions: "answering";
      trail: "answering";
      answer: "answering";
    },
    "minted" | "answering"
  >;
  const connections = await database
    .select({ app: brokeredConnections.app })
    .from(brokeredConnections)
    .where(
      and(
        eq(brokeredConnections.provider, brokerProvider),
        eq(brokeredConnections.app, input.slug),
      ),
    )
    .limit(1);
  if (configured !== "standing" && connections.length === 0) {
    await database
      .update(mcpServers)
      .set({ authScheme: scheme, updatedAt: new Date() })
      .where(eq(mcpServers.id, answering));
  }
  const [settled] = await database
    .select({ authScheme: mcpServers.authScheme })
    .from(mcpServers)
    .where(eq(mcpServers.id, answering))
    .limit(1);
  if (schemeKind(settled?.authScheme ?? null) !== "none") {
    await database
      .update(mcpServers)
      .set({ accountMode: "personal", updatedAt: new Date() })
      .where(and(eq(mcpServers.id, answering), isNull(mcpServers.accountMode)));
  }
  await recordAuditEvent(auditStore, {
    eventType: "configuration.changed",
    targetType: "mcp_server",
    targetId: answering,
    payload: {
      actor: input.by,
      change: "mcp_server_added",
      server: answering,
      url,
      provenance: brokerProvider,
    },
  });
  await cb.refreshTools(answering);
  const added = (await cb.listServers()).find(
    (server) => server.id === answering,
  );
  if (!added) throw new CatalogueEntryUnknownError(answering);
  return added;
}
