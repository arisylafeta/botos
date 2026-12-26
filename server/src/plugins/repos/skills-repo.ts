import { and, asc, eq, isNull, ne, or } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  agentProfiles,
  agents,
  mcpServers,
  mcpTools,
  pluginGrants,
  skills,
  skillTools,
  vendorNameOf,
} from "../../db/schema";
import { currentEdition } from "../../edition";
import type { StoreContext } from "./context";
import {
  PluginRefusedError,
  type SkillActor,
  SkillOwnershipConflictError,
  type SkillRecord,
} from "./types";

export class SkillsRepo {
  constructor(private readonly ctx: StoreContext) {}

  async listSkills(actor?: SkillActor): Promise<SkillRecord[]> {
    const visible =
      !actor || actor.isAdmin
        ? undefined
        : or(isNull(skills.ownerUserId), eq(skills.ownerUserId, actor.id));
    const rows = await this.ctx.database
      .select()
      .from(skills)
      .where(visible)
      .orderBy(asc(skills.title));
    const grants = await this.ctx.grantsFor(
      "skill",
      rows.map((row) => row.slug),
    );
    const declared = await this.ctx.toolsDeclaredBy(rows.map((row) => row.id));
    return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      ownerUserId: row.ownerUserId,
      title: row.title,
      summary: row.summary,
      instructions: row.instructions,
      origin: row.origin,
      installedBy: row.installedBy,
      grantedTo: grants.get(row.slug) ?? [],
      tools: declared.get(row.id) ?? [],
    }));
  }

  async skillOwner(slug: string): Promise<string | null | undefined> {
    const [row] = await this.ctx.database
      .select({ ownerUserId: skills.ownerUserId })
      .from(skills)
      .where(eq(skills.slug, slug))
      .limit(1);
    return row ? row.ownerUserId : undefined;
  }

  async agentCanHandOn(agentId: string): Promise<boolean | undefined> {
    const [row] = await this.ctx.database
      .select({ id: agents.id })
      .from(agents)
      .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(and(eq(agents.id, agentId), isNull(agentProfiles.deletedAt)))
      .limit(1);
    return row ? true : undefined;
  }

  async agentIsRegistered(agentId: string): Promise<boolean> {
    const [row] = await this.ctx.database
      .select({ id: agents.id })
      .from(agents)
      .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(and(eq(agents.id, agentId), isNull(agentProfiles.deletedAt)))
      .limit(1);
    return row !== undefined;
  }

  async serverExists(serverId: string): Promise<boolean> {
    if (!serverId) return false;
    const [row] = await this.ctx.database
      .select({ id: mcpServers.id })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId))
      .limit(1);
    return row !== undefined;
  }

  async serverPublishesAction(
    serverId: string,
    action: string,
  ): Promise<boolean> {
    if (!serverId || !action) return false;
    const [row] = await this.ctx.database
      .select({ name: vendorNameOf() })
      .from(mcpTools)
      .where(and(eq(mcpTools.serverId, serverId), eq(vendorNameOf(), action)))
      .limit(1);
    return row !== undefined;
  }

  async agentOwner(agentId: string): Promise<string | null | undefined> {
    const [row] = await this.ctx.database
      .select({ ownerUserId: agentProfiles.ownerUserId })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, agentId))
      .limit(1);
    return row ? row.ownerUserId : undefined;
  }

  async installSkill(input: {
    slug: string;
    title: string;
    summary: string;
    instructions: string;
    origin?: string;
    ownerUserId: string | null;
    allowAnyOwner?: boolean;
    autoGrant?: boolean;
    tools?: string[];
    by: string;
  }): Promise<void> {
    const declared =
      input.tools === undefined
        ? undefined
        : [...new Set(input.tools.map((ref) => ref.trim()).filter(Boolean))];
    if (declared !== undefined && declared.length > 0) {
      const known = await this.ctx.knownToolRefs(declared);
      const unknown = declared.filter((ref) => !known.has(ref));
      if (unknown.length > 0) {
        throw new PluginRefusedError(
          `No tool by that name has been seen here: ${unknown.join(", ")}. A skill names tools as serverId/toolName, and the server has to have been refreshed at least once.`,
          null,
        );
      }
    }
    const ownerGuard = input.allowAnyOwner
      ? undefined
      : input.ownerUserId === null
        ? isNull(skills.ownerUserId)
        : eq(skills.ownerUserId, input.ownerUserId);
    const written = await this.ctx.database
      .insert(skills)
      .values({
        id: input.slug,
        slug: input.slug,
        ownerUserId: input.ownerUserId,
        title: input.title,
        summary: input.summary,
        instructions: input.instructions,
        origin: input.origin ?? "yours",
        installedBy: input.by,
      })
      .onConflictDoUpdate({
        target: skills.slug,
        set: {
          title: input.title,
          summary: input.summary,
          instructions: input.instructions,
          origin: input.origin ?? "yours",
          updatedAt: new Date(),
        },
        ...(ownerGuard ? { setWhere: ownerGuard } : {}),
      })
      .returning({ slug: skills.slug });
    if (written.length === 0) throw new SkillOwnershipConflictError(input.slug);
    if (declared !== undefined) {
      await this.ctx.database
        .delete(skillTools)
        .where(eq(skillTools.skillId, input.slug));
      if (declared.length > 0) {
        await this.ctx.database.insert(skillTools).values(
          declared.map((ref) => ({
            skillId: input.slug,
            ref,
            declaredBy: input.by,
          })),
        );
      }
    }
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "configuration.changed",
      targetType: "skill",
      targetId: input.slug,
      payload: {
        actor: input.by,
        change: "skill_installed",
        skill: input.slug,
        ...(declared === undefined ? {} : { declares: declared }),
      },
    });
  }

  async uninstallSkill(slug: string, by: string): Promise<void> {
    await this.ctx.database.transaction(async (transaction) => {
      await transaction
        .delete(pluginGrants)
        .where(and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, slug)));
      await transaction.delete(skills).where(eq(skills.slug, slug));
    });
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "configuration.changed",
      targetType: "skill",
      targetId: slug,
      payload: { actor: by, change: "skill_uninstalled", skill: slug },
    });
  }

  async botsReachableFrom(agentId: string): Promise<string[]> {
    if (currentEdition() === "personal") {
      const rows = await this.ctx.database
        .select({ id: agents.id })
        .from(agents)
        .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .where(and(ne(agents.id, agentId), isNull(agentProfiles.deletedAt)));
      return rows.map((row) => row.id);
    }
    const rows = await this.ctx.database
      .select({ ref: pluginGrants.ref })
      .from(pluginGrants)
      .innerJoin(agents, eq(agents.id, pluginGrants.agentId))
      .where(
        and(eq(pluginGrants.kind, "bot"), eq(pluginGrants.agentId, agentId)),
      );
    const reachable = new Set(rows.map((row) => row.ref));
    const [source] = await this.ctx.database
      .select({ ownerUserId: agentProfiles.ownerUserId })
      .from(agentProfiles)
      .where(
        and(
          eq(agentProfiles.agentId, agentId),
          isNull(agentProfiles.deletedAt),
        ),
      )
      .limit(1);
    if (source?.ownerUserId !== null && source?.ownerUserId !== undefined) {
      const sameOwnerRows = await this.ctx.database
        .select({ id: agents.id })
        .from(agents)
        .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .where(
          and(
            ne(agents.id, agentId),
            eq(agentProfiles.ownerUserId, source.ownerUserId),
            isNull(agentProfiles.deletedAt),
          ),
        );
      for (const row of sameOwnerRows) reachable.add(row.id);
    }
    return [...reachable];
  }
}
