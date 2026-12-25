import { createHash } from "node:crypto";
import { OPEN_SESSION_STATUSES } from "@openbot/shared/background-agents";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  type BackgroundRunAssertion,
  hashCallbackToken,
  looksLikeBackgroundCallbackToken,
  readBackgroundRunAssertion,
  sameToken,
} from "../agents/callback-token";
import { recordAuditEvent } from "../audit";
import {
  type BackgroundAgentRow,
  type BackgroundAgentRunRow,
  type BackgroundAgentSessionRow,
  backgroundAgentMessages,
  backgroundAgentRuns,
  backgroundAgentSessions,
  backgroundAgents,
} from "../db/schema";
import { verifyStandardWebhook } from "../responsibilities/signatures";
import type { BgAgentEvent } from "./drivers/types";
import { type BackgroundAgentRuntime, parseLimits } from "./runtime";

export const CALLBACK_MAX_BODY_BYTES = 256 * 1024;
export const MAX_CLAUDE_STOP_HOOK_ACTIVE = 3;

export type SlidingRateLimiter = {
  check(
    key: string,
    maxPerMinute: number,
  ): { allowed: true } | { allowed: false; retryAfterSec: number };
  reset(): void;
};

export function createSlidingRateLimiter(
  nowMs: () => number = () => Date.now(),
): SlidingRateLimiter {
  const buckets = new Map<string, number[]>();
  const windowMs = 60_000;
  const maxBucketsBeforeSweep = 512;
  let lastSweepAt = nowMs();

  function sweepExpired(current: number, cutoff: number): void {
    lastSweepAt = current;
    for (const [bucketKey, timestamps] of buckets) {
      const latest = timestamps[timestamps.length - 1];
      if (latest === undefined || latest <= cutoff) {
        buckets.delete(bucketKey);
      }
    }
  }

  return {
    check(key, maxPerMinute) {
      const limit = Math.max(1, maxPerMinute);
      const current = nowMs();
      const cutoff = current - windowMs;
      if (
        current - lastSweepAt >= windowMs ||
        buckets.size >= maxBucketsBeforeSweep
      ) {
        sweepExpired(current, cutoff);
      }
      const list = buckets.get(key) ?? [];
      const fresh = list.filter((ts) => ts > cutoff);
      if (fresh.length >= limit) {
        const oldest = fresh[0] ?? current;
        const retryAfterSec = Math.max(
          1,
          Math.ceil((oldest + windowMs - current) / 1000),
        );
        buckets.set(key, fresh);
        return { allowed: false, retryAfterSec };
      }
      fresh.push(current);
      buckets.set(key, fresh);
      return { allowed: true };
    },
    reset() {
      buckets.clear();
      lastSweepAt = nowMs();
    },
  };
}

export type A2aJwtVerifier = (input: {
  token: string;
  agent: BackgroundAgentRow;
  session?: BackgroundAgentSessionRow;
}) => Promise<boolean>;

export type OwnerActiveCheck = (ownerUserId: string) => Promise<boolean>;

export type BgCallbackIngressDeps = {
  runtime: BackgroundAgentRuntime;
  rateLimiter?: SlidingRateLimiter;
  /** Optional A2A JWKS/JWT verifier for `Authorization: Bearer <jwt>` callbacks. */
  verifyA2aJwt?: A2aJwtVerifier;
  /** Optional check that the session owner has not been revoked/deleted. */
  isOwnerActive?: OwnerActiveCheck;
};

export type VerifiedSessionAuth =
  | {
      ok: true;
      session: BackgroundAgentSessionRow;
      agent: BackgroundAgentRow;
      run: BackgroundAgentRunRow;
      assertion: BackgroundRunAssertion;
      authMethod:
        | "per_run_nonce"
        | "standard_webhook"
        | "static_token"
        | "a2a_jwt"
        | "a2a_token_only";
      /** Authoritative replay dedup key derived from verified headers or raw body digest. */
      dedupKey: string;
    }
  | {
      ok: false;
      status: 401 | 413 | 429;
      error: string;
      retryAfterSec?: number;
    };

export type VerifiedConnectionAuth =
  | {
      ok: true;
      agent: BackgroundAgentRow;
      authMethod: "static_token" | "standard_webhook";
      dedupKey: string;
      hermesProfile?: string;
    }
  | {
      ok: false;
      status: 401 | 413 | 429;
      error: string;
      retryAfterSec?: number;
    };

function extractBearer(authHeader: string | null | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function normalizeClaudeHookEvent(
  raw: string,
): "Stop" | "SubagentStop" | "Notification" | "PermissionRequest" | null {
  const compact = raw
    .trim()
    .toLowerCase()
    .replace(/[-_\s]/g, "");
  switch (compact) {
    case "stop":
      return "Stop";
    case "subagentstop":
      return "SubagentStop";
    case "notification":
      return "Notification";
    case "permissionrequest":
      return "PermissionRequest";
    default:
      return null;
  }
}

function headersToLowerRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

export type BgCallbackIngress = ReturnType<typeof createBgCallbackIngress>;

export function createBgCallbackIngress(deps: BgCallbackIngressDeps) {
  const { runtime } = deps;
  const rateLimiter =
    deps.rateLimiter ?? createSlidingRateLimiter(() => runtime.now().getTime());

  async function auditRefused(input: {
    targetId: string;
    reason: string;
    channel: string;
    actorUserId?: string;
  }): Promise<void> {
    await recordAuditEvent(runtime.auditStore, {
      eventType: "bg_agent.callback_refused",
      targetType: "background_agent_callback",
      targetId: input.targetId,
      ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
      payload: {
        channel: input.channel,
        reason: input.reason,
      },
    }).catch(() => {});
  }

  /**
   * Dual-factor raw-body verification executed strictly BEFORE `JSON.parse`.
   * Any failure returns uniform `401` + `bg_agent.callback_refused` audit entry.
   */
  async function verifySessionAuth(input: {
    sessionId: string;
    rawBody: string;
    headers: Headers;
    channel: "mcp" | "claude_hook" | "webhook";
    requirePerRunNonceOnly?: boolean;
  }): Promise<VerifiedSessionAuth> {
    if (Buffer.byteLength(input.rawBody, "utf8") > CALLBACK_MAX_BODY_BYTES) {
      return {
        ok: false,
        status: 413,
        error: "Callback body exceeds the 256 KiB limit.",
      };
    }

    const loaded = await runtime.loadSessionAndAgent(input.sessionId);
    if (!loaded || loaded.agent.deletedAt !== null || !loaded.agent.enabled) {
      await auditRefused({
        targetId: input.sessionId,
        channel: input.channel,
        reason: "unknown_or_disabled_session",
      });
      return { ok: false, status: 401, error: "Unauthorized callback." };
    }
    const { session, agent } = loaded;
    const limits = parseLimits(agent.limitsConfig);

    // Helper applied ONLY after both authentication factors succeed so unauthenticated forged
    // traffic always gets uniform `401` and can never exhaust the legitimate worker's quota.
    const checkSessionRateLimit = async (): Promise<
      | { ok: true }
      | { ok: false; status: 429; error: string; retryAfterSec: number }
    > => {
      const rate = rateLimiter.check(
        `session:${session.id}`,
        limits.maxCallbacksPerMinute,
      );
      if (!rate.allowed) {
        await auditRefused({
          targetId: session.id,
          channel: input.channel,
          actorUserId: session.ownerUserId,
          reason: "rate_limited",
        });
        return {
          ok: false,
          status: 429,
          error: "Too many callback requests for this session.",
          retryAfterSec: rate.retryAfterSec,
        };
      }
      return { ok: true };
    };

    if (deps.isOwnerActive) {
      const ownerActive = await deps
        .isOwnerActive(session.ownerUserId)
        .catch(() => false);
      if (!ownerActive) {
        await auditRefused({
          targetId: session.id,
          channel: input.channel,
          actorUserId: session.ownerUserId,
          reason: "owner_revoked",
        });
        return { ok: false, status: 401, error: "Unauthorized callback." };
      }
    }

    // Factor 2: Signed "openbot:bg-agent-run" assertion in `X-Supabots-Run-Assertion`
    // or `X-A2A-Notification-Token`.
    const assertionHeader =
      input.headers.get("x-supabots-run-assertion") ??
      input.headers.get("x-a2a-notification-token");
    const assertion = readBackgroundRunAssertion(
      assertionHeader,
      runtime.encryptionKey,
      runtime.now().getTime(),
    );

    if (
      !assertion ||
      assertion.sessionId !== session.id ||
      assertion.backgroundAgentId !== agent.id ||
      assertion.botId !== session.botId ||
      assertion.actorId !== session.ownerUserId
    ) {
      await auditRefused({
        targetId: session.id,
        channel: input.channel,
        actorUserId: session.ownerUserId,
        reason: assertion
          ? "assertion_scope_mismatch"
          : "invalid_or_expired_assertion",
      });
      return { ok: false, status: 401, error: "Unauthorized callback." };
    }

    const [run] = await runtime.database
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
      run.callbackExpiresAt.getTime() <= runtime.now().getTime() ||
      run.status === "cancelled"
    ) {
      await auditRefused({
        targetId: session.id,
        channel: input.channel,
        actorUserId: session.ownerUserId,
        reason: "run_revoked_or_expired",
      });
      return { ok: false, status: 401, error: "Unauthorized callback." };
    }

    // Factor 1: Verify raw-body cryptographic secret or per-run ephemeral nonce.
    const bearer = extractBearer(input.headers.get("authorization"));
    const webhookId = input.headers.get("webhook-id") ?? undefined;
    const webhookTs = input.headers.get("webhook-timestamp") ?? undefined;
    const webhookSig = input.headers.get("webhook-signature") ?? undefined;

    // 1a. Per-run ephemeral Bearer nonce (matches `callback_nonce_hash`).
    if (bearer && sameToken(hashCallbackToken(bearer), run.callbackNonceHash)) {
      const rate = await checkSessionRateLimit();
      if (!rate.ok) return rate;
      const deliveryId =
        input.headers.get("x-supabots-delivery-id")?.trim() ||
        input.headers.get("x-request-id")?.trim();
      const dedupKey = deliveryId
        ? `${input.channel}:${deliveryId}`
        : `body-${sha256Hex(input.rawBody)}`;
      return {
        ok: true,
        session,
        agent,
        run,
        assertion,
        authMethod: "per_run_nonce",
        dedupKey,
      };
    }

    if (input.requirePerRunNonceOnly) {
      await auditRefused({
        targetId: session.id,
        channel: input.channel,
        actorUserId: session.ownerUserId,
        reason: "invalid_per_run_token",
      });
      return { ok: false, status: 401, error: "Unauthorized callback." };
    }

    // 1b. Standard Webhooks HMAC-SHA256 over raw bytes (`whsec_...` stored in Vault).
    if (
      webhookId &&
      webhookTs &&
      webhookSig &&
      agent.webhookSecretCredentialId
    ) {
      const webhookSecret = await runtime.decryptOptionalCredential(
        agent.webhookSecretCredentialId,
      );
      if (
        webhookSecret &&
        verifyStandardWebhook(
          webhookSecret,
          input.rawBody,
          { id: webhookId, timestamp: webhookTs, signature: webhookSig },
          Math.floor(runtime.now().getTime() / 1000),
        )
      ) {
        const rate = await checkSessionRateLimit();
        if (!rate.ok) return rate;
        // Under Standard Webhooks, dedup key MUST be the signed `webhook-id`!
        return {
          ok: true,
          session,
          agent,
          run,
          assertion,
          authMethod: "standard_webhook",
          dedupKey: `stdwh:${webhookId}`,
        };
      }
      await auditRefused({
        targetId: session.id,
        channel: input.channel,
        actorUserId: session.ownerUserId,
        reason: "invalid_standard_webhook_signature",
      });
      return { ok: false, status: 401, error: "Unauthorized callback." };
    }

    // 1c. Static connection token `obot_bga_...` matching `background_agents.callback_token_hash`.
    if (
      bearer &&
      looksLikeBackgroundCallbackToken(bearer) &&
      agent.callbackTokenHash &&
      sameToken(hashCallbackToken(bearer), agent.callbackTokenHash)
    ) {
      const rate = await checkSessionRateLimit();
      if (!rate.ok) return rate;
      const deliveryId = input.headers.get("x-supabots-delivery-id")?.trim();
      return {
        ok: true,
        session,
        agent,
        run,
        assertion,
        authMethod: "static_token",
        dedupKey: deliveryId
          ? `${input.channel}:${deliveryId}`
          : `body-${sha256Hex(input.rawBody)}`,
      };
    }

    // 1d. Optional A2A JWT verifier.
    if (bearer && deps.verifyA2aJwt) {
      const jwtValid = await deps
        .verifyA2aJwt({ token: bearer, agent, session })
        .catch(() => false);
      if (jwtValid) {
        const rate = await checkSessionRateLimit();
        if (!rate.ok) return rate;
        return {
          ok: true,
          session,
          agent,
          run,
          assertion,
          authMethod: "a2a_jwt",
          dedupKey: `body-${sha256Hex(input.rawBody)}`,
        };
      }
    }

    // 1e. Explicit opt-in legacy A2A token-only push (`remote_config.allowTokenOnlyPush = true`).
    if (
      agent.remoteConfig?.allowTokenOnlyPush === true &&
      input.headers.get("x-a2a-notification-token")
    ) {
      const rate = await checkSessionRateLimit();
      if (!rate.ok) return rate;
      return {
        ok: true,
        session,
        agent,
        run,
        assertion,
        authMethod: "a2a_token_only",
        dedupKey: `body-${sha256Hex(input.rawBody)}`,
      };
    }

    await auditRefused({
      targetId: session.id,
      channel: input.channel,
      actorUserId: session.ownerUserId,
      reason: "factor1_auth_failed",
    });
    return { ok: false, status: 401, error: "Unauthorized callback." };
  }

  /**
   * Connection-scoped raw-body auth for `/mcp/connections/:backgroundAgentId` and
   * `/callbacks/connections/:backgroundAgentId`.
   */
  async function verifyConnectionAuth(input: {
    backgroundAgentId: string;
    rawBody: string;
    headers: Headers;
    channel: "mcp_connection" | "webhook_connection";
    requireBearerToken?: boolean;
  }): Promise<VerifiedConnectionAuth> {
    if (Buffer.byteLength(input.rawBody, "utf8") > CALLBACK_MAX_BODY_BYTES) {
      return {
        ok: false,
        status: 413,
        error: "Callback body exceeds the 256 KiB limit.",
      };
    }

    const [agent] = await runtime.database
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
      await auditRefused({
        targetId: input.backgroundAgentId,
        channel: input.channel,
        reason: "unknown_or_disabled_agent",
      });
      return { ok: false, status: 401, error: "Unauthorized callback." };
    }

    if (deps.isOwnerActive && agent.ownerUserId) {
      const ownerActive = await deps
        .isOwnerActive(agent.ownerUserId)
        .catch(() => false);
      if (!ownerActive) {
        await auditRefused({
          targetId: agent.id,
          channel: input.channel,
          actorUserId: agent.ownerUserId,
          reason: "owner_revoked",
        });
        return { ok: false, status: 401, error: "Unauthorized callback." };
      }
    }

    const limits = parseLimits(agent.limitsConfig);
    const checkConnRateLimit = async (): Promise<
      | { ok: true }
      | { ok: false; status: 429; error: string; retryAfterSec: number }
    > => {
      const rate = rateLimiter.check(
        `conn:${agent.id}`,
        limits.maxCallbacksPerMinute,
      );
      if (!rate.allowed) {
        await auditRefused({
          targetId: agent.id,
          channel: input.channel,
          ...(agent.ownerUserId ? { actorUserId: agent.ownerUserId } : {}),
          reason: "rate_limited",
        });
        return {
          ok: false,
          status: 429,
          error: "Too many callback requests for this connection.",
          retryAfterSec: rate.retryAfterSec,
        };
      }
      return { ok: true };
    };

    const hermesProfile =
      input.headers.get("x-hermes-profile")?.trim() || undefined;
    const bearer = extractBearer(input.headers.get("authorization"));

    if (
      bearer &&
      looksLikeBackgroundCallbackToken(bearer) &&
      agent.callbackTokenHash &&
      sameToken(hashCallbackToken(bearer), agent.callbackTokenHash)
    ) {
      const rate = await checkConnRateLimit();
      if (!rate.ok) return rate;
      const deliveryId = input.headers.get("x-supabots-delivery-id")?.trim();
      return {
        ok: true,
        agent,
        authMethod: "static_token",
        dedupKey: deliveryId
          ? `${input.channel}:${deliveryId}`
          : `body-${sha256Hex(input.rawBody)}`,
        ...(hermesProfile ? { hermesProfile } : {}),
      };
    }

    if (!input.requireBearerToken) {
      const webhookId = input.headers.get("webhook-id") ?? undefined;
      const webhookTs = input.headers.get("webhook-timestamp") ?? undefined;
      const webhookSig = input.headers.get("webhook-signature") ?? undefined;
      if (
        webhookId &&
        webhookTs &&
        webhookSig &&
        agent.webhookSecretCredentialId
      ) {
        const webhookSecret = await runtime.decryptOptionalCredential(
          agent.webhookSecretCredentialId,
        );
        if (
          webhookSecret &&
          verifyStandardWebhook(
            webhookSecret,
            input.rawBody,
            { id: webhookId, timestamp: webhookTs, signature: webhookSig },
            Math.floor(runtime.now().getTime() / 1000),
          )
        ) {
          const rate = await checkConnRateLimit();
          if (!rate.ok) return rate;
          return {
            ok: true,
            agent,
            authMethod: "standard_webhook",
            dedupKey: `stdwh:${webhookId}`,
            ...(hermesProfile ? { hermesProfile } : {}),
          };
        }
      }
    }

    await auditRefused({
      targetId: agent.id,
      channel: input.channel,
      ...(agent.ownerUserId ? { actorUserId: agent.ownerUserId } : {}),
      reason: "invalid_connection_credentials",
    });
    return { ok: false, status: 401, error: "Unauthorized callback." };
  }

  /**
   * Handles Claude Code `--settings` HTTP push hooks:
   * `POST /api/background-agents/hooks/claude/:sessionId/:event`
   * Supports `Stop` (`stop_hook_active <= 3` steer-block), `SubagentStop`, `Notification`, `PermissionRequest`.
   */
  async function handleClaudeHook(input: {
    sessionId: string;
    eventName: string;
    rawBody: string;
    headers: Headers;
  }): Promise<{
    status: number;
    body: Record<string, unknown>;
    retryAfterSec?: number;
  }> {
    const auth = await verifySessionAuth({
      sessionId: input.sessionId,
      rawBody: input.rawBody,
      headers: input.headers,
      channel: "claude_hook",
      requirePerRunNonceOnly: true,
    });
    if (!auth.ok) {
      return {
        status: auth.status,
        body: { error: auth.error },
        ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}),
      };
    }

    let payload: Record<string, unknown> = {};
    if (input.rawBody.trim()) {
      try {
        const parsed = JSON.parse(input.rawBody);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        return {
          status: 400,
          body: { error: "Hook body must be valid JSON." },
        };
      }
    }

    await recordAuditEvent(runtime.auditStore, {
      eventType: "bg_agent.callback_received",
      targetType: "background_agent_session",
      targetId: auth.session.id,
      actorUserId: auth.session.ownerUserId,
      initiator: auth.assertion.initiator,
      payload: {
        channel: "claude_hook",
        event: input.eventName,
        runId: auth.run.id,
      },
    }).catch(() => {});

    const ts = runtime.now().getTime();
    const normalizedEvent = normalizeClaudeHookEvent(input.eventName);

    switch (normalizedEvent) {
      case "Stop": {
        const rawActive = payload.stop_hook_active;
        const activeCount =
          typeof rawActive === "number" && Number.isFinite(rawActive)
            ? rawActive
            : rawActive === true
              ? 1
              : 0;
        const existingByRun = ((
          auth.session.metadata as
            | { claudeStopBlocksByRun?: Record<string, unknown> }
            | undefined
        )?.claudeStopBlocksByRun ?? {}) as Record<string, unknown>;
        const prevHookBlocks = Number(existingByRun[auth.run.id] ?? 0);
        const effectiveCount = Math.max(activeCount, prevHookBlocks);

        // Enforce `stop_hook_active <= 3` scoped per-run so Run 2 isn't pre-capped by Run 1!
        if (effectiveCount < MAX_CLAUDE_STOP_HOOK_ACTIVE) {
          const pendingSteer = await runtime.findStalePendingSteers(
            auth.session.id,
          );
          if (pendingSteer) {
            await runtime.markSteerConsumedByHook(pendingSteer.id);
            await runtime.database
              .update(backgroundAgentRuns)
              .set({ heartbeatAt: runtime.now(), updatedAt: runtime.now() })
              .where(eq(backgroundAgentRuns.id, auth.run.id));
            const nextByRun = {
              ...existingByRun,
              [auth.run.id]: effectiveCount + 1,
            };
            await runtime.database
              .update(backgroundAgentSessions)
              .set({
                metadata: sql`${backgroundAgentSessions.metadata} || ${JSON.stringify({ claudeStopBlocksByRun: nextByRun })}::jsonb`,
                updatedAt: runtime.now(),
              })
              .where(eq(backgroundAgentSessions.id, auth.session.id));

            return {
              status: 200,
              body: {
                decision: "block",
                reason: pendingSteer.contentText,
              },
            };
          }
        }

        const summary =
          typeof payload.last_assistant_message === "string"
            ? payload.last_assistant_message
            : typeof payload.summary === "string"
              ? payload.summary
              : undefined;

        const outcome = await runtime.recordEvent({
          sessionId: auth.session.id,
          runId: auth.run.id,
          externalEventId: `claude-stop:${auth.run.id}`,
          event: {
            type: "run.terminal",
            outcome: "completed",
            ...(summary ? { summary } : {}),
            ts,
          },
        });

        return {
          status: 200,
          body: {
            ok: true,
            decision: "approve",
            latched: outcome.latched ?? false,
          },
        };
      }

      case "SubagentStop": {
        const summary =
          typeof payload.summary === "string"
            ? payload.summary
            : typeof payload.subagent_id === "string"
              ? `Subagent ${payload.subagent_id} finished.`
              : "Subagent finished.";
        await runtime.appendMessage({
          sessionId: auth.session.id,
          runId: auth.run.id,
          direction: "system",
          kind: "progress",
          externalEventId: auth.dedupKey,
          contentText: summary,
          payload: { hook: "SubagentStop", ...payload },
          ownerUserId: auth.session.ownerUserId,
        });
        return { status: 200, body: { ok: true } };
      }

      case "Notification": {
        const message =
          typeof payload.message === "string"
            ? payload.message
            : typeof payload.title === "string"
              ? payload.title
              : "Claude Code notification";
        await runtime.appendMessage({
          sessionId: auth.session.id,
          runId: auth.run.id,
          direction: "system",
          kind: "progress",
          externalEventId: auth.dedupKey,
          contentText: message,
          payload: { hook: "Notification", ...payload },
          ownerUserId: auth.session.ownerUserId,
        });
        runtime.streamBus.publishProgressDebounced(auth.session.ownerUserId, {
          type: "progress",
          sessionId: auth.session.id,
          runId: auth.run.id,
          summary: message.slice(0, 400),
          ts: runtime.now().toISOString(),
        });
        return { status: 200, body: { ok: true } };
      }

      case "PermissionRequest": {
        const toolName =
          typeof payload.tool_name === "string" ? payload.tool_name : "tool";
        const toolInput =
          payload.tool_input && typeof payload.tool_input === "object"
            ? (payload.tool_input as Record<string, unknown>)
            : {};
        const command =
          typeof toolInput.command === "string" ? toolInput.command : undefined;
        const filePath =
          typeof toolInput.file_path === "string"
            ? toolInput.file_path
            : typeof toolInput.path === "string"
              ? toolInput.path
              : undefined;
        const requestId =
          typeof payload.tool_use_id === "string" && payload.tool_use_id
            ? payload.tool_use_id
            : `claude-perm-${sha256Hex(input.rawBody).slice(0, 12)}`;
        const kind = command
          ? "command"
          : filePath
            ? "edit"
            : toolName.toLowerCase().includes("mcp")
              ? "mcp"
              : "other";

        const result = await runtime.recordEvent({
          sessionId: auth.session.id,
          runId: auth.run.id,
          externalEventId: `claude-perm:${auth.run.id}:${requestId}`,
          event: {
            type: "permission.requested",
            requestId,
            toolName,
            kind,
            title: `${toolName}${command ? `: ${command.slice(0, 80)}` : filePath ? `: ${filePath}` : ""}`,
            ...(command ? { command } : {}),
            ...(filePath ? { filePath } : {}),
            rawInput: toolInput,
            options: [
              { id: "allow", label: "Allow once", kind: "allow_once" },
              { id: "deny", label: "Deny", kind: "deny" },
            ],
            ts,
          },
        });

        const behavior = result.permissionVerdict?.tier === 0 ? "allow" : "ask";
        return {
          status: 200,
          body: {
            hookSpecificOutput: {
              hookEventName: "PermissionRequest",
              decision: {
                behavior,
                ...(result.permissionVerdict
                  ? { message: result.permissionVerdict.reason }
                  : {}),
              },
            },
          },
        };
      }

      default:
        return {
          status: 400,
          body: {
            error: `Unsupported Claude hook event "${input.eventName}".`,
          },
        };
    }
  }

  /**
   * Handles signed session callbacks (`POST /api/background-agents/callbacks/:sessionId`).
   */
  async function handleSessionWebhook(input: {
    sessionId: string;
    rawBody: string;
    headers: Headers;
  }): Promise<{
    status: number;
    body: Record<string, unknown>;
    retryAfterSec?: number;
  }> {
    const auth = await verifySessionAuth({
      sessionId: input.sessionId,
      rawBody: input.rawBody,
      headers: input.headers,
      channel: "webhook",
    });
    if (!auth.ok) {
      return {
        status: auth.status,
        body: { error: auth.error },
        ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}),
      };
    }

    // Strict replay dedup check BEFORE executing any side effect.
    const [existingDedup] = await runtime.database
      .select({ id: backgroundAgentMessages.id })
      .from(backgroundAgentMessages)
      .where(
        and(
          eq(backgroundAgentMessages.sessionId, auth.session.id),
          eq(backgroundAgentMessages.externalEventId, auth.dedupKey),
        ),
      )
      .limit(1);

    if (existingDedup) {
      return { status: 200, body: { ok: true, deduplicated: true } };
    }

    let parsed: Record<string, unknown>;
    try {
      const json = JSON.parse(input.rawBody);
      if (!json || typeof json !== "object" || Array.isArray(json)) {
        return {
          status: 400,
          body: { error: "Callback body must be a JSON object." },
        };
      }
      parsed = json as Record<string, unknown>;
    } catch {
      return {
        status: 400,
        body: { error: "Callback body must be valid JSON." },
      };
    }

    await recordAuditEvent(runtime.auditStore, {
      eventType: "bg_agent.callback_received",
      targetType: "background_agent_session",
      targetId: auth.session.id,
      actorUserId: auth.session.ownerUserId,
      initiator: auth.assertion.initiator,
      payload: {
        channel: "webhook",
        authMethod: auth.authMethod,
        runId: auth.run.id,
      },
    }).catch(() => {});

    // Let registered driver parse vendor-specific webhooks if it implements `ingestWebhook`.
    const driver = runtime.driverRegistry.get(auth.agent.driver);
    if (driver?.ingestWebhook) {
      const driverEvents = await driver
        .ingestWebhook(input.rawBody, headersToLowerRecord(input.headers))
        .catch(() => [] as BgAgentEvent[]);
      if (driverEvents.length > 0) {
        let latched = false;
        let idx = 0;
        for (const ev of driverEvents) {
          const res = await runtime.recordEvent({
            sessionId: auth.session.id,
            runId: auth.run.id,
            externalEventId:
              idx === 0 ? auth.dedupKey : `${auth.dedupKey}:${idx}`,
            event: ev,
          });
          if (res.latched) latched = true;
          idx += 1;
        }
        return {
          status: 200,
          body: { ok: true, events: driverEvents.length, latched },
        };
      }
    }

    // Generic webhook / A2A push normalization
    const ts = runtime.now().getTime();
    const kind = String(
      parsed.type ?? parsed.event ?? parsed.kind ?? parsed.status ?? "progress",
    );
    const summary =
      typeof parsed.summary === "string"
        ? parsed.summary
        : typeof parsed.message === "string"
          ? parsed.message
          : typeof parsed.text === "string"
            ? parsed.text
            : "";

    if (kind === "completed" || kind === "done" || kind === "run.terminal") {
      const outcomeRaw =
        typeof parsed.outcome === "string" ? parsed.outcome : "completed";
      const outcome =
        outcomeRaw === "failed" || outcomeRaw === "cancelled"
          ? outcomeRaw
          : "completed";
      const res = await runtime.recordEvent({
        sessionId: auth.session.id,
        runId: auth.run.id,
        externalEventId: auth.dedupKey,
        event: {
          type: "run.terminal",
          outcome,
          summary: summary || undefined,
          error: typeof parsed.error === "string" ? parsed.error : undefined,
          structuredOutput: parsed.structuredOutput ?? parsed.result,
          ts,
        },
      });
      return { status: 200, body: { ok: true, latched: res.latched ?? false } };
    }

    if (kind === "failed" || kind === "error") {
      const res = await runtime.recordEvent({
        sessionId: auth.session.id,
        runId: auth.run.id,
        externalEventId: auth.dedupKey,
        event: {
          type: "run.terminal",
          outcome: "failed",
          error:
            typeof parsed.error === "string"
              ? parsed.error
              : summary || "Background agent run failed.",
          ts,
        },
      });
      return { status: 200, body: { ok: true, latched: res.latched ?? false } };
    }

    if (kind === "cancelled" || kind === "canceled") {
      const res = await runtime.recordEvent({
        sessionId: auth.session.id,
        runId: auth.run.id,
        externalEventId: auth.dedupKey,
        event: {
          type: "run.terminal",
          outcome: "cancelled",
          summary: summary || undefined,
          ts,
        },
      });
      return { status: 200, body: { ok: true, latched: res.latched ?? false } };
    }

    if (kind === "question" || kind === "input_required") {
      const requestId =
        typeof parsed.requestId === "string"
          ? parsed.requestId
          : `wh-q-${sha256Hex(auth.dedupKey).slice(0, 10)}`;
      await runtime.recordEvent({
        sessionId: auth.session.id,
        runId: auth.run.id,
        externalEventId: auth.dedupKey,
        event: {
          type: "input.requested",
          requestId,
          prompt: summary || "Background agent needs input.",
          choices: Array.isArray(parsed.choices)
            ? parsed.choices.map(String)
            : undefined,
          inputKind: "question",
          ts,
        },
      });
      return { status: 200, body: { ok: true } };
    }

    if (kind === "usage") {
      const outcome = await runtime.recordEvent({
        sessionId: auth.session.id,
        runId: auth.run.id,
        externalEventId: auth.dedupKey,
        event: {
          type: "usage",
          inputTokens:
            typeof parsed.inputTokens === "number"
              ? parsed.inputTokens
              : undefined,
          outputTokens:
            typeof parsed.outputTokens === "number"
              ? parsed.outputTokens
              : undefined,
          costUsdMicros:
            typeof parsed.costUsdMicros === "number"
              ? parsed.costUsdMicros
              : undefined,
          ts,
        },
      });
      return {
        status: 200,
        body: {
          ok: true,
          ...(outcome.deduplicated ? { deduplicated: true } : {}),
        },
      };
    }

    // Default: progress update (deduped via `external_event_id`, zero Bot wakeup!)
    const { inserted } = await runtime.appendMessage({
      sessionId: auth.session.id,
      runId: auth.run.id,
      direction: "system",
      kind: "progress",
      externalEventId: auth.dedupKey,
      contentText: summary || `Webhook event: ${kind}`,
      payload: parsed,
      ownerUserId: auth.session.ownerUserId,
    });
    if (!inserted) {
      return { status: 200, body: { ok: true, deduplicated: true } };
    }
    runtime.streamBus.publishProgressDebounced(auth.session.ownerUserId, {
      type: "progress",
      sessionId: auth.session.id,
      runId: auth.run.id,
      summary: (summary || kind).slice(0, 400),
      ts: runtime.now().toISOString(),
    });
    return { status: 200, body: { ok: true } };
  }

  /**
   * Handles connection-scoped proactive notifications (`POST /callbacks/connections/:backgroundAgentId`
   * AND `notify_bot` MCP tool). Strictly bound to either an existing session owned by this
   * `backgroundAgentId` OR server-bound `(owner_user_id, default_bot_id)` canonical direct thread.
   */
  async function handleProactiveNotify(input: {
    agent: BackgroundAgentRow;
    message: string;
    title?: string;
    severity?: "info" | "warn" | "urgent";
    sessionId?: string;
    dedupKey?: string;
    channel: string;
  }): Promise<
    | { ok: true; sessionId: string; woken: boolean; deduplicated?: boolean }
    | { ok: false; status: number; error: string }
  > {
    if (!input.agent.allowProactiveNotify) {
      return {
        ok: false,
        status: 403,
        error:
          "Proactive notifications are disabled for this Background Agent.",
      };
    }

    // Case 1: Explicit `session_id` provided -> MUST belong to THIS `backgroundAgentId` and still be open!
    if (input.sessionId) {
      const loaded = await runtime.loadSessionAndAgent(input.sessionId);
      if (!loaded || loaded.session.backgroundAgentId !== input.agent.id) {
        return {
          ok: false,
          status: 403,
          error:
            "That session_id does not belong to this Background Agent connection.",
        };
      }
      const openStatuses: readonly string[] = OPEN_SESSION_STATUSES;
      if (!openStatuses.includes(loaded.session.status)) {
        return {
          ok: false,
          status: 409,
          error: "Cannot post proactive notifications to a closed session.",
        };
      }

      const { inserted } = await runtime.appendMessage({
        sessionId: loaded.session.id,
        direction: "agent_to_bot",
        kind: "proactive_notify",
        externalEventId: input.dedupKey ?? null,
        contentText: input.title
          ? `${input.title}\n\n${input.message}`
          : input.message,
        payload: {
          title: input.title,
          severity: input.severity ?? "info",
          channel: input.channel,
        },
        ownerUserId: loaded.session.ownerUserId,
      });

      if (!inserted) {
        return {
          ok: true,
          sessionId: loaded.session.id,
          woken: false,
          deduplicated: true,
        };
      }

      const wake = await runtime.scheduleBotWakeupOrTripBreaker({
        session: loaded.session,
        agent: input.agent,
        reason: `proactive_notify:${input.channel}`,
      });
      return { ok: true, sessionId: loaded.session.id, woken: wake.woken };
    }

    // Case 2: No `session_id` -> strictly route to server-bound `(owner_user_id, default_bot_id)`!
    if (!input.agent.ownerUserId || !input.agent.defaultBotId) {
      return {
        ok: false,
        status: 422,
        error:
          "No default Bot is bound to this Background Agent. Have a Bot message this agent first or configure default_bot_id.",
      };
    }

    const ownerUserId = input.agent.ownerUserId;
    const defaultBotId = input.agent.defaultBotId;

    // Look for an open notification session or resolve the canonical direct thread.
    const existingSessions = await runtime.listSessions(
      { id: ownerUserId, role: "user" },
      {
        backgroundAgentId: input.agent.id,
        botId: defaultBotId,
        openOnly: true,
        limit: 1,
      },
    );

    let targetSessionId = existingSessions[0]?.id;
    if (!targetSessionId) {
      const direct = runtime.resolveDirectThread
        ? await runtime.resolveDirectThread(ownerUserId, defaultBotId)
        : null;
      if (!direct) {
        return {
          ok: false,
          status: 422,
          error:
            "Could not resolve the canonical direct conversation for default_bot_id.",
        };
      }
      const created = await runtime.createSession({
        actor: { id: ownerUserId, role: "user" },
        backgroundAgentId: input.agent.id,
        botId: defaultBotId,
        originThreadId: direct.threadId,
        originChannelId: direct.channelId,
        originInitiator: { kind: "background_agent", id: input.agent.id },
        handoffDepth: 1,
        title: input.title?.trim() || `${input.agent.name} notification`,
        callbackMode: "wake_bot",
        ...(input.title?.trim() ? { metadata: { externalTitle: true } } : {}),
      });
      targetSessionId = created.id;
    }

    const loaded = await runtime.loadSessionAndAgent(targetSessionId);
    if (!loaded) {
      return {
        ok: false,
        status: 500,
        error: "Failed to load notification session.",
      };
    }

    const { inserted } = await runtime.appendMessage({
      sessionId: loaded.session.id,
      direction: "agent_to_bot",
      kind: "proactive_notify",
      externalEventId: input.dedupKey ?? null,
      contentText: input.title
        ? `${input.title}\n\n${input.message}`
        : input.message,
      payload: {
        title: input.title,
        severity: input.severity ?? "info",
        channel: input.channel,
      },
      ownerUserId,
    });

    if (!inserted) {
      return {
        ok: true,
        sessionId: loaded.session.id,
        woken: false,
        deduplicated: true,
      };
    }

    const wake = await runtime.scheduleBotWakeupOrTripBreaker({
      session: loaded.session,
      agent: input.agent,
      reason: `proactive_notify:${input.channel}`,
    });

    return { ok: true, sessionId: loaded.session.id, woken: wake.woken };
  }

  async function handleConnectionWebhook(input: {
    backgroundAgentId: string;
    rawBody: string;
    headers: Headers;
  }): Promise<{
    status: number;
    body: Record<string, unknown>;
    retryAfterSec?: number;
  }> {
    const auth = await verifyConnectionAuth({
      backgroundAgentId: input.backgroundAgentId,
      rawBody: input.rawBody,
      headers: input.headers,
      channel: "webhook_connection",
    });
    if (!auth.ok) {
      return {
        status: auth.status,
        body: { error: auth.error },
        ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}),
      };
    }

    let parsed: Record<string, unknown>;
    try {
      const json = JSON.parse(input.rawBody);
      if (!json || typeof json !== "object" || Array.isArray(json)) {
        return {
          status: 400,
          body: { error: "Callback body must be a JSON object." },
        };
      }
      parsed = json as Record<string, unknown>;
    } catch {
      return {
        status: 400,
        body: { error: "Callback body must be valid JSON." },
      };
    }

    await recordAuditEvent(runtime.auditStore, {
      eventType: "bg_agent.callback_received",
      targetType: "background_agent",
      targetId: auth.agent.id,
      ...(auth.agent.ownerUserId
        ? { actorUserId: auth.agent.ownerUserId }
        : {}),
      payload: {
        channel: "webhook_connection",
        authMethod: auth.authMethod,
      },
    }).catch(() => {});

    const message =
      typeof parsed.message === "string"
        ? parsed.message
        : typeof parsed.summary === "string"
          ? parsed.summary
          : JSON.stringify(parsed);
    const title = typeof parsed.title === "string" ? parsed.title : undefined;
    const sessionId =
      typeof parsed.session_id === "string"
        ? parsed.session_id
        : typeof parsed.sessionId === "string"
          ? parsed.sessionId
          : undefined;
    const severity =
      parsed.severity === "warn" || parsed.severity === "urgent"
        ? parsed.severity
        : "info";

    const result = await handleProactiveNotify({
      agent: auth.agent,
      message,
      title,
      severity,
      sessionId,
      dedupKey: auth.dedupKey,
      channel: "webhook_connection",
    });

    if (!result.ok) {
      return { status: result.status, body: { error: result.error } };
    }
    return { status: 200, body: result };
  }

  return {
    verifySessionAuth,
    verifyConnectionAuth,
    handleClaudeHook,
    handleSessionWebhook,
    handleConnectionWebhook,
    handleProactiveNotify,
  };
}
