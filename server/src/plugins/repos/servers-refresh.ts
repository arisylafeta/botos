import { sanitizeRunError } from "@openbot/shared/run-error";
import { and, asc, eq, sql } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  databaseComplaint,
  isQueryFailure,
  reasonWithoutStatement,
  withoutStatement,
} from "../../db/query-failure";
import { mcpServers, mcpTools } from "../../db/schema";
import { catalogueEntry, tokenHeaderFor } from "../catalogue";
import type { ListedTool } from "../connector-types";
import {
  canonicalJson,
  detectToolDrift,
  fingerprintTools,
  MAX_DISCOVERY_CONCURRENCY,
  mapWithConcurrency,
} from "../mcp-integrity";
import { transportFor } from "../transport";
import type { StoreContext } from "./context";
import {
  effectiveUrl,
  initiatedBy,
  isDeploymentFault,
  storableTools,
  unlistedAdvertisedTools,
} from "./tool-helpers";
import {
  DEPLOYMENT_ACTOR,
  LISTING_REVISION,
  PluginInvariantError,
  type StorableTool,
} from "./types";

function sameListing(
  held: (typeof mcpTools.$inferSelect)[],
  wanted: StorableTool[],
): boolean {
  if (held.length !== wanted.length) return false;
  const saved = new Map(held.map((tool) => [tool.name, tool]));
  return wanted.every((tool) => {
    const was = saved.get(tool.name);
    return (
      was !== undefined &&
      was.vendorName === tool.vendorName &&
      was.description === tool.description &&
      canonicalJson(was.inputSchema) === canonicalJson(tool.inputSchema) &&
      was.effect === tool.effect &&
      was.destructive === tool.destructive &&
      was.unclassified === tool.unclassified &&
      was.declaredRead === tool.declaredRead &&
      was.version === tool.version
    );
  });
}

export class ServerRefreshRepo {
  constructor(private readonly ctx: StoreContext) {}

  async refreshTools(
    serverId: string,
    actorId = "",
  ): Promise<{ tools: number }> {
    const { database, auditStore, requireServer, connectionTokenFor } =
      this.ctx;
    const { row, entry, access } = await requireServer(serverId);
    const auditActor = actorId || DEPLOYMENT_ACTOR;
    const transport = transportFor(access.transport);
    if (access.credential === "brokered" && !access.toolkit) {
      throw new PluginInvariantError(
        `${row.id} resolves to a brokered credential with no app in its url, so there is nothing to ask what it offers.`,
      );
    }
    let listed: ListedTool[];
    try {
      const token = transport.listNeedsCredential
        ? (await connectionTokenFor(row, entry, actorId, access)).token
        : undefined;
      listed = await transport.listTools({
        url: effectiveUrl(row, entry),
        token,
        tokenHeader: tokenHeaderFor(entry),
      });
    } catch (error) {
      if (isDeploymentFault(error)) {
        throw isQueryFailure(error)
          ? new PluginInvariantError(
              `${row.id}: asking this app what it offers failed on a query of this deployment's own, so nothing about the app was learned and nothing it holds was changed. ${databaseComplaint(error)}`,
            )
          : error;
      }
      const message = sanitizeRunError(reasonWithoutStatement(error));
      await database
        .update(mcpServers)
        .set({ lastError: message.slice(0, 400), updatedAt: new Date() })
        .where(eq(mcpServers.id, serverId));
      return { tools: 0 };
    }

    const previousTools = await database
      .select()
      .from(mcpTools)
      .where(eq(mcpTools.serverId, serverId));

    if (listed.length === 0 && previousTools.length > 0) {
      await database
        .update(mcpServers)
        .set({
          lastError: `This app was asked and answered with no actions at all, so the ${previousTools.length} already recorded for it were kept rather than deleted. Check whether it still publishes them, then refresh again.`,
          updatedAt: new Date(),
        })
        .where(eq(mcpServers.id, serverId));
      return { tools: previousTools.length };
    }

    let storable: StorableTool[];
    let skipped: string[];
    try {
      ({ rows: storable, skipped } = storableTools(serverId, listed));
    } catch (error) {
      const reason =
        error instanceof Error ? withoutStatement(error) : String(error);
      await database
        .update(mcpServers)
        .set({
          lastError:
            `This app answered with an action whose schema could not be stored as it arrived, so the actions already recorded for it were kept rather than replaced. ${reason}`.slice(
              0,
              400,
            ),
          updatedAt: new Date(),
        })
        .where(eq(mcpServers.id, serverId));
      return { tools: 0 };
    }

    const skippedSentence =
      skipped.length > 0
        ? `This app listed ${skipped.length === 1 ? "an action" : `${skipped.length} actions`} that cannot be offered to a model, so ${skipped.length === 1 ? "it was" : "they were"} left out: ${skipped.map((name) => `"${name}"`).join(", ")}. A tool name may only use letters, digits, underscores and hyphens.`
        : null;
    if (skipped.length > 0) {
      console.warn(
        JSON.stringify({
          type: "mcp-tools-unofferable-names-skipped",
          serverId,
          names: skipped,
        }),
      );
    }
    if (
      storable.length === 0 &&
      skippedSentence !== null &&
      previousTools.length > 0
    ) {
      await database
        .update(mcpServers)
        .set({
          lastError:
            `Nothing else was listed, so the ${previousTools.length} actions already recorded for this app were kept rather than deleted. ${skippedSentence}`.slice(
              0,
              400,
            ),
          skippedTools: skipped,
          updatedAt: new Date(),
        })
        .where(eq(mcpServers.id, serverId));
      return { tools: previousTools.length };
    }

    const pinnedDigests = fingerprintTools(
      previousTools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as Record<string, unknown>,
        effect: tool.effect ?? undefined,
        destructive: tool.destructive,
        unclassified: tool.unclassified,
        declaredRead: tool.declaredRead,
      })),
    );
    const liveCandidateTools = storable.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      effect: tool.effect ?? undefined,
      destructive: tool.destructive,
      unclassified: tool.unclassified,
      declaredRead: tool.declaredRead,
    }));
    const driftedTools =
      previousTools.length > 0
        ? detectToolDrift(pinnedDigests, liveCandidateTools)
        : [];

    try {
      await database.transaction(async (transaction) => {
        await transaction
          .delete(mcpTools)
          .where(eq(mcpTools.serverId, serverId));
        if (storable.length > 0) {
          await transaction.insert(mcpTools).values(storable);
        }
      });
    } catch (error) {
      throw new PluginInvariantError(
        `${row.id}: the actions this app listed were not stored, so what it already had is unchanged. ${databaseComplaint(error)}`,
      );
    }

    await database
      .update(mcpServers)
      .set({
        toolsRefreshedAt: new Date(),
        lastError: null,
        skippedTools: skipped.length > 0 ? skipped : null,
        listingRevision: LISTING_REVISION,
        updatedAt: new Date(),
      })
      .where(eq(mcpServers.id, serverId));

    if (driftedTools.length > 0) {
      const liveDigests = fingerprintTools(liveCandidateTools);
      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: "mcp_server",
        targetId: serverId,
        ...initiatedBy(auditActor),
        payload: {
          actor: auditActor,
          change: "mcp_tool_drift_detected",
          server: serverId,
          driftedTools: [...driftedTools],
          digests: Object.fromEntries(
            driftedTools.map((name) => [
              name,
              {
                previous: pinnedDigests.get(name) ?? null,
                current: liveDigests.get(name) ?? null,
              },
            ]),
          ),
        },
      });
    }

    const advertised = new Set(storable.map((tool) => tool.name));
    const stranded = [
      ...(await this.ctx.mcpGrantsForServers([serverId])).entries(),
    ]
      .filter(([ref]) => !advertised.has(ref.slice(serverId.length + 1)))
      .sort(([left], [right]) => left.localeCompare(right));
    if (stranded.length > 0) {
      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: "mcp_server",
        targetId: serverId,
        ...initiatedBy(auditActor),
        payload: {
          actor: auditActor,
          change: "grants_not_advertised",
          server: serverId,
          refs: stranded.map(([ref]) => ref),
          bots: [...new Set(stranded.flatMap(([, agents]) => agents))],
          note: "Held by a Bot and not offered to any model, because this server no longer advertises the tool. Offered again if it starts.",
        },
      });
    }

    const unlisted = unlistedAdvertisedTools(entry, [...advertised]);
    if (unlisted.length > 0) {
      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: "mcp_server",
        targetId: serverId,
        ...initiatedBy(auditActor),
        payload: {
          actor: auditActor,
          change: "unlisted_tools_advertised",
          server: serverId,
          tools: unlisted,
          note: "Advertised by this server and not named in its reviewed write list, so each is offered to models as a read. This vendor has no read-only scope behind that list, so anything here that writes should be added to the entry.",
        },
      });
    }
    return { tools: storable.length };
  }

  async refreshOwnListings(): Promise<string[]> {
    const refreshed: string[] = [];
    const rows = await this.ctx.database
      .select({ id: mcpServers.id })
      .from(mcpServers)
      .orderBy(asc(mcpServers.id));
    await mapWithConcurrency(
      rows,
      MAX_DISCOVERY_CONCURRENCY,
      async ({ id }) => {
        const kind = catalogueEntry(id)?.transport;
        if (!kind || !transportFor(kind).listIsThisCode) return;
        try {
          const { row, entry } = await this.ctx.requireServer(id);
          const listed = await transportFor(kind).listTools({
            url: effectiveUrl(row, entry),
            tokenHeader: tokenHeaderFor(entry),
          });
          const held = await this.ctx.database
            .select()
            .from(mcpTools)
            .where(eq(mcpTools.serverId, id));
          if (sameListing(held, storableTools(id, listed).rows)) return;
          await this.refreshTools(id);
          refreshed.push(id);
        } catch (error) {
          console.warn(
            JSON.stringify({
              type: "own-app-tools-refresh-failed",
              serverId: id,
              error: reasonWithoutStatement(error),
            }),
          );
        }
      },
    );
    return refreshed.sort();
  }

  async relistOutdatedBrokeredApps(): Promise<string[]> {
    if (!this.ctx.broker) return [];
    const outdated = await this.ctx.database
      .select({ id: mcpServers.id })
      .from(mcpServers)
      .where(
        and(
          eq(mcpServers.provenance, this.ctx.brokerProvider),
          sql`${mcpServers.listingRevision} < ${LISTING_REVISION}`,
        ),
      )
      .orderBy(asc(mcpServers.id));
    const behind: string[] = [];
    await mapWithConcurrency(
      outdated,
      MAX_DISCOVERY_CONCURRENCY,
      async ({ id }) => {
        try {
          await this.refreshTools(id);
        } catch (error) {
          console.warn(
            JSON.stringify({
              type: "brokered-app-relist-failed",
              serverId: id,
              error: reasonWithoutStatement(error),
            }),
          );
        }
        const [after] = await this.ctx.database
          .select({ revision: mcpServers.listingRevision })
          .from(mcpServers)
          .where(eq(mcpServers.id, id));
        if (after && after.revision < LISTING_REVISION) behind.push(id);
      },
    );
    return behind.sort();
  }

  async discoverToolsOnConnect(
    serverId: string,
    userId: string,
  ): Promise<{ tools: number } | null> {
    const [held] = await this.ctx.database
      .select({ name: mcpTools.name })
      .from(mcpTools)
      .where(eq(mcpTools.serverId, serverId))
      .limit(1);
    if (held) return null;
    return this.refreshTools(serverId, userId);
  }
}
