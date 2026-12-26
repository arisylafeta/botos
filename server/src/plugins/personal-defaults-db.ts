import { and, eq, isNull, like, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { enterpriseSettings } from "../db/schema/admin";
import { agentProfiles } from "../db/schema/coworker";
import { learningSettings } from "../db/schema/learning";
import {
  mcpServers,
  mcpTools,
  pluginGrants,
  skills,
} from "../db/schema/plugins";

export const GRANTED_BY = "openbot:personal-defaults";
export const DEFAULT_APPS_SETTING = "personal_default_apps";

export function skillsGivenSetting(agentId: string): string {
  return `personal_skills_given:${agentId}`;
}

export type PersonalDefaultsDeps = {
  tools(serverId: string): Promise<{ ref: string }[]>;
  bots(): Promise<string[]>;
  granted(agentId: string, serverId: string): Promise<Set<string>>;
  servers(): Promise<string[]>;
  skillExists(slug: string): Promise<boolean>;
  skills(): Promise<string[]>;
  heldSkills(agentId: string): Promise<Set<string>>;
  skillsGiven(agentId: string): Promise<boolean>;
  rememberSkillsGiven(agentId: string): Promise<void>;
  includeEveryBotInLearning(): Promise<string[]>;
};

export type DefaultAppsMemory = {
  added(): Promise<Set<string>>;
  remember(app: string): Promise<void>;
};

export function personalDefaultsDeps(database: Database): PersonalDefaultsDeps {
  return {
    async tools(serverId) {
      const rows = await database
        .select({ name: mcpTools.name })
        .from(mcpTools)
        .where(eq(mcpTools.serverId, serverId));
      return rows.map((row) => ({ ref: `${serverId}/${row.name}` }));
    },
    async bots() {
      const rows = await database
        .select({ id: agentProfiles.agentId })
        .from(agentProfiles)
        .where(isNull(agentProfiles.deletedAt));
      return rows.map((row) => row.id);
    },
    async granted(agentId, serverId) {
      const rows = await database
        .select({ ref: pluginGrants.ref })
        .from(pluginGrants)
        .where(
          and(
            eq(pluginGrants.kind, "mcp"),
            eq(pluginGrants.agentId, agentId),
            like(pluginGrants.ref, `${serverId}/%`),
          ),
        );
      return new Set(rows.map((row) => row.ref));
    },
    async servers() {
      const rows = await database
        .select({ id: mcpServers.id })
        .from(mcpServers);
      return rows.map((row) => row.id);
    },
    async skills() {
      const rows = await database.select({ slug: skills.slug }).from(skills);
      return rows.map((row) => row.slug);
    },
    async heldSkills(agentId) {
      const rows = await database
        .select({ ref: pluginGrants.ref })
        .from(pluginGrants)
        .where(
          and(
            eq(pluginGrants.kind, "skill"),
            eq(pluginGrants.agentId, agentId),
          ),
        );
      return new Set(rows.map((row) => row.ref));
    },
    async skillsGiven(agentId) {
      const [row] = await database
        .select({ key: enterpriseSettings.key })
        .from(enterpriseSettings)
        .where(eq(enterpriseSettings.key, skillsGivenSetting(agentId)))
        .limit(1);
      return row !== undefined;
    },
    async rememberSkillsGiven(agentId) {
      await database
        .insert(enterpriseSettings)
        .values({
          key: skillsGivenSetting(agentId),
          value: { value: true },
          updatedBy: GRANTED_BY,
        })
        .onConflictDoNothing();
    },
    async includeEveryBotInLearning() {
      const rows = await database.execute<{ bots: string[] }>(sql`
        WITH old AS (
          SELECT ${learningSettings.settings} AS settings
          FROM ${learningSettings}
          WHERE ${learningSettings.id} = 'current'
          FOR UPDATE
        )
        UPDATE ${learningSettings}
        SET settings = jsonb_set(
              ${learningSettings.settings},
              '{agents}',
              COALESCE(
                (SELECT jsonb_object_agg(bot, target)
                 FROM jsonb_each(${learningSettings.settings}->'agents') AS mapping(bot, target)
                 WHERE target <> 'null'::jsonb),
                '{}'::jsonb
              )
            ),
            updated_at = now()
        FROM old
        WHERE ${learningSettings.id} = 'current'
          AND jsonb_typeof(old.settings->'agents') = 'object'
          AND EXISTS (
            SELECT 1 FROM jsonb_each(old.settings->'agents') AS mapping(bot, target)
            WHERE target = 'null'::jsonb
          )
        RETURNING (
          SELECT COALESCE(array_agg(bot ORDER BY bot), '{}')
          FROM jsonb_each(old.settings->'agents') AS mapping(bot, target)
          WHERE target = 'null'::jsonb
        ) AS bots
      `);
      return [...rows].flatMap((row) => row.bots);
    },
    async skillExists(slug) {
      const [row] = await database
        .select({ slug: skills.slug })
        .from(skills)
        .where(eq(skills.slug, slug))
        .limit(1);
      return row !== undefined;
    },
  };
}

export function personalDefaultAppsMemory(
  database: Database,
): DefaultAppsMemory {
  const added = async () => {
    const [row] = await database
      .select({ value: enterpriseSettings.value })
      .from(enterpriseSettings)
      .where(eq(enterpriseSettings.key, DEFAULT_APPS_SETTING));
    const apps = (row?.value as { value?: unknown } | undefined)?.value;
    return new Set(
      Array.isArray(apps)
        ? apps.filter((app): app is string => typeof app === "string")
        : [],
    );
  };
  return {
    added,
    async remember(app) {
      const value = { value: [...new Set([...(await added()), app])].sort() };
      await database
        .insert(enterpriseSettings)
        .values({ key: DEFAULT_APPS_SETTING, value, updatedBy: GRANTED_BY })
        .onConflictDoUpdate({
          target: enterpriseSettings.key,
          set: { value, updatedBy: GRANTED_BY, updatedAt: new Date() },
        });
    },
  };
}
