import { and, asc, eq, inArray } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import { mcpTools, pluginGrants, skills } from "../../db/schema";
import { catalogueEntry, classifyTool } from "../catalogue";
import type { StoreContext } from "./context";
import { grantTargetType, initiatedBy, toolNameFor } from "./tool-helpers";
import type { GrantedPlugins, PluginKind } from "./types";

export class GrantsRepo {
  constructor(private readonly ctx: StoreContext) {}

  async grant(
    kind: PluginKind,
    ref: string,
    agentId: string,
    by: string,
    as: "admin" | "owner" = "admin",
  ): Promise<void> {
    const insert = this.ctx.database
      .insert(pluginGrants)
      .values({ kind, ref, agentId, grantedBy: by, grantedAs: as });
    if (as === "owner") {
      const written = await insert
        .onConflictDoNothing()
        .returning({ ref: pluginGrants.ref });
      if (written.length === 0) return;
    } else {
      await insert.onConflictDoUpdate({
        target: [pluginGrants.kind, pluginGrants.ref, pluginGrants.agentId],
        set: { grantedBy: by, grantedAs: "admin", updatedAt: new Date() },
      });
    }
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "configuration.changed",
      targetType: grantTargetType(kind),
      targetId: ref,
      ...initiatedBy(by),
      payload: {
        actor: by,
        change: "plugin_granted",
        kind,
        ref,
        bot: agentId,
        ...(as === "owner" ? { grantedAs: "owner" } : {}),
      },
    });
  }

  async grantTools(
    app: string,
    refs: string[],
    agentId: string,
    by: string,
  ): Promise<void> {
    if (refs.length === 0) return;
    await this.ctx.database
      .insert(pluginGrants)
      .values(
        refs.map((ref) => ({
          kind: "mcp",
          ref,
          agentId,
          grantedBy: by,
          grantedAs: "admin" as const,
        })),
      )
      .onConflictDoUpdate({
        target: [pluginGrants.kind, pluginGrants.ref, pluginGrants.agentId],
        set: { grantedBy: by, grantedAs: "admin", updatedAt: new Date() },
      });
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "configuration.changed",
      targetType: "mcp_server",
      targetId: app,
      ...initiatedBy(by),
      payload: {
        actor: by,
        change: "plugin_granted",
        kind: "mcp",
        app,
        refs,
        bot: agentId,
      },
    });
  }

  async revokeOwnerGrants(
    serverIds: string[],
    agentId: string,
    by: string,
  ): Promise<string[]> {
    if (serverIds.length === 0) return [];
    const owned = and(
      eq(pluginGrants.kind, "mcp"),
      eq(pluginGrants.agentId, agentId),
      eq(pluginGrants.grantedAs, "owner"),
    );
    const refs = (
      await this.ctx.database
        .select({ ref: pluginGrants.ref })
        .from(pluginGrants)
        .where(owned)
    )
      .map((row) => row.ref)
      .filter((ref) => serverIds.includes(ref.split("/")[0] ?? ""));
    if (refs.length === 0) return [];
    await this.ctx.database
      .delete(pluginGrants)
      .where(and(owned, inArray(pluginGrants.ref, refs)));
    for (const ref of refs) {
      await recordAuditEvent(this.ctx.auditStore, {
        eventType: "configuration.changed",
        targetType: grantTargetType("mcp"),
        targetId: ref,
        ...initiatedBy(by),
        payload: {
          actor: by,
          change: "plugin_revoked",
          kind: "mcp",
          ref,
          bot: agentId,
          grantedAs: "owner",
        },
      });
    }
    return refs;
  }

  async grantAuthority(
    kind: PluginKind,
    ref: string,
    agentId: string,
  ): Promise<"admin" | "owner" | null> {
    const [row] = await this.ctx.database
      .select({ grantedAs: pluginGrants.grantedAs })
      .from(pluginGrants)
      .where(
        and(
          eq(pluginGrants.kind, kind),
          eq(pluginGrants.ref, ref),
          eq(pluginGrants.agentId, agentId),
        ),
      )
      .limit(1);
    return row?.grantedAs ?? null;
  }

  async revokeOwnerGrant(
    ref: string,
    agentId: string,
    by: string,
  ): Promise<boolean> {
    const deleted = await this.ctx.database
      .delete(pluginGrants)
      .where(
        and(
          eq(pluginGrants.kind, "mcp"),
          eq(pluginGrants.ref, ref),
          eq(pluginGrants.agentId, agentId),
          eq(pluginGrants.grantedAs, "owner"),
        ),
      )
      .returning({ ref: pluginGrants.ref });
    if (deleted.length === 0) return false;
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "configuration.changed",
      targetType: grantTargetType("mcp"),
      targetId: ref,
      ...initiatedBy(by),
      payload: {
        actor: by,
        change: "plugin_revoked",
        kind: "mcp",
        ref,
        bot: agentId,
        grantedAs: "owner",
      },
    });
    return true;
  }

  async recordGrantsChanged(input: {
    app: string;
    agentId: string;
    by: string;
    actorUserId: string;
    added: string[];
    removed: string[];
    authoring?: { source: "english"; text: string };
  }): Promise<void> {
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "plugin.grants_changed",
      targetType: "mcp_server",
      targetId: input.app,
      actorUserId: input.actorUserId,
      payload: {
        actor: input.by,
        app: input.app,
        bot: input.agentId,
        added: input.added,
        removed: input.removed,
        ...(input.authoring ? { authoring: input.authoring } : {}),
      },
    });
  }

  async revoke(
    kind: PluginKind,
    ref: string,
    agentId: string,
    by: string,
  ): Promise<void> {
    await this.ctx.database
      .delete(pluginGrants)
      .where(
        and(
          eq(pluginGrants.kind, kind),
          eq(pluginGrants.ref, ref),
          eq(pluginGrants.agentId, agentId),
        ),
      );
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "configuration.changed",
      targetType: grantTargetType(kind),
      targetId: ref,
      ...initiatedBy(by),
      payload: {
        actor: by,
        change: "plugin_revoked",
        kind,
        ref,
        bot: agentId,
      },
    });
  }

  async listForAgent(agentId: string): Promise<GrantedPlugins> {
    const held = await this.ctx.database
      .select()
      .from(pluginGrants)
      .where(eq(pluginGrants.agentId, agentId));
    if (held.length === 0) return { tools: [], skills: [] };
    const toolRefs = held
      .filter((row) => row.kind === "mcp")
      .map((row) => row.ref);
    const skillSlugs = held
      .filter((row) => row.kind === "skill")
      .map((row) => row.ref);
    const grantedServers = [
      ...new Set(toolRefs.map((ref) => ref.split("/")[0] ?? "")),
    ];
    const toolRows =
      grantedServers.length === 0
        ? []
        : await this.ctx.database
            .select()
            .from(mcpTools)
            .where(inArray(mcpTools.serverId, grantedServers))
            .orderBy(asc(mcpTools.name));
    const granted = new Set(toolRefs);
    const grantedTools = toolRows
      .filter((row) => granted.has(`${row.serverId}/${row.name}`))
      .map((row) => {
        const ref = `${row.serverId}/${row.name}`;
        return {
          ref,
          toolName: toolNameFor(ref),
          description: row.description,
          inputSchema: row.inputSchema as Record<string, unknown>,
          destructive: row.destructive,
          read:
            classifyTool(
              catalogueEntry(row.serverId),
              row.name,
              true,
              row.effect,
            ) === "read",
        };
      });
    const skillRows =
      skillSlugs.length === 0
        ? []
        : await this.ctx.database
            .select()
            .from(skills)
            .where(inArray(skills.slug, skillSlugs));
    const declared = await this.ctx.toolsDeclaredBy(
      skillRows.map((row) => row.id),
    );
    return {
      tools: grantedTools,
      skills: skillRows.map((row) => ({
        slug: row.slug,
        title: row.title,
        summary: row.summary,
        instructions: row.instructions,
        tools: declared.get(row.id) ?? [],
      })),
    };
  }
}
