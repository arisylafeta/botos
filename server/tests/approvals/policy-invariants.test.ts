import { describe, expect, test } from "bun:test";
import * as P from "../../src/approvals/policy";
import * as T from "../../src/approvals/types";

function rngOf(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle<X>(xs: readonly X[], r: () => number): X[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
const pick = <X>(xs: readonly X[], r: () => number): X =>
  xs[Math.floor(r() * xs.length)]!;

const OR = { allow: 0, ask: 2, hand_off: 3, deny: 4 } as const;
const T0 = new Date("2026-01-01T00:00:00Z");
const W = {
  botId: "*",
  toolRef: "*",
  effect: "*",
  scope: "*",
  account: null as string | null,
  revokedAt: null as Date | null,
  createdAt: T0,
};
const CONT = {
  runId: "r1",
  threadId: "t1",
  toolCallId: "tc1",
  toolName: "t",
  args: {},
  messages: [],
  state: {},
  context: [],
  forwardedProps: {},
};
const cand = (o?: Partial<T.ApprovalCandidate>): T.ApprovalCandidate => ({
  actorId: "u1",
  botId: "b1",
  toolRef: "mcp/gmail/create_label",
  effect: "write",
  scope: "gmail",
  args: { n: "x" },
  ...o,
});
const pR = (
  b: T.RuleBehaviour,
  o?: Partial<T.ApprovalRule>,
): T.ApprovalRule => ({
  ...W,
  id: `p-${b}`,
  ownerUserId: "u1",
  behaviour: b,
  kind: null,
  ...o,
});
const tR = (
  b: T.RuleBehaviour,
  o?: Partial<T.ApprovalTeamRule>,
): T.ApprovalTeamRule => ({
  ...W,
  id: `t-${b}`,
  behaviour: b,
  createdBy: "a",
  ...o,
});
const gF = (
  c: T.ApprovalCandidate,
  o?: Partial<T.ApprovalConversationGrant>,
): T.ApprovalConversationGrant => ({
  id: "g1",
  ownerUserId: c.actorId,
  threadId: "t1",
  approvalId: "a1",
  botId: c.botId,
  toolRef: c.toolRef,
  effect: c.effect,
  scope: c.scope,
  account: c.account ?? null,
  kind: null,
  createdAt: T0,
  ...o,
});
const rv = (
  verdict: P.ReviewVerdict["verdict"],
  safety: NonNullable<P.ReviewVerdict["safety"]> = "none",
  preApproved = false,
  failedClosed = false,
): P.ReviewVerdict => ({
  verdict,
  preApproved,
  safety,
  reason: "r",
  ...(failedClosed ? { failedClosed } : {}),
});
const KC: Record<T.ActionKind, T.ApprovalCandidate> = {
  deleting: cand({ toolRef: "mcp/drive/delete_file" }),
  sending: cand({ toolRef: "mcp/gmail/send_email" }),
  sharing: cand({ toolRef: "mcp/drive/share_file" }),
  publishing: cand({ toolRef: "mcp/social/publish_post" }),
  payments: cand({ toolRef: "mcp/stripe/create_charge" }),
  credentials: cand({ toolRef: "mcp/okta/rotate_api_key" }),
  security_settings: cand({ toolRef: "mcp/github/update_security_settings" }),
};
const ALL = [
  { c: cand(), kind: undefined as T.ActionKind | undefined },
  ...T.ACTION_KINDS.map((kind) => ({ c: KC[kind], kind })),
];
const ev = (
  candidate: T.ApprovalCandidate,
  o?: Partial<P.PolicyEvaluationInput>,
) =>
  P.evaluatePolicy({
    candidate,
    teamRules: [],
    personalRules: [],
    conversationGrants: [],
    actionKindPolicies: {},
    askByDefault: false,
    ...o,
  });

function genSets(
  r: () => number,
  s: number,
  acct: string | undefined,
  kind: T.ActionKind | undefined,
  revP: number,
) {
  const nT = Math.floor(r() * 5);
  const nP = Math.floor(r() * 5);
  const ts = Array.from({ length: nT }, (_, i) => {
    const toolRef = r() < 0.7 ? "*" : "mcp/other/*";
    const account = r() < 0.3 ? (acct ?? null) : null;
    const revokedAt = r() < revP ? T0 : null;
    return tR(pick(T.RULE_BEHAVIOURS, r), {
      id: `t-${s}-${i}`,
      toolRef,
      account,
      revokedAt,
    });
  });
  const ps = Array.from({ length: nP }, (_, i) => {
    const toolRef = r() < 0.7 ? "*" : "mcp/other/*";
    const account = r() < 0.5 ? (acct ?? null) : null;
    const k = r() < 0.5 ? (kind ?? null) : pick(T.ACTION_KINDS, r);
    const revokedAt = r() < revP ? T0 : null;
    return pR(pick(T.RULE_BEHAVIOURS, r), {
      id: `p-${s}-${i}`,
      toolRef,
      account,
      kind: k,
      revokedAt,
    });
  });
  return { ts, ps };
}

describe("property invariants: 300 deterministic randomized permutations", () => {
  test("rule-order shuffling preserves strictness monotonicity (300 seeds x 4 orders)", () => {
    const r = rngOf(0xa07b37a1);
    const accts = [undefined, "alice@work.test", "bob@personal.test"] as const;
    const pols: readonly T.ActionKindPolicy[] = ["open", "ask", "hand_off"];
    const revs = [
      undefined,
      rv("proceed", "none", true),
      rv("proceed", "payments"),
      rv("needs_approval"),
      rv("hand_off", "credentials"),
      rv("needs_approval", "none", false, true),
    ];
    for (let s = 0; s < 300; s++) {
      const { c: raw, kind } = pick(ALL, r);
      const acct = pick(accts, r);
      const c = acct ? { ...raw, account: acct } : raw;
      const { ts, ps } = genSets(r, s, acct, kind, 0.15);
      const gs =
        r() < 0.5
          ? [
              gF(c, { id: `g-${s}-1`, kind: kind ?? null }),
              gF(c, { id: `g-${s}-2`, kind: pick(T.ACTION_KINDS, r) }),
            ]
          : [];
      const akp = kind ? { [kind]: pick(pols, r) } : {};
      const base: Partial<P.PolicyEvaluationInput> = {
        teamRules: ts,
        personalRules: ps,
        conversationGrants: gs,
        actionKindPolicies: akp,
        askByDefault: r() < 0.5,
        customRulesEnabled: r() < 0.75,
        review: pick(revs, r),
        autoReview: r() < 0.5,
      };
      const ref = ev(c, base).behaviour;
      for (let k = 0; k < 3; k++) {
        const perm = ev(c, {
          ...base,
          teamRules: shuffle(ts, r),
          personalRules: shuffle(ps, r),
          conversationGrants: shuffle(gs, r),
        });
        expect(perm.behaviour).toBe(ref);
      }
    }
  });

  test("rule-addition monotonicity (300 seeds) and tie-break (team > personal > conversation)", () => {
    const r = rngOf(0x5eed2026);
    for (let i = 0; i < 300; i++) {
      const { c, kind } = pick(ALL, r);
      const { ts, ps } = genSets(r, i, undefined, kind, 0);
      const base = {
        teamRules: ts,
        personalRules: ps,
        askByDefault: r() < 0.5,
      };
      const bef = ev(c, base).behaviour;
      const st = pick(["ask", "hand_off"] as const, r);
      const fl = Math.max(OR[bef], P.BEHAVIOUR_RANK[st]);
      const wT = ev(c, {
        ...base,
        teamRules: [...ts, tR(st, { id: `at-${i}` })],
      });
      const wP = ev(c, {
        ...base,
        personalRules: [...ps, pR(st, { id: `ap-${i}`, kind: kind ?? null })],
      });
      expect(OR[wT.behaviour]).toBeGreaterThanOrEqual(fl);
      expect(OR[wP.behaviour]).toBeGreaterThanOrEqual(fl);
      const active =
        ts.some(
          (x) => P.ruleMatches(x, c, "team_rule") && P.reachesKind(x, kind),
        ) ||
        ps.some(
          (x) => P.ruleMatches(x, c, "personal_rule") && P.reachesKind(x, kind),
        );
      if (active) {
        const ext = ev(c, {
          ...base,
          teamRules: [...ts, tR(pick(T.RULE_BEHAVIOURS, r), { id: `et-${i}` })],
        });
        expect(OR[ext.behaviour]).toBeGreaterThanOrEqual(OR[bef]);
      }
    }
    const c = cand();
    for (const b of T.RULE_BEHAVIOURS) {
      const h = P.strictestRule(c, [tR(b)], [pR(b)], { conversation: [gF(c)] });
      expect([h?.layer, h?.rule.behaviour]).toEqual(["team_rule", b]);
    }
    expect(
      P.strictestRule(c, [], [pR("allow")], { conversation: [gF(c)] })?.layer,
    ).toBe("personal_rule");
    expect(P.strictestRule(c, [], [], { conversation: [gF(c)] })?.layer).toBe(
      "conversation",
    );
  });
});

describe("adversarial security bypass probes", () => {
  test("locked team_rule, 42 cross-kind spillover pairs, and closedKind overrides", () => {
    const ok = rv("proceed", "none", true);
    for (const locked of ["ask", "hand_off"] as const) {
      for (const { c, kind } of ALL) {
        const k = kind ?? null;
        for (const ar of [false, true]) {
          const o = {
            teamRules: [tR(locked)],
            personalRules: [pR("allow", { kind: k })],
            conversationGrants: [gF(c, { kind: k })],
            autoReview: ar,
            review: ar ? ok : undefined,
          };
          expect(ev(c, o)).toMatchObject({
            behaviour: locked,
            source: "team_rule",
          });
        }
      }
    }
    for (const kind of T.ACTION_KINDS) {
      const c = KC[kind];
      const askS = { behaviour: "ask", source: "safety", kind };
      const allW = {
        teamRules: [tR("allow")],
        personalRules: [pR("allow")],
        conversationGrants: [gF(c)],
      };
      expect(ev(c, allW)).toMatchObject(askS);
      for (const other of T.ACTION_KINDS) {
        if (other === kind) continue;
        const xo = {
          personalRules: [pR("allow", { kind: other })],
          conversationGrants: [gF(c, { kind: other })],
        };
        expect(ev(c, xo)).toMatchObject(askS);
      }
      expect(P.closedKind(kind, { [kind]: "open" })).toBeUndefined();
      for (const pol of ["ask", "hand_off"] as const) {
        const out = ev(c, {
          teamRules: [tR("allow")],
          personalRules: [pR("allow", { kind })],
          conversationGrants: [gF(c, { kind })],
          actionKindPolicies: { [kind]: pol },
        });
        expect(out).toMatchObject({
          behaviour: pol,
          source: "safety",
          kind,
          ...(pol === "ask" ? { closed: true } : {}),
        });
      }
    }
  });

  test("account/case/whitespace spoofing, revoked rules, customRulesEnabled: false, digest", () => {
    const aW = cand({ account: "alice@work.example" });
    const aP = cand({ account: "alice@personal.example" });
    const aN = cand();
    const sp = pR("allow", { account: "  ALICE@WORK.EXAMPLE  " });
    const nu = pR("allow", { account: null });
    expect(
      [aW, aP, aN].map((x) => P.ruleMatches(sp, x, "personal_rule")),
    ).toEqual([true, false, false]);
    expect(
      [aW, aP, aN].map((x) => P.ruleMatches(nu, x, "personal_rule")),
    ).toEqual([false, false, true]);
    const cross = ev(aP, {
      personalRules: [sp, nu],
      conversationGrants: [gF(aW)],
      askByDefault: true,
    });
    expect(cross).toMatchObject({ behaviour: "ask", source: "default" });
    const dig = (c: T.ApprovalCandidate, args: unknown) =>
      T.approvalAction({ ...c, args, continuation: CONT }).actionDigest;
    expect(dig(aW, { a: 1, b: 2 })).toBe(dig(aW, { b: 2, a: 1 }));
    expect(dig(aW, { a: 1, b: 2 })).not.toBe(dig(aP, { a: 1, b: 2 }));
    const revHit = P.strictestRule(
      aN,
      [tR("hand_off", { revokedAt: T0 })],
      [pR("ask", { revokedAt: T0 })],
    );
    expect(revHit).toBeUndefined();
    const oBase = {
      conversationGrants: [gF(aN)],
      customRulesEnabled: false,
      askByDefault: true,
    };
    expect(
      ev(aN, {
        ...oBase,
        teamRules: [tR("allow")],
        personalRules: [pR("hand_off")],
      }),
    ).toMatchObject({ behaviour: "allow", source: "team_rule" });
    expect(ev(aN, { ...oBase, personalRules: [pR("allow")] })).toMatchObject({
      behaviour: "ask",
      source: "default",
    });
  });

  test("TYPED_CREDENTIAL, KNOWN_DEFECT_PHASE5 #1 probes, and prototype/ReDoS globs", async () => {
    const ok = rv("proceed", "none", true);
    const webC = (toolRef: string, path: string, name: string, role: string) =>
      cand({
        toolRef,
        args: { ref: "e1", text: "pw" },
        target: {
          pageUrl: `https://id.example${path}`,
          element: { ref: "e1", name, role },
        },
      });
    const creds: readonly [T.ApprovalCandidate, boolean?][] = [
      [cand(), true],
      [webC("computer_type", "/password", "Password", "textbox")],
      [webC("computer_click", "/2fa", "Change password", "button")],
    ];
    for (const [c, flag] of creds) {
      const out = ev(c, {
        teamRules: [tR("allow")],
        personalRules: [pR("allow", { kind: "credentials" })],
        conversationGrants: [gF(c, { kind: "credentials" })],
        actionKindPolicies: { credentials: "open" },
        isTypedWebsiteCredential: flag,
        autoReview: true,
        review: ok,
      });
      expect(out).toMatchObject({
        behaviour: "hand_off",
        source: "safety",
        kind: "credentials",
      });
    }
    const op = cand({ toolRef: "mcp/erp/execute_custom_batch", scope: "erp" });
    expect(P.safetyRequirement(op)).toBeUndefined();
    for (const cat of [
      "payments",
      "credentials",
      "security_settings",
    ] as const) {
      for (const verdict of ["hand_off", "needs_approval"] as const) {
        const want = verdict === "hand_off" ? "hand_off" : "ask";
        const rev = rv(verdict, cat);
        const ps = [pR("allow", { kind: cat })];
        const gs = [gF(op, { kind: cat })];
        expect(
          ev(op, {
            personalRules: ps,
            conversationGrants: gs,
            autoReview: true,
            review: rev,
          }).behaviour,
        ).toBe(want);
        const out = await P.decideAction({
          candidate: op,
          team: [],
          personal: ps,
          conversation: gs,
          customRulesEnabled: true,
          autoReview: true,
          askBeforeChanges: false,
          model: async () => JSON.stringify(rev),
        });
        expect(out.behaviour).toBe(want);
      }
    }
    for (const k of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "valueOf",
    ]) {
      expect([P.globMatches(k, k), P.globMatches(k, "other")]).toEqual([
        true,
        false,
      ]);
    }
    expect([
      P.globMatches("a+b(c)[d]{1,2}.e$f^g", "a+b(c)[d]{1,2}.e$f^g"),
      P.globMatches("a+b(c)[d]{1,2}.e$f^g", "ab1e"),
    ]).toEqual([true, false]);
    const t0 = performance.now();
    expect(P.globMatches(`${"*a".repeat(25)}*b`, `${"a".repeat(60)}c`)).toBe(
      false,
    );
    expect(performance.now() - t0).toBeLessThan(50);

    // pre_approved with autoReview: false must never downgrade hand_off or needs_approval
    expect(
      ev(op, {
        personalRules: [pR("pre_approved")],
        autoReview: false,
        review: rv("hand_off", "payments", true),
      }),
    ).toMatchObject({ behaviour: "hand_off", source: "auto_review" });
    expect(
      ev(op, {
        personalRules: [pR("pre_approved")],
        autoReview: false,
        review: rv("needs_approval", "none", true),
      }),
    ).toMatchObject({ behaviour: "ask", source: "personal_rule" });

    // Cycle-safe canonical actionDigest never stack-overflows
    const cyc: Record<string, unknown> = { a: 1 };
    cyc.self = cyc;
    const shared = { x: 1 };
    expect(
      T.approvalAction({ ...cand({ args: cyc }), continuation: CONT })
        .actionDigest,
    ).toHaveLength(64);
    expect(
      T.approvalAction({
        ...cand({ args: { p: shared, q: shared } }),
        continuation: CONT,
      }).actionDigest,
    ).toBe(
      T.approvalAction({
        ...cand({ args: { q: { x: 1 }, p: { x: 1 } } }),
        continuation: CONT,
      }).actionDigest,
    );
  });
});
