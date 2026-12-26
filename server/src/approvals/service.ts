import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as out from "@openbot/shared/approval-outcomes";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { PERSON_INITIATOR } from "../audit";
import {
  decideAction,
  effectiveHostCommandPolicy,
  type ReviewModel,
  ruleMatches,
} from "./policy";
import type { ApprovalQuestions } from "./questions";
import {
  type ApprovalResumeDependencies,
  ApprovalValidated,
  abandonApproval,
  authAls,
  isApprovalRecheck,
  probeAls,
  resumeApproval,
  strOut,
  validateReentry,
} from "./service-resume";
import type * as T from "./types";
import {
  APPROVAL_DECISIONS,
  ApprovalAlreadyAnsweredError,
  ApprovalRefusedError,
  approvalAction,
  approvalPreview,
  currentApprovalContext,
  parseApprovalContinuation,
  withApprovalContext,
} from "./types";

export { type ApprovalResumeDependencies, isApprovalRecheck };
export const {
  ALREADY_WAITING,
  DECLINED_BY_PERSON,
  HANDLED_BY_PERSON,
  OUTCOME_UNKNOWN,
  WITHDRAWN_APPROVALS_OFF,
  WITHDRAWN_RULE_ALLOWS,
} = out;
export const TASK_ASKS =
  "Tasks started from a check-in ask before every change.";

const VOL = new Set(["snapshotId", "ref", "toolCallId", "signal"]);
const stab = (v: unknown, d = 0): unknown =>
  d > 6 || !v || typeof v !== "object"
    ? v
    : Array.isArray(v)
      ? v.map((x) => stab(x, d + 1))
      : Object.fromEntries(
          Object.entries(v)
            .filter(([k]) => !VOL.has(k))
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, x]) => [k, stab(x, d + 1)]),
        );

export const equivalenceOf = (c: T.ApprovalCandidate) => {
  const { actorId, botId, toolRef, effect, scope, target, args, account } = c;
  return createHash("sha256")
    .update(
      JSON.stringify([
        actorId,
        botId,
        toolRef,
        effect,
        scope,
        stab(target),
        stab(args),
        ...(account ? [account] : []),
      ]),
    )
    .digest("hex");
};

export type ApprovalService = ReturnType<typeof createApprovalService>;

const err = (m: string) => new ApprovalRefusedError(m);
const parseReplay = (content: string): unknown => {
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
};
const pubReq = ({ action: a, ...r }: T.ApprovalRecord) => {
  const {
    botId,
    toolRef,
    effect,
    scope,
    threadId,
    toolCallId,
    args,
    target,
    account,
    policy: p,
  } = a;
  const pol = p
    ? {
        behaviour: p.behaviour,
        source: p.source,
        reason: p.reason,
        ...(p.kind ? { kind: p.kind } : {}),
        ...(p.closed ? { closed: true } : {}),
      }
    : undefined;
  return {
    ...r,
    result: r.result ? { error: r.result.error } : null,
    action: {
      botId,
      toolRef,
      effect,
      scope,
      threadId,
      toolCallId,
      args: approvalPreview(args),
      target: approvalPreview(target),
      ...(account ? { account } : {}),
      ...(pol ? { policy: pol } : {}),
    },
  };
};

export function createApprovalService(
  store: T.ApprovalStore,
  questions?: ApprovalQuestions,
  frontend?: (
    u: string,
    b: string,
    s: T.ApprovalContinuation,
  ) => Promise<unknown>,
  opts: { review?: ReviewModel } = {},
) {
  const pol = (m = "Custom rules are unavailable here.") => {
    if (!store.policy) throw err(m);
    return store.policy;
  };
  const tPol = () => pol("Team rules are unavailable here.");
  const qSt = () => {
    if (!questions) throw err("Questions are unavailable in this deployment.");
    return questions;
  };
  const custom = async () => {
    const p = pol();
    if (!(await p.teamSettings()).customRulesEnabled)
      throw err("Custom rules are disabled.");
    return p;
  };
  const rec = (
    c: T.ApprovalCandidate,
    ct: T.ApprovalContinuation | undefined,
    outcome: T.ApprovalPolicyOutcome,
  ) => {
    const { actorId: ownerUserId, botId, toolRef, effect, scope, target } = c;
    const call =
      ct?.runId && ct.toolCallId
        ? { runId: ct.runId, toolCallId: ct.toolCallId }
        : undefined;
    return store.policy?.recordDecision({
      ownerUserId,
      botId,
      toolRef,
      effect,
      scope,
      outcome,
      target,
      ...(ct?.initiator ? { initiator: ct.initiator } : {}),
      ...(call ? { call } : {}),
    });
  };
  const withdrawRule = async (u: string, r: T.ApprovalRule) => {
    if (r.behaviour === "allow")
      await store.policy?.withdrawPending(
        u,
        WITHDRAWN_RULE_ALLOWS,
        (a) =>
          (!a.policy ||
            a.policy.source === "default" ||
            a.policy.source === "personal_rule") &&
          ruleMatches(r, a),
      );
  };
  const evaluate = async (
    c: T.ApprovalCandidate,
  ): Promise<T.ApprovalPolicyOutcome | undefined> => {
    const p = store.policy;
    if (!p) return undefined;
    const [pr, tm, tr, pers, gd] = await Promise.all([
      p.preferences(c.actorId),
      p.teamSettings(),
      p.teamRules(),
      store.rules(c.actorId),
      p.reviewerGuidance?.() ?? null,
    ]);
    const ct = c.continuation ?? currentApprovalContext();
    const conv =
      ct?.threadId && p.conversationGrants
        ? await p.conversationGrants(c.actorId, ct.threadId)
        : [];
    const ev = await decideAction({
      candidate: c,
      messages: ct?.messages,
      team: tr,
      personal: pers,
      conversation: conv,
      actionKinds: tm.actionKinds,
      customRulesEnabled: tm.customRulesEnabled,
      autoReview: pr.autoReview || tm.enforceAutoReview,
      askBeforeChanges: pr.enabled,
      ...(opts.review ? { model: opts.review } : {}),
      ...(gd ? { guidance: gd } : {}),
    });
    if (ev.review || ev.behaviour !== "allow" || ev.source !== "default")
      await rec(c, ct, ev);
    return ev;
  };
  return {
    store,
    reviewer: opts.review,
    validateReentry,
    async frontendAction(u: string, b: string, input: unknown) {
      if (!frontend)
        throw err("Computer approvals are unavailable in this deployment.");
      const s = parseApprovalContinuation(input);
      s.initiator = PERSON_INITIATOR;
      if (!s.toolName.startsWith("computer_"))
        throw err("That tool cannot be called through this computer request.");
      const call = s.messages
        .flatMap((m) => (m.role === "assistant" ? (m.toolCalls ?? []) : []))
        .find((x) => x.id === s.toolCallId);
      if (
        !call ||
        call.function.name !== s.toolName ||
        !isDeepStrictEqual(JSON.parse(call.function.arguments), s.args) ||
        s.messages.some((m) => m.role === "tool" && m.toolCallId === call.id)
      )
        throw err(
          "The action does not match an unanswered tool call in this conversation.",
        );
      return withApprovalContext(s, () => frontend(u, b, s));
    },
    async gate(c: T.ApprovalCandidate): Promise<T.ApprovalPermit | undefined> {
      const pr = probeAls.getStore();
      if (pr) {
        pr.action = approvalAction(c);
        throw new ApprovalValidated();
      }
      const au = authAls.getStore();
      if (au) {
        const a = approvalAction(c);
        if (au.u === a.actorId && au.digest === a.actionDigest) return;
      }
      const ct = c.continuation ?? currentApprovalContext();
      const inTask = Boolean(
        ct?.threadId &&
          (await store.asksEveryChange?.(c.actorId, ct.threadId)) === true,
      );
      const [tRead, tAsks] = [
        inTask && c.ownConnectionRead === true,
        inTask && !c.ownConnectionRead,
      ];
      const eqv =
        store.policy && (c.effect !== "read" || tAsks) && ct?.threadId
          ? equivalenceOf(c)
          : undefined;
      const turns = (ct?.messages ?? []).filter(
        (m) => m.role === "user",
      ).length;
      if (store.policy && eqv && ct) {
        const prev = await store.policy.findEquivalent({
          ownerUserId: c.actorId,
          threadId: ct.threadId,
          equivalence: eqv,
          excludeToolCallId: ct.toolCallId,
        });
        if (prev?.status === "pending") throw err(ALREADY_WAITING);
        if (
          prev?.decision === "deny" &&
          (prev.action.userTurns ?? 0) >= turns
        ) {
          await rec(c, ct, {
            behaviour: "deny",
            source: "person_declined",
            reason: DECLINED_BY_PERSON,
          });
          throw err(DECLINED_BY_PERSON);
        }
      }
      const ev = await evaluate(tRead ? { ...c, effect: "read" } : c);
      const po: T.ApprovalPolicyOutcome | undefined =
        tAsks && ev?.behaviour !== "hand_off" && ev?.behaviour !== "deny"
          ? {
              behaviour: "ask",
              source: "task",
              reason: TASK_ASKS,
              ...(ev?.review ? { review: ev.review } : {}),
            }
          : ev;
      if (
        po
          ? po.behaviour === "allow"
          : c.effect === "read" || tRead || !(await store.enabled(c.actorId))
      )
        return;
      const { ownConnectionRead: _, ...asked } = c;
      const act: T.ApprovalAction = {
        ...approvalAction(asked),
        ...(po ? { policy: po } : {}),
        ...(eqv ? { equivalence: eqv, userTurns: turns } : {}),
      };
      const req = await store.open(act);
      if (req.decision === "handled")
        return { replay: HANDLED_BY_PERSON, complete: async () => undefined };
      if (req.result) {
        if (req.result.error)
          throw new ApprovalAlreadyAnsweredError(req.result.error);
        return {
          replay: parseReplay(req.result.content),
          complete: async () => undefined,
        };
      }
      if (req.status === "denied")
        throw new ApprovalAlreadyAnsweredError(DECLINED_BY_PERSON);
      if (
        req.status === "approved" &&
        (await store.consume(act.actorId, req.id, act.actionDigest))
      )
        return {
          complete: async (o) => {
            await store.saveResult(act.actorId, req.id, { content: strOut(o) });
            await store.finish(act.actorId, req.id);
          },
        };
      if (req.status !== "pending")
        throw new ApprovalAlreadyAnsweredError(
          "This approval has already been used or revoked.",
        );
      const ho = req.action.policy?.behaviour === "hand_off";
      throw new HeadlessToolSuspension(
        ho
          ? `This needs you: ${req.action.policy?.reason} Do it yourself, then mark it done on the Bot's page in Supabots.`
          : "This action is waiting for your approval.",
        {
          kind: "approval",
          approvalId: req.id,
          requestId: req.id,
          ...(ho ? { handoff: true } : {}),
          continuation: act.continuation,
        },
      );
    },
    decide: (u: string, id: string, d: T.ApprovalDecision) => {
      if (!(APPROVAL_DECISIONS as readonly string[]).includes(d))
        throw err(
          "Choose allow once, allow for this conversation, always allow, deny, or done.",
        );
      return store.decide(u, id, d);
    },
    revoke: (u: string, id: string) => store.revoke(u, id),
    revokeConversationGrant: (u: string, id: string) => {
      if (!store.policy?.revokeConversationGrant)
        throw err("Conversation approvals are unavailable here.");
      return store.policy.revokeConversationGrant(u, id);
    },
    answerQuestion: (
      u: string,
      id: string,
      r: string,
      o?: { inConversation?: boolean },
    ) => qSt().respond(u, id, r, o),
    dismissQuestion: (u: string, id: string) => qSt().dismiss(u, id),
    async inbox(u: string) {
      const p = store.policy;
      const [reqs, rules, enabled, pr, tm, tr, gs, qs] = await Promise.all([
        store.list(u),
        store.rules(u),
        store.enabled(u),
        p?.preferences(u),
        p?.teamSettings(),
        p?.teamRules() ?? [],
        p?.allConversationGrants?.(u) ?? [],
        questions?.list(u) ?? [],
      ]);
      const conversationGrants = gs.map(
        ({ ownerUserId: _o, approvalId: _a, ...g }) => ({
          ...g,
          ...(g.account ? { account: g.account } : {}),
          ...(g.kind ? { kind: g.kind } : {}),
        }),
      );
      return {
        enabled,
        requests: reqs.map(pubReq),
        rules,
        teamRules: tr,
        conversationGrants,
        ...(pr && tm
          ? {
              preferences: pr,
              team: tm,
              hostCommands: effectiveHostCommandPolicy(
                pr.hostCommands,
                tm.hostCommandsCap,
              ),
            }
          : {}),
        questions: qs,
      };
    },
    async hostCommandPolicy(u: string): Promise<T.HostCommandPolicy> {
      if (!store.policy) return "ask";
      const [pr, tm] = await Promise.all([
        store.policy.preferences(u),
        store.policy.teamSettings(),
      ]);
      return effectiveHostCommandPolicy(pr.hostCommands, tm.hostCommandsCap);
    },
    async setPreferences(u: string, i: Partial<T.ApprovalPreferences>) {
      const p = pol();
      if (i.enabled !== undefined) await store.setEnabled(u, i.enabled);
      const saved = await p.setPreferences(u, i);
      if (i.enabled === false)
        await p.withdrawPending(
          u,
          WITHDRAWN_APPROVALS_OFF,
          (a) => !a.policy || a.policy.source === "default",
        );
      return saved;
    },
    async createRule(u: string, i: T.ApprovalRuleInput) {
      const r = await (await custom()).createRule(u, i);
      await withdrawRule(u, r);
      return r;
    },
    async updateRule(u: string, id: string, i: Partial<T.ApprovalRuleInput>) {
      const r = await (await custom()).updateRule(u, id, i);
      await withdrawRule(u, r);
      return r;
    },
    updateTeamRule: (by: string, id: string, i: Partial<T.ApprovalRuleInput>) =>
      tPol().updateTeamRule(by, id, i),
    setTeamSettings: (by: string, i: Partial<T.ApprovalTeamSettings>) =>
      tPol().setTeamSettings(by, i),
    createTeamRule: (by: string, i: T.ApprovalRuleInput) =>
      tPol().createTeamRule(by, i),
    revokeTeamRule: (by: string, id: string) => tPol().revokeTeamRule(by, id),
    createTeamRules: (
      by: string,
      i: readonly T.ApprovalRuleInput[],
      a?: T.ApprovalRuleAuthoring,
    ) => {
      if (!store.policy?.createTeamRules)
        throw err("Team rules are unavailable here.");
      return store.policy.createTeamRules(by, i, a);
    },
    resume: (u: string, id: string, deps: ApprovalResumeDependencies) =>
      resumeApproval(store, u, id, deps),
    abandon: (
      u: string,
      id: string,
      reason: string,
      deps: Pick<ApprovalResumeDependencies, "continue">,
    ) => abandonApproval(store, u, id, reason, deps),
  };
}
