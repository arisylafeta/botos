import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { createRoleRepository } from "../auth/guards";
import type { OpenBotRole } from "../auth/roles";
import type { Database } from "../db/client";
import {
  agentProfiles,
  mcpServers,
  pluginGrants,
  responsibilities,
  responsibilityTriggers,
  teamBotAssignments,
  teamBotAudience,
  teamBotPublications,
  users,
} from "../db/schema";
import { BROKERED_PROFILE, type BrokerProvider, toolkitOfFor } from "./access";
import type { ActorFacts, ApprovalMember, BotFacts } from "./shared-use";
import type { SharedUseTx } from "./shared-use-requests";

export function createSharedUseFactQueries(
  database: Database,
  provider: BrokerProvider,
) {
  const roles = createRoleRepository(database);
  const scheme = BROKERED_PROFILE[provider].scheme;
  const appOfUrl = (url: string) => toolkitOfFor(provider, url);
  const canonicalUrlOf = (toolkit: string) => `${scheme}${toolkit}`;

  async function rowsOfApp(
    serverId: string,
    executor: Database | SharedUseTx = database,
  ): Promise<{ appId: string; url: string | null; ids: string[] }> {
    const [row] = await executor
      .select({ url: mcpServers.url })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId))
      .limit(1);
    const url = row?.url ?? null;
    const toolkit = url ? appOfUrl(url) : null;
    if (!toolkit) return { appId: serverId, url, ids: [serverId] };
    const canonical = canonicalUrlOf(toolkit);
    const siblings = await executor
      .select({ id: mcpServers.id })
      .from(mcpServers)
      .where(eq(mcpServers.url, canonical))
      .orderBy(asc(mcpServers.id));
    const ids = siblings.map((sibling) => sibling.id);
    if (!ids.includes(serverId)) ids.push(serverId);
    return { appId: siblings[0]?.id ?? serverId, url, ids };
  }

  async function appIdOf(
    serverId: string,
    executor: Database | SharedUseTx = database,
  ): Promise<string> {
    return (await rowsOfApp(serverId, executor)).appId;
  }

  async function sourcesOf(responsibilityId: string): Promise<string[]> {
    const [goal] = await database
      .select({ subscriptions: responsibilities.subscriptions })
      .from(responsibilities)
      .where(eq(responsibilities.id, responsibilityId))
      .limit(1);
    const triggers = await database
      .select({ kind: responsibilityTriggers.kind })
      .from(responsibilityTriggers)
      .where(eq(responsibilityTriggers.responsibilityId, responsibilityId));
    return [
      ...triggers.map((row) => row.kind),
      ...(goal?.subscriptions ?? []).map((row) => row.source),
    ];
  }

  async function botForResponsibility(
    responsibilityId: string,
  ): Promise<string | null> {
    const [goal] = await database
      .select({ agentId: responsibilities.agentId })
      .from(responsibilities)
      .where(eq(responsibilities.id, responsibilityId))
      .limit(1);
    return goal?.agentId ?? null;
  }

  async function botFacts(botId: string): Promise<BotFacts> {
    const [profile] = await database
      .select({
        ownerUserId: agentProfiles.ownerUserId,
        visibility: agentProfiles.visibility,
      })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, botId))
      .limit(1);
    const [published] = await database
      .select({ audience: teamBotPublications.audience })
      .from(teamBotPublications)
      .where(eq(teamBotPublications.agentId, botId))
      .limit(1);
    const listed =
      published?.audience === "people"
        ? await database
            .select({
              kind: teamBotAudience.kind,
              value: teamBotAudience.value,
            })
            .from(teamBotAudience)
            .where(eq(teamBotAudience.agentId, botId))
        : [];
    const assigned = await database
      .select({ group: teamBotAssignments.groupName })
      .from(teamBotAssignments)
      .where(eq(teamBotAssignments.agentId, botId));
    const goals = await database
      .select({ id: responsibilities.id })
      .from(responsibilities)
      .where(eq(responsibilities.agentId, botId));
    const sources = (
      await Promise.all(goals.map((goal) => sourcesOf(goal.id)))
    ).flat();
    return {
      ownerUserId: profile?.ownerUserId ?? null,
      visibility: profile?.visibility ?? "public",
      publication: published
        ? { audience: published.audience, members: listed as ApprovalMember[] }
        : null,
      assignments: assigned.map((row) => row.group),
      sources,
    };
  }

  async function actorFacts(actorId: string): Promise<ActorFacts> {
    const [row] = await database
      .select({ groups: users.groups })
      .from(users)
      .where(eq(users.id, actorId))
      .limit(1);
    const held = await roles
      .rolesForUser(actorId)
      .catch((): OpenBotRole[] => []);
    return {
      actorId,
      isAdmin: held.includes("admin"),
      groups: row?.groups ?? [],
    };
  }

  async function sharedAppsHeldBy(
    botId: string,
  ): Promise<{ serverId: string; title: string }[]> {
    const grants = await database
      .select({ ref: pluginGrants.ref })
      .from(pluginGrants)
      .where(
        and(eq(pluginGrants.kind, "mcp"), eq(pluginGrants.agentId, botId)),
      );
    const serverIds = [
      ...new Set(grants.map((grant) => grant.ref.split("/")[0] ?? "")),
    ].filter(Boolean);
    if (serverIds.length === 0) return [];
    const granted = await database
      .select({ id: mcpServers.id, url: mcpServers.url })
      .from(mcpServers)
      .where(inArray(mcpServers.id, serverIds));
    const toolkitOfRow = (url: string | null) => (url ? appOfUrl(url) : null);
    const canonicalUrls = [
      ...new Set(
        granted
          .map((row) => toolkitOfRow(row.url))
          .filter((toolkit): toolkit is string => Boolean(toolkit))
          .map(canonicalUrlOf),
      ),
    ];
    const atUrls =
      canonicalUrls.length === 0
        ? []
        : await database
            .select({ id: mcpServers.id, url: mcpServers.url })
            .from(mcpServers)
            .where(inArray(mcpServers.url, canonicalUrls))
            .orderBy(asc(mcpServers.id));
    const answeringAt = new Map<string, string>();
    for (const row of atUrls) {
      if (row.url && !answeringAt.has(row.url))
        answeringAt.set(row.url, row.id);
    }
    const appIds = [
      ...new Set(
        granted.map((row) => {
          const toolkit = toolkitOfRow(row.url);
          if (!toolkit) return row.id;
          return answeringAt.get(canonicalUrlOf(toolkit)) ?? row.id;
        }),
      ),
    ];
    return database
      .select({ serverId: mcpServers.id, title: mcpServers.title })
      .from(mcpServers)
      .where(
        and(
          inArray(mcpServers.id, appIds),
          eq(mcpServers.accountMode, "shared"),
        ),
      );
  }

  async function botsHolding(serverId: string): Promise<string[]> {
    const { ids, url } = await rowsOfApp(serverId);
    const toolkit = url ? appOfUrl(url) : null;
    let allIds = ids;
    if (toolkit) {
      const schemeRows = await database
        .select({ id: mcpServers.id, url: mcpServers.url })
        .from(mcpServers)
        .where(sql`${mcpServers.url} like ${`${scheme}%`}`);
      const matching = schemeRows
        .filter((row) => row.url && appOfUrl(row.url) === toolkit)
        .map((row) => row.id);
      allIds = [...new Set([...ids, ...matching])];
    }
    const found = await database
      .selectDistinct({ agentId: pluginGrants.agentId })
      .from(pluginGrants)
      .where(
        and(
          eq(pluginGrants.kind, "mcp"),
          inArray(sql<string>`split_part(${pluginGrants.ref}, '/', 1)`, allIds),
        ),
      );
    return found.map((row) => row.agentId);
  }

  return {
    rowsOfApp,
    appIdOf,
    sourcesOf,
    botForResponsibility,
    botFacts,
    actorFacts,
    sharedAppsHeldBy,
    botsHolding,
  };
}
