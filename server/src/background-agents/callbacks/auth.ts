import { and, eq, isNull } from "drizzle-orm";
import {
  hashCallbackToken,
  looksLikeBackgroundCallbackToken,
  readBackgroundRunAssertion,
  sameToken,
} from "../../agents/callback-token";
import {
  type BackgroundAgentRow,
  backgroundAgentRuns,
  backgroundAgents,
} from "../../db/schema";
import { verifyStandardWebhook } from "../../responsibilities/signatures";
import { parseLimits } from "../runtime/constants";
import {
  type AuthFailure,
  auditCallbackRefused,
  CALLBACK_MAX_BODY_BYTES,
  type CallbackIngressContext,
  extractBearer,
  sha256Hex,
  type VerifiedConnectionAuth,
  type VerifiedSessionAuth,
} from "./types";

const UNAUTHORIZED: AuthFailure = {
  ok: false,
  status: 401,
  error: "Unauthorized callback.",
};

const BODY_TOO_LARGE: AuthFailure = {
  ok: false,
  status: 413,
  error: "Callback body exceeds the 256 KiB limit.",
};

async function refuseUnauthorized(
  ctx: CallbackIngressContext,
  targetId: string,
  channel: string,
  reason: string,
  actorUserId?: string | null,
): Promise<AuthFailure> {
  await auditCallbackRefused(ctx, {
    targetId,
    channel,
    reason,
    ...(actorUserId ? { actorUserId } : {}),
  });
  return UNAUTHORIZED;
}

async function checkOwnerActive(
  ctx: CallbackIngressContext,
  ownerUserId: string,
  targetId: string,
  channel: string,
): Promise<AuthFailure | null> {
  if (!ctx.isOwnerActive) return null;
  const active = await ctx.isOwnerActive(ownerUserId).catch(() => false);
  return active
    ? null
    : refuseUnauthorized(ctx, targetId, channel, "owner_revoked", ownerUserId);
}

async function checkCallbackRateLimit(
  ctx: CallbackIngressContext,
  input: {
    bucketKey: string;
    maxPerMinute: number;
    targetId: string;
    channel: string;
    errorMessage: string;
    actorUserId?: string | null;
  },
): Promise<AuthFailure | null> {
  const rate = ctx.rateLimiter.check(input.bucketKey, input.maxPerMinute);
  if (rate.allowed) return null;
  await auditCallbackRefused(ctx, {
    targetId: input.targetId,
    channel: input.channel,
    ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
    reason: "rate_limited",
  });
  return {
    ok: false,
    status: 429,
    error: input.errorMessage,
    retryAfterSec: rate.retryAfterSec,
  };
}

function matchesStaticConnectionToken(
  bearer: string | null,
  agent: Pick<BackgroundAgentRow, "callbackTokenHash">,
): boolean {
  return Boolean(
    bearer &&
      looksLikeBackgroundCallbackToken(bearer) &&
      agent.callbackTokenHash &&
      sameToken(hashCallbackToken(bearer), agent.callbackTokenHash),
  );
}

async function verifyAgentStandardWebhook(
  ctx: CallbackIngressContext,
  agent: Pick<BackgroundAgentRow, "webhookSecretCredentialId">,
  rawBody: string,
  headers: Headers,
): Promise<
  | { attempted: false }
  | { attempted: true; ok: true; webhookId: string }
  | { attempted: true; ok: false }
> {
  const id = headers.get("webhook-id") ?? undefined;
  const timestamp = headers.get("webhook-timestamp") ?? undefined;
  const signature = headers.get("webhook-signature") ?? undefined;
  if (!id || !timestamp || !signature || !agent.webhookSecretCredentialId) {
    return { attempted: false };
  }
  const secret = await ctx.runtime.decryptOptionalCredential(
    agent.webhookSecretCredentialId,
  );
  const valid =
    Boolean(secret) &&
    verifyStandardWebhook(
      secret ?? "",
      rawBody,
      { id, timestamp, signature },
      Math.floor(ctx.runtime.now().getTime() / 1000),
    );
  return valid
    ? { attempted: true, ok: true, webhookId: id }
    : { attempted: true, ok: false };
}

function deliveryOrBodyDedupKey(
  channel: string,
  deliveryId: string | undefined,
  rawBody: string,
): string {
  return deliveryId ? `${channel}:${deliveryId}` : `body-${sha256Hex(rawBody)}`;
}

/** Dual-factor raw-body verification executed strictly BEFORE `JSON.parse`. */
export async function verifySessionAuth(
  ctx: CallbackIngressContext,
  input: {
    sessionId: string;
    rawBody: string;
    headers: Headers;
    channel: "mcp" | "claude_hook" | "webhook";
    requirePerRunNonceOnly?: boolean;
  },
): Promise<VerifiedSessionAuth> {
  if (Buffer.byteLength(input.rawBody, "utf8") > CALLBACK_MAX_BODY_BYTES) {
    return BODY_TOO_LARGE;
  }

  const loaded = await ctx.runtime.loadSessionAndAgent(input.sessionId);
  const refuse = (
    reason: string,
    targetId = input.sessionId,
    actorUserId?: string,
  ) => refuseUnauthorized(ctx, targetId, input.channel, reason, actorUserId);

  if (!loaded || loaded.agent.deletedAt !== null || !loaded.agent.enabled) {
    return refuse("unknown_or_disabled_session");
  }
  const { session, agent } = loaded;
  const refuseSession = (reason: string) =>
    refuse(reason, session.id, session.ownerUserId);
  const limits = parseLimits(agent.limitsConfig);

  const ownerFailure = await checkOwnerActive(
    ctx,
    session.ownerUserId,
    session.id,
    input.channel,
  );
  if (ownerFailure) return ownerFailure;

  const assertionHeader =
    input.headers.get("x-supabots-run-assertion") ??
    input.headers.get("x-a2a-notification-token");
  const assertion = readBackgroundRunAssertion(
    assertionHeader,
    ctx.runtime.encryptionKey,
    ctx.runtime.now().getTime(),
  );

  if (
    !assertion ||
    assertion.sessionId !== session.id ||
    assertion.backgroundAgentId !== agent.id ||
    assertion.botId !== session.botId ||
    assertion.actorId !== session.ownerUserId
  ) {
    return refuseSession(
      assertion ? "assertion_scope_mismatch" : "invalid_or_expired_assertion",
    );
  }

  const [run] = await ctx.runtime.database
    .select()
    .from(backgroundAgentRuns)
    .where(
      and(
        eq(backgroundAgentRuns.id, assertion.runId),
        eq(backgroundAgentRuns.sessionId, session.id),
      ),
    )
    .limit(1);

  if (
    !run ||
    run.callbackNonceHash === null ||
    run.callbackExpiresAt.getTime() <= ctx.runtime.now().getTime() ||
    run.status === "cancelled"
  ) {
    return refuseSession("run_revoked_or_expired");
  }

  // Applied ONLY after both auth factors succeed so forged traffic cannot exhaust quota.
  const acceptSession = async (
    authMethod: Extract<VerifiedSessionAuth, { ok: true }>["authMethod"],
    dedupKey: string,
  ): Promise<VerifiedSessionAuth> => {
    const rateFailure = await checkCallbackRateLimit(ctx, {
      bucketKey: `session:${session.id}`,
      maxPerMinute: limits.maxCallbacksPerMinute,
      targetId: session.id,
      channel: input.channel,
      actorUserId: session.ownerUserId,
      errorMessage: "Too many callback requests for this session.",
    });
    return (
      rateFailure ?? {
        ok: true,
        session,
        agent,
        run,
        assertion,
        authMethod,
        dedupKey,
      }
    );
  };

  const bearer = extractBearer(input.headers.get("authorization"));

  if (bearer && sameToken(hashCallbackToken(bearer), run.callbackNonceHash)) {
    const deliveryId =
      input.headers.get("x-supabots-delivery-id")?.trim() ||
      input.headers.get("x-request-id")?.trim();
    return acceptSession(
      "per_run_nonce",
      deliveryOrBodyDedupKey(input.channel, deliveryId, input.rawBody),
    );
  }

  if (input.requirePerRunNonceOnly) {
    return refuseSession("invalid_per_run_token");
  }

  const stdWh = await verifyAgentStandardWebhook(
    ctx,
    agent,
    input.rawBody,
    input.headers,
  );
  if (stdWh.attempted) {
    return stdWh.ok
      ? acceptSession("standard_webhook", `stdwh:${stdWh.webhookId}`)
      : refuseSession("invalid_standard_webhook_signature");
  }

  if (matchesStaticConnectionToken(bearer, agent)) {
    return acceptSession(
      "static_token",
      deliveryOrBodyDedupKey(
        input.channel,
        input.headers.get("x-supabots-delivery-id")?.trim(),
        input.rawBody,
      ),
    );
  }

  if (bearer && ctx.verifyA2aJwt) {
    const jwtValid = await ctx
      .verifyA2aJwt({ token: bearer, agent, session })
      .catch(() => false);
    if (jwtValid) {
      return acceptSession("a2a_jwt", `body-${sha256Hex(input.rawBody)}`);
    }
  }

  if (
    agent.remoteConfig?.allowTokenOnlyPush === true &&
    input.headers.get("x-a2a-notification-token")
  ) {
    return acceptSession("a2a_token_only", `body-${sha256Hex(input.rawBody)}`);
  }

  return refuseSession("factor1_auth_failed");
}

/** Connection-scoped raw-body auth for `/mcp/connections/:id` and `/callbacks/connections/:id`. */
export async function verifyConnectionAuth(
  ctx: CallbackIngressContext,
  input: {
    backgroundAgentId: string;
    rawBody: string;
    headers: Headers;
    channel: "mcp_connection" | "webhook_connection";
    requireBearerToken?: boolean;
  },
): Promise<VerifiedConnectionAuth> {
  if (Buffer.byteLength(input.rawBody, "utf8") > CALLBACK_MAX_BODY_BYTES) {
    return BODY_TOO_LARGE;
  }

  const [agent] = await ctx.runtime.database
    .select()
    .from(backgroundAgents)
    .where(
      and(
        eq(backgroundAgents.id, input.backgroundAgentId),
        isNull(backgroundAgents.deletedAt),
      ),
    )
    .limit(1);

  if (!agent?.enabled) {
    return refuseUnauthorized(
      ctx,
      input.backgroundAgentId,
      input.channel,
      "unknown_or_disabled_agent",
    );
  }

  if (agent.ownerUserId) {
    const ownerFailure = await checkOwnerActive(
      ctx,
      agent.ownerUserId,
      agent.id,
      input.channel,
    );
    if (ownerFailure) return ownerFailure;
  }

  const limits = parseLimits(agent.limitsConfig);
  const hermesProfile =
    input.headers.get("x-hermes-profile")?.trim() || undefined;

  const acceptConnection = async (
    authMethod: "static_token" | "standard_webhook",
    dedupKey: string,
  ): Promise<VerifiedConnectionAuth> => {
    const rateFailure = await checkCallbackRateLimit(ctx, {
      bucketKey: `conn:${agent.id}`,
      maxPerMinute: limits.maxCallbacksPerMinute,
      targetId: agent.id,
      channel: input.channel,
      actorUserId: agent.ownerUserId,
      errorMessage: "Too many callback requests for this connection.",
    });
    return (
      rateFailure ?? {
        ok: true,
        agent,
        authMethod,
        dedupKey,
        ...(hermesProfile ? { hermesProfile } : {}),
      }
    );
  };

  const bearer = extractBearer(input.headers.get("authorization"));
  if (matchesStaticConnectionToken(bearer, agent)) {
    return acceptConnection(
      "static_token",
      deliveryOrBodyDedupKey(
        input.channel,
        input.headers.get("x-supabots-delivery-id")?.trim(),
        input.rawBody,
      ),
    );
  }

  if (!input.requireBearerToken) {
    const stdWh = await verifyAgentStandardWebhook(
      ctx,
      agent,
      input.rawBody,
      input.headers,
    );
    if (stdWh.attempted && stdWh.ok) {
      return acceptConnection("standard_webhook", `stdwh:${stdWh.webhookId}`);
    }
  }

  return refuseUnauthorized(
    ctx,
    agent.id,
    input.channel,
    "invalid_connection_credentials",
    agent.ownerUserId,
  );
}
