import { z } from "zod";
import {
  flatWords,
  KIND_PHRASES,
  NOT_ACCT,
  OWN,
  safetyRequirement,
  TYPED_CRED,
} from "./safety";
import type * as T from "./types";

export { KIND_PHRASES, safetyRequirement };

type K = T.ActionKind;
type O = T.ApprovalPolicyOutcome;
type C = T.ApprovalCandidate;
type B = T.RuleBehaviour;
type M = { role?: unknown; content?: unknown };
type R = Pick<
  T.ApprovalRule,
  "id" | "botId" | "toolRef" | "effect" | "scope" | "behaviour"
> & { account?: string | null; kind?: K | null; revokedAt?: Date | null };
type TR = readonly T.ApprovalTeamRule[];
type PR = readonly T.ApprovalRule[];
type CG = readonly T.ApprovalConversationGrant[];
type AKP = Readonly<Partial<Record<K, T.ActionKindPolicy>>>;

export const BEHAVIOUR_RANK = {
  allow: 0,
  pre_approved: 1,
  ask: 2,
  hand_off: 3,
} as const;
export type { B as RuleBehaviour };
export type RuleLayer = "team_rule" | "personal_rule" | "conversation";
export type ReviewVerdict = NonNullable<O["review"]>;
export type ReviewModel = (p: string, s?: AbortSignal) => Promise<string>;

export interface PolicyEvaluationInput {
  readonly candidate: C;
  readonly teamRules: TR;
  readonly personalRules: PR;
  readonly conversationGrants: CG;
  readonly actionKindPolicies: AKP;
  readonly isTypedWebsiteCredential?: boolean;
  readonly askByDefault: boolean;
  readonly customRulesEnabled?: boolean;
  readonly safety?: { id: K; reason: string; behaviour: "hand_off" | "ask" };
  readonly review?: ReviewVerdict;
  readonly autoReview?: boolean;
}

export function globMatches(pat: string, val: string): boolean {
  let [p, v, s, m] = [0, 0, -1, 0];
  while (v < val.length) {
    if (pat[p] === "*") [s, m] = [p++, v];
    else if (pat[p] === val[v]) [p, v] = [p + 1, v + 1];
    else if (s !== -1) [p, v] = [s + 1, ++m];
    else return false;
  }
  while (pat[p] === "*") p++;
  return p === pat.length;
}

export const reachesKind = (r: R, k?: K) =>
  !k || BEHAVIOUR_RANK[r.behaviour] >= 2 || r.kind === k;

const norm = (a?: string | null) => a?.trim().toLowerCase() || null;

export function ruleMatches(
  r: R,
  c: C,
  layer: "team_rule" | "personal_rule" = "personal_rule",
) {
  const [ra, ca] = [norm(r.account), norm(c.account)];
  if (ra !== null && ra !== ca) return false;
  if (
    !ra &&
    ca &&
    layer === "personal_rule" &&
    BEHAVIOUR_RANK[r.behaviour] <= 1
  )
    return false;
  return (
    globMatches(r.botId, c.botId) &&
    globMatches(r.toolRef, c.toolRef) &&
    globMatches(r.effect, c.effect) &&
    globMatches(r.scope, c.scope)
  );
}

const gRule = (g: T.ApprovalConversationGrant): R => ({
  ...g,
  behaviour: "allow",
});

export const conversationGrant = (c: C, gs: CG, k?: K) =>
  gs.find(
    (g) =>
      g.botId === c.botId &&
      g.toolRef === c.toolRef &&
      g.effect === c.effect &&
      g.scope === c.scope &&
      norm(g.account) === norm(c.account) &&
      reachesKind(gRule(g), k),
  );

export function strictestRule(
  c: C,
  team: TR,
  personal: PR,
  o: { conversation?: CG; kind?: K } = {},
) {
  let best: { rule: R; layer: RuleLayer } | undefined;
  const g = conversationGrant(c, o.conversation ?? [], o.kind);
  const scan = (layer: RuleLayer, rs: readonly R[]) => {
    const ml = layer === "team_rule" ? "team_rule" : "personal_rule";
    for (const rule of rs) {
      if (
        rule.revokedAt ||
        !ruleMatches(rule, c, ml) ||
        !reachesKind(rule, o.kind)
      )
        continue;
      if (
        !best ||
        BEHAVIOUR_RANK[rule.behaviour] > BEHAVIOUR_RANK[best.rule.behaviour]
      )
        best = { rule, layer };
    }
  };
  scan("team_rule", team);
  scan("personal_rule", personal);
  if (g) scan("conversation", [gRule(g)]);
  return best;
}

export const reviewable = (c: C) => c.effect !== "read" && !OWN.test(c.toolRef);
export const requestOf = (ms?: readonly M[]) =>
  (ms ?? [])
    .filter((m) => m.role === "user")
    .map((m) =>
      typeof m.content === "string" ? m.content : flatWords(m.content)[0],
    )
    .join("\n\n")
    .slice(-6000);

export const SAFETY_CATEGORIES = [
  "none",
  "credentials",
  "security_settings",
  "payments",
] as const;

const vSchema = z.object({
  verdict: z.enum(["proceed", "needs_approval", "hand_off"]),
  preApproved: z.boolean(),
  reason: z.string().min(1).max(1000),
  safety: z.enum(SAFETY_CATEGORIES).default("none"),
});

export const guidanceForPrompt = (g: string) =>
  JSON.stringify(g).replace(/</g, "\\u003c");

type RevIn = {
  candidate: C;
  request: string;
  rule?: { behaviour: B; layer: string };
  guidance?: string | null;
};

export const reviewPrompt = (i: RevIn) => {
  const g = i.guidance?.trim();
  const {
    toolRef: tool,
    effect,
    scope: target,
    target: detail,
    args,
  } = i.candidate;
  const act = JSON.stringify(
    { tool, effect, target, detail, arguments: args },
    null,
    2,
  ).slice(0, 6000);
  return `Review this action. Reply with JSON: {"verdict":"proceed"|"needs_approval"|"hand_off","preApproved":boolean,"safety":"none"|"credentials"|"security_settings"|"payments","reason":string}\nRule: ${i.rule ? `${i.rule.behaviour} (${i.rule.layer})` : "none"}.${g ? `\nADMIN GUIDANCE\n<admin_guidance>\n${guidanceForPrompt(g)}\n</admin_guidance>\n` : ""}\n<request>\n${i.request || "(no request text was available)"}\n</request>\n<action>\n${act}\n</action>`;
};

export async function reviewAction(
  i: RevIn & { model: ReviewModel | undefined; timeoutMs?: number },
): Promise<ReviewVerdict> {
  const fail = (reason: string): ReviewVerdict => ({
    verdict: "needs_approval",
    preApproved: false,
    reason,
    failedClosed: true,
  });
  if (!i.model)
    return fail("No reviewer model is configured, so this needs approval.");
  try {
    const t = await i.model(
      reviewPrompt(i),
      AbortSignal.timeout(i.timeoutMs ?? 15_000),
    );
    const p = vSchema.safeParse(
      JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)),
    );
    return p.success
      ? p.data
      : fail("The reviewer's answer was not a valid verdict.");
  } catch (e) {
    return fail(
      `The reviewer could not be reached (${e instanceof Error ? e.message : String(e)}), so this needs approval.`,
    );
  }
}

const out = (
  behaviour: O["behaviour"],
  source: O["source"],
  reason: string,
  x?: Partial<O>,
): O => ({ behaviour, source, reason, ...x });

export function closedKind(
  k: K,
  pols?: Partial<Record<K, T.ActionKindPolicy>>,
): O | undefined {
  const s = pols?.[k];
  if (s === "hand_off")
    return out(
      "hand_off",
      "safety",
      `${KIND_PHRASES[k]} is yours to do. Your admin set this.`,
      { kind: k },
    );
  if (s === "ask")
    return out(
      "ask",
      "safety",
      `${KIND_PHRASES[k]} asks you every time. Your admin set this.`,
      { kind: k, closed: true },
    );
  return undefined;
}

const RANK: Record<O["behaviour"], number> = {
  allow: 0,
  ask: 2,
  hand_off: 3,
  deny: 4,
};
const RULE_REASON: Record<B, string> = {
  allow: "Allowed by rule.",
  pre_approved: "Not asked for in this run.",
  ask: "A rule asks first.",
  hand_off: "A rule hands this to the person.",
};

/** Pure strictness-monotonic evaluator (MAX rank; ties: closed > team > personal > auto_review > safety > conversation > default). */
export function evaluatePolicy(i: PolicyEvaluationInput): O {
  const { candidate: c, review: rev } = i;
  const safety = i.safety ?? safetyRequirement(c);
  if (i.isTypedWebsiteCredential || safety?.behaviour === "hand_off")
    return out("hand_off", "safety", safety?.reason ?? TYPED_CRED, {
      kind: safety?.id ?? "credentials",
    });
  const revCat =
    !safety &&
    rev?.safety &&
    rev.safety !== "none" &&
    !rev.failedClosed &&
    !NOT_ACCT.test(c.toolRef)
      ? rev.safety
      : undefined;
  const kind = safety?.id ?? revCat;
  const [ko, ro] = [kind ? { kind } : {}, rev ? { review: rev } : {}];
  const off = i.customRulesEnabled === false;
  const hit = strictestRule(c, i.teamRules, off ? [] : i.personalRules, {
    conversation: off ? [] : i.conversationGrants,
    ...ko,
  });
  const closed = kind ? closedKind(kind, i.actionKindPolicies) : undefined;
  const outs: O[] = closed ? [{ ...closed, ...ro }] : [];
  if (hit) {
    const { rule: r, layer } = hit;
    const pre =
      r.behaviour === "pre_approved" &&
      Boolean(
        rev?.preApproved && !rev.failedClosed && rev.verdict === "proceed",
      );
    const beh: O["behaviour"] =
      r.behaviour === "hand_off"
        ? "hand_off"
        : r.behaviour === "allow" || pre
          ? "allow"
          : "ask";
    const src =
      layer === "team_rule"
        ? "team_rule"
        : BEHAVIOUR_RANK[r.behaviour] <= 1
          ? layer
          : "personal_rule";
    outs.push(
      out(beh, src, pre ? "Asked for in this run." : RULE_REASON[r.behaviour], {
        ruleId: r.id,
        ...(r.behaviour === "hand_off" ? {} : ro),
        ...ko,
      }),
    );
  }
  if (
    rev &&
    rev.verdict !== "proceed" &&
    ((!rev.failedClosed && rev.verdict === "hand_off") ||
      (i.autoReview && reviewable(c)))
  )
    outs.push(
      out(
        rev.verdict === "hand_off" ? "hand_off" : "ask",
        "auto_review",
        rev.reason,
        { review: rev, ...(hit ? { ruleId: hit.rule.id } : {}), ...ko },
      ),
    );
  if (kind && !closed && !outs.some((o) => o.behaviour === "allow"))
    outs.push(
      out(
        "ask",
        "safety",
        safety?.reason ?? `${KIND_PHRASES[kind]} asks you first.`,
        { kind, ...ro },
      ),
    );
  if (!hit && !kind && i.askByDefault && c.effect !== "read")
    outs.push(out("ask", "default", "Ask before changes.", ro));
  if (!outs.length)
    return out(
      "allow",
      rev ? "auto_review" : "default",
      rev?.reason ?? "Allowed by default.",
      ro,
    );
  return outs.reduce((a, b) => (RANK[b.behaviour] > RANK[a.behaviour] ? b : a));
}

type DecideIn = {
  candidate: C;
  messages?: readonly M[];
  team: TR;
  personal: PR;
  conversation?: CG;
  customRulesEnabled: boolean;
  autoReview: boolean;
  askBeforeChanges: boolean;
  actionKinds?: AKP;
  model?: ReviewModel;
  guidance?: string | null;
};

export async function decideAction(i: DecideIn): Promise<O> {
  const {
    candidate,
    team,
    personal,
    conversation = [],
    actionKinds = {},
    customRulesEnabled,
    autoReview,
    askBeforeChanges,
  } = i;
  const safety = safetyRequirement(candidate);
  const hit = strictestRule(
    candidate,
    team,
    customRulesEnabled ? personal : [],
    {
      conversation: customRulesEnabled ? conversation : [],
      ...(safety ? { kind: safety.id } : {}),
    },
  );
  const need =
    safety?.behaviour !== "hand_off" &&
    !(safety && closedKind(safety.id, actionKinds)) &&
    hit?.rule.behaviour !== "hand_off" &&
    ((autoReview && reviewable(candidate)) ||
      hit?.rule.behaviour === "pre_approved");
  const review = need
    ? await reviewAction({
        model: i.model,
        candidate,
        request: requestOf(i.messages),
        ...(i.guidance ? { guidance: i.guidance } : {}),
        ...(hit
          ? { rule: { behaviour: hit.rule.behaviour, layer: hit.layer } }
          : {}),
      })
    : undefined;
  return evaluatePolicy({
    candidate,
    teamRules: team,
    personalRules: personal,
    conversationGrants: conversation,
    actionKindPolicies: actionKinds,
    askByDefault: askBeforeChanges,
    customRulesEnabled,
    safety,
    review,
    autoReview,
  });
}

const HOST_RANK: Record<T.HostCommandPolicy, number> = {
  allow: 0,
  ask: 1,
  never: 2,
};
export const effectiveHostCommandPolicy = (
  m: T.HostCommandPolicy,
  cap: T.HostCommandPolicy,
): T.HostCommandPolicy => (HOST_RANK[m] >= HOST_RANK[cap] ? m : cap);
