import { and, eq, isNull } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import type { CredentialExecutor } from "../../credentials";
import {
  agentProfiles,
  agents,
  type BackgroundAgentRow,
  backgroundAgents,
  pluginGrants,
} from "../../db/schema";
import {
  BG_AGENT_PLUGIN_GRANT_KIND,
  type BgAgentActor,
  type BotGrantPolicy,
  getBotGrantPolicy,
  mergeLimitsPreservingGrantPolicies,
  readBotGrantPolicies,
} from "../actor-types";
import {
  canReadRow,
  hydrateDtos,
  loadReadableRow,
  visibleGrantWhere,
} from "./row-helpers";
import type {
  BackgroundAgentBotGrantDto,
  BackgroundAgentDto,
  BgAgentRegistryStoreDeps,
} from "./types";
import {
  assertBotCompatibleWithAuthMode,
  assertBotExistsAndManageable,
  assertManageableCompatibleBot,
} from "./validation";

const GRANT_SELECT_FIELDS = {
  ref: pluginGrants.ref,
  agentId: pluginGrants.agentId,
  grantedBy: pluginGrants.grantedBy,
  grantedAs: pluginGrants.grantedAs,
  grantedAt: pluginGrants.grantedAt,
};

const grantPairFilter = (backgroundAgentId: string, botId: string) =>
  and(
    eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
    eq(pluginGrants.ref, backgroundAgentId),
    eq(pluginGrants.agentId, botId),
  );

const botGrantFilter = (botId: string) =>
  and(
    eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
    eq(pluginGrants.agentId, botId),
  );

function toGrantDto(
  grant: {
    ref: string;
    agentId: string;
    grantedBy: string | null;
    grantedAs: "admin" | "owner" | null;
    grantedAt: Date;
  },
  limitsConfig: unknown,
): BackgroundAgentBotGrantDto {
  return {
    backgroundAgentId: grant.ref,
    botId: grant.agentId,
    policy: getBotGrantPolicy(limitsConfig, grant.agentId),
    grantedBy: grant.grantedBy,
    grantedAs: grant.grantedAs,
    grantedAt: grant.grantedAt.toISOString(),
  };
}

async function updateBotGrantPoliciesInTx(
  tx: CredentialExecutor,
  backgroundAgentId: string,
  mutate: (
    current: Record<string, BotGrantPolicy>,
  ) => Record<string, BotGrantPolicy> | null,
): Promise<void> {
  const [locked] = await tx
    .select({ limitsConfig: backgroundAgents.limitsConfig })
    .from(backgroundAgents)
    .where(eq(backgroundAgents.id, backgroundAgentId))
    .for("update");
  if (!locked) return;
  const nextPolicies = mutate(readBotGrantPolicies(locked.limitsConfig));
  if (!nextPolicies) return;
  await tx
    .update(backgroundAgents)
    .set({
      limitsConfig: mergeLimitsPreservingGrantPolicies(
        locked.limitsConfig,
        undefined,
        nextPolicies,
      ),
      updatedAt: new Date(),
    })
    .where(eq(backgroundAgents.id, backgroundAgentId));
}

function removeBotPolicyInTx(
  tx: CredentialExecutor,
  backgroundAgentId: string,
  botId: string,
): Promise<void> {
  return updateBotGrantPoliciesInTx(tx, backgroundAgentId, (current) => {
    if (!(botId in current)) return null;
    const next = { ...current };
    delete next[botId];
    return next;
  });
}

export async function upsertGrantRow(
  tx: CredentialExecutor,
  backgroundAgentId: string,
  botId: string,
  actor: BgAgentActor,
) {
  const grantedAs = actor.role === "admin" ? "admin" : "owner";
  const [grantRow] = await tx
    .insert(pluginGrants)
    .values({
      kind: BG_AGENT_PLUGIN_GRANT_KIND,
      ref: backgroundAgentId,
      agentId: botId,
      grantedBy: actor.id,
      grantedAs,
    })
    .onConflictDoUpdate({
      target: [pluginGrants.kind, pluginGrants.ref, pluginGrants.agentId],
      set: { grantedBy: actor.id, grantedAs, updatedAt: new Date() },
    })
    .returning(GRANT_SELECT_FIELDS);
  return { grantRow, grantedAs } as const;
}

export function createGrantActions(deps: BgAgentRegistryStoreDeps) {
  const { database, auditStore } = deps;
  const auditGrantsChanged = (
    actorId: string,
    targetType: "background_agent" | "agent",
    targetId: string,
    payload: Record<string, unknown>,
  ) =>
    recordAuditEvent(auditStore, {
      eventType: "bg_agent.grants_changed",
      targetType,
      targetId,
      actorUserId: actorId,
      payload,
    });

  return {
    async listGrantsForAgent(
      actor: BgAgentActor,
      backgroundAgentId: string,
    ): Promise<BackgroundAgentBotGrantDto[]> {
      const row = await loadReadableRow(database, actor, backgroundAgentId);
      const rows = await database
        .select(GRANT_SELECT_FIELDS)
        .from(pluginGrants)
        .innerJoin(agents, eq(agents.id, pluginGrants.agentId))
        .leftJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .where(visibleGrantWhere(actor, [backgroundAgentId]));
      return rows.map((grant) => toGrantDto(grant, row.limitsConfig));
    },

    async getGrant(
      actor: BgAgentActor,
      backgroundAgentId: string,
      botId: string,
    ): Promise<{ granted: boolean; grant: BackgroundAgentBotGrantDto | null }> {
      const row = await loadReadableRow(database, actor, backgroundAgentId);
      await assertBotExistsAndManageable(deps, actor, botId);

      const [grant] = await database
        .select(GRANT_SELECT_FIELDS)
        .from(pluginGrants)
        .where(grantPairFilter(backgroundAgentId, botId))
        .limit(1);

      return grant
        ? { granted: true, grant: toGrantDto(grant, row.limitsConfig) }
        : { granted: false, grant: null };
    },

    async grantBot(
      actor: BgAgentActor,
      backgroundAgentId: string,
      botId: string,
      options?: { policy?: BotGrantPolicy },
    ): Promise<BackgroundAgentBotGrantDto> {
      const row = await loadReadableRow(database, actor, backgroundAgentId);
      await assertManageableCompatibleBot(deps, actor, row, botId);

      const policy: BotGrantPolicy = options?.policy ?? "auto";
      const { grantRow: inserted, grantedAs } = await database.transaction(
        async (tx) => {
          const result = await upsertGrantRow(
            tx,
            backgroundAgentId,
            botId,
            actor,
          );
          await updateBotGrantPoliciesInTx(
            tx,
            backgroundAgentId,
            (current) => ({ ...current, [botId]: policy }),
          );
          return result;
        },
      );

      await auditGrantsChanged(
        actor.id,
        "background_agent",
        backgroundAgentId,
        {
          botId,
          granted: true,
          grantedAs,
          policy,
        },
      );

      return {
        backgroundAgentId: inserted?.ref ?? backgroundAgentId,
        botId: inserted?.agentId ?? botId,
        policy,
        grantedBy: inserted?.grantedBy ?? actor.id,
        grantedAs: inserted?.grantedAs ?? grantedAs,
        grantedAt: (inserted?.grantedAt ?? new Date()).toISOString(),
      };
    },

    async revokeBot(
      actor: BgAgentActor,
      backgroundAgentId: string,
      botId: string,
    ): Promise<{ revoked: boolean }> {
      await loadReadableRow(database, actor, backgroundAgentId);
      await assertBotExistsAndManageable(deps, actor, botId);

      const deleted = await database.transaction(async (tx) => {
        const removed = await tx
          .delete(pluginGrants)
          .where(grantPairFilter(backgroundAgentId, botId))
          .returning({ ref: pluginGrants.ref });
        await removeBotPolicyInTx(tx, backgroundAgentId, botId);
        return removed;
      });

      await auditGrantsChanged(
        actor.id,
        "background_agent",
        backgroundAgentId,
        {
          botId,
          granted: false,
        },
      );
      return { revoked: deleted.length > 0 };
    },

    async listGrantsForBot(
      actor: BgAgentActor,
      botId: string,
    ): Promise<BackgroundAgentDto[]> {
      await assertBotExistsAndManageable(deps, actor, botId);
      const rows = await database
        .select({ agent: backgroundAgents })
        .from(pluginGrants)
        .innerJoin(
          backgroundAgents,
          and(
            eq(backgroundAgents.id, pluginGrants.ref),
            isNull(backgroundAgents.deletedAt),
          ),
        )
        .where(botGrantFilter(botId));

      const visible = rows
        .map((r) => r.agent)
        .filter((row) => canReadRow(actor, row));
      return hydrateDtos(database, actor, visible);
    },

    async replaceGrantsForBot(
      actor: BgAgentActor,
      botId: string,
      backgroundAgentIds: readonly string[],
    ): Promise<BackgroundAgentDto[]> {
      const bot = await assertBotExistsAndManageable(deps, actor, botId);
      const uniqueIds = [...new Set(backgroundAgentIds)];

      const targetRows: BackgroundAgentRow[] = [];
      for (const bgId of uniqueIds) {
        const row = await loadReadableRow(
          database,
          actor,
          bgId,
          `Background agent "${bgId}" was not found.`,
        );
        await assertBotCompatibleWithAuthMode(deps, actor, row, bot);
        targetRows.push(row);
      }

      const grantedAs = actor.role === "admin" ? "admin" : "owner";
      await database.transaction(async (tx) => {
        const filter = botGrantFilter(botId);
        const existingGrants = await tx
          .select({ ref: pluginGrants.ref })
          .from(pluginGrants)
          .where(filter);
        const keepSet = new Set(uniqueIds);
        const removedIds = existingGrants
          .map((g) => g.ref)
          .filter((ref) => !keepSet.has(ref));

        await tx.delete(pluginGrants).where(filter);
        for (const bgId of uniqueIds) {
          await tx.insert(pluginGrants).values({
            kind: BG_AGENT_PLUGIN_GRANT_KIND,
            ref: bgId,
            agentId: botId,
            grantedBy: actor.id,
            grantedAs,
          });
        }
        for (const removedId of removedIds) {
          await removeBotPolicyInTx(tx, removedId, botId);
        }
      });

      await auditGrantsChanged(actor.id, "agent", botId, {
        botId,
        backgroundAgentIds: uniqueIds,
        grantedAs,
      });

      return hydrateDtos(database, actor, targetRows);
    },
  };
}
