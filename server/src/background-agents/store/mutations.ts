import { randomUUID } from "node:crypto";
import { BackgroundAgentLimitsConfigSchema } from "@openbot/shared/background-agents";
import { and, eq, isNull } from "drizzle-orm";
import {
  hashCallbackToken,
  mintBackgroundCallbackToken,
} from "../../agents/callback-token";
import { recordAuditEvent } from "../../audit";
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
  mergeLimitsPreservingGrantPolicies,
} from "../actor-types";
import { BgAgentForbiddenError, BgAgentNotFoundError } from "../errors";
import {
  applyAllVaultSlots,
  type CredentialAuditEvent,
  recordCredentialAuditEvents,
} from "./credentials";
import { upsertGrantRow } from "./grants";
import {
  hydrateDto,
  loadManageableRow,
  mapPgWriteError,
  rowToDto,
} from "./row-helpers";
import {
  type BackgroundAgentDto,
  type BgAgentRegistryStoreDeps,
  type CreateBackgroundAgentInput,
  CreateBackgroundAgentInputSchema,
  deriveSlug,
  parseSlugOrThrow,
  parseStoreInputOrThrow,
  type UpdateBackgroundAgentInput,
  UpdateBackgroundAgentInputSchema,
} from "./types";
import {
  assertBotCompatibleWithAuthMode,
  assertManageableCompatibleBot,
  validateAgentPolicy,
  validateEndpoint,
} from "./validation";

export function createMutationActions(deps: BgAgentRegistryStoreDeps) {
  const { database, auditStore } = deps;

  return {
    async create(
      actor: BgAgentActor,
      rawInput: CreateBackgroundAgentInput,
    ): Promise<{ agent: BackgroundAgentDto; callbackToken?: string }> {
      const input = parseStoreInputOrThrow(
        CreateBackgroundAgentInputSchema,
        rawInput,
        "Invalid background agent input.",
      );
      if (input.visibility === "public" && actor.role !== "admin") {
        throw new BgAgentForbiddenError(
          "Only an admin can register a public Background Agent.",
        );
      }

      const slug = parseSlugOrThrow(input.slug ?? deriveSlug(input.name));
      const ownerUserId = input.visibility === "public" ? null : actor.id;
      const id = `bga_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

      await validateAgentPolicy(deps, actor, {
        id,
        driver: input.driver,
        executionLocality: input.executionLocality,
        authMode: input.authMode,
        visibility: input.visibility,
        ownerUserId,
        remoteConfig: input.remoteConfig,
      });

      const normalizedEndpoint = await validateEndpoint(
        deps,
        actor,
        input.endpointUrl ?? null,
        input.executionLocality,
        id,
      );

      const agentCtx = {
        id,
        authMode: input.authMode,
        ownerUserId,
        driver: input.driver,
      };
      if (input.defaultBotId) {
        await assertManageableCompatibleBot(
          deps,
          actor,
          agentCtx,
          input.defaultBotId,
        );
      }
      const grantBotIds = [...new Set(input.grantBotIds ?? [])];
      for (const botId of grantBotIds) {
        await assertManageableCompatibleBot(deps, actor, agentCtx, botId);
      }

      const plaintextCallbackToken = input.issueCallbackToken
        ? mintBackgroundCallbackToken()
        : undefined;

      const credentialEvents: CredentialAuditEvent[] = [];
      let createdRow: BackgroundAgentRow;
      try {
        createdRow = await database.transaction(async (tx) => {
          const creds = await applyAllVaultSlots(
            deps,
            tx,
            id,
            input.driver,
            {
              outbound: input.outboundSecret,
              webhook: input.webhookSecret,
              device_key: input.deviceKey,
            },
            { outbound: null, webhook: null, device_key: null },
            credentialEvents,
          );
          const [inserted] = await tx
            .insert(backgroundAgents)
            .values({
              id,
              ownerUserId,
              visibility: input.visibility,
              defaultBotId: input.defaultBotId ?? null,
              manifestId: input.manifestId ?? null,
              name: input.name,
              slug,
              description: input.description,
              driver: input.driver,
              executionLocality: input.executionLocality,
              authMode: input.authMode,
              hostId: input.hostId ?? null,
              endpointUrl: normalizedEndpoint,
              commandConfig: input.commandConfig ?? null,
              remoteConfig: input.remoteConfig ?? null,
              capabilities: input.capabilities ?? {},
              limitsConfig: BackgroundAgentLimitsConfigSchema.parse(
                input.limitsConfig ?? {},
              ),
              ...creds,
              callbackTokenHash: plaintextCallbackToken
                ? hashCallbackToken(plaintextCallbackToken)
                : null,
              callbackTokenIssuedAt: plaintextCallbackToken ? new Date() : null,
              allowProactiveNotify: input.allowProactiveNotify,
              status: "offline",
              enabled: input.enabled,
            })
            .returning();
          if (!inserted) throw new Error("Failed to insert background agent.");
          for (const botId of grantBotIds) {
            await upsertGrantRow(tx, id, botId, actor);
          }
          return inserted;
        });
      } catch (error) {
        mapPgWriteError(error, slug);
      }

      await recordCredentialAuditEvents(
        auditStore,
        actor.id,
        createdRow.id,
        credentialEvents,
      );
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.registered",
        targetType: "background_agent",
        targetId: createdRow.id,
        actorUserId: actor.id,
        payload: {
          slug: createdRow.slug,
          driver: createdRow.driver,
          executionLocality: createdRow.executionLocality,
          visibility: createdRow.visibility,
          authMode: createdRow.authMode,
          grantBotCount: grantBotIds.length,
        },
      });

      return {
        agent: rowToDto(createdRow, grantBotIds),
        ...(plaintextCallbackToken
          ? { callbackToken: plaintextCallbackToken }
          : {}),
      };
    },

    async update(
      actor: BgAgentActor,
      id: string,
      rawPatch: UpdateBackgroundAgentInput,
    ): Promise<BackgroundAgentDto> {
      const patch = parseStoreInputOrThrow(
        UpdateBackgroundAgentInputSchema,
        rawPatch,
        "Invalid background agent update.",
      );
      const existing = await loadManageableRow(database, actor, id);

      const nextVisibility = patch.visibility ?? existing.visibility;
      if (
        (nextVisibility === "public" || existing.visibility === "public") &&
        actor.role !== "admin"
      ) {
        throw new BgAgentForbiddenError(
          "Only an admin can change a public Background Agent.",
        );
      }

      const nextOwnerUserId =
        nextVisibility === "public" ? null : (existing.ownerUserId ?? actor.id);
      const nextDriver = patch.driver ?? existing.driver;
      const nextLocality =
        patch.executionLocality ?? existing.executionLocality;
      const nextAuthMode = patch.authMode ?? existing.authMode;
      const nextSlug =
        patch.slug !== undefined ? parseSlugOrThrow(patch.slug) : existing.slug;
      const nextRemoteConfig =
        patch.remoteConfig !== undefined
          ? patch.remoteConfig
          : existing.remoteConfig;

      await validateAgentPolicy(deps, actor, {
        id,
        driver: nextDriver,
        executionLocality: nextLocality,
        authMode: nextAuthMode,
        visibility: nextVisibility,
        ownerUserId: nextOwnerUserId,
        remoteConfig: nextRemoteConfig,
      });

      const rawEndpoint =
        patch.endpointUrl !== undefined
          ? patch.endpointUrl
          : existing.endpointUrl;
      const nextEndpointUrl =
        patch.endpointUrl !== undefined || patch.executionLocality !== undefined
          ? await validateEndpoint(deps, actor, rawEndpoint, nextLocality, id)
          : existing.endpointUrl;

      const nextDefaultBotId =
        patch.defaultBotId !== undefined
          ? patch.defaultBotId
          : existing.defaultBotId;
      const agentCtx = {
        id,
        authMode: nextAuthMode,
        ownerUserId: nextOwnerUserId,
        driver: nextDriver,
      };
      const defaultBotToCheck =
        patch.defaultBotId ||
        (nextAuthMode === "consumer_oauth" ? nextDefaultBotId : null);
      if (defaultBotToCheck) {
        await assertManageableCompatibleBot(
          deps,
          actor,
          agentCtx,
          defaultBotToCheck,
        );
      }

      if (
        nextAuthMode === "consumer_oauth" &&
        existing.authMode !== "consumer_oauth"
      ) {
        const attachedBots = await database
          .select({
            id: agents.id,
            ownerUserId: agentProfiles.ownerUserId,
            visibility: agentProfiles.visibility,
          })
          .from(pluginGrants)
          .innerJoin(agents, eq(agents.id, pluginGrants.agentId))
          .leftJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
          .where(
            and(
              eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
              eq(pluginGrants.ref, id),
            ),
          );
        for (const attached of attachedBots) {
          await assertBotCompatibleWithAuthMode(
            deps,
            actor,
            agentCtx,
            attached,
          );
        }
      }

      const nextLimits = patch.limitsConfig
        ? mergeLimitsPreservingGrantPolicies(
            existing.limitsConfig,
            patch.limitsConfig,
          )
        : existing.limitsConfig;

      const credentialEvents: CredentialAuditEvent[] = [];
      let updatedRow: BackgroundAgentRow;
      try {
        updatedRow = await database.transaction(async (tx) => {
          const creds = await applyAllVaultSlots(
            deps,
            tx,
            id,
            nextDriver,
            {
              outbound: patch.outboundSecret,
              webhook: patch.webhookSecret,
              device_key: patch.deviceKey,
            },
            {
              outbound: existing.outboundCredentialId,
              webhook: existing.webhookSecretCredentialId,
              device_key: existing.deviceCredentialId,
            },
            credentialEvents,
          );
          const [updated] = await tx
            .update(backgroundAgents)
            .set({
              ownerUserId: nextOwnerUserId,
              visibility: nextVisibility,
              defaultBotId: nextDefaultBotId,
              manifestId:
                patch.manifestId !== undefined
                  ? patch.manifestId
                  : existing.manifestId,
              name: patch.name ?? existing.name,
              slug: nextSlug,
              description: patch.description ?? existing.description,
              driver: nextDriver,
              executionLocality: nextLocality,
              authMode: nextAuthMode,
              hostId:
                patch.hostId !== undefined ? patch.hostId : existing.hostId,
              endpointUrl: nextEndpointUrl,
              commandConfig:
                patch.commandConfig !== undefined
                  ? patch.commandConfig
                  : existing.commandConfig,
              remoteConfig: nextRemoteConfig,
              capabilities:
                patch.capabilities !== undefined
                  ? { ...(existing.capabilities ?? {}), ...patch.capabilities }
                  : existing.capabilities,
              limitsConfig: nextLimits,
              ...creds,
              allowProactiveNotify:
                patch.allowProactiveNotify ?? existing.allowProactiveNotify,
              status: patch.status ?? existing.status,
              enabled: patch.enabled ?? existing.enabled,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(backgroundAgents.id, id),
                isNull(backgroundAgents.deletedAt),
              ),
            )
            .returning();
          if (!updated) throw new BgAgentNotFoundError();
          return updated;
        });
      } catch (error) {
        mapPgWriteError(error, nextSlug);
      }

      await recordCredentialAuditEvents(
        auditStore,
        actor.id,
        id,
        credentialEvents,
      );
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.updated",
        targetType: "background_agent",
        targetId: id,
        actorUserId: actor.id,
        payload: {
          slug: updatedRow.slug,
          driver: updatedRow.driver,
          visibility: updatedRow.visibility,
          authMode: updatedRow.authMode,
          enabled: updatedRow.enabled,
        },
      });

      return hydrateDto(database, actor, updatedRow);
    },
  };
}
