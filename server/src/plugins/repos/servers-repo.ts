import { and, asc, eq, inArray } from "drizzle-orm";
import { brokeredConnections, mcpServers, mcpTools } from "../../db/schema";
import { accessFor, toolkitOfFor } from "../access";
import { ownerGrantsOf } from "../app-access";
import type { BrokerConnection } from "../broker";
import {
  catalogueEntry,
  classifyTool,
  labelledRead,
  summaryFor,
} from "../catalogue";
import { sharedAccountOnly } from "../deployment-clients";
import { authOf, type RemoteOAuthConfig } from "../remote-oauth";
import {
  type AccountMode,
  type AccountRef,
  asAccountRef,
} from "../shared-accounts";
import type { StoreContext } from "./context";
import {
  addCatalogueServer,
  addCustomServerRecord,
  storeServerKeyRecord,
} from "./servers-add";
import { addBrokeredAppRecord } from "./servers-add-brokered";
import { ServerRefreshRepo } from "./servers-refresh";
import { removeServerRecord } from "./servers-remove";
import { effectiveUrl, iso } from "./tool-helpers";
import {
  PluginInvariantError,
  type ServerAddress,
  type ServerRecord,
} from "./types";

export class ServersRepo {
  private readonly refreshRepo: ServerRefreshRepo;

  constructor(private readonly ctx: StoreContext) {
    this.refreshRepo = new ServerRefreshRepo(ctx);
  }

  private get callbacks() {
    return {
      refreshTools: (serverId: string, actorId?: string) =>
        this.refreshTools(serverId, actorId),
      listServers: () => this.listServers(),
    };
  }

  get brokerProvider() {
    return this.ctx.brokerProvider;
  }

  accountRefFor(serverId: string, actorId: string) {
    return this.ctx.accountRefFor(serverId, actorId);
  }

  refreshTools(serverId: string, actorId = "") {
    return this.refreshRepo.refreshTools(serverId, actorId);
  }

  refreshOwnListings() {
    return this.refreshRepo.refreshOwnListings();
  }

  relistOutdatedBrokeredApps() {
    return this.refreshRepo.relistOutdatedBrokeredApps();
  }

  discoverToolsOnConnect(serverId: string, userId: string) {
    return this.refreshRepo.discoverToolsOnConnect(serverId, userId);
  }

  removeServer(serverId: string, by: string) {
    return removeServerRecord(this.ctx, serverId, by);
  }

  addServer(input: {
    key: string;
    instanceHost?: string;
    credentialId?: string;
    by: string;
  }): Promise<ServerRecord> {
    return addCatalogueServer(this.ctx, this.callbacks, input);
  }

  storeServerKey(input: { serverId: string; token: string }): Promise<string> {
    return storeServerKeyRecord(this.ctx, input);
  }

  async revokeServerKey(credentialId: string): Promise<void> {
    await this.ctx.credentials.revoke(credentialId);
  }

  addCustomServer(input: {
    id: string;
    title: string;
    url: string;
    credentialId?: string;
    entraScope?: string | null;
    by: string;
    actorId?: string;
    oauth?: RemoteOAuthConfig | null;
  }): Promise<ServerRecord> {
    return addCustomServerRecord(this.ctx, this.callbacks, input);
  }

  addBrokeredApp(input: {
    slug: string;
    title: string;
    logo?: string | null;
    by: string;
    connection: BrokerConnection;
  }): Promise<ServerRecord> {
    return addBrokeredAppRecord(this.ctx, this.callbacks, input);
  }

  async listServers(): Promise<ServerRecord[]> {
    const { database, brokerProvider, brokeredAppRowsAt } = this.ctx;
    const rows = await database
      .select()
      .from(mcpServers)
      .orderBy(asc(mcpServers.title));
    if (rows.length === 0) return [];
    const tools = await database
      .select()
      .from(mcpTools)
      .where(
        inArray(
          mcpTools.serverId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(mcpTools.name));
    const { all: grants, owner: ownerGrants } =
      await this.ctx.mcpGrantsWithAuthorityForServers(
        rows.map((row) => row.id),
      );
    const advertised = new Set(
      tools.map((tool) => `${tool.serverId}/${tool.name}`),
    );
    const brokeredApps = await brokeredAppRowsAt(
      rows
        .filter((row) => toolkitOfFor(brokerProvider, row.url) !== null)
        .map((row) => row.url),
    );
    const deploymentHeld = new Set(
      (
        await database
          .select({ app: brokeredConnections.app })
          .from(brokeredConnections)
          .where(
            and(
              eq(brokeredConnections.provider, brokerProvider),
              eq(brokeredConnections.holder, "deployment"),
            ),
          )
      ).map((held) => held.app),
    );

    return rows.map((row) => {
      const entry = catalogueEntry(row.id);
      const toolkit = toolkitOfFor(brokerProvider, row.url);
      const app = toolkit ? brokeredApps.get(row.url) : undefined;
      let ownCredential = false;
      try {
        ownCredential = accessFor(
          toolkit
            ? {
                ...row,
                authScheme: app?.authScheme ?? null,
                accountMode: app?.accountMode ?? null,
              }
            : row,
          entry,
        ).ownCredential;
      } catch {}
      const auth = authOf(entry, row);
      const authScheme = toolkit ? (app?.authScheme ?? null) : row.authScheme;
      const accountMode = toolkit
        ? (app?.accountMode ?? null)
        : row.accountMode;
      return {
        id: row.id,
        title: row.title,
        logo: row.logo,
        vendor: row.vendor,
        url: effectiveUrl(row, entry),
        summary: entry ? summaryFor(entry) : "",
        docsUrl: entry?.docsUrl ?? "",
        provenance: row.provenance,
        hasCredential: row.credentialId !== null,
        toolsRefreshedAt: iso(row.toolsRefreshedAt),
        lastError: row.lastError,
        skippedTools: row.skippedTools ?? [],
        addedBy: row.addedBy,
        dynamicClient:
          auth?.kind === "user-oauth" && auth.clientRegistration === "dynamic",
        signIn: !entry && row.oauth !== null,
        authScheme,
        accountMode,
        entraScope: row.entraScope,
        sharedVendorConnected:
          toolkit !== null &&
          app?.accountMode === "shared" &&
          deploymentHeld.has(toolkit),
        sharedOnly:
          toolkit !== null && sharedAccountOnly(app?.authScheme ?? null),
        ownCredential,
        ownerGrants: ownerGrantsOf({
          provider: toolkit ? brokerProvider : entry ? "catalogue" : "custom",
          authScheme,
          accountMode,
          catalogueAuth: auth,
          ownerGrants: row.ownerGrants,
        }),
        ownerGrantsChosen: row.ownerGrants,
        tools: tools
          .filter((tool) => tool.serverId === row.id)
          .map((tool) => {
            const ref = `${tool.serverId}/${tool.name}`;
            return {
              serverId: tool.serverId,
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema as Record<string, unknown>,
              ref,
              effect: classifyTool(entry, tool.name, true, tool.effect),
              destructive: tool.destructive,
              labelledRead: labelledRead(entry, tool.name, tool),
              grantedTo: grants.get(ref) ?? [],
              ownerGrantedTo: ownerGrants.get(ref) ?? [],
            };
          }),
        withdrawn: [...grants.entries()]
          .filter(
            ([ref]) => ref.startsWith(`${row.id}/`) && !advertised.has(ref),
          )
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([ref, grantedTo]) => ({
            ref,
            name: ref.slice(row.id.length + 1),
            grantedTo,
          })),
      };
    });
  }

  async serverAddress(serverId: string): Promise<ServerAddress | undefined> {
    const [row] = await this.ctx.database
      .select({
        id: mcpServers.id,
        title: mcpServers.title,
        url: mcpServers.url,
        authScheme: mcpServers.authScheme,
      })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId))
      .limit(1);
    if (!row) return undefined;
    const toolkit = toolkitOfFor(this.ctx.brokerProvider, row.url);
    if (!toolkit) return { ...row, accountMode: null };
    const app = await this.ctx.brokeredAppRow(toolkit);
    return {
      ...row,
      authScheme: app?.authScheme ?? null,
      accountMode: app?.accountMode ?? null,
    };
  }

  async remoteSignIn(
    serverId: string,
  ): Promise<{ title: string; config: RemoteOAuthConfig } | null> {
    if (catalogueEntry(serverId)) return null;
    const [row] = await this.ctx.database
      .select({ title: mcpServers.title, oauth: mcpServers.oauth })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId))
      .limit(1);
    return row?.oauth ? { title: row.title, config: row.oauth } : null;
  }

  async serverUrls(): Promise<string[]> {
    const rows = await this.ctx.database
      .select({ url: mcpServers.url })
      .from(mcpServers)
      .orderBy(asc(mcpServers.id));
    return rows.map((row) => row.url);
  }

  async accountsOn(
    serverId: string,
  ): Promise<{ toolkit: string; accounts: AccountRef[] } | null> {
    const [row] = await this.ctx.database
      .select({ url: mcpServers.url })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId))
      .limit(1);
    const toolkit = row ? toolkitOfFor(this.ctx.brokerProvider, row.url) : null;
    if (!toolkit) return null;
    const held = await this.ctx.database
      .select({
        holder: brokeredConnections.holder,
        userId: brokeredConnections.userId,
        vendorUserId: brokeredConnections.vendorUserId,
      })
      .from(brokeredConnections)
      .where(
        and(
          eq(brokeredConnections.provider, this.ctx.brokerProvider),
          eq(brokeredConnections.app, toolkit),
        ),
      );
    return {
      toolkit,
      accounts: held.map((item): AccountRef => {
        const account = asAccountRef(item);
        if (!account) {
          throw new PluginInvariantError(
            `${toolkit} holds a connection row whose holder and user id name no account, so the accounts standing for it cannot be listed.`,
          );
        }
        return account;
      }),
    };
  }

  async setAccountModeColumns(
    serverId: string,
    mode: AccountMode,
    sharedVendorUserId: string | null,
  ) {
    const [dialled] = await this.ctx.database
      .select({ url: mcpServers.url })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId))
      .limit(1);
    const toolkit = dialled
      ? toolkitOfFor(this.ctx.brokerProvider, dialled.url)
      : null;
    const app = toolkit ? await this.ctx.brokeredAppRow(toolkit) : null;
    await this.ctx.database
      .update(mcpServers)
      .set({ accountMode: mode, sharedVendorUserId })
      .where(eq(mcpServers.id, app?.id ?? serverId));
  }
}
