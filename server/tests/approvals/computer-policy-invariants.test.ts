import { describe, expect, test } from "bun:test";
import * as CP from "../../src/computer/policy";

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

const ER = { allow: 0, ask: 1, deny: 2 } as const;

const ctxF = (o?: Partial<CP.PolicyContext>): CP.PolicyContext => ({
  tool: { name: "computer_click" },
  bot: { id: "b1" },
  page: { url: "https://app.example.com/orders/42", host: "app.example.com" },
  actor: { id: "u1" },
  element: { ref: "e1", role: "button", name: "Submit order" },
  intent: "activate",
  initiator: CP.policyInitiator(),
  ...o,
});

const polOf = (
  deny: string[],
  allow: string[],
  mode: CP.PolicyMode = "enforce",
): CP.ActionPolicy => ({ mode, deny, allow });

describe("non-CEL computer/policy.ts: structured rules, parity, and fail-closed probes", () => {
  test("evaluateComputerAction: 150 permutations, deny > ask > allow monotonicity, default-deny", () => {
    const r = rngOf(0xc0de1234);
    const effs: readonly CP.StructuredActionRule["effect"][] = [
      "allow",
      "ask",
      "deny",
    ];
    const ctx = ctxF();
    expect(CP.evaluateComputerAction([], ctx)).toBe("deny");
    expect(
      CP.evaluateComputerAction(
        [
          {
            id: "r1",
            effect: "allow",
            toolGlob: "computer_click",
            hostGlob: "*.other.com",
          },
        ],
        ctx,
      ),
    ).toBe("deny");
    expect(
      CP.evaluateComputerAction(
        [
          {
            id: "r2",
            effect: "allow",
            toolGlob: "computer_*",
            hostGlob: "*.example.com",
            roleGlob: "button",
          },
        ],
        ctx,
      ),
    ).toBe("allow");
    for (let s = 0; s < 150; s++) {
      const rules: CP.StructuredActionRule[] = [
        { id: `b-${s}`, effect: pick(effs, r), toolGlob: "computer_*" },
        ...Array.from({ length: Math.floor(r() * 5) }, (_, i) => ({
          id: `sr-${s}-${i}`,
          effect: pick(effs, r),
          toolGlob: r() < 0.7 ? "computer_*" : "mcp_*",
          hostGlob: r() < 0.7 ? "*.example.com" : "blocked.test",
          roleGlob: r() < 0.7 ? "but*" : "link",
        })),
      ];
      const base = CP.evaluateComputerAction(rules, ctx);
      expect(CP.evaluateComputerAction(shuffle(rules, r), ctx)).toBe(base);
      const st = pick(["ask", "deny"] as const, r);
      const added = CP.evaluateComputerAction(
        [...rules, { id: `st-${s}`, effect: st, toolGlob: "*" }],
        ctx,
      );
      expect(ER[added]).toBeGreaterThanOrEqual(Math.max(ER[base], ER[st]));
    }
    expect(
      CP.evaluateComputerAction(
        [
          {
            id: "r3",
            effect: "deny",
            toolGlob: "computer_*",
            hostGlob: "*.example.com",
          },
          { id: "r4", effect: "allow", toolGlob: "*" },
        ],
        ctxF({
          page: {
            url: "https://APP.EXAMPLE.COM/orders/42",
            host: "APP.EXAMPLE.COM",
          },
        }),
      ),
    ).toBe("deny");
    const t0 = performance.now();
    expect(CP.matchGlob(`${"*a".repeat(25)}*b`, `${"a".repeat(60)}c`)).toBe(
      false,
    );
    expect(performance.now() - t0).toBeLessThan(50);
  });

  test("evaluateActionPolicy parity and adversarial fail-closed injection/prototype/ReDoS/nesting probes", () => {
    const pol = polOf(
      [
        'matches(page.url, "/admin/") || (tool.name == "computer_click" && contains(element.name, "Delete"))',
      ],
      [
        'tool.name == "computer_click" && page.host == "app.example.com" && element.role in ["button", "link"]',
        'contains(page.url, "/docs/") && size(element.name) > 0 && has(element.role)',
      ],
    );
    expect(CP.uncheckableRule(pol)).toBeNull();
    expect(CP.ActionPolicyEvaluator.evaluate(pol, ctxF()).allowed).toBe(true);
    const delCtx = ctxF({
      element: { ref: "e2", role: "button", name: "Delete item" },
    });
    const admCtx = ctxF({
      page: {
        url: "https://app.example.com/admin/users",
        host: "app.example.com",
      },
    });
    const typCtx = ctxF({ tool: { name: "computer_type" } });
    expect(CP.evaluateActionPolicy(pol, delCtx).allowed).toBe(false);
    expect(CP.evaluateActionPolicy(pol, admCtx).allowed).toBe(false);
    expect(
      CP.evaluateActionPolicy({ ...pol, mode: "dry-run" }, typCtx).forward,
    ).toBe(true);
    expect(CP.evaluateActionPolicy(pol, typCtx).forward).toBe(false);
    const bad = [
      "",
      "   ",
      'eval("true")',
      'new Function("return true")()',
      "process.exit(1)",
      "globalThis == true",
      'page.__proto__ == "x"',
      'tool.constructor == "x"',
      'element.toString == "x"',
      'unknown.field == "x"',
      'tool.name = "computer_click"',
      'page.url.contains("example")',
      "1; true",
      '"not-a-boolean"',
      "42",
      'matches(page.url, "(a+)+$")',
      'matches(page.url, "(a*)*b")',
      'matches(page.url, "(a+){2,}c")',
      'matches(page.url, "([a-z]{1,10})+$")',
      'matches(page.url, "(a|aa)+$")',
      'matches(page.url, "(?:a|aa)+$")',
      'matches(page.url, "((a+)b)+$")',
      'matches(page.url, "(?=a+)b")',
      'matches(page.url, "(a)\\\\1")',
      `matches(page.url, "${"a".repeat(257)}")`,
      "has(page.__proto__)",
      "has(tool.constructor)",
      "has(unknown.field)",
      `${"(".repeat(80)}true${")".repeat(80)}`,
    ];
    const ctx = ctxF({
      page: { url: `https://a.test/${"a".repeat(35)}!`, host: "a.test" },
    });
    expect(
      CP.evaluateComputerAction(
        [
          {
            id: "r3",
            effect: "deny",
            toolGlob: "computer_*",
            hostGlob: "*.example.com",
          },
          { id: "r4", effect: "allow", toolGlob: "*" },
        ],
        ctxF({
          page: {
            url: "https://APP.EXAMPLE.COM/orders/42",
            host: "APP.EXAMPLE.COM",
          },
        }),
      ),
    ).toBe("deny");
    const t0 = performance.now();
    for (const rule of bad) {
      expect(CP.checkPolicyRule(rule).ok).toBe(false);
      expect(CP.evaluateActionPolicy(polOf([], [rule]), ctx).allowed).toBe(
        false,
      );
      expect(
        CP.evaluateActionPolicy(polOf([rule], ["true"]), ctx).allowed,
      ).toBe(false);
    }
    expect(performance.now() - t0).toBeLessThan(100);
  });
});
