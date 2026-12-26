import { DECLINED_BY_PERSON } from "@openbot/shared/approval-outcomes";
import { safetyRequirement } from "../../approvals/policy";
import {
  ApprovalAlreadyAnsweredError,
  ApprovalNeedsConversationError,
  ApprovalRefusedError,
  currentApprovalContext,
} from "../../approvals/types";
import { type AuditInitiator, recordAuditEvent } from "../../audit";
import { evaluateActionPolicy } from "../../computer/policy";
import type { ServerAccess } from "../access";
import { type CatalogueEntry, reviewedRead } from "../catalogue";
import { inspectToolArguments } from "../content-governance";
import { shareTargetOf } from "../share-target";
import type { AccountMode } from "../shared-accounts";
import type { PinnedAccount } from "./accounts-repo";
import { appCallPolicyContext } from "./call-policy";
import type { StoreContext } from "./context";
import { reachedAsFor } from "./tool-helpers";
import { PluginRefusedError } from "./types";

export type CallGateInput = {
  ref: string;
  serverId: string;
  toolName: string;
  botId: string;
  actorId: string;
  auditActor: string;
  credentialActorId?: string;
  initiator?: AuditInitiator;
  effect: "read" | "write";
  vendorArgs: Record<string, unknown>;
  pinned: PinnedAccount | null;
  row: { id: string; title: string; url: string };
  entry: CatalogueEntry | null;
  access: ServerAccess;
  app: { id: string; accountMode: AccountMode | null } | null;
  advertisedTool:
    | {
        effect: string | null;
        destructive: boolean;
        unclassified: boolean;
        declaredRead: boolean;
      }
    | undefined;
};

export async function runCallGates(ctx: StoreContext, input: CallGateInput) {
  const { options, auditStore } = ctx;
  const verdict = evaluateActionPolicy(
    options.policy(),
    appCallPolicyContext({
      ref: input.ref,
      botId: input.botId,
      actorId: input.actorId,
      effect: input.effect,
      ...(input.initiator ? { initiator: input.initiator } : {}),
    }),
  );

  const decided = {
    actor: input.auditActor,
    bot: input.botId,
    server: input.serverId,
    tool: input.toolName,
    effect: input.effect,
    attempt: crypto.randomUUID(),
    reachedAs: reachedAsFor(
      input.access,
      input.credentialActorId ?? input.actorId,
    ),
    ...(input.pinned ? { reachedAccount: input.pinned.label } : {}),
    decision: {
      allowed: verdict.allowed,
      mode: verdict.mode,
      rule: verdict.matched,
      ...(verdict.ruleName ? { ruleName: verdict.ruleName } : {}),
      source: verdict.source,
      carriedOut: verdict.forward,
    },
  };

  if (!verdict.allowed) {
    await recordAuditEvent(auditStore, {
      eventType: "mcp.call_rejected",
      targetType: "mcp_tool",
      targetId: input.ref,
      ...(input.initiator ? { initiator: input.initiator } : {}),
      payload: decided,
    });
  }
  if (!verdict.forward) {
    throw new PluginRefusedError(verdict.reason, verdict.matched);
  }

  const contentDecision = inspectToolArguments(input.vendorArgs);
  if (!contentDecision.safe) {
    await recordAuditEvent(auditStore, {
      eventType: "mcp.call_rejected",
      targetType: "mcp_tool",
      targetId: input.ref,
      ...(input.initiator ? { initiator: input.initiator } : {}),
      payload: {
        ...decided,
        decision: { ...decided.decision, carriedOut: false },
        refusal: "sensitive_tool_arguments",
        contentInspection: {
          reason: contentDecision.reason,
          findings: contentDecision.findings,
        },
      },
    });
    throw new PluginRefusedError(
      contentDecision.reason === "sensitive_content"
        ? "The tool call was refused because its arguments contain a password or key."
        : "The tool call was refused because its arguments could not be inspected safely.",
      null,
    );
  }

  const share =
    input.effect === "write" &&
    options.privateShareCheck &&
    !(
      options.approvalGate &&
      safetyRequirement({
        actorId: input.actorId,
        botId: input.botId,
        toolRef: input.ref,
        effect: input.effect,
        scope: input.serverId,
        args: input.vendorArgs,
        ...(input.advertisedTool?.destructive
          ? { destructive: true as const }
          : {}),
      })
    )
      ? shareTargetOf(input.serverId, input.toolName, input.vendorArgs)
      : null;

  if (share && options.privateShareCheck) {
    const shareVerdict = await options.privateShareCheck({
      ownerUserId: input.actorId,
      botId: input.botId,
      audience: share.audience,
      content: share.content,
      origin: { kind: "unknown" },
      ...(options.approvalGate ? { gatedNext: true as const } : {}),
    });
    if (shareVerdict.status !== "allowed") {
      await recordAuditEvent(auditStore, {
        eventType: "mcp.call_rejected",
        targetType: "mcp_tool",
        targetId: input.ref,
        ...(input.initiator ? { initiator: input.initiator } : {}),
        payload: {
          ...decided,
          decision: { ...decided.decision, carriedOut: false },
          refusal:
            shareVerdict.status === "pending"
              ? "private_share_pending"
              : "private_share_denied",
        },
      });
      if (shareVerdict.status === "pending" && currentApprovalContext()) {
        throw shareVerdict.suspension;
      }
      throw new PluginRefusedError(shareVerdict.message, null);
    }
  }

  const gatedMode: AccountMode | null =
    input.access.credential !== "brokered"
      ? null
      : input.app?.accountMode === "shared"
        ? "shared"
        : "personal";

  if (gatedMode === "shared" && input.app) {
    const sharedVerdict = options.sharedUse
      ? await options.sharedUse({
          botId: input.botId,
          serverId: input.app.id,
          title: input.row.title,
          actorId: input.actorId,
          ...(input.initiator ? { initiator: input.initiator } : {}),
        })
      : {
          allowed: false as const,
          message: `${input.row.title} is shared, and Supabots can't check who may use it, so it wasn't called.`,
        };
    if (!sharedVerdict.allowed) {
      await recordAuditEvent(auditStore, {
        eventType: "mcp.call_rejected",
        targetType: "mcp_tool",
        targetId: input.ref,
        ...(input.initiator ? { initiator: input.initiator } : {}),
        payload: {
          ...decided,
          decision: { ...decided.decision, carriedOut: false },
          refusal: sharedVerdict.refusal ?? "shared_audience",
        },
      });
      throw new PluginRefusedError(sharedVerdict.message, null);
    }
  }

  const gateApp = input.access.credential === "brokered" ? input.app : null;
  const refusedRow = (refusal: string, reason: string) => ({
    eventType: "mcp.call_rejected" as const,
    targetType: "mcp_tool",
    targetId: input.ref,
    ...(input.initiator ? { initiator: input.initiator } : {}),
    payload: {
      ...decided,
      decision: { ...decided.decision, carriedOut: false },
      refusal,
      reason,
    },
  });

  const approval = await options
    .approvalGate?.({
      actorId: input.actorId,
      botId: input.botId,
      toolRef: gateApp ? `${gateApp.id}/${input.toolName}` : input.ref,
      effect: input.effect,
      scope: gateApp ? gateApp.id : input.serverId,
      args: input.vendorArgs,
      target: {
        serverId: input.serverId,
        toolName: input.toolName,
        url: input.row.url,
        effect: input.effect,
      },
      ...(input.pinned && input.pinned.among > 1
        ? { account: input.pinned.label }
        : {}),
      continuation: currentApprovalContext(),
      ...(input.access.ownCredential &&
      input.advertisedTool &&
      reviewedRead(input.entry, input.toolName, input.advertisedTool)
        ? { ownConnectionRead: true as const }
        : {}),
      ...(input.advertisedTool?.destructive
        ? { destructive: true as const }
        : {}),
      declined: refusedRow("person_declined", DECLINED_BY_PERSON),
    })
    ?.catch(async (error: unknown) => {
      if (
        error instanceof ApprovalRefusedError &&
        !(error instanceof ApprovalNeedsConversationError) &&
        !(error instanceof ApprovalAlreadyAnsweredError)
      ) {
        await recordAuditEvent(
          auditStore,
          refusedRow("approval", error.message),
        );
      }
      throw error;
    });

  return { decided, gatedMode, approval };
}
