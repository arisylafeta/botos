import {
  ACTIVE_RUN_STATUSES,
  OPEN_SESSION_STATUSES,
} from "@openbot/shared/background-agents";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  type BackgroundAgentRow,
  backgroundAgentRuns,
  backgroundAgentSessions,
  backgroundAgents,
  pluginGrants,
} from "../../db/schema";
import { BG_AGENT_PLUGIN_GRANT_KIND, type BgAgentActor } from "../actor-types";
import { BgAgentNotFoundError } from "../errors";
import {
  type CredentialAuditEvent,
  recordCredentialAuditEvents,
  revokeVaultSlot,
} from "./credentials";
import {
  hydrateDto,
  hydrateDtos,
  loadManageableRow,
  loadReadableRow,
} from "./row-helpers";
import type {
  BackgroundAgentDto,
  BgAgentCredentialSlot,
  BgAgentRegistryStoreDeps,
} from "./types";

export function createQueryAndDeleteActions(deps: BgAgentRegistryStoreDeps) {
  const { database, auditStore } = deps;

  return {
    async list(actor: BgAgentActor): Promise<BackgroundAgentDto[]> {
      const condition =
        actor.role === "admin"
          ? isNull(backgroundAgents.deletedAt)
          : and(
              isNull(backgroundAgents.deletedAt),
              or(
                eq(backgroundAgents.visibility, "public"),
                eq(backgroundAgents.ownerUserId, actor.id),
              ),
            );
      const rows = await database
        .select()
        .from(backgroundAgents)
        .where(condition)
        .orderBy(desc(backgroundAgents.createdAt));

      return hydrateDtos(database, actor, rows);
    },

    async get(actor: BgAgentActor, id: string): Promise<BackgroundAgentDto> {
      const row = await loadReadableRow(database, actor, id);
      return hydrateDto(database, actor, row);
    },

    /**
     * Soft-delete a Background Agent and atomically revoke all 3 Vault credentials,
     * revoke its callback token, cancel active runs/sessions, and delete Bot grants.
     */
    async delete(
      actor: BgAgentActor,
      id: string,
    ): Promise<{ deleted: true; id: string; revokedCredentialIds: string[] }> {
      const existing = await loadManageableRow(database, actor, id);
      const revokedEvents: CredentialAuditEvent[] = [];

      await database.transaction(async (tx) => {
        const now = new Date();
        const [locked] = await tx
          .select()
          .from(backgroundAgents)
          .where(
            and(
              eq(backgroundAgents.id, id),
              isNull(backgroundAgents.deletedAt),
            ),
          )
          .for("update");

        if (!locked) {
          throw new BgAgentNotFoundError();
        }

        const slotPairs: ReadonlyArray<[BgAgentCredentialSlot, string | null]> =
          [
            ["outbound", locked.outboundCredentialId],
            ["webhook", locked.webhookSecretCredentialId],
            ["device_key", locked.deviceCredentialId],
          ];
        for (const [slot, credId] of slotPairs) {
          const revokedIds = await revokeVaultSlot(deps, tx, id, slot, credId);
          for (const revokedId of revokedIds) {
            revokedEvents.push({
              eventType: "credential.revoked",
              id: revokedId,
              slot,
            });
          }
        }

        await tx
          .update(backgroundAgents)
          .set({
            deletedAt: now,
            enabled: false,
            status: "offline",
            callbackTokenHash: null,
            callbackTokenIssuedAt: null,
            outboundCredentialId: null,
            webhookSecretCredentialId: null,
            deviceCredentialId: null,
            updatedAt: now,
          })
          .where(eq(backgroundAgents.id, id));

        await tx
          .update(backgroundAgentRuns)
          .set({
            status: "cancelled",
            callbackNonceHash: null,
            finishedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(backgroundAgentRuns.backgroundAgentId, id),
              inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
            ),
          );

        await tx
          .update(backgroundAgentSessions)
          .set({
            status: "cancelled",
            closedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(backgroundAgentSessions.backgroundAgentId, id),
              inArray(backgroundAgentSessions.status, [
                ...OPEN_SESSION_STATUSES,
              ]),
            ),
          );

        await tx
          .delete(pluginGrants)
          .where(
            and(
              eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
              eq(pluginGrants.ref, id),
            ),
          );
      });

      await recordCredentialAuditEvents(
        auditStore,
        actor.id,
        id,
        revokedEvents,
      );
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.deleted",
        targetType: "background_agent",
        targetId: id,
        actorUserId: actor.id,
        payload: {
          slug: existing.slug,
          revokedCredentialCount: revokedEvents.length,
        },
      });

      return {
        deleted: true,
        id,
        revokedCredentialIds: revokedEvents.map((c) => c.id),
      };
    },

    /** Auto-bind `default_bot_id` to the messaging Bot when unset. */
    async bindDefaultBotIfUnset(
      backgroundAgentId: string,
      botId: string,
    ): Promise<void> {
      await database
        .update(backgroundAgents)
        .set({ defaultBotId: botId, updatedAt: new Date() })
        .where(
          and(
            eq(backgroundAgents.id, backgroundAgentId),
            isNull(backgroundAgents.defaultBotId),
            isNull(backgroundAgents.deletedAt),
          ),
        );
    },

    /** Lookup an enabled agent by its SHA-256 hashed static callback token (`obot_bga_...`). */
    async findByCallbackTokenHash(
      hash: string,
    ): Promise<BackgroundAgentRow | null> {
      const [row] = await database
        .select()
        .from(backgroundAgents)
        .where(
          and(
            eq(backgroundAgents.callbackTokenHash, hash),
            eq(backgroundAgents.enabled, true),
            isNull(backgroundAgents.deletedAt),
          ),
        )
        .limit(1);
      return row ?? null;
    },

    /** Count active runs for concurrency enforcement. */
    async countActiveRuns(backgroundAgentId: string): Promise<number> {
      const [row] = await database
        .select({ count: sql<number>`count(*)::int` })
        .from(backgroundAgentRuns)
        .where(
          and(
            eq(backgroundAgentRuns.backgroundAgentId, backgroundAgentId),
            inArray(backgroundAgentRuns.status, [...ACTIVE_RUN_STATUSES]),
          ),
        );
      return row?.count ?? 0;
    },
  };
}
