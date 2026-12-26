import { createHash } from "node:crypto";
import type { BackgroundRunAssertion } from "../../agents/callback-token";
import { type AuditInitiator, recordAuditEvent } from "../../audit";
import type {
  BackgroundAgentRow,
  BackgroundAgentRunRow,
  BackgroundAgentSessionRow,
} from "../../db/schema";
import type { BackgroundAgentRuntime } from "../runtime";
import type { SlidingRateLimiter } from "./rate-limit";

export const CALLBACK_MAX_BODY_BYTES = 256 * 1024;
export const MAX_CLAUDE_STOP_HOOK_ACTIVE = 3;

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

export type AuthFailure = {
  ok: false;
  status: 401 | 413 | 429;
  error: string;
  retryAfterSec?: number;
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
  | AuthFailure;

export type VerifiedConnectionAuth =
  | {
      ok: true;
      agent: BackgroundAgentRow;
      authMethod: "static_token" | "standard_webhook";
      dedupKey: string;
      hermesProfile?: string;
    }
  | AuthFailure;

export type CallbackHttpResult = {
  status: number;
  body: Record<string, unknown>;
  retryAfterSec?: number;
};

export type CallbackIngressContext = {
  runtime: BackgroundAgentRuntime;
  rateLimiter: SlidingRateLimiter;
  verifyA2aJwt?: A2aJwtVerifier;
  isOwnerActive?: OwnerActiveCheck;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function extractBearer(
  authHeader: string | null | undefined,
): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function headersToLowerRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

export function authErrorResponse(auth: AuthFailure): CallbackHttpResult {
  return {
    status: auth.status,
    body: { error: auth.error },
    ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}),
  };
}

export function parseJsonObjectBody(
  rawBody: string,
): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  try {
    const json: unknown = JSON.parse(rawBody);
    if (!isRecord(json)) {
      return { ok: false, error: "Callback body must be a JSON object." };
    }
    return { ok: true, data: json };
  } catch {
    return { ok: false, error: "Callback body must be valid JSON." };
  }
}

export async function auditCallbackRefused(
  ctx: CallbackIngressContext,
  input: {
    targetId: string;
    reason: string;
    channel: string;
    actorUserId?: string;
  },
): Promise<void> {
  await recordAuditEvent(ctx.runtime.auditStore, {
    eventType: "bg_agent.callback_refused",
    targetType: "background_agent_callback",
    targetId: input.targetId,
    ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
    payload: { channel: input.channel, reason: input.reason },
  }).catch(() => {});
}

export async function auditCallbackReceived(
  ctx: CallbackIngressContext,
  input: {
    targetType: "background_agent_session" | "background_agent";
    targetId: string;
    actorUserId?: string | null;
    initiator?: AuditInitiator;
    payload: Record<string, unknown>;
  },
): Promise<void> {
  await recordAuditEvent(ctx.runtime.auditStore, {
    eventType: "bg_agent.callback_received",
    targetType: input.targetType,
    targetId: input.targetId,
    ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
    ...(input.initiator ? { initiator: input.initiator } : {}),
    payload: input.payload,
  }).catch(() => {});
}
