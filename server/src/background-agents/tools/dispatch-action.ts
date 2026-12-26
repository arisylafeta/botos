import {
  type ApprovalPermit,
  ApprovalRefusedError,
  currentApprovalContext,
} from "../../approvals/types";
import type { BackgroundAgentRow } from "../../db/schema";
import { getBotGrantPolicy } from "../actor-types";
import { parseLimits } from "../runtime/constants";
import {
  type CreateBackgroundAgentToolsOptions,
  MESSAGE_BACKGROUND_AGENT_TOOL,
  MessageBackgroundAgentSchema,
  resolveAddressedBackgroundAgent,
} from "./schemas";

export type DispatchActionContext = CreateBackgroundAgentToolsOptions & {
  maxDepth: number;
  maxPerRun: number;
  reachableAgents: readonly BackgroundAgentRow[];
};

function failJson(error: string, extra?: Record<string, unknown>): string {
  return JSON.stringify({ ok: false, ...extra, error });
}

export async function executeDispatchAction(
  ctx: DispatchActionContext,
  rawArgs: unknown,
): Promise<string> {
  const {
    runtime,
    actor,
    botId,
    threadId,
    channelId,
    runId,
    initiator,
    depth,
    maxDepth,
    maxPerRun,
    reachableAgents,
    approvalGate,
    privateShare,
    validateAttachments,
  } = ctx;

  const parsed = MessageBackgroundAgentSchema.safeParse(rawArgs);
  if (!parsed.success) {
    return failJson(
      parsed.error.issues[0]?.message ??
        "Invalid message_background_agent arguments.",
    );
  }
  const args = parsed.data;

  const resolved = resolveAddressedBackgroundAgent(reachableAgents, args.agent);
  if (resolved.kind === "none") {
    return failJson(
      `No reachable Background Agent matches "${args.agent}". Available: ${reachableAgents.map((a) => a.name).join(", ")}.`,
    );
  }
  if (resolved.kind === "ambiguous") {
    return failJson(
      `Ambiguous Background Agent "${args.agent}": ${resolved.candidates.map((c) => `${c.name} (${c.id})`).join(", ")}. Specify by exact id.`,
    );
  }

  const target = resolved.agent;
  // Re-read storage so mid-turn limit/grant-policy changes (e.g. "auto" -> "ask") apply immediately.
  const freshTarget = (await runtime.loadAgentById(target.id)) ?? target;
  const nextDepth = depth + 1;
  const effectiveMaxDepth = Math.min(
    maxDepth,
    parseLimits(freshTarget.limitsConfig).maxDepth,
  );
  if (nextDepth > effectiveMaxDepth) {
    return failJson(
      `Delegation depth ${nextDepth} exceeds maximum allowed depth (${effectiveMaxDepth}).`,
    );
  }

  const requiresAskApproval =
    getBotGrantPolicy(freshTarget.limitsConfig, botId) === "ask";
  let approvalPermit: ApprovalPermit | undefined;
  if (approvalGate) {
    try {
      const approval = await approvalGate({
        actorId: actor.id,
        botId,
        toolRef: `bg_agent/${MESSAGE_BACKGROUND_AGENT_TOOL}`,
        effect: "delegate",
        scope: freshTarget.id,
        args,
        ...(requiresAskApproval ? { destructive: true as const } : {}),
        target: {
          backgroundAgent: freshTarget.id,
          name: freshTarget.name,
          ...(requiresAskApproval ? { grantPolicy: "ask" as const } : {}),
        },
        continuation: currentApprovalContext(),
      });
      if (approval && "replay" in approval && approval.replay !== undefined) {
        return typeof approval.replay === "string"
          ? approval.replay
          : JSON.stringify(approval.replay);
      }
      approvalPermit = approval;
    } catch (error) {
      if (error instanceof ApprovalRefusedError) {
        return failJson(
          `Dispatch refused by approval policy: ${error.message}`,
        );
      }
      throw error;
    }
  }

  if (privateShare && target.ownerUserId && target.ownerUserId !== actor.id) {
    const audience = await privateShare.audienceFor(actor.id, target);
    if (audience) {
      const continuation = currentApprovalContext();
      const verdict = await privateShare.check({
        ownerUserId: actor.id,
        botId,
        audience,
        content: [args.message, args.constraints, args.expecting]
          .filter(Boolean)
          .join("\n\n"),
        origin: { kind: "private_conversation" },
        ...(continuation ? { continuation } : {}),
      });
      if (verdict.status === "denied") {
        return failJson(`Private-share refused: ${verdict.message}`);
      }
      if (verdict.status === "pending") {
        if (initiator.kind !== "person") throw verdict.suspension;
        return failJson(
          `Waiting for owner permission to share private context with ${target.name}: ${verdict.message}`,
          { pending_approval: true },
        );
      }
    }
  }

  let attachmentObjects:
    | Array<{ id: string; name: string; mimeType: string }>
    | undefined;
  if (args.attachments && args.attachments.length > 0) {
    let attachmentIds = args.attachments;
    if (validateAttachments) {
      const checked = await validateAttachments(
        { actorId: actor.id, threadId },
        args.attachments,
      );
      if (!checked.ok) return failJson(checked.refusal);
      attachmentIds = checked.ids;
    }
    attachmentObjects = attachmentIds.map((id) => ({
      id,
      name: id,
      mimeType: "application/octet-stream",
    }));
  }

  const outcome = await runtime.dispatchFromBot({
    actor,
    backgroundAgentId: target.id,
    botId,
    originThreadId: threadId,
    originChannelId: channelId ?? null,
    originRunId: runId,
    originInitiator: initiator,
    handoffDepth: nextDepth,
    sessionId: args.session_id,
    forkFromSessionId: args.fork_from_session_id,
    mode: args.mode,
    inReplyTo: args.in_reply_to,
    title: args.title,
    message: args.message,
    constraints: args.constraints,
    expecting: args.expecting,
    workspace: args.workspace,
    maxBudgetUsd: args.max_budget_usd,
    callbackMode: args.callback_mode,
    attachments: attachmentObjects,
    maxPerOriginRun: maxPerRun,
    humanApprovedDispatch: requiresAskApproval && Boolean(approvalGate),
  });

  let responseJson: string;
  if (!outcome.ok) {
    responseJson = failJson(outcome.refusal, { reason: outcome.reason });
  } else if (outcome.action === "delivered_inline") {
    responseJson = JSON.stringify({
      ok: true,
      status: "delivered_inline",
      action: "delivered_inline",
      sessionId: outcome.sessionId,
      replyId: outcome.replyId,
      agent: outcome.agentName,
      instruction:
        "Your reply was delivered inline to the waiting Background Agent.",
    });
  } else if (outcome.action === "steered") {
    responseJson = JSON.stringify({
      ok: true,
      action: "steered",
      sessionId: outcome.sessionId,
      runId: outcome.runId,
      messageId: outcome.messageId,
      ...(outcome.branch ? { branch: outcome.branch } : {}),
      agent: outcome.agentName,
      instruction:
        "Live steer was queued for the running Background Agent. Inform the user briefly and wait for its next update.",
    });
  } else {
    responseJson = JSON.stringify({
      ok: true,
      action: "dispatched",
      sessionId: outcome.sessionId,
      runId: outcome.runId,
      ...(outcome.branch ? { branch: outcome.branch } : {}),
      agent: outcome.agentName,
      instruction:
        "Background Agent run is queued and running asynchronously. Tell the user what you dispatched and its branch/session ID; do not fabricate outcomes before it reports back.",
    });
  }

  if (approvalPermit) {
    await approvalPermit.complete(responseJson).catch(() => {});
  }
  return responseJson;
}
