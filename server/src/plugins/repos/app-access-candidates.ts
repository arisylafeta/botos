import { and, asc, eq } from "drizzle-orm";
import { mcpServers, pluginGrants } from "../../db/schema";
import { BROKERED_PROFILE, toolkitOfFor } from "../access";
import type {
  AppAccess,
  AppConnect,
  AppProvider,
  OwnerGrants,
  Unavailable,
} from "../app-access";
import type { BrokerApp, BrokerConnection } from "../broker";
import {
  CATALOGUE,
  type CatalogueAuth,
  type CatalogueEntry,
  catalogueEntry,
  offeredHere,
} from "../catalogue";
import { authOf, type RemoteOAuthConfig } from "../remote-oauth";
import type { StoreContext } from "./context";

export type AppDirectory = () => Promise<BrokerApp[]>;

export type AppInspection = {
  access: AppAccess;
  unavailable: Unavailable | null;
  answeringId: string | null;
  rowIds: string[];
  toolkit: string | null;
  entry: CatalogueEntry | null;
  sharedUsable: boolean;
  vouched: boolean;
};

export type SharedAudienceCheck = (input: {
  botId: string;
  serverId: string;
  actorId: string;
}) => Promise<boolean>;

export type AppCandidate = {
  key: string;
  title: string;
  logo: string | null;
  provider: AppProvider;
  present: boolean;
  answeringId: string | null;
  rowIds: string[];
  toolkit: string | null;
  entry: CatalogueEntry | null;
  auth: CatalogueAuth | null;
  authScheme: string | null;
  listedConnect: AppConnect;
  accountMode: "personal" | "shared" | null;
  hasCredential: boolean;
  ownerGrants: OwnerGrants | null;
  vouched: boolean;
};

type ServerRow = {
  id: string;
  title: string;
  logo: string | null;
  url: string;
  provenance: string;
  authScheme: string | null;
  accountMode: "personal" | "shared" | null;
  credentialId: string | null;
  ownerGrants: OwnerGrants | null;
  oauth: RemoteOAuthConfig | null;
};

export const heldPerPerson = (app: AppCandidate) =>
  app.provider === "catalogue" ||
  (app.provider === "custom" && app.auth?.kind === "user-oauth");

function connectOfListing(connection: BrokerConnection): AppConnect {
  switch (connection.kind) {
    case "consent":
    case "self-registering":
      return "consent";
    case "fields":
    case "no-auth":
    case "unsupported":
      return null;
  }
}

export function createAppCandidateHelpers(ctx: StoreContext) {
  const { database, brokeredAppRowsAt, brokerProvider } = ctx;
  const { scheme, idPrefix } = BROKERED_PROFILE[brokerProvider];
  const isBrokeredId = (id: string) => id.startsWith(idPrefix);
  const slugOfId = (id: string) =>
    isBrokeredId(id) ? id.slice(idPrefix.length) : id;

  async function allRows(): Promise<ServerRow[]> {
    return database
      .select({
        id: mcpServers.id,
        title: mcpServers.title,
        logo: mcpServers.logo,
        url: mcpServers.url,
        provenance: mcpServers.provenance,
        authScheme: mcpServers.authScheme,
        accountMode: mcpServers.accountMode,
        credentialId: mcpServers.credentialId,
        ownerGrants: mcpServers.ownerGrants,
        oauth: mcpServers.oauth,
      })
      .from(mcpServers)
      .orderBy(asc(mcpServers.id));
  }

  async function appsByRow(rows: ServerRow[]) {
    const toolkitOfRow = new Map<string, string>();
    for (const row of rows) {
      const toolkit =
        row.provenance === brokerProvider
          ? toolkitOfFor(brokerProvider, row.url)
          : null;
      if (toolkit && !catalogueEntry(row.id)) toolkitOfRow.set(row.id, toolkit);
    }
    const answering = await brokeredAppRowsAt([
      ...new Set([...toolkitOfRow.values()].map((t) => `${scheme}${t}`)),
    ]);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const apps = new Map<string, AppCandidate>();
    const byRow = new Map<string, AppCandidate>();
    for (const row of rows) {
      const toolkit = toolkitOfRow.get(row.id) ?? null;
      const head = toolkit ? answering.get(`${scheme}${toolkit}`) : undefined;
      const key = head?.id ?? row.id;
      let app = apps.get(key);
      if (!app) {
        const source = byId.get(key) ?? row;
        const entry = toolkit ? null : catalogueEntry(row.id);
        app = {
          key,
          title: entry?.title ?? source.title,
          logo: source.logo,
          provider: toolkit ? brokerProvider : entry ? "catalogue" : "custom",
          present: true,
          answeringId: key,
          rowIds: [],
          toolkit,
          entry,
          auth: toolkit ? null : authOf(entry, source),
          authScheme: toolkit ? (head?.authScheme ?? null) : source.authScheme,
          listedConnect: null,
          accountMode: toolkit ? (head?.accountMode ?? null) : null,
          hasCredential: source.credentialId !== null,
          ownerGrants: source.ownerGrants,
          vouched: true,
        };
        apps.set(key, app);
      }
      app.rowIds.push(row.id);
      byRow.set(row.id, app);
    }
    return byRow;
  }

  function absent(input: {
    key: string;
    title: string;
    logo?: string | null;
    provider: AppProvider;
    toolkit?: string | null;
    entry?: CatalogueEntry | null;
    vouched?: boolean;
    listedConnect?: AppConnect;
  }): AppCandidate {
    return {
      key: input.key,
      title: input.title,
      logo: input.logo ?? null,
      provider: input.provider,
      present: false,
      answeringId: null,
      rowIds: [],
      toolkit: input.toolkit ?? null,
      entry: input.entry ?? null,
      auth: input.entry?.auth ?? null,
      authScheme: null,
      listedConnect: input.listedConnect ?? null,
      accountMode: null,
      hasCredential: false,
      ownerGrants: null,
      vouched: input.vouched ?? true,
    };
  }

  async function readDirectory(directory: AppDirectory | undefined) {
    if (!directory) return null;
    try {
      return await directory();
    } catch {
      return null;
    }
  }

  async function absentFor(
    key: string,
    directory: AppDirectory | undefined,
    listed: BrokerApp[] | null | undefined,
  ): Promise<AppCandidate | null> {
    const entry = catalogueEntry(key);
    if (entry) {
      return absent({
        key: entry.key,
        title: entry.title,
        provider: "catalogue",
        entry,
      });
    }
    const slug = slugOfId(key);
    if (toolkitOfFor(brokerProvider, `${scheme}${slug}`) !== slug) return null;
    const apps = listed === undefined ? await readDirectory(directory) : listed;
    const app = apps?.find((candidate) => candidate.slug === slug);
    if (app) {
      return absent({
        key: `${idPrefix}${app.slug}`,
        title: app.name,
        logo: app.logo,
        provider: brokerProvider,
        toolkit: app.slug,
        listedConnect: connectOfListing(app.connection),
      });
    }
    if (isBrokeredId(key)) {
      return absent({
        key,
        title: slug,
        provider: brokerProvider,
        toolkit: slug,
        vouched: false,
      });
    }
    return null;
  }

  async function candidateFor(
    app: string,
    directory: AppDirectory | undefined,
    granted: Set<string>,
  ): Promise<AppCandidate | null> {
    const asked = app.trim();
    if (!asked) return null;
    const lower = asked.toLowerCase();
    const byRow = await appsByRow(await allRows());
    const enabled = [...new Set(byRow.values())];
    const byId = byRow.get(asked);
    if (byId) return byId;
    const typed = slugOfId(asked);
    const slug = slugOfId(lower);
    for (const wanted of new Set([typed, slug])) {
      for (const candidate of enabled) {
        if (candidate.toolkit === wanted) return candidate;
      }
    }
    const keyed = catalogueEntry(lower);
    if (keyed && (offeredHere(keyed) || byRow.has(keyed.key))) {
      return byRow.get(keyed.key) ?? absentFor(keyed.key, undefined, null);
    }
    const titled = enabled.filter(
      (candidate) => candidate.title.toLowerCase() === lower,
    );
    const held = titled.find((candidate) =>
      [candidate.key, ...candidate.rowIds].some((id) => granted.has(id)),
    );
    if (held ?? titled[0]) return held ?? titled[0] ?? null;
    const entry = CATALOGUE.find(
      (item) => item.title.toLowerCase() === lower && offeredHere(item),
    );
    if (entry) return absentFor(entry.key, undefined, null);
    const listed = await readDirectory(directory);
    const named =
      (typed !== slug
        ? listed?.find((candidate) => candidate.slug === typed)
        : undefined) ??
      listed?.find(
        (candidate) =>
          candidate.slug === slug || candidate.name.toLowerCase() === lower,
      );
    if (named) return absentFor(`${idPrefix}${named.slug}`, undefined, listed);
    const unoffered = catalogueEntry(asked);
    if (unoffered && !offeredHere(unoffered)) return null;
    return absentFor(isBrokeredId(lower) ? lower : asked, undefined, listed);
  }

  async function grantsByServer(
    agentId: string,
  ): Promise<Map<string, { byAdmin: boolean }>> {
    const grants = await database
      .select({ ref: pluginGrants.ref, grantedAs: pluginGrants.grantedAs })
      .from(pluginGrants)
      .where(
        and(eq(pluginGrants.kind, "mcp"), eq(pluginGrants.agentId, agentId)),
      );
    const servers = new Map<string, { byAdmin: boolean }>();
    for (const grant of grants) {
      const serverId = grant.ref.split("/")[0] ?? "";
      if (!serverId) continue;
      const byAdmin = grant.grantedAs !== "owner";
      servers.set(serverId, {
        byAdmin: byAdmin || (servers.get(serverId)?.byAdmin ?? false),
      });
    }
    return servers;
  }

  async function grantedServerIds(agentId: string): Promise<Set<string>> {
    return new Set((await grantsByServer(agentId)).keys());
  }

  return {
    isBrokeredId,
    allRows,
    appsByRow,
    absent,
    readDirectory,
    absentFor,
    candidateFor,
    grantsByServer,
    grantedServerIds,
  };
}
