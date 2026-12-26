import { createHash } from "node:crypto";
import type { AgUiMessage, ApprovalContinuation } from "@openbot/toolkit/turn";
import {
  AgUiRunInputSchema,
  currentApprovalContext,
  withApprovalContext,
} from "@openbot/toolkit/turn";
import type { AuditInitiator } from "../audit";
import { cutAtCodeUnits } from "../channels/text";
import type {
  approvalConversationGrants,
  approvalRequests,
} from "../db/schema/approvals";
import type * as C from "../db/schema/column-types";

export { offersStandingRule } from "@openbot/shared/standing-rule";
export type {
  ActionKind,
  ActionKindPolicy,
  ApprovalAction,
  ApprovalDecision,
  ApprovalPolicyOutcome,
  HostCommandPolicy,
  RuleBehaviour,
} from "../db/schema/column-types";
export {
  type ApprovalContinuation,
  currentApprovalContext,
  withApprovalContext,
};

export const APPROVAL_DECISIONS = [
  "allow_once",
  "allow_conversation",
  "allow_always",
  "deny",
  "handled",
] as const;
export const ACTION_KINDS = [
  "deleting",
  "sending",
  "sharing",
  "publishing",
  "payments",
  "credentials",
  "security_settings",
] as const;
export const ACTION_KIND_POLICIES = ["open", "ask", "hand_off"] as const;
export const RULE_BEHAVIOURS = [
  "allow",
  "pre_approved",
  "ask",
  "hand_off",
] as const;

export type ApprovalCandidate = Omit<
  C.ApprovalAction,
  | "runId"
  | "threadId"
  | "toolCallId"
  | "actionDigest"
  | "policy"
  | "equivalence"
  | "userTurns"
>;
export type ApprovalRecord = Omit<
  typeof approvalRequests.$inferSelect,
  "runId" | "toolCallId" | "actionDigest"
>;
export type ApprovalRuleInput = {
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  behaviour: C.RuleBehaviour;
};
export type ApprovalRule = ApprovalRuleInput & {
  id: string;
  ownerUserId: string;
  account?: string | null;
  kind?: C.ActionKind | null;
  revokedAt: Date | null;
  createdAt: Date;
};
export type ApprovalConversationGrant = Omit<
  typeof approvalConversationGrants.$inferSelect,
  "revokedAt"
>;
export type ApprovalTeamRule = Omit<ApprovalRule, "ownerUserId" | "kind"> & {
  createdBy: string | null;
};
export type ApprovalRuleAuthoring = { source: "english"; text: string };
export type ApprovalPreferences = {
  enabled: boolean;
  autoReview: boolean;
  hostCommands: C.HostCommandPolicy;
};
export type ApprovalTeamSettings = {
  enforceAutoReview: boolean;
  customRulesEnabled: boolean;
  hostCommandsCap: C.HostCommandPolicy;
  actionKinds: Partial<Record<C.ActionKind, C.ActionKindPolicy>>;
};
export type ReviewerGuidanceChange = {
  text: string | null;
  actor?: string;
  reading?: { summary: string | null; explanation: string };
};
type P<X> = Promise<X>;
type RI = ApprovalRuleInput;
type RP = Partial<RI>;
type R = ApprovalRule;
type TR = ApprovalTeamRule;
type G = ApprovalConversationGrant;
type Pr = ApprovalPreferences;
type TS = ApprovalTeamSettings;
type Rec = ApprovalRecord;
type Res = { content: string; error?: string };
type EquivIn = {
  ownerUserId: string;
  threadId: string;
  equivalence: string;
  excludeToolCallId: string;
};
type DecIn = {
  ownerUserId: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  outcome: C.ApprovalPolicyOutcome;
  initiator?: AuditInitiator;
  target?: unknown;
  call?: { runId: string; toolCallId: string };
};

export type ApprovalPolicyStore = {
  preferences(u: string): P<Pr>;
  setPreferences(u: string, i: Partial<Pr>): P<Pr>;
  teamSettings(): P<TS>;
  setTeamSettings(by: string, i: Partial<TS>): P<TS>;
  teamRules(): P<TR[]>;
  createRule(u: string, i: RI): P<R>;
  createTeamRule(by: string, i: RI): P<TR>;
  updateRule(u: string, id: string, i: RP): P<R>;
  updateTeamRule(by: string, id: string, i: RP): P<TR>;
  revokeTeamRule(by: string, id: string): P<void>;
  createTeamRules?(
    by: string,
    i: readonly RI[],
    a?: ApprovalRuleAuthoring,
  ): P<TR[]>;
  recentRequests?(limit: number): P<Rec[]>;
  reviewerGuidance?(): P<string | null>;
  setReviewerGuidance?(by: string, c: ReviewerGuidanceChange): P<string | null>;
  findEquivalent(i: EquivIn): P<Rec | undefined>;
  withdrawPending(
    u: string,
    reason: string,
    match: (a: C.ApprovalAction) => boolean,
    o?: { resume?: boolean },
  ): P<string[]>;
  conversationGrants?(u: string, t: string): P<G[]>;
  allConversationGrants?(u: string): P<G[]>;
  revokeConversationGrant?(u: string, id: string): P<void>;
  recordDecision(i: DecIn): P<void>;
};
export type ApprovalPermit = {
  replay?: unknown;
  complete(r: unknown): P<void>;
};
export type ApprovalGate = (
  c: ApprovalCandidate,
) => P<ApprovalPermit | undefined>;
export type ApprovalStore = {
  enabled(u: string): P<boolean>;
  setEnabled(u: string, on: boolean): P<void>;
  open(a: C.ApprovalAction): P<Rec>;
  get(u: string, id: string): P<Rec>;
  list(u: string): P<Rec[]>;
  decide(u: string, id: string, d: C.ApprovalDecision): P<Rec>;
  consume(u: string, id: string, digest: string): P<boolean>;
  saveResult(u: string, id: string, r: Res): P<boolean>;
  finish(u: string, id: string): P<void>;
  rules(u: string): P<R[]>;
  revoke(u: string, id: string): P<void>;
  asksEveryChange?(u: string, t: string): P<boolean>;
  policy?: ApprovalPolicyStore;
};
export class ApprovalRefusedError extends Error {
  override name = "ApprovalRefusedError";
}
export class ApprovalNeedsConversationError extends ApprovalRefusedError {
  override name = "ApprovalNeedsConversationError";
  constructor() {
    super(
      "This action needs your approval, but it was not started from a conversation that can ask you. Nothing was done. Ask for it in a chat with this Bot, or change your rules in Settings → Approvals.",
    );
  }
}
export class ApprovalAlreadyAnsweredError extends ApprovalRefusedError {
  override name = "ApprovalAlreadyAnsweredError";
}
export class ApprovalNotFoundError extends Error {
  override name = "ApprovalNotFoundError";
  constructor() {
    super("This approval could not be found.");
  }
}

export function targetSubject(target: unknown) {
  if (!target || typeof target !== "object") return {};
  const t = target as Record<string, unknown>;
  const s = (k: string) =>
    typeof t[k] === "string" && t[k] ? t[k] : undefined;
  const f = typeof t.grantId === "string";
  const rel = f ? s("relativePath") : undefined;
  return {
    ...(s("filePath") ? { file: s("filePath") } : {}),
    ...(rel && rel !== "." ? { file: rel } : {}),
    ...(s("pageUrl") ? { page: s("pageUrl") } : {}),
    ...(f && s("command") ? { command: s("command") } : {}),
    ...(f && s("displayName") ? { folder: s("displayName") } : {}),
  };
}
export function parseApprovalResult(v: unknown): Res {
  if (typeof v === "string") return { content: v };
  if (
    v &&
    typeof v === "object" &&
    "content" in v &&
    typeof v.content === "string"
  ) {
    if ("error" in v && v.error !== undefined && typeof v.error !== "string")
      throw new ApprovalRefusedError("The saved tool error is invalid.");
    return {
      content: v.content,
      ...("error" in v && typeof v.error === "string"
        ? { error: v.error }
        : {}),
    };
  }
  throw new ApprovalRefusedError("The saved tool result is invalid.");
}
export function parseApprovalContinuation(v: unknown): ApprovalContinuation {
  if (!v || typeof v !== "object")
    throw new ApprovalRefusedError(
      "The interrupted conversation is unavailable.",
    );
  const i = v as Partial<ApprovalContinuation>;
  if (
    typeof i.toolCallId !== "string" ||
    !i.toolCallId ||
    typeof i.toolName !== "string" ||
    !i.toolName
  )
    throw new ApprovalRefusedError(
      "The interrupted tool identity is unavailable.",
    );
  const p = AgUiRunInputSchema.safeParse({ ...i, tools: [] });
  if (!p.success)
    throw new ApprovalRefusedError("The interrupted conversation is invalid.");
  const { runId, threadId, messages, state, context, forwardedProps } = p.data;
  return {
    runId,
    threadId,
    toolCallId: i.toolCallId,
    toolName: i.toolName,
    args: i.args,
    messages: messages as AgUiMessage[],
    state,
    context,
    forwardedProps,
    ...(i.initiator ? { initiator: i.initiator } : {}),
  };
}
const canon = (v: unknown, seen = new WeakSet<object>()): string => {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (seen.has(v)) return '"[Circular]"';
  seen.add(v);
  try {
    return Array.isArray(v)
      ? `[${v.map((x) => canon(x, seen)).join(",")}]`
      : `{${Object.entries(v)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, x]) => `${JSON.stringify(k)}:${canon(x, seen)}`)
          .join(",")}}`;
  } finally {
    seen.delete(v);
  }
};
export function approvalAction(c: ApprovalCandidate): C.ApprovalAction {
  const cont = c.continuation ?? currentApprovalContext();
  if (!cont?.runId || !cont.threadId || !cont.toolCallId)
    throw new ApprovalNeedsConversationError();
  const { actorId, botId, toolRef, effect, scope, args, target, account } = c;
  if (
    ![actorId, botId, toolRef, effect, scope].every(
      (x) => typeof x === "string" && x.trim(),
    )
  )
    throw new ApprovalRefusedError("The action identity is incomplete.");
  const actionDigest = createHash("sha256")
    .update(
      canon({
        actorId,
        botId,
        toolRef,
        effect,
        scope,
        args,
        target,
        ...(account ? { account } : {}),
      }),
    )
    .digest("hex");
  return {
    ...c,
    continuation: cont,
    runId: cont.runId,
    threadId: cont.threadId,
    toolCallId: cont.toolCallId,
    actionDigest,
  };
}
export function approvalPreview(a: unknown, d = 0): unknown {
  if (d > 4) return "…";
  if (Array.isArray(a))
    return a.slice(0, 20).map((v) => approvalPreview(v, d + 1));
  if (a && typeof a === "object")
    return Object.fromEntries(
      Object.entries(a)
        .slice(0, 20)
        .map(([k, v]) => [
          k,
          /pass|secret|token|authorization|cookie|credential/i.test(k)
            ? "[private value]"
            : approvalPreview(v, d + 1),
        ]),
    );
  return typeof a === "string"
    ? (a.length > 2000 ? `${cutAtCodeUnits(a, 1999)}…` : a)
        .replace(
          /((?:password|token|secret|api[_-]?key)\s*[=:]\s*)[^\s;]+/gi,
          "$1[private value]",
        )
        .replace(/Bearer\s+\S+/gi, "Bearer [private value]")
    : a;
}
