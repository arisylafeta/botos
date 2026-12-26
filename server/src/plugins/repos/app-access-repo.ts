import { asc, eq } from "drizzle-orm";
import { type AuditEventInput, recordAuditEvent } from "../../audit";
import { mcpServers, mcpTools } from "../../db/schema";
import { brokeredProvenance } from "../access";
import {
  type AppAccess,
  type AppAccessFacts,
  type AppAccessRequestKind,
  accountOf,
  type OwnerGrants,
  ownerGrantsOf,
  unavailableReason,
} from "../app-access";
import { catalogueEntry, classifyTool } from "../catalogue";
import {
  type AppCandidate,
  type AppDirectory,
  type AppInspection,
  createAppAccessHelpers,
  heldPerPerson,
  type SharedAudienceCheck,
} from "./app-access-describe";
import {
  type AppAccessRequestRecord,
  type AppAccessRequestStatus,
  AppAccessRequestsRepo,
} from "./app-access-requests-repo";
import type { StoreContext } from "./context";

export type {
  AppAccessRequestRecord,
  AppAccessRequestStatus,
  AppDirectory,
  AppInspection,
  SharedAudienceCheck,
};

export type GiveableApp = Pick<
  AppAccess,
  "key" | "displayName" | "logo" | "account"
>;

export class AppAccessRepo {
  private readonly helpers: ReturnType<typeof createAppAccessHelpers>;
  private readonly requests: AppAccessRequestsRepo;

  constructor(private readonly ctx: StoreContext) {
    this.helpers = createAppAccessHelpers(ctx);
    this.requests = new AppAccessRequestsRepo(ctx);
  }

  async appAccessForBot(input: {
    userId: string;
    agentId: string;
    composioConfigured: boolean;
    directory?: AppDirectory;
    sharedAudience?: SharedAudienceCheck;
    ownerGrantsAllowed?: boolean;
  }): Promise<AppAccess[]> {
    const granted = await this.helpers.grantedServerIds(input.agentId);
    if (granted.size === 0) return [];
    const byRow = await this.helpers.appsByRow(await this.helpers.allRows());
    const apps = new Map<string, AppCandidate>();
    const missing: string[] = [];
    for (const serverId of granted) {
      const app = byRow.get(serverId);
      if (app) apps.set(app.key, app);
      else missing.push(serverId);
    }
    const listed = missing.some(this.helpers.isBrokeredId)
      ? await this.helpers.readDirectory(input.directory)
      : null;
    for (const serverId of missing) {
      const app =
        (await this.helpers.absentFor(serverId, undefined, listed)) ??
        this.helpers.absent({
          key: serverId,
          title: serverId,
          provider: "custom",
        });
      if (!apps.has(app.key)) apps.set(app.key, app);
    }
    const described = await this.helpers.describe([...apps.values()], input);
    return described
      .map((item) => item.access)
      .sort((left, right) => left.displayName.localeCompare(right.displayName));
  }

  async inspectApp(input: {
    app: string;
    agentId: string;
    userId: string | null;
    composioConfigured: boolean;
    directory?: AppDirectory;
    sharedAudience?: SharedAudienceCheck;
    ownerGrantsAllowed?: boolean;
  }): Promise<AppInspection | null> {
    const candidate = await this.helpers.candidateFor(
      input.app,
      input.directory,
      await this.helpers.grantedServerIds(input.agentId),
    );
    if (!candidate) return null;
    const [described] = await this.helpers.describe([candidate], input);
    return described ?? null;
  }

  async giveableApps(input: {
    userId: string;
    composioConfigured: boolean;
  }): Promise<GiveableApp[]> {
    const apps = [
      ...new Set(
        (await this.helpers.appsByRow(await this.helpers.allRows())).values(),
      ),
    ];
    const connections = await this.helpers.connectionFacts(apps, input.userId);
    const giveable: GiveableApp[] = [];
    for (const app of apps) {
      const own =
        brokeredProvenance(app.provider) && app.toolkit
          ? connections.personalBrokered.get(app.toolkit)
          : heldPerPerson(app)
            ? app.rowIds
                .map((id) => connections.personalHeld.get(id))
                .find((value) => value !== undefined)
            : undefined;
      const facts: AppAccessFacts = {
        provider: app.provider,
        present: app.present,
        composioConfigured: input.composioConfigured,
        authScheme: app.authScheme,
        listedConnect: app.listedConnect,
        accountMode: app.accountMode,
        catalogueAuth: app.auth,
        hasCredential: app.hasCredential,
        granted: false,
        ownerGrants: app.ownerGrants,
        mayGiveOwn: true,
        personal: own ? { usable: own.usable } : null,
        shared: null,
        sharedAdmitted: null,
      };
      if (unavailableReason(facts) !== null) continue;
      if (ownerGrantsOf(facts) !== "any") continue;
      const account = accountOf(facts);
      if (account === "personal" && !own?.usable) continue;
      giveable.push({
        key: app.key,
        displayName: app.title,
        logo: app.logo,
        account,
      });
    }
    return giveable.sort((left, right) =>
      left.displayName.localeCompare(right.displayName),
    );
  }

  async setOwnerGrants(input: {
    serverId: string;
    ownerGrants: OwnerGrants | null;
    by: string;
  }): Promise<boolean> {
    const [row] = await this.ctx.database
      .select({ url: mcpServers.url, ownerGrants: mcpServers.ownerGrants })
      .from(mcpServers)
      .where(eq(mcpServers.id, input.serverId))
      .limit(1);
    if (!row) return false;
    await this.ctx.database
      .update(mcpServers)
      .set({ ownerGrants: input.ownerGrants, updatedAt: new Date() })
      .where(eq(mcpServers.url, row.url));
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "configuration.changed",
      targetType: "mcp_server",
      targetId: input.serverId,
      payload: {
        actor: input.by,
        change: "owner_grants_changed",
        from: row.ownerGrants,
        to: input.ownerGrants,
      },
    });
    return true;
  }

  async appTools(serverId: string): Promise<{ ref: string; read: boolean }[]> {
    const rows = await this.ctx.database
      .select({ name: mcpTools.name, effect: mcpTools.effect })
      .from(mcpTools)
      .where(eq(mcpTools.serverId, serverId))
      .orderBy(asc(mcpTools.name));
    const entry = catalogueEntry(serverId);
    return rows.map((row) => ({
      ref: `${serverId}/${row.name}`,
      read: classifyTool(entry, row.name, true, row.effect) === "read",
    }));
  }

  fileAppAccessRequest(input: {
    requestedBy: string;
    agentId: string | null;
    appKey: string;
    appTitle: string;
    kind: AppAccessRequestKind;
  }) {
    return this.requests.fileAppAccessRequest(input);
  }

  countPendingAppAccessRequests(requestedBy: string) {
    return this.requests.countPendingAppAccessRequests(requestedBy);
  }

  claimAppAccessRequest(input: { id: string; by: string }) {
    return this.requests.claimAppAccessRequest(input);
  }

  releaseAppAccessRequest(input: { id: string; by: string }) {
    return this.requests.releaseAppAccessRequest(input);
  }

  appAccessRequest(id: string) {
    return this.requests.appAccessRequest(id);
  }

  pendingAppAccessRequests(filter: { requestedBy?: string; appKey?: string }) {
    return this.requests.pendingAppAccessRequests(filter);
  }

  closeAppAccessRequest(input: {
    id: string;
    status: Exclude<AppAccessRequestStatus, "pending">;
    by: string;
    requestedBy?: string;
  }) {
    return this.requests.closeAppAccessRequest(input);
  }

  async recordAppAccessEvent(
    event: Omit<AuditEventInput, "targetType"> & {
      eventType:
        | "app_access.cancelled"
        | "app_access.approved"
        | "app_access.dismissed"
        | "app_access.refused"
        | "app_access.owner_granted"
        | "app_access.owner_revoked"
        | "shared_use.owner_approved"
        | "shared_use.owner_withdrawn";
    },
  ): Promise<void> {
    await recordAuditEvent(this.ctx.auditStore, {
      ...event,
      targetType: "mcp_server",
    });
  }
}
