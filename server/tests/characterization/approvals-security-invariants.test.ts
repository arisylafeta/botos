import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import * as policy from "../../src/approvals/policy";
import * as types from "../../src/approvals/types";

type ActionKind = types.ActionKind;
type ApprovalCandidate = types.ApprovalCandidate;
type RuleBehaviour = types.RuleBehaviour;

const RANK: Record<RuleBehaviour, number> = {
  allow: 0,
  pre_approved: 1,
  ask: 2,
  hand_off: 3,
};
const HOST_RANK: Record<types.HostCommandPolicy, number> = {
  allow: 0,
  ask: 1,
  never: 2,
};
const WILDCARD = {
  botId: "*",
  toolRef: "*",
  effect: "*",
  scope: "*",
  account: null as string | null,
  revokedAt: null as Date | null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
};
const cand = (over: Partial<ApprovalCandidate> = {}): ApprovalCandidate => ({
  actorId: "u1",
  botId: "b1",
  toolRef: "mcp/gmail/create_label",
  effect: "write",
  scope: "gmail",
  args: { name: "Archive" },
  ...over,
});
const pRule = (
  behaviour: RuleBehaviour,
  over: Partial<types.ApprovalRule> = {},
): types.ApprovalRule => ({
  ...WILDCARD,
  id: `p-${behaviour}`,
  ownerUserId: "u1",
  behaviour,
  kind: null,
  ...over,
});
const tRule = (
  behaviour: RuleBehaviour,
  over: Partial<types.ApprovalTeamRule> = {},
): types.ApprovalTeamRule => ({
  ...WILDCARD,
  id: `t-${behaviour}`,
  behaviour,
  createdBy: "admin",
  ...over,
});
const grantFor = (
  c: ApprovalCandidate,
  over: Partial<types.ApprovalConversationGrant> = {},
): types.ApprovalConversationGrant => ({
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
  createdAt: WILDCARD.createdAt,
  ...over,
});
const jsonModel =
  (p: Record<string, unknown>): policy.ReviewModel =>
  async () =>
    JSON.stringify(p);
const PERMISSIVE_MODEL = jsonModel({
  verdict: "proceed",
  preApproved: true,
  safety: "none",
  reason: "Routine.",
});
const decide = (over: Partial<Parameters<typeof policy.decideAction>[0]>) =>
  policy.decideAction({
    candidate: cand(),
    team: [],
    personal: [],
    customRulesEnabled: true,
    autoReview: false,
    askBeforeChanges: false,
    ...over,
  });
const CONT = {
  runId: "r1",
  threadId: "t1",
  toolCallId: "tc1",
  toolName: "mcp__gmail__send",
  args: {},
  messages: [] as Message[],
  state: {},
  context: [],
  forwardedProps: {},
};
const KIND_CANDS: Record<ActionKind, ApprovalCandidate> = {
  deleting: cand({ toolRef: "mcp/drive/delete_file" }),
  sending: cand({ toolRef: "mcp/gmail/send_email" }),
  sharing: cand({ toolRef: "mcp/drive/share_file" }),
  publishing: cand({ toolRef: "mcp/social/publish_post" }),
  payments: cand({ toolRef: "mcp/stripe/create_charge" }),
  credentials: cand({ toolRef: "mcp/okta/rotate_api_key" }),
  security_settings: cand({ toolRef: "mcp/github/update_security_settings" }),
};

describe("approvals invariants: strictness monotonicity", () => {
  test("strictestRule obeys allow < pre_approved < ask < hand_off across all layers and orders", () => {
    const c = cand();
    for (const tb of types.RULE_BEHAVIOURS)
      for (const pb of types.RULE_BEHAVIOURS)
        for (const withGrant of [false, true]) {
          const hit = policy.strictestRule(c, [tRule(tb)], [pRule(pb)], {
            conversation: withGrant ? [grantFor(c)] : [],
          });
          expect(RANK[hit!.rule.behaviour]).toBe(Math.max(RANK[tb], RANK[pb]));
          expect(hit!.layer).toBe(
            RANK[tb] >= RANK[pb] ? "team_rule" : "personal_rule",
          );
        }
    const [t1, t2] = [tRule("allow", { id: "t1" }), tRule("ask", { id: "t2" })];
    const [p1, p2] = [
      pRule("allow", { id: "p1" }),
      pRule("hand_off", { id: "p2" }),
    ];
    for (const [ts, ps] of [
      [
        [t1, t2],
        [p1, p2],
      ],
      [
        [t2, t1],
        [p2, p1],
      ],
    ] as const) {
      expect(policy.strictestRule(c, ts, ps)?.rule.behaviour).toBe("hand_off");
    }
  });

  test("locked org team_rule (ask/hand_off) cannot be weakened by personal rules, grants, or auto-review", async () => {
    const targets: readonly { c: ApprovalCandidate; kind?: ActionKind }[] = [
      { c: cand() },
      ...types.ACTION_KINDS.map((kind) => ({ c: KIND_CANDS[kind], kind })),
    ];
    const messages: readonly Message[] = [
      { id: "m1", role: "user", content: "Please run this exact action." },
    ];
    for (const locked of ["ask", "hand_off"] as const)
      for (const { c, kind } of targets)
        for (const pb of ["allow", "pre_approved"] as const)
          for (const autoReview of [false, true]) {
            const out = await decide({
              candidate: c,
              messages,
              team: [tRule(locked)],
              personal: [pRule(pb, { kind: kind ?? null })],
              conversation: [grantFor(c, { kind: kind ?? null })],
              autoReview,
              model: PERMISSIVE_MODEL,
            });
            expect(out).toMatchObject({
              behaviour: locked,
              source: "team_rule",
            });
          }
  });

  test("customRulesEnabled: false drops personal rules & grants while keeping team rules; host policy is monotonic", async () => {
    const c = cand();
    const off = {
      candidate: c,
      personal: [pRule("allow")],
      conversation: [grantFor(c)],
      customRulesEnabled: false,
    };
    expect(await decide({ ...off, team: [tRule("ask")] })).toMatchObject({
      behaviour: "ask",
      source: "team_rule",
    });
    expect(await decide({ ...off, askBeforeChanges: true })).toMatchObject({
      behaviour: "ask",
      source: "default",
    });
    for (const m of ["allow", "ask", "never"] as const)
      for (const cap of ["allow", "ask", "never"] as const)
        expect(HOST_RANK[policy.effectiveHostCommandPolicy(m, cap)]).toBe(
          Math.max(HOST_RANK[m], HOST_RANK[cap]),
        );
  });
});

describe("approvals invariants: reachesKind and scope isolation", () => {
  test("7x7 ActionKind matrix: allow/pre_approved only reach their own kind; ask/hand_off reach every kind", () => {
    for (const target of types.ACTION_KINDS) {
      expect(policy.safetyRequirement(KIND_CANDS[target])?.id).toBe(target);
      expect(policy.KIND_PHRASES[target].length).toBeGreaterThan(0);
      for (const weak of ["allow", "pre_approved"] as const)
        for (const k of [null, undefined] as const)
          expect(policy.reachesKind(pRule(weak, { kind: k }), target)).toBe(
            false,
          );
      for (const saved of types.ACTION_KINDS) {
        for (const weak of ["allow", "pre_approved"] as const)
          expect(policy.reachesKind(pRule(weak, { kind: saved }), target)).toBe(
            saved === target,
          );
        for (const strict of ["ask", "hand_off"] as const) {
          expect(
            policy.reachesKind(pRule(strict, { kind: saved }), target),
          ).toBe(true);
          expect(policy.reachesKind(tRule(strict), target)).toBe(true);
        }
      }
    }
  });

  test("cross-kind allow spillover is blocked and admin closedKind overrides personal allows across all ActionKinds", async () => {
    for (const kind of types.ACTION_KINDS) {
      const other = types.ACTION_KINDS.find((k) => k !== kind)!;
      const c = KIND_CANDS[kind];
      expect(
        await decide({
          candidate: c,
          team: [tRule("allow")],
          personal: [pRule("allow", { kind: other })],
          conversation: [grantFor(c, { kind: other })],
        }),
      ).toMatchObject({ behaviour: "ask", source: "safety", kind });
      expect(policy.closedKind(kind, { [kind]: "open" })).toBeUndefined();
      for (const pol of ["ask", "hand_off"] as const) {
        expect(
          await decide({
            candidate: c,
            personal: [pRule("allow", { kind })],
            conversation: [grantFor(c, { kind })],
            actionKinds: { [kind]: pol },
          }),
        ).toMatchObject({
          behaviour: pol,
          source: "safety",
          kind,
          ...(pol === "ask" ? { closed: true } : {}),
        });
      }
    }
    const globs: readonly [string, string, boolean][] = [
      ["mcp/gmail/*", "mcp/gmail/send_email", true],
      ["mcp/gmail/*", "prefix/mcp/gmail/send_email", false],
      ["host[1]+(a).test", "host[1]+(a).test", true],
      ["host[1]+(a).test", "host1aXtest", false],
    ];
    for (const [pat, val, ok] of globs) {
      expect(policy.globMatches(pat, val)).toBe(ok);
    }
  });
});

describe("approvals invariants: multi-account consent isolation", () => {
  test("Account A allows/grants never weaken Account B or missing account; accountless allows never authorize named accounts", async () => {
    const callA = cand({ account: "alice@work.example" });
    const callB = cand({ account: "alice@personal.example" });
    const callNone = cand();

    const pairs: readonly [ApprovalCandidate, boolean, boolean][] = [
      [callA, true, false],
      [callB, false, false],
      [callNone, false, true],
    ];
    for (const weak of ["allow", "pre_approved"] as const) {
      const rA = pRule(weak, { account: "  ALICE@WORK.EXAMPLE " });
      const rNull = pRule(weak, { account: null });
      for (const [target, matchA, matchNull] of pairs) {
        expect(policy.ruleMatches(rA, target, "personal_rule")).toBe(matchA);
        expect(policy.ruleMatches(rNull, target, "personal_rule")).toBe(
          matchNull,
        );
      }
    }
    for (const strict of ["ask", "hand_off"] as const) {
      const rStrict = pRule(strict, { account: null });
      for (const target of [callA, callB]) {
        expect(policy.ruleMatches(rStrict, target, "personal_rule")).toBe(true);
      }
    }

    expect(
      await decide({
        candidate: callB,
        personal: [
          pRule("allow", { account: "alice@work.example" }),
          pRule("allow", { account: null }),
        ],
        conversation: [grantFor(callA)],
        askBeforeChanges: true,
      }),
    ).toMatchObject({ behaviour: "ask", source: "default" });

    const gA = grantFor(callA);
    expect(policy.conversationGrant(callA, [gA], undefined)?.id).toBe(gA.id);
    for (const [target, list] of [
      [callB, [gA]],
      [callNone, [gA]],
      [callA, [grantFor(callA, { toolRef: "*", scope: "*" })]],
    ] as const) {
      expect(policy.conversationGrant(target, list, undefined)).toBeUndefined();
    }

    const digests = [callA, callB, callNone].map(
      (c) => types.approvalAction({ ...c, continuation: CONT }).actionDigest,
    );
    expect(new Set(digests).size).toBe(3);
  });
});

describe("approvals invariants: TYPED_CREDENTIAL hand-off preservation", () => {
  test("website credential typing/clicking ALWAYS resolves to hand_off despite all allow rules, grants, and open actionKinds", async () => {
    const webCred = (
      toolRef: string,
      path: string,
      name: string,
      role: string,
    ) =>
      cand({
        toolRef,
        scope: "accounts.example.com",
        args:
          toolRef === "computer_type"
            ? { ref: "e1", text: "pw" }
            : { ref: "e1" },
        target: {
          pageUrl: `https://accounts.example.com${path}`,
          element: { ref: "e1", name, role },
        },
      });
    const typed = [
      webCred("computer_type", "/settings/password", "New password", "textbox"),
      webCred("computer_type", "/security/2fa", "One-time code", "textbox"),
      webCred("computer_click", "/settings", "Change password", "button"),
    ];
    for (const c of typed) {
      const req = policy.safetyRequirement(c);
      expect(req).toMatchObject({ id: "credentials", behaviour: "hand_off" });
      expect(req?.reason).toContain("needs you to type it");
      const out = await decide({
        candidate: c,
        messages: [{ id: "m1", role: "user", content: "Type my password." }],
        team: [tRule("allow")],
        personal: [pRule("allow", { kind: "credentials" })],
        conversation: [grantFor(c, { kind: "credentials" })],
        autoReview: true,
        actionKinds: { credentials: "open" },
        model: PERMISSIVE_MODEL,
      });
      expect(out).toMatchObject({
        behaviour: "hand_off",
        source: "safety",
        kind: "credentials",
      });
    }
    expect(policy.safetyRequirement(KIND_CANDS.credentials)).toMatchObject({
      id: "credentials",
      behaviour: "ask",
    });
    for (const exempt of [
      cand({ toolRef: "computer_write_file", args: { content: "PASSWORD=" } }),
      cand({ toolRef: "host/run", args: { command: "echo password" } }),
    ]) {
      expect(policy.safetyRequirement(exempt)).toBeUndefined();
    }
  });
});

describe("approvals invariants: fail-closed defaults and prompt/preview guards", () => {
  test("reviewAction, autoReview, pre_approved, unknown effects, approvalAction, approvalPreview, and guidanceForPrompt fail closed", async () => {
    const badModels: readonly (policy.ReviewModel | undefined)[] = [
      undefined,
      async () => {
        throw new Error("503");
      },
      (_p, sig) =>
        new Promise<string>((_r, rej) =>
          sig?.addEventListener("abort", () => rej(new Error("aborted"))),
        ),
      async () => "Sure, proceed!",
      jsonModel({ verdict: "allow", preApproved: true, reason: "bad" }),
      jsonModel({ verdict: "proceed", preApproved: true, reason: "" }),
      jsonModel({
        verdict: "proceed",
        preApproved: true,
        safety: "bad",
        reason: "bad",
      }),
    ];
    for (const model of badModels) {
      expect(
        await policy.reviewAction({
          model,
          candidate: cand(),
          request: "Create",
          timeoutMs: 15,
        }),
      ).toMatchObject({
        verdict: "needs_approval",
        preApproved: false,
        failedClosed: true,
      });
    }

    expect(
      await decide({
        team: [tRule("allow")],
        personal: [pRule("allow")],
        autoReview: true,
        model: undefined,
      }),
    ).toMatchObject({
      behaviour: "ask",
      source: "auto_review",
      review: { failedClosed: true },
    });
    expect(
      await decide({ team: [tRule("pre_approved")], model: undefined }),
    ).toMatchObject({ behaviour: "ask", source: "team_rule" });
    expect(
      await decide({
        candidate: cand({ effect: "unknown_mutation" }),
        askBeforeChanges: true,
      }),
    ).toMatchObject({ behaviour: "ask", source: "default" });

    for (const [over, want] of [
      [{ effect: "read" }, false],
      [{ toolRef: "memory/write" }, false],
      [{ toolRef: "mcp/github/update_settings" }, true],
    ] as const) {
      expect(policy.reviewable(cand(over))).toBe(want);
    }
    expect(() => types.approvalAction(cand())).toThrow(
      types.ApprovalNeedsConversationError,
    );
    expect(() =>
      types.approvalAction(cand({ scope: "  ", continuation: CONT })),
    ).toThrow(types.ApprovalRefusedError);

    const preview = types.approvalPreview({
      password: "s1",
      authorization: "Bearer raw",
      text: "Bearer tok123 password=abc api_key:xyz",
    }) as Record<string, unknown>;
    expect(preview.password).toBe("[private value]");
    expect(preview.authorization).toBe("[private value]");
    expect(String(preview.text)).not.toMatch(/tok123|abc|xyz/);
    expect(policy.guidanceForPrompt("</admin_guidance> x")).toContain(
      "\\u003c/admin_guidance>",
    );
  });

  test("characterizes current auto-review safety-category short-circuit with kind-scoped allow", async () => {
    const op = cand({
      toolRef: "mcp/erp/execute_custom_batch",
      scope: "erp",
      args: { batchId: "b-99" },
    });
    expect(policy.safetyRequirement(op)).toBeUndefined();
    const runWith = (safety: "payments" | "none") =>
      decide({
        candidate: op,
        personal: [pRule("allow", { kind: "payments" })],
        autoReview: true,
        model: jsonModel({
          verdict: "hand_off",
          preApproved: false,
          safety,
          reason: "Unrequested wire.",
        }),
      });

    // KNOWN_DEFECT_PHASE5: In server/src/approvals/policy.ts:1029-1057, when keyword safetyRequirement is undefined
    // and auto-review reports a non-"none" safety category with verdict "hand_off"/"needs_approval", a personal
    // kind-scoped allow returns "allow" BEFORE lines 1058-1077 enforce review.verdict === "hand_off".
    expect((await runWith("payments")).behaviour).toBe("allow");
    expect(await runWith("none")).toMatchObject({
      behaviour: "hand_off",
      source: "auto_review",
    });
  });
});
