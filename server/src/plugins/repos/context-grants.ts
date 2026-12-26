import { researchRoleOf } from "@openbot/shared/research";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { mcpTools, pluginGrants, skillTools } from "../../db/schema";
import type { PluginKind } from "./types";

export function createGrantLookupHelpers(database: Database) {
  async function grantsFor(kind: PluginKind, refs: string[]) {
    if (refs.length === 0) return new Map<string, string[]>();
    const rows = await database
      .select()
      .from(pluginGrants)
      .where(and(eq(pluginGrants.kind, kind), inArray(pluginGrants.ref, refs)));
    const byRef = new Map<string, string[]>();
    for (const row of rows) {
      byRef.set(row.ref, [...(byRef.get(row.ref) ?? []), row.agentId]);
    }
    return byRef;
  }

  async function mcpGrantsWithAuthorityForServers(serverIds: string[]) {
    if (serverIds.length === 0) {
      return {
        all: new Map<string, string[]>(),
        owner: new Map<string, string[]>(),
      };
    }
    const rows = await database
      .select({
        ref: pluginGrants.ref,
        agentId: pluginGrants.agentId,
        grantedAs: pluginGrants.grantedAs,
      })
      .from(pluginGrants)
      .where(
        and(
          eq(pluginGrants.kind, "mcp"),
          inArray(sql`split_part(${pluginGrants.ref}, '/', 1)`, serverIds),
        ),
      );
    const all = new Map<string, string[]>();
    const owner = new Map<string, string[]>();
    for (const row of rows) {
      all.set(row.ref, [...(all.get(row.ref) ?? []), row.agentId]);
      if (row.grantedAs === "owner") {
        owner.set(row.ref, [...(owner.get(row.ref) ?? []), row.agentId]);
      }
    }
    return { all, owner };
  }

  async function mcpGrantsForServers(serverIds: string[]) {
    return (await mcpGrantsWithAuthorityForServers(serverIds)).all;
  }

  async function toolsDeclaredBy(skillIds: string[]) {
    if (skillIds.length === 0) return new Map<string, string[]>();
    const rows = await database
      .select()
      .from(skillTools)
      .where(inArray(skillTools.skillId, skillIds))
      .orderBy(asc(skillTools.ref));
    const bySkill = new Map<string, string[]>();
    for (const row of rows) {
      bySkill.set(row.skillId, [...(bySkill.get(row.skillId) ?? []), row.ref]);
    }
    return bySkill;
  }

  async function knownToolRefs(refs: string[]) {
    if (refs.length === 0) return new Set<string>();
    const roles = refs.filter((ref) => researchRoleOf(ref) !== null);
    const servers = [...new Set(refs.map((ref) => ref.split("/")[0] ?? ""))];
    const rows = await database
      .select({ serverId: mcpTools.serverId, name: mcpTools.name })
      .from(mcpTools)
      .where(inArray(mcpTools.serverId, servers));
    const known = new Set(rows.map((row) => `${row.serverId}/${row.name}`));
    return new Set([...roles, ...refs.filter((ref) => known.has(ref))]);
  }

  return {
    grantsFor,
    mcpGrantsForServers,
    mcpGrantsWithAuthorityForServers,
    toolsDeclaredBy,
    knownToolRefs,
  };
}
