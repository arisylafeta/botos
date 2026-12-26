import {
  type AuthMode,
  type BackgroundAgentDriverId,
  type BackgroundAgentRemoteConfig,
  type ExecutionLocality,
  isDriverLocalityCompatible,
} from "@openbot/shared/background-agents";
import { eq } from "drizzle-orm";
import {
  checkAgentEndpointDns,
  checkAgentWsEndpointDns,
} from "../../agents/endpoint";
import { recordAuditEvent } from "../../audit";
import type { CredentialExecutor } from "../../credentials";
import { agentProfiles, agents } from "../../db/schema";
import { currentEdition } from "../../edition";
import {
  assertLocalHostSubprocessAllowed,
  type BgAgentActor,
} from "../actor-types";
import {
  BgAgentEndpointError,
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentTosViolationError,
  BgAgentValidationError,
} from "../errors";
import type { BgAgentRegistryStoreDeps, VerifiedBot } from "./types";

export async function validateEndpoint(
  deps: BgAgentRegistryStoreDeps,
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

  const endpointOptions = deps.endpointOptions ?? {};
  const trimmed = endpointUrl.trim();
  const verdict = /^wss?:/i.test(trimmed)
    ? await checkAgentWsEndpointDns(trimmed, endpointOptions)
    : await checkAgentEndpointDns(trimmed, endpointOptions);

  if (!verdict.allowed) {
    await recordAuditEvent(deps.auditStore, {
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

export async function validateAgentPolicy(
  deps: BgAgentRegistryStoreDeps,
  actor: BgAgentActor,
  input: {
    id: string;
    driver: BackgroundAgentDriverId;
    executionLocality: ExecutionLocality;
    authMode: AuthMode;
    visibility: "public" | "private";
    ownerUserId: string | null;
    remoteConfig: BackgroundAgentRemoteConfig | null | undefined;
  },
): Promise<void> {
  if (!isDriverLocalityCompatible(input.driver, input.executionLocality)) {
    throw new BgAgentValidationError(
      `Driver "${input.driver}" is not compatible with executionLocality "${input.executionLocality}".`,
    );
  }

  if (
    input.authMode === "consumer_oauth" &&
    (input.visibility !== "private" || input.ownerUserId === null)
  ) {
    await recordAuditEvent(deps.auditStore, {
      eventType: "bg_agent.tos_refused",
      targetType: "background_agent",
      targetId: input.id,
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
}

export async function assertBotExistsAndManageable(
  deps: BgAgentRegistryStoreDeps,
  actor: BgAgentActor,
  botId: string,
  tx: CredentialExecutor = deps.database,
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
export async function assertBotCompatibleWithAuthMode(
  deps: BgAgentRegistryStoreDeps,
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
    await recordAuditEvent(deps.auditStore, {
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

export async function assertManageableCompatibleBot(
  deps: BgAgentRegistryStoreDeps,
  actor: BgAgentActor,
  bgAgent: {
    id?: string;
    authMode: AuthMode;
    ownerUserId: string | null;
    driver: BackgroundAgentDriverId;
  },
  botId: string,
): Promise<VerifiedBot> {
  const bot = await assertBotExistsAndManageable(deps, actor, botId);
  await assertBotCompatibleWithAuthMode(deps, actor, bgAgent, bot);
  return bot;
}
