import type {
  ActionCardIcon,
  ActionCardPreview,
} from "@openbot/shared/action-card";
import { sanitizeRunError } from "@openbot/shared/run-error";
import type { z } from "zod";
import { recordAuditEvent } from "../../audit";
import type { BgCallbackIngress } from "../callbacks";
import type { VerifiedConnectionAuth } from "../callbacks/types";
import { BgAgentForbiddenError } from "../errors";
import type { BackgroundAgentRuntime } from "../runtime";
import {
  type JsonRpcId,
  jsonRpcError,
  type McpHttpResponse,
  mcpErrorReply,
  mcpOkReply,
} from "./jsonrpc";
import { NotifyBotSchema, PostProactiveActionCardSchema } from "./schemas";

type ValidConnectionAuth = Extract<VerifiedConnectionAuth, { ok: true }>;
type ProactiveActionCardData = z.infer<typeof PostProactiveActionCardSchema>;

export type ConnectionMcpContext = {
  runtime: BackgroundAgentRuntime;
  ingress: BgCallbackIngress;
};

function auditConnectionEvent(
  runtime: BackgroundAgentRuntime,
  auth: ValidConnectionAuth,
  eventType: "bg_agent.callback_received" | "bg_agent.callback_refused",
  payload: Record<string, unknown>,
): Promise<unknown> {
  return recordAuditEvent(runtime.auditStore, {
    eventType,
    targetType:
      eventType === "bg_agent.callback_refused"
        ? "background_agent_callback"
        : "background_agent",
    targetId: auth.agent.id,
    ...(auth.agent.ownerUserId ? { actorUserId: auth.agent.ownerUserId } : {}),
    payload: { channel: "mcp_connection", ...payload },
  }).catch(() => {});
}

function resolveProactiveCardPresentation(data: ProactiveActionCardData): {
  preview?: ActionCardPreview;
  ctaLabel: string;
  icons: ActionCardIcon[];
  isReviewReady: boolean;
} {
  const isReviewReady = data.kind === "briefing" || data.kind === "media";
  let preview: ActionCardPreview | undefined;
  let defaultCta = "Acknowledge";
  let icons: ActionCardIcon[] = ["bot"];

  if (data.kind === "decision" && data.choices) {
    preview = { type: "choices", options: data.choices };
    defaultCta = "Confirm choice";
    icons = ["approval", "bot"];
  } else if (data.kind === "questions" && data.questions) {
    preview = { type: "questions", items: data.questions };
    defaultCta = "Submit answers";
  } else if (data.kind === "approval" && data.draft) {
    preview = { type: "draft", ...data.draft };
    defaultCta = "Slide to send";
    icons = [data.draft.channel === "email" ? "email" : "message", "bot"];
  } else if (data.kind === "approval" && data.command) {
    preview = { type: "command", ...data.command };
    defaultCta = "Slide to approve";
    icons = ["terminal", "bot"];
  } else if (data.kind === "merge" && data.diff) {
    preview = { type: "diff", ...data.diff };
    defaultCta = "Merge changes";
    icons = ["pr", "bot"];
  } else if (data.kind === "media" && data.media) {
    preview = { type: "media", items: data.media };
    icons = ["media", "bot"];
  }

  return {
    preview,
    ctaLabel: data.cta_label ?? defaultCta,
    icons,
    isReviewReady,
  };
}

export async function handleConnectionMcpCall(
  ctx: ConnectionMcpContext,
  input: {
    auth: ValidConnectionAuth;
    id: JsonRpcId;
    name: string;
    args: unknown;
  },
): Promise<McpHttpResponse> {
  const { runtime, ingress } = ctx;
  const { auth, id, name, args } = input;
  const hermesExtra = auth.hermesProfile
    ? { hermesProfile: auth.hermesProfile }
    : {};

  if (name === "notify_bot") {
    const parsed = NotifyBotSchema.safeParse(args);
    if (!parsed.success) {
      return mcpErrorReply(id, {
        error: parsed.error.issues[0]?.message ?? "Invalid notify_bot args.",
      });
    }

    await auditConnectionEvent(runtime, auth, "bg_agent.callback_received", {
      tool: "notify_bot",
      ...hermesExtra,
    });

    const notifyResult = await ingress.handleProactiveNotify({
      agent: auth.agent,
      message: parsed.data.message,
      title: parsed.data.title,
      severity: parsed.data.severity,
      sessionId: parsed.data.session_id,
      dedupKey:
        id !== undefined && id !== null
          ? `mcp-notify:${auth.agent.id}:${String(id)}`
          : auth.dedupKey,
      channel: "mcp_connection",
    });

    return notifyResult.ok
      ? mcpOkReply(id, notifyResult)
      : mcpErrorReply(id, { ok: false, error: notifyResult.error });
  }

  if (name === "post_action_card") {
    if (!auth.agent.allowProactiveNotify) {
      await auditConnectionEvent(runtime, auth, "bg_agent.callback_refused", {
        tool: "post_action_card",
        reason: "proactive_notify_disabled",
      });
      return mcpErrorReply(id, {
        ok: false,
        error: "Proactive Action Cards are disabled for this Background Agent.",
      });
    }

    if (!auth.agent.ownerUserId || !auth.agent.defaultBotId) {
      await auditConnectionEvent(runtime, auth, "bg_agent.callback_refused", {
        tool: "post_action_card",
        reason: "missing_owner_or_default_bot",
      });
      return mcpErrorReply(id, {
        ok: false,
        error:
          "No default Bot is bound to this Background Agent. Have a Bot message this agent first or configure default_bot_id.",
      });
    }

    const parsed = PostProactiveActionCardSchema.safeParse(args);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path =
        issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return mcpErrorReply(id, {
        ok: false,
        error: `${path}${issue?.message ?? "Invalid post_action_card args."}`,
      });
    }

    const data = parsed.data;
    const { preview, ctaLabel, icons, isReviewReady } =
      resolveProactiveCardPresentation(data);

    let upserted: Awaited<
      ReturnType<typeof runtime.upsertProactiveBackgroundActionCard>
    >;
    try {
      upserted = await runtime.upsertProactiveBackgroundActionCard({
        agent: auth.agent,
        sourceRefToken: data.source_ref,
        kind: data.kind,
        status: isReviewReady ? "ready" : "needs_you",
        stopReason: isReviewReady ? "review" : "decision",
        headline: data.headline,
        summary: data.summary,
        ctaLabel,
        ...(data.recommendation ? { recommendation: data.recommendation } : {}),
        ...(data.safety_note ? { safetyFloor: data.safety_note } : {}),
        ...(data.rows ? { rows: data.rows } : {}),
        ...(preview ? { preview } : {}),
        icons,
      });
    } catch (error) {
      if (error instanceof BgAgentForbiddenError) {
        await auditConnectionEvent(runtime, auth, "bg_agent.callback_refused", {
          tool: "post_action_card",
          reason: "inaccessible_default_bot",
        });
      }
      return mcpErrorReply(id, {
        ok: false,
        error: sanitizeRunError(
          error instanceof Error ? error.message : String(error),
        ),
      });
    }

    if (!upserted) {
      return mcpErrorReply(id, {
        ok: false,
        error: "Action Board is not configured on this server.",
      });
    }

    await auditConnectionEvent(runtime, auth, "bg_agent.callback_received", {
      tool: "post_action_card",
      ...hermesExtra,
      actionCardId: upserted.card.id,
      kind: data.kind,
      created: upserted.created,
    });

    return mcpOkReply(id, {
      ok: true,
      created: upserted.created,
      action_card_id: upserted.card.id,
      ref: upserted.card.ref,
    });
  }

  return {
    status: 200,
    body: jsonRpcError(id, -32602, `Unknown connection MCP tool "${name}".`),
  };
}
