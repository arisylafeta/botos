import { randomBytes, randomUUID } from "node:crypto";
import {
  ACTIVE_RUN_STATUSES,
  type AuthMode,
  AuthModeSchema,
  type BackgroundAgentCommandConfig,
  BackgroundAgentCommandConfigSchema,
  type BackgroundAgentDriverId,
  BackgroundAgentDriverSchema,
  type BackgroundAgentLimitsConfig,
  BackgroundAgentLimitsConfigSchema,
  type BackgroundAgentRemoteConfig,
  BackgroundAgentRemoteConfigSchema,
  BackgroundAgentSlugSchema,
  type BackgroundAgentStatus,
  BackgroundAgentStatusSchema,
  DEFAULT_BACKGROUND_AGENT_LIMITS,
  type DriverCapabilities,
  DriverCapabilitiesSchema,
  type ExecutionLocality,
  ExecutionLocalitySchema,
  isDriverLocalityCompatible,
  OPEN_SESSION_STATUSES,
} from "@openbot/shared/background-agents";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  hashCallbackToken,
  mintBackgroundCallbackToken,
} from "../agents/callback-token";
import {
  checkAgentEndpointDns,
  checkAgentWsEndpointDns,
  type DnsLookup,
} from "../agents/endpoint";
import { type AuditStore, recordAuditEvent } from "../audit";
import type { AuthenticatedActor } from "../auth/guards";
import {
  type CredentialExecutor,
  type CredentialStore,
  encryptSecret,
} from "../credentials";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents,
  type BackgroundAgentRow,
  backgroundAgentRuns,
  backgroundAgentSessions,
  backgroundAgents,
  pluginGrants,
} from "../db/schema";
import { currentEdition } from "../edition";
import {
  BgAgentConflictError,
  BgAgentEndpointError,
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentTosViolationError,
  BgAgentValidationError,
} from "./errors";
import {
  assertLocalHostSubprocessAllowed,
  type BotGrantPolicy,
  getBotGrantPolicy,
  mergeLimitsPreservingGrantPolicies,
  readBotGrantPolicies,
} from "./runtime/types";

export const BG_AGENT_PLUGIN_GRANT_KIND = "background_agent" as const;

export const BG_AGENT_CREDENTIAL_PROVIDERS = {
  outbound: "bg-agent-outbound",
  webhook: "bg-agent-webhook",
  device_key: "bg-agent-device-key",
} as const;

export type BgAgentCredentialSlot = keyof typeof BG_AGENT_CREDENTIAL_PROVIDERS;

export type BgAgentActor = Pick<AuthenticatedActor, "id" | "role">;

export type BackgroundAgentDto = {
  id: string;
  ownerUserId: string | null;
  visibility: "public" | "private";
  defaultBotId: string | null;
  manifestId: string | null;
  name: string;
  slug: string;
  description: string;
  driver: BackgroundAgentDriverId;
  executionLocality: ExecutionLocality;
  authMode: AuthMode;
  hostId: string | null;
  endpointUrl: string | null;
  commandConfig: BackgroundAgentCommandConfig | null;
  remoteConfig: BackgroundAgentRemoteConfig | null;
  capabilities: Partial<DriverCapabilities>;
  limitsConfig: BackgroundAgentLimitsConfig;
  grantedBotIds: string[];
  grantPolicies: Record<string, BotGrantPolicy>;
  hasOutboundCredential: boolean;
  hasWebhookSecret: boolean;
  hasDeviceCredential: boolean;
  hasCallbackToken: boolean;
  callbackTokenIssuedAt: string | null;
  allowProactiveNotify: boolean;
  status: BackgroundAgentStatus;
  lastHeartbeatAt: string | null;
  lastProbeAt: string | null;
  lastError: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type BackgroundAgentBotGrantDto = {
  backgroundAgentId: string;
  botId: string;
  policy: BotGrantPolicy;
  grantedBy: string | null;
  grantedAs: "admin" | "owner" | null;
  grantedAt: string;
};

const VisibilitySchema = z.enum(["public", "private"]);

export const CreateBackgroundAgentInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  slug: z.string().trim().min(1).max(64).optional(),
  description: z.string().max(1000).default(""),
  manifestId: BackgroundAgentSlugSchema.nullable().optional(),
  visibility: VisibilitySchema.default("private"),
  defaultBotId: z.string().trim().min(1).nullable().optional(),
  driver: BackgroundAgentDriverSchema,
  executionLocality: ExecutionLocalitySchema,
  authMode: AuthModeSchema.default("api_key"),
  hostId: z.string().trim().min(1).max(128).nullable().optional(),
  endpointUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  commandConfig: BackgroundAgentCommandConfigSchema.nullable().optional(),
  remoteConfig: BackgroundAgentRemoteConfigSchema.nullable().optional(),
  capabilities: DriverCapabilitiesSchema.partial().optional(),
  limitsConfig: BackgroundAgentLimitsConfigSchema.partial().optional(),
  outboundSecret: z.string().min(1).max(8192).optional(),
  webhookSecret: z.string().min(1).max(8192).optional(),
  deviceKey: z.string().min(1).max(16_384).optional(),
  issueCallbackToken: z.boolean().optional(),
  allowProactiveNotify: z.boolean().default(true),
  enabled: z.boolean().default(true),
  grantBotIds: z.array(z.string().trim().min(1)).max(50).optional(),
});
export type CreateBackgroundAgentInput = z.input<
  typeof CreateBackgroundAgentInputSchema
>;

export const UpdateBackgroundAgentInputSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  slug: z.string().trim().min(1).max(64).optional(),
  description: z.string().max(1000).optional(),
  manifestId: BackgroundAgentSlugSchema.nullable().optional(),
  visibility: VisibilitySchema.optional(),
  defaultBotId: z.string().trim().min(1).nullable().optional(),
  driver: BackgroundAgentDriverSchema.optional(),
  executionLocality: ExecutionLocalitySchema.optional(),
  authMode: AuthModeSchema.optional(),
  hostId: z.string().trim().min(1).max(128).nullable().optional(),
  endpointUrl: z.string().trim().min(1).max(2048).nullable().optional(),
  commandConfig: BackgroundAgentCommandConfigSchema.nullable().optional(),
  remoteConfig: BackgroundAgentRemoteConfigSchema.nullable().optional(),
  capabilities: DriverCapabilitiesSchema.partial().optional(),
  limitsConfig: BackgroundAgentLimitsConfigSchema.partial().optional(),
  /** Provide a non-empty string to set/rotate, `null` to revoke, omit to leave unchanged. */
  outboundSecret: z.string().min(1).max(8192).nullable().optional(),
  webhookSecret: z.string().min(1).max(8192).nullable().optional(),
  deviceKey: z.string().min(1).max(16_384).nullable().optional(),
  allowProactiveNotify: z.boolean().optional(),
  status: BackgroundAgentStatusSchema.optional(),
  enabled: z.boolean().optional(),
});
export type UpdateBackgroundAgentInput = z.input<
  typeof UpdateBackgroundAgentInputSchema
>;

export type BgAgentEndpointOptions = {
  allowPrivateHosts?: boolean;
  allowedHosts?: ReadonlySet<string>;
  dnsLookup?: DnsLookup;
};

export type BgAgentRegistryStoreDeps = {
  database: Database;
  credentialStore: CredentialStore;
  encryptionKey: string;
  auditStore: AuditStore;
  endpointOptions?: BgAgentEndpointOptions;
  /** Explicit override for whether local-host subprocess agents may be registered/updated (defaults to edition policy). */
  allowLocalHostSubprocess?: boolean;
};

function deriveSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function isPgErrorCode(error: unknown, code: string): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; errno?: unknown; cause?: unknown };
  if (record.code === code || record.errno === code) return true;
  return isPgErrorCode(record.cause, code);
}

function pgConstraintName(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as {
    constraint_name?: unknown;
    constraint?: unknown;
    cause?: unknown;
  };
  const constraint = record.constraint_name ?? record.constraint;
  if (typeof constraint === "string" && constraint) return constraint;
  return pgConstraintName(record.cause);
}

function rowToDto(
  row: BackgroundAgentRow,
  grantedBotIds: readonly string[] = [],
): BackgroundAgentDto {
  const limits = BackgroundAgentLimitsConfigSchema.parse({
    ...DEFAULT_BACKGROUND_AGENT_LIMITS,
    ...(row.limitsConfig ?? {}),
  });
  const storedPolicies = readBotGrantPolicies(row.limitsConfig);
  const grantPolicies: Record<string, BotGrantPolicy> = {};
  const uniqueGrantedBotIds = [...new Set(grantedBotIds)];
  for (const botId of uniqueGrantedBotIds) {
    grantPolicies[botId] = storedPolicies[botId] ?? "auto";
  }
  return {
    id: row.id,
    ownerUserId: row.ownerUserId,
    visibility: row.visibility,
    defaultBotId: row.defaultBotId,
    manifestId: row.manifestId,
    name: row.name,
    slug: row.slug,
    description: row.description,
    driver: row.driver,
    executionLocality: row.executionLocality,
    authMode: row.authMode,
    hostId: row.hostId,
    endpointUrl: row.endpointUrl,
    commandConfig: row.commandConfig ?? null,
    remoteConfig: row.remoteConfig ?? null,
    capabilities: row.capabilities ?? {},
    limitsConfig: limits,
    grantedBotIds: uniqueGrantedBotIds,
    grantPolicies,
    hasOutboundCredential: row.outboundCredentialId !== null,
    hasWebhookSecret: row.webhookSecretCredentialId !== null,
    hasDeviceCredential: row.deviceCredentialId !== null,
    hasCallbackToken: row.callbackTokenHash !== null,
    callbackTokenIssuedAt: row.callbackTokenIssuedAt?.toISOString() ?? null,
    allowProactiveNotify: row.allowProactiveNotify,
    status: row.status,
    lastHeartbeatAt: row.lastHeartbeatAt?.toISOString() ?? null,
    lastProbeAt: row.lastProbeAt?.toISOString() ?? null,
    lastError: row.lastError,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function canReadRow(actor: BgAgentActor, row: BackgroundAgentRow): boolean {
  if (row.deletedAt !== null) return false;
  if (row.visibility === "public") return true;
  if (actor.role === "admin") return true;
  return row.ownerUserId === actor.id;
}

function canManageRow(actor: BgAgentActor, row: BackgroundAgentRow): boolean {
  if (row.deletedAt !== null) return false;
  if (row.visibility === "public") return actor.role === "admin";
  if (actor.role === "admin") return true;
  return row.ownerUserId === actor.id;
}

function mintWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

export type BgAgentRegistryStore = ReturnType<
  typeof createBgAgentRegistryStore
>;

export function createBgAgentRegistryStore(deps: BgAgentRegistryStoreDeps) {
  const { database, credentialStore, encryptionKey, auditStore } = deps;
  const endpointOptions = deps.endpointOptions ?? {};

  async function validateEndpoint(
    actor: BgAgentActor,
    endpointUrl: string | null | undefined,
    locality: ExecutionLocality,
    targetId?: string,
  ): Promise<string | null> {
    if (!endpointUrl) {
      if (locality === "remote_http") {
        throw new BgAgentValidationError(
          "Remote background agents require an endpointUrl.",
        );
      }
      return null;
    }

    const trimmed = endpointUrl.trim();
    const isWs = /^wss?:/i.test(trimmed);
    const verdict = isWs
      ? await checkAgentWsEndpointDns(trimmed, endpointOptions)
      : await checkAgentEndpointDns(trimmed, endpointOptions);

    if (!verdict.allowed) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.dial_refused",
        targetType: "background_agent",
        ...(targetId ? { targetId } : {}),
        actorUserId: actor.id,
        payload: { address: trimmed, reason: verdict.reason },
      });
      throw new BgAgentEndpointError(verdict.reason);
    }

    return verdict.url;
  }

  async function enforceVendorTos(
    actor: BgAgentActor,
    input: {
      authMode: AuthMode;
      visibility: "public" | "private";
      ownerUserId: string | null;
      driver: BackgroundAgentDriverId;
      targetId?: string;
    },
  ): Promise<void> {
    if (
      input.authMode === "consumer_oauth" &&
      (input.visibility !== "private" || input.ownerUserId === null)
    ) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.tos_refused",
        targetType: "background_agent",
        ...(input.targetId ? { targetId: input.targetId } : {}),
        actorUserId: actor.id,
        payload: {
          authMode: input.authMode,
          visibility: input.visibility,
          driver: input.driver,
          reason: "consumer_oauth_requires_private_single_owner",
        },
      });
      throw new BgAgentTosViolationError(
        "Consumer OAuth subscriptions are restricted to private single-owner Background Agents. Use an API key, enterprise cloud credentials, or a service token for public/shared agents.",
      );
    }
  }

  type VerifiedBot = {
    id: string;
    ownerUserId: string | null;
    visibility: "public" | "private" | null;
  };

  async function assertBotExistsAndManageable(
    actor: BgAgentActor,
    botId: string,
    tx: CredentialExecutor = database,
  ): Promise<VerifiedBot> {
    const [bot] = await tx
      .select({
        id: agents.id,
        type: agents.type,
        ownerUserId: agentProfiles.ownerUserId,
        visibility: agentProfiles.visibility,
        deletedAt: agentProfiles.deletedAt,
      })
      .from(agents)
      .leftJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(eq(agents.id, botId))
      .limit(1);

    if (!bot || bot.deletedAt !== null || bot.type !== "built_in") {
      throw new BgAgentNotFoundError(`Bot "${botId}" was not found.`);
    }
    const manageable =
      actor.role === "admin" ||
      currentEdition() === "personal" ||
      bot.ownerUserId === actor.id;
    if (!manageable) {
      throw new BgAgentForbiddenError(
        `You do not have permission to manage grants for Bot "${botId}".`,
      );
    }
    return {
      id: bot.id,
      ownerUserId: bot.ownerUserId,
      visibility: bot.visibility,
    };
  }

  /**
   * Hard Vendor ToS guardrail against indirect multi-user pooling via a public/shared Bot
   * or a Bot owned by another user.
   */
  async function assertBotCompatibleWithAuthMode(
    actor: BgAgentActor,
    bgAgent: {
      id?: string;
      authMode: AuthMode;
      ownerUserId: string | null;
      driver: BackgroundAgentDriverId;
    },
    bot: VerifiedBot,
  ): Promise<void> {
    if (bgAgent.authMode !== "consumer_oauth") return;
    const isPublicBot = bot.visibility === "public";
    const isDifferentOwner =
      currentEdition() !== "personal" &&
      (bot.ownerUserId === null || bot.ownerUserId !== bgAgent.ownerUserId);

    if (isPublicBot || isDifferentOwner) {
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.tos_refused",
        targetType: "background_agent",
        ...(bgAgent.id ? { targetId: bgAgent.id } : {}),
        actorUserId: actor.id,
        payload: {
          authMode: bgAgent.authMode,
          driver: bgAgent.driver,
          botId: bot.id,
          botVisibility: bot.visibility,
          reason: isPublicBot
            ? "consumer_oauth_cannot_attach_to_public_bot"
            : "consumer_oauth_cannot_attach_to_other_owner_bot",
        },
      });
      throw new BgAgentTosViolationError(
        "Consumer OAuth Background Agents can only be attached to private Bots owned by the same user.",
      );
    }
  }

  async function upsertVaultSlot(
    tx: CredentialExecutor,
    agentId: string,
    slot: BgAgentCredentialSlot,
    driver: BackgroundAgentDriverId,
    plaintext: string,
    currentCredentialId: string | null,
  ): Promise<{ id: string; rotated: boolean }> {
    const provider = BG_AGENT_CREDENTIAL_PROVIDERS[slot];
    const encryptedValue = await encryptSecret(encryptionKey, plaintext);
    const metadata = {
      backgroundAgentId: agentId,
      slot,
      driver,
    };

    const existingLive =
      currentCredentialId &&
      (await credentialStore.isLive(currentCredentialId, tx))
        ? { id: currentCredentialId }
        : await credentialStore.findLiveByKey(
            { kind: "agent", provider, keyId: agentId },
            tx,
          );

    if (existingLive) {
      const rotated = await credentialStore.rotate(
        {
          previousCredentialId: existingLive.id,
          kind: "agent",
          provider,
          keyId: agentId,
          encryptedValue,
          metadata,
        },
        tx,
      );
      return { id: rotated.id, rotated: true };
    }

    const created = await credentialStore.create(
      {
        kind: "agent",
        provider,
        keyId: agentId,
        encryptedValue,
        metadata,
      },
      tx,
    );
    return { id: created.id, rotated: false };
  }

  async function revokeVaultSlot(
    tx: CredentialExecutor,
    agentId: string,
    slot: BgAgentCredentialSlot,
    currentCredentialId: string | null,
  ): Promise<string[]> {
    const revokedIds: string[] = [];
    const provider = BG_AGENT_CREDENTIAL_PROVIDERS[slot];

    if (
      currentCredentialId &&
      (await credentialStore.isLive(currentCredentialId, tx))
    ) {
      await credentialStore.revoke(currentCredentialId, tx);
      revokedIds.push(currentCredentialId);
    }

    const strayLive = await credentialStore.findLiveByKey(
      { kind: "agent", provider, keyId: agentId },
      tx,
    );
    if (strayLive && !revokedIds.includes(strayLive.id)) {
      await credentialStore.revoke(strayLive.id, tx);
      revokedIds.push(strayLive.id);
    }

    return revokedIds;
  }

  async function loadRowOrThrow(id: string): Promise<BackgroundAgentRow> {
    const [row] = await database
      .select()
      .from(backgroundAgents)
      .where(
        and(eq(backgroundAgents.id, id), isNull(backgroundAgents.deletedAt)),
      )
      .limit(1);
    if (!row) {
      throw new BgAgentNotFoundError();
    }
    return row;
  }

  /**
   * Batch-loads visible Bot grant IDs for a set of Background Agents in ONE query
   * (zero N+1), applying the same non-admin team anti-IDOR filter as `listGrantsForAgent`.
   */
  async function loadVisibleGrantsByAgentIds(
    actor: BgAgentActor,
    agentIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    if (agentIds.length === 0) return result;

    const restrictToOwnedBots =
      actor.role !== "admin" && currentEdition() !== "personal";

    const rows = await database
      .select({
        ref: pluginGrants.ref,
        agentId: pluginGrants.agentId,
      })
      .from(pluginGrants)
      .innerJoin(agents, eq(agents.id, pluginGrants.agentId))
      .leftJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(
        and(
          eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
          inArray(pluginGrants.ref, [...agentIds]),
          isNull(agentProfiles.deletedAt),
          ...(restrictToOwnedBots
            ? [eq(agentProfiles.ownerUserId, actor.id)]
            : []),
        ),
      );

    for (const row of rows) {
      const list = result.get(row.ref) ?? [];
      list.push(row.agentId);
      result.set(row.ref, list);
    }
    return result;
  }

  async function removeBotPolicyInTx(
    tx: CredentialExecutor,
    backgroundAgentId: string,
    botId: string,
  ): Promise<void> {
    const [locked] = await tx
      .select({ limitsConfig: backgroundAgents.limitsConfig })
      .from(backgroundAgents)
      .where(eq(backgroundAgents.id, backgroundAgentId))
      .for("update");
    if (!locked) return;
    const currentPolicies = readBotGrantPolicies(locked.limitsConfig);
    if (!(botId in currentPolicies)) return;
    const nextPolicies = { ...currentPolicies };
    delete nextPolicies[botId];
    const nextLimits = mergeLimitsPreservingGrantPolicies(
      locked.limitsConfig,
      undefined,
      nextPolicies,
    );
    await tx
      .update(backgroundAgents)
      .set({ limitsConfig: nextLimits, updatedAt: new Date() })
      .where(eq(backgroundAgents.id, backgroundAgentId));
  }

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

      const grantsByAgent = await loadVisibleGrantsByAgentIds(
        actor,
        rows.map((row) => row.id),
      );
      return rows.map((row) => rowToDto(row, grantsByAgent.get(row.id) ?? []));
    },

    async get(actor: BgAgentActor, id: string): Promise<BackgroundAgentDto> {
      const row = await loadRowOrThrow(id);
      if (!canReadRow(actor, row)) {
        throw new BgAgentNotFoundError();
      }
      const grantsByAgent = await loadVisibleGrantsByAgentIds(actor, [row.id]);
      return rowToDto(row, grantsByAgent.get(row.id) ?? []);
    },

    async create(
      actor: BgAgentActor,
      rawInput: CreateBackgroundAgentInput,
    ): Promise<{ agent: BackgroundAgentDto; callbackToken?: string }> {
      const parsed = CreateBackgroundAgentInputSchema.safeParse(rawInput);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new BgAgentValidationError(
          `${issue?.path.join(".") || "input"}: ${issue?.message ?? "Invalid background agent input."}`,
        );
      }
      const input = parsed.data;

      if (input.visibility === "public" && actor.role !== "admin") {
        throw new BgAgentForbiddenError(
          "Only an admin can register a public Background Agent.",
        );
      }

      const slugCandidate = input.slug ?? deriveSlug(input.name);
      const slugParsed = BackgroundAgentSlugSchema.safeParse(slugCandidate);
      if (!slugParsed.success) {
        throw new BgAgentValidationError(
          slugParsed.error.issues[0]?.message ?? "Invalid slug.",
        );
      }
      const slug = slugParsed.data;
      const ownerUserId = input.visibility === "public" ? null : actor.id;
      const id = `bga_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

      if (!isDriverLocalityCompatible(input.driver, input.executionLocality)) {
        throw new BgAgentValidationError(
          `Driver "${input.driver}" is not compatible with executionLocality "${input.executionLocality}".`,
        );
      }

      await enforceVendorTos(actor, {
        authMode: input.authMode,
        visibility: input.visibility,
        ownerUserId,
        driver: input.driver,
        targetId: id,
      });

      assertLocalHostSubprocessAllowed(input.driver, input.executionLocality, {
        allowLocalHostSubprocess: deps.allowLocalHostSubprocess,
      });

      if (
        input.remoteConfig?.permissionMode === "full_auto_sandbox" &&
        input.executionLocality !== "sandbox"
      ) {
        throw new BgAgentForbiddenError(
          'permissionMode "full_auto_sandbox" is only permitted for sandbox execution locality.',
        );
      }

      const normalizedEndpoint = await validateEndpoint(
        actor,
        input.endpointUrl ?? null,
        input.executionLocality,
        id,
      );

      if (input.defaultBotId) {
        const defaultBot = await assertBotExistsAndManageable(
          actor,
          input.defaultBotId,
        );
        await assertBotCompatibleWithAuthMode(
          actor,
          {
            id,
            authMode: input.authMode,
            ownerUserId,
            driver: input.driver,
          },
          defaultBot,
        );
      }

      const grantBotIds = [...new Set(input.grantBotIds ?? [])];
      for (const botId of grantBotIds) {
        const grantBot = await assertBotExistsAndManageable(actor, botId);
        await assertBotCompatibleWithAuthMode(
          actor,
          {
            id,
            authMode: input.authMode,
            ownerUserId,
            driver: input.driver,
          },
          grantBot,
        );
      }

      const plaintextCallbackToken = input.issueCallbackToken
        ? mintBackgroundCallbackToken()
        : undefined;
      const callbackTokenHash = plaintextCallbackToken
        ? hashCallbackToken(plaintextCallbackToken)
        : null;
      const callbackTokenIssuedAt = plaintextCallbackToken ? new Date() : null;
      const limits = BackgroundAgentLimitsConfigSchema.parse(
        input.limitsConfig ?? {},
      );

      let createdRow: BackgroundAgentRow;
      const createdCredentials: Array<{
        id: string;
        slot: BgAgentCredentialSlot;
      }> = [];

      try {
        createdRow = await database.transaction(async (tx) => {
          let outboundCredentialId: string | null = null;
          let webhookSecretCredentialId: string | null = null;
          let deviceCredentialId: string | null = null;

          if (input.outboundSecret) {
            const cred = await upsertVaultSlot(
              tx,
              id,
              "outbound",
              input.driver,
              input.outboundSecret,
              null,
            );
            outboundCredentialId = cred.id;
            createdCredentials.push({ id: cred.id, slot: "outbound" });
          }
          if (input.webhookSecret) {
            const cred = await upsertVaultSlot(
              tx,
              id,
              "webhook",
              input.driver,
              input.webhookSecret,
              null,
            );
            webhookSecretCredentialId = cred.id;
            createdCredentials.push({ id: cred.id, slot: "webhook" });
          }
          if (input.deviceKey) {
            const cred = await upsertVaultSlot(
              tx,
              id,
              "device_key",
              input.driver,
              input.deviceKey,
              null,
            );
            deviceCredentialId = cred.id;
            createdCredentials.push({ id: cred.id, slot: "device_key" });
          }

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
              limitsConfig: limits,
              outboundCredentialId,
              webhookSecretCredentialId,
              deviceCredentialId,
              callbackTokenHash,
              callbackTokenIssuedAt,
              allowProactiveNotify: input.allowProactiveNotify,
              status: "offline",
              enabled: input.enabled,
            })
            .returning();

          if (!inserted) {
            throw new Error("Failed to insert background agent.");
          }

          if (grantBotIds.length > 0) {
            const grantedAs = actor.role === "admin" ? "admin" : "owner";
            for (const botId of grantBotIds) {
              await tx
                .insert(pluginGrants)
                .values({
                  kind: BG_AGENT_PLUGIN_GRANT_KIND,
                  ref: id,
                  agentId: botId,
                  grantedBy: actor.id,
                  grantedAs,
                })
                .onConflictDoUpdate({
                  target: [
                    pluginGrants.kind,
                    pluginGrants.ref,
                    pluginGrants.agentId,
                  ],
                  set: {
                    grantedBy: actor.id,
                    grantedAs,
                    updatedAt: new Date(),
                  },
                });
            }
          }

          return inserted;
        });
      } catch (error) {
        if (isPgErrorCode(error, "23505")) {
          throw new BgAgentConflictError(
            `A background agent with slug "${slug}" already exists.`,
          );
        }
        if (
          isPgErrorCode(error, "23514") &&
          pgConstraintName(error) === "bg_agents_consumer_oauth_private_check"
        ) {
          throw new BgAgentTosViolationError(
            "Consumer OAuth subscriptions are restricted to private single-owner Background Agents.",
          );
        }
        throw error;
      }

      for (const cred of createdCredentials) {
        await recordAuditEvent(auditStore, {
          eventType: "credential.created",
          targetType: "credential",
          targetId: cred.id,
          actorUserId: actor.id,
          payload: {
            kind: "agent",
            provider: BG_AGENT_CREDENTIAL_PROVIDERS[cred.slot],
            backgroundAgentId: createdRow.id,
          },
        });
      }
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
      const parsed = UpdateBackgroundAgentInputSchema.safeParse(rawPatch);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new BgAgentValidationError(
          `${issue?.path.join(".") || "input"}: ${issue?.message ?? "Invalid background agent update."}`,
        );
      }
      const patch = parsed.data;
      const existing = await loadRowOrThrow(id);
      if (!canManageRow(actor, existing)) {
        throw canReadRow(actor, existing)
          ? new BgAgentForbiddenError()
          : new BgAgentNotFoundError();
      }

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

      let nextSlug = existing.slug;
      if (patch.slug !== undefined) {
        const slugParsed = BackgroundAgentSlugSchema.safeParse(patch.slug);
        if (!slugParsed.success) {
          throw new BgAgentValidationError(
            slugParsed.error.issues[0]?.message ?? "Invalid slug.",
          );
        }
        nextSlug = slugParsed.data;
      }

      if (!isDriverLocalityCompatible(nextDriver, nextLocality)) {
        throw new BgAgentValidationError(
          `Driver "${nextDriver}" is not compatible with executionLocality "${nextLocality}".`,
        );
      }

      await enforceVendorTos(actor, {
        authMode: nextAuthMode,
        visibility: nextVisibility,
        ownerUserId: nextOwnerUserId,
        driver: nextDriver,
        targetId: id,
      });

      assertLocalHostSubprocessAllowed(nextDriver, nextLocality, {
        allowLocalHostSubprocess: deps.allowLocalHostSubprocess,
      });

      const nextRemoteConfig =
        patch.remoteConfig !== undefined
          ? patch.remoteConfig
          : existing.remoteConfig;
      if (
        nextRemoteConfig?.permissionMode === "full_auto_sandbox" &&
        nextLocality !== "sandbox"
      ) {
        throw new BgAgentForbiddenError(
          'permissionMode "full_auto_sandbox" is only permitted for sandbox execution locality.',
        );
      }

      const rawEndpoint =
        patch.endpointUrl !== undefined
          ? patch.endpointUrl
          : existing.endpointUrl;
      const shouldValidateEndpoint =
        patch.endpointUrl !== undefined ||
        patch.executionLocality !== undefined;
      const nextEndpointUrl = shouldValidateEndpoint
        ? await validateEndpoint(actor, rawEndpoint, nextLocality, id)
        : existing.endpointUrl;

      const nextDefaultBotId =
        patch.defaultBotId !== undefined
          ? patch.defaultBotId
          : existing.defaultBotId;
      if (patch.defaultBotId) {
        const defaultBot = await assertBotExistsAndManageable(
          actor,
          patch.defaultBotId,
        );
        await assertBotCompatibleWithAuthMode(
          actor,
          {
            id,
            authMode: nextAuthMode,
            ownerUserId: nextOwnerUserId,
            driver: nextDriver,
          },
          defaultBot,
        );
      } else if (nextAuthMode === "consumer_oauth" && nextDefaultBotId) {
        const defaultBot = await assertBotExistsAndManageable(
          actor,
          nextDefaultBotId,
        );
        await assertBotCompatibleWithAuthMode(
          actor,
          {
            id,
            authMode: nextAuthMode,
            ownerUserId: nextOwnerUserId,
            driver: nextDriver,
          },
          defaultBot,
        );
      }

      // If transitioning authMode to consumer_oauth, verify no existing Bot grant violates ToS.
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
            actor,
            {
              id,
              authMode: nextAuthMode,
              ownerUserId: nextOwnerUserId,
              driver: nextDriver,
            },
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

      const auditCredentialEvents: Array<{
        eventType:
          | "credential.created"
          | "credential.rotated"
          | "credential.revoked";
        id: string;
        slot: BgAgentCredentialSlot;
      }> = [];

      let updatedRow: BackgroundAgentRow;
      try {
        updatedRow = await database.transaction(async (tx) => {
          let outboundCredentialId = existing.outboundCredentialId;
          let webhookSecretCredentialId = existing.webhookSecretCredentialId;
          let deviceCredentialId = existing.deviceCredentialId;

          const applySlot = async (
            slot: BgAgentCredentialSlot,
            value: string | null | undefined,
            currentId: string | null,
          ): Promise<string | null> => {
            if (value === undefined) return currentId;
            if (value === null) {
              const revoked = await revokeVaultSlot(tx, id, slot, currentId);
              for (const credId of revoked) {
                auditCredentialEvents.push({
                  eventType: "credential.revoked",
                  id: credId,
                  slot,
                });
              }
              return null;
            }
            const res = await upsertVaultSlot(
              tx,
              id,
              slot,
              nextDriver,
              value,
              currentId,
            );
            auditCredentialEvents.push({
              eventType: res.rotated
                ? "credential.rotated"
                : "credential.created",
              id: res.id,
              slot,
            });
            return res.id;
          };

          outboundCredentialId = await applySlot(
            "outbound",
            patch.outboundSecret,
            outboundCredentialId,
          );
          webhookSecretCredentialId = await applySlot(
            "webhook",
            patch.webhookSecret,
            webhookSecretCredentialId,
          );
          deviceCredentialId = await applySlot(
            "device_key",
            patch.deviceKey,
            deviceCredentialId,
          );

          const [updated] = await tx
            .update(backgroundAgents)
            .set({
              ownerUserId: nextOwnerUserId,
              visibility: nextVisibility,
              defaultBotId:
                patch.defaultBotId !== undefined
                  ? patch.defaultBotId
                  : existing.defaultBotId,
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
              remoteConfig:
                patch.remoteConfig !== undefined
                  ? patch.remoteConfig
                  : existing.remoteConfig,
              capabilities:
                patch.capabilities !== undefined
                  ? { ...(existing.capabilities ?? {}), ...patch.capabilities }
                  : existing.capabilities,
              limitsConfig: nextLimits,
              outboundCredentialId,
              webhookSecretCredentialId,
              deviceCredentialId,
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

          if (!updated) {
            throw new BgAgentNotFoundError();
          }
          return updated;
        });
      } catch (error) {
        if (isPgErrorCode(error, "23505")) {
          throw new BgAgentConflictError(
            `A background agent with slug "${nextSlug}" already exists.`,
          );
        }
        if (
          isPgErrorCode(error, "23514") &&
          pgConstraintName(error) === "bg_agents_consumer_oauth_private_check"
        ) {
          throw new BgAgentTosViolationError(
            "Consumer OAuth subscriptions are restricted to private single-owner Background Agents.",
          );
        }
        throw error;
      }

      for (const ev of auditCredentialEvents) {
        await recordAuditEvent(auditStore, {
          eventType: ev.eventType,
          targetType: "credential",
          targetId: ev.id,
          actorUserId: actor.id,
          payload: {
            kind: "agent",
            provider: BG_AGENT_CREDENTIAL_PROVIDERS[ev.slot],
            backgroundAgentId: id,
          },
        });
      }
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

      const grantsByAgent = await loadVisibleGrantsByAgentIds(actor, [
        updatedRow.id,
      ]);
      return rowToDto(updatedRow, grantsByAgent.get(updatedRow.id) ?? []);
    },

    /**
     * Soft-delete a Background Agent and atomically revoke all 3 Vault credentials
     * (`bg-agent-outbound`, `bg-agent-webhook`, `bg-agent-device-key`), revoke its callback
     * token, cancel active runs/sessions, and delete Bot grants in ONE transaction.
     */
    async delete(
      actor: BgAgentActor,
      id: string,
    ): Promise<{ deleted: true; id: string; revokedCredentialIds: string[] }> {
      const existing = await loadRowOrThrow(id);
      if (!canManageRow(actor, existing)) {
        throw canReadRow(actor, existing)
          ? new BgAgentForbiddenError()
          : new BgAgentNotFoundError();
      }

      const revokedCredentials: Array<{
        id: string;
        slot: BgAgentCredentialSlot;
      }> = [];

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
          const revokedIds = await revokeVaultSlot(tx, id, slot, credId);
          for (const revokedId of revokedIds) {
            revokedCredentials.push({ id: revokedId, slot });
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

        // Immediately cancel active runs & revoke their per-run callback nonces.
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

      for (const cred of revokedCredentials) {
        await recordAuditEvent(auditStore, {
          eventType: "credential.revoked",
          targetType: "credential",
          targetId: cred.id,
          actorUserId: actor.id,
          payload: {
            kind: "agent",
            provider: BG_AGENT_CREDENTIAL_PROVIDERS[cred.slot],
            backgroundAgentId: id,
          },
        });
      }
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.deleted",
        targetType: "background_agent",
        targetId: id,
        actorUserId: actor.id,
        payload: {
          slug: existing.slug,
          revokedCredentialCount: revokedCredentials.length,
        },
      });

      return {
        deleted: true,
        id,
        revokedCredentialIds: revokedCredentials.map((c) => c.id),
      };
    },

    async rotateCallbackToken(
      actor: BgAgentActor,
      id: string,
    ): Promise<{ callbackToken: string; issuedAt: string }> {
      const existing = await loadRowOrThrow(id);
      if (!canManageRow(actor, existing)) {
        throw canReadRow(actor, existing)
          ? new BgAgentForbiddenError()
          : new BgAgentNotFoundError();
      }

      const callbackToken = mintBackgroundCallbackToken();
      const callbackTokenHash = hashCallbackToken(callbackToken);
      const issuedAt = new Date();

      await database
        .update(backgroundAgents)
        .set({
          callbackTokenHash,
          callbackTokenIssuedAt: issuedAt,
          updatedAt: issuedAt,
        })
        .where(
          and(eq(backgroundAgents.id, id), isNull(backgroundAgents.deletedAt)),
        );

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.token_rotated",
        targetType: "background_agent",
        targetId: id,
        actorUserId: actor.id,
        payload: { target: "callback_token", action: "rotate" },
      });

      return { callbackToken, issuedAt: issuedAt.toISOString() };
    },

    async revokeCallbackToken(actor: BgAgentActor, id: string): Promise<void> {
      const existing = await loadRowOrThrow(id);
      if (!canManageRow(actor, existing)) {
        throw canReadRow(actor, existing)
          ? new BgAgentForbiddenError()
          : new BgAgentNotFoundError();
      }

      await database
        .update(backgroundAgents)
        .set({
          callbackTokenHash: null,
          callbackTokenIssuedAt: null,
          updatedAt: new Date(),
        })
        .where(
          and(eq(backgroundAgents.id, id), isNull(backgroundAgents.deletedAt)),
        );

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.token_rotated",
        targetType: "background_agent",
        targetId: id,
        actorUserId: actor.id,
        payload: { target: "callback_token", action: "revoke" },
      });
    },

    async rotateWebhookSecret(
      actor: BgAgentActor,
      id: string,
      providedSecret?: string,
    ): Promise<{ webhookSecret: string; issuedAt: string }> {
      const existing = await loadRowOrThrow(id);
      if (!canManageRow(actor, existing)) {
        throw canReadRow(actor, existing)
          ? new BgAgentForbiddenError()
          : new BgAgentNotFoundError();
      }

      const webhookSecret = providedSecret?.trim() || mintWebhookSecret();
      const now = new Date();
      let credResult: { id: string; rotated: boolean } = {
        id: "",
        rotated: false,
      };

      await database.transaction(async (tx) => {
        credResult = await upsertVaultSlot(
          tx,
          id,
          "webhook",
          existing.driver,
          webhookSecret,
          existing.webhookSecretCredentialId,
        );
        await tx
          .update(backgroundAgents)
          .set({
            webhookSecretCredentialId: credResult.id,
            updatedAt: now,
          })
          .where(
            and(
              eq(backgroundAgents.id, id),
              isNull(backgroundAgents.deletedAt),
            ),
          );
      });

      await recordAuditEvent(auditStore, {
        eventType: credResult.rotated
          ? "credential.rotated"
          : "credential.created",
        targetType: "credential",
        targetId: credResult.id,
        actorUserId: actor.id,
        payload: {
          kind: "agent",
          provider: BG_AGENT_CREDENTIAL_PROVIDERS.webhook,
          backgroundAgentId: id,
        },
      });
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.token_rotated",
        targetType: "background_agent",
        targetId: id,
        actorUserId: actor.id,
        payload: { target: "webhook_secret", action: "rotate" },
      });

      return { webhookSecret, issuedAt: now.toISOString() };
    },

    async revokeWebhookSecret(actor: BgAgentActor, id: string): Promise<void> {
      const existing = await loadRowOrThrow(id);
      if (!canManageRow(actor, existing)) {
        throw canReadRow(actor, existing)
          ? new BgAgentForbiddenError()
          : new BgAgentNotFoundError();
      }

      const revokedIds = await database.transaction(async (tx) => {
        const ids = await revokeVaultSlot(
          tx,
          id,
          "webhook",
          existing.webhookSecretCredentialId,
        );
        await tx
          .update(backgroundAgents)
          .set({
            webhookSecretCredentialId: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(backgroundAgents.id, id),
              isNull(backgroundAgents.deletedAt),
            ),
          );
        return ids;
      });

      for (const credId of revokedIds) {
        await recordAuditEvent(auditStore, {
          eventType: "credential.revoked",
          targetType: "credential",
          targetId: credId,
          actorUserId: actor.id,
          payload: {
            kind: "agent",
            provider: BG_AGENT_CREDENTIAL_PROVIDERS.webhook,
            backgroundAgentId: id,
          },
        });
      }
      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.token_rotated",
        targetType: "background_agent",
        targetId: id,
        actorUserId: actor.id,
        payload: { target: "webhook_secret", action: "revoke" },
      });
    },

    /** Auto-bind `default_bot_id` to the messaging Bot when unset. */
    async bindDefaultBotIfUnset(
      backgroundAgentId: string,
      botId: string,
    ): Promise<void> {
      await database
        .update(backgroundAgents)
        .set({
          defaultBotId: botId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(backgroundAgents.id, backgroundAgentId),
            isNull(backgroundAgents.defaultBotId),
            isNull(backgroundAgents.deletedAt),
          ),
        );
    },

    async listGrantsForAgent(
      actor: BgAgentActor,
      backgroundAgentId: string,
    ): Promise<BackgroundAgentBotGrantDto[]> {
      const row = await loadRowOrThrow(backgroundAgentId);
      if (!canReadRow(actor, row)) {
        throw new BgAgentNotFoundError();
      }

      const restrictToOwnedBots =
        actor.role !== "admin" && currentEdition() !== "personal";

      const rows = await database
        .select({
          ref: pluginGrants.ref,
          agentId: pluginGrants.agentId,
          grantedBy: pluginGrants.grantedBy,
          grantedAs: pluginGrants.grantedAs,
          grantedAt: pluginGrants.grantedAt,
        })
        .from(pluginGrants)
        .innerJoin(agents, eq(agents.id, pluginGrants.agentId))
        .leftJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
        .where(
          and(
            eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
            eq(pluginGrants.ref, backgroundAgentId),
            isNull(agentProfiles.deletedAt),
            ...(restrictToOwnedBots
              ? [eq(agentProfiles.ownerUserId, actor.id)]
              : []),
          ),
        );

      return rows.map((grant) => ({
        backgroundAgentId: grant.ref,
        botId: grant.agentId,
        policy: getBotGrantPolicy(row.limitsConfig, grant.agentId),
        grantedBy: grant.grantedBy,
        grantedAs: grant.grantedAs,
        grantedAt: grant.grantedAt.toISOString(),
      }));
    },

    async getGrant(
      actor: BgAgentActor,
      backgroundAgentId: string,
      botId: string,
    ): Promise<{ granted: boolean; grant: BackgroundAgentBotGrantDto | null }> {
      const row = await loadRowOrThrow(backgroundAgentId);
      if (!canReadRow(actor, row)) {
        throw new BgAgentNotFoundError();
      }
      await assertBotExistsAndManageable(actor, botId);

      const [grant] = await database
        .select({
          ref: pluginGrants.ref,
          agentId: pluginGrants.agentId,
          grantedBy: pluginGrants.grantedBy,
          grantedAs: pluginGrants.grantedAs,
          grantedAt: pluginGrants.grantedAt,
        })
        .from(pluginGrants)
        .where(
          and(
            eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
            eq(pluginGrants.ref, backgroundAgentId),
            eq(pluginGrants.agentId, botId),
          ),
        )
        .limit(1);

      if (!grant) return { granted: false, grant: null };
      return {
        granted: true,
        grant: {
          backgroundAgentId: grant.ref,
          botId: grant.agentId,
          policy: getBotGrantPolicy(row.limitsConfig, grant.agentId),
          grantedBy: grant.grantedBy,
          grantedAs: grant.grantedAs,
          grantedAt: grant.grantedAt.toISOString(),
        },
      };
    },

    async grantBot(
      actor: BgAgentActor,
      backgroundAgentId: string,
      botId: string,
      options?: { policy?: BotGrantPolicy },
    ): Promise<BackgroundAgentBotGrantDto> {
      const row = await loadRowOrThrow(backgroundAgentId);
      if (!canReadRow(actor, row)) {
        throw new BgAgentNotFoundError();
      }
      const bot = await assertBotExistsAndManageable(actor, botId);
      await assertBotCompatibleWithAuthMode(actor, row, bot);

      const policy: BotGrantPolicy = options?.policy ?? "auto";
      const grantedAs = actor.role === "admin" ? "admin" : "owner";
      const inserted = await database.transaction(async (tx) => {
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
            set: {
              grantedBy: actor.id,
              grantedAs,
              updatedAt: new Date(),
            },
          })
          .returning({
            ref: pluginGrants.ref,
            agentId: pluginGrants.agentId,
            grantedBy: pluginGrants.grantedBy,
            grantedAs: pluginGrants.grantedAs,
            grantedAt: pluginGrants.grantedAt,
          });

        const [locked] = await tx
          .select({ limitsConfig: backgroundAgents.limitsConfig })
          .from(backgroundAgents)
          .where(eq(backgroundAgents.id, backgroundAgentId))
          .for("update");
        if (locked) {
          const nextPolicies = {
            ...readBotGrantPolicies(locked.limitsConfig),
            [botId]: policy,
          };
          const nextLimits = mergeLimitsPreservingGrantPolicies(
            locked.limitsConfig,
            undefined,
            nextPolicies,
          );
          await tx
            .update(backgroundAgents)
            .set({ limitsConfig: nextLimits, updatedAt: new Date() })
            .where(eq(backgroundAgents.id, backgroundAgentId));
        }

        return grantRow;
      });

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.grants_changed",
        targetType: "background_agent",
        targetId: backgroundAgentId,
        actorUserId: actor.id,
        payload: { botId, granted: true, grantedAs, policy },
      });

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
      const row = await loadRowOrThrow(backgroundAgentId);
      if (!canReadRow(actor, row)) {
        throw new BgAgentNotFoundError();
      }
      await assertBotExistsAndManageable(actor, botId);

      const deleted = await database.transaction(async (tx) => {
        const removed = await tx
          .delete(pluginGrants)
          .where(
            and(
              eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
              eq(pluginGrants.ref, backgroundAgentId),
              eq(pluginGrants.agentId, botId),
            ),
          )
          .returning({ ref: pluginGrants.ref });
        await removeBotPolicyInTx(tx, backgroundAgentId, botId);
        return removed;
      });

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.grants_changed",
        targetType: "background_agent",
        targetId: backgroundAgentId,
        actorUserId: actor.id,
        payload: { botId, granted: false },
      });

      return { revoked: deleted.length > 0 };
    },

    async listGrantsForBot(
      actor: BgAgentActor,
      botId: string,
    ): Promise<BackgroundAgentDto[]> {
      await assertBotExistsAndManageable(actor, botId);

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
        .where(
          and(
            eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
            eq(pluginGrants.agentId, botId),
          ),
        );

      const visible = rows
        .map((r) => r.agent)
        .filter((row) => canReadRow(actor, row));
      const grantsByAgent = await loadVisibleGrantsByAgentIds(
        actor,
        visible.map((row) => row.id),
      );
      return visible.map((row) =>
        rowToDto(row, grantsByAgent.get(row.id) ?? []),
      );
    },

    async replaceGrantsForBot(
      actor: BgAgentActor,
      botId: string,
      backgroundAgentIds: readonly string[],
    ): Promise<BackgroundAgentDto[]> {
      const bot = await assertBotExistsAndManageable(actor, botId);
      const uniqueIds = [...new Set(backgroundAgentIds)];

      const targetRows: BackgroundAgentRow[] = [];
      for (const bgId of uniqueIds) {
        const row = await loadRowOrThrow(bgId);
        if (!canReadRow(actor, row)) {
          throw new BgAgentNotFoundError(
            `Background agent "${bgId}" was not found.`,
          );
        }
        await assertBotCompatibleWithAuthMode(actor, row, bot);
        targetRows.push(row);
      }

      const grantedAs = actor.role === "admin" ? "admin" : "owner";
      await database.transaction(async (tx) => {
        const existingGrants = await tx
          .select({ ref: pluginGrants.ref })
          .from(pluginGrants)
          .where(
            and(
              eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
              eq(pluginGrants.agentId, botId),
            ),
          );
        const keepSet = new Set(uniqueIds);
        const removedIds = existingGrants
          .map((g) => g.ref)
          .filter((ref) => !keepSet.has(ref));

        await tx
          .delete(pluginGrants)
          .where(
            and(
              eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
              eq(pluginGrants.agentId, botId),
            ),
          );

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

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.grants_changed",
        targetType: "agent",
        targetId: botId,
        actorUserId: actor.id,
        payload: {
          botId,
          backgroundAgentIds: uniqueIds,
          grantedAs,
        },
      });

      const grantsByAgent = await loadVisibleGrantsByAgentIds(
        actor,
        targetRows.map((row) => row.id),
      );
      return targetRows.map((row) =>
        rowToDto(row, grantsByAgent.get(row.id) ?? []),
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
