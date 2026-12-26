import type { AuditInitiator, AuditInitiatorKind } from "../audit";

export type PolicyMode = "dry-run" | "enforce";
export type RuleLabel = { name: string; description: string };
export type ActionPolicy = {
  mode: PolicyMode;
  deny: string[];
  allow: string[];
  labels?: Record<string, RuleLabel>;
};
export type PolicyContext = {
  tool: { name: string };
  bot: { id: string };
  page: { url: string; host: string };
  actor: { id: string };
  element?: { ref: string; role: string; name: string; type?: string };
  key?: string;
  intent?:
    | "activate"
    | "type"
    | "navigate"
    | "read"
    | "read_file"
    | "download_file"
    | "write_file"
    | "list_files"
    | "read_tool"
    | "write_tool"
    | "run_command";
  file?: { path: string; name: string; extension: string };
  mcp?: { server: string; tool: string; effect: "read" | "write" | "" };
  command?: string;
  initiator: { kind: AuditInitiatorKind; id: string };
};
export interface StructuredActionRule {
  readonly id: string;
  readonly effect: "deny" | "ask" | "allow";
  readonly toolGlob: string;
  readonly hostGlob?: string;
  readonly roleGlob?: string;
}
export type PolicyDecision = {
  allowed: boolean;
  mode: PolicyMode;
  matched: string | null;
  ruleName?: string;
  source: "deny" | "allow" | "default";
  forward: boolean;
  reason: string;
};
export type PolicyOverlay = (context: PolicyContext) => PolicyDecision | null;

let overlay: PolicyOverlay | null = null;
export const setPolicyOverlay = (next: PolicyOverlay | null): void => {
  overlay = next;
};
export const policyInitiator = (
  i?: AuditInitiator,
): PolicyContext["initiator"] => ({
  kind: i?.kind ?? "person",
  id: i && "id" in i ? i.id : "",
});
export function matchGlob(pattern: string, value: string): boolean {
  let [p, v, star, mark] = [0, 0, -1, 0];
  while (v < value.length) {
    if (pattern[p] === "*") [star, mark] = [p++, v];
    else if (pattern[p] === value[v]) [p, v] = [p + 1, v + 1];
    else if (star !== -1) [p, v] = [star + 1, ++mark];
    else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}
const EFFECT_RANK = { allow: 0, ask: 1, deny: 2 } as const;
export function evaluateComputerAction(
  rules: readonly StructuredActionRule[],
  ctx: PolicyContext,
): "allow" | "ask" | "deny" {
  let best: StructuredActionRule["effect"] | null = null;
  const host = ctx.page.host.toLowerCase();
  const role = ctx.element?.role ?? "";
  for (const r of rules) {
    if (!matchGlob(r.toolGlob, ctx.tool.name)) continue;
    if (r.hostGlob !== undefined && !matchGlob(r.hostGlob.toLowerCase(), host))
      continue;
    if (r.roleGlob !== undefined && !matchGlob(r.roleGlob, role)) continue;
    if (best === null || EFFECT_RANK[r.effect] > EFFECT_RANK[best])
      best = r.effect;
    if (best === "deny") return "deny";
  }
  return best ?? "deny";
}
function unsafeRegex(pat: string): boolean {
  if (pat.length > 256 || /\\[1-9]|\(\?[=!<]/.test(pat)) return true;
  const risk: boolean[] = [];
  let inClass = false;
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i] ?? "";
    if (c === "\\") i++;
    else if (inClass) inClass = c !== "]";
    else if (c === "[") inClass = true;
    else if (c === "(") {
      if (risk.length) risk[risk.length - 1] = true;
      risk.push(false);
    } else if (c === ")") {
      if (risk.pop() && /[+*{]/.test(pat[i + 1] ?? "")) return true;
    } else if (risk.length && /[+*{|?]/.test(c)) {
      if (!(c === "?" && pat[i - 1] === "(" && pat[i + 1] === ":"))
        risk[risk.length - 1] = true;
    }
  }
  return false;
}
const CMP = new Set("== != in < <= > >=".split(" "));
const OPS = new Set("! && || ?: [] == != in < <= > >=".split(" "));
const FUNCS: readonly string[] = ["contains", "matches", "size", "has"];
const ESC: Record<string, string> = { n: "\n", t: "\t", r: "\r" };
const END_ERR =
  "This rule stops before it's finished. Check for a missing value after an operator, or a missing bracket or quote.";
const TOK_RE =
  /\s+|(==|!=|&&|\|\||<=|>=|=|[!<>?:.,()[\]])|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([0-9]+(?:\.[0-9]+)?)|([A-Za-z_][A-Za-z0-9_]*)|(["'])|(.)/gy;
type Tok = { k: "id" | "str" | "op" | "num" | "bool" | "eof"; v: string };
type Expr =
  | { k: "lit"; v: string | number | boolean }
  | { k: "path"; s: string[] }
  | { k: "call"; n: string; a: Expr[]; m?: string[] };
const badTok = (t: Tok) =>
  t.k === "eof"
    ? END_ERR
    : `This rule has "${t.v}" where it doesn't fit. Check for a missing operator such as && or ==, or a missing quote.`;
function tokenize(src: string): Tok[] {
  if (src.length > 4_096) throw new Error("This rule is too long.");
  const out: Tok[] = [];
  TOK_RE.lastIndex = 0;
  for (let m = TOK_RE.exec(src); m !== null; m = TOK_RE.exec(src)) {
    if (out.length >= 512) throw new Error("This rule is too complex.");
    const [, op, str, num, id, unclosed, bad] = m;
    if (op === "=")
      throw new Error(
        "Use == to compare two values. A single = isn't valid in a rule.",
      );
    if (op) out.push({ k: "op", v: op });
    else if (str) {
      const q = str[0] ?? '"';
      out.push({
        k: "str",
        v: str
          .slice(1, -1)
          .replace(/\\(.)/g, (_, c: string) =>
            c === q || c === "\\" ? c : (ESC[c] ?? `\\${c}`),
          ),
      });
    } else if (num) out.push({ k: "num", v: num });
    else if (id)
      out.push({
        k: id === "true" || id === "false" ? "bool" : id === "in" ? "op" : "id",
        v: id,
      });
    else if (unclosed) throw new Error(END_ERR);
    else if (bad) throw new Error(badTok({ k: "op", v: bad }));
  }
  out.push({ k: "eof", v: "" });
  return out;
}
function parseExpression(src: string): Expr {
  const toks = tokenize(src);
  let [pos, depth] = [0, 0];
  const peek = (): Tok => toks[pos] ?? { k: "eof", v: "" };
  const eat = (op: string) => {
    if (peek().k !== "op" || peek().v !== op) return false;
    pos++;
    return true;
  };
  const req = (op: string) => {
    if (!eat(op)) throw new Error(badTok(peek()));
  };
  const seq = (close: string): Expr[] => {
    const a: Expr[] = [];
    while (!eat(close)) {
      a.push(cond());
      if (!eat(",")) {
        req(close);
        break;
      }
      if (close === "]" && eat("]")) break;
    }
    return a;
  };
  const chain = (op: string, sub: () => Expr): Expr => {
    let l = sub();
    while (eat(op)) l = { k: "call", n: op, a: [l, sub()] };
    return l;
  };
  const enter = <T>(fn: () => T): T => {
    if (++depth > 32) throw new Error("This rule is nested too deeply.");
    try {
      return fn();
    } finally {
      depth--;
    }
  };
  const cond = (): Expr =>
    enter(() => {
      const test = chain("||", () => chain("&&", cmp));
      if (!eat("?")) return test;
      const yes = cond();
      req(":");
      return { k: "call", n: "?:", a: [test, yes, cond()] };
    });
  const cmp = (): Expr => {
    const l = unary();
    const t = peek();
    if (t.k !== "op" || !CMP.has(t.v)) return l;
    pos++;
    return { k: "call", n: t.v, a: [l, unary()] };
  };
  const unary = (): Expr =>
    enter(() => {
      if (eat("!")) return { k: "call", n: "!", a: [unary()] };
      const t = peek();
      if (t.k === "bool" || t.k === "str" || t.k === "num") {
        pos++;
        const v =
          t.k === "bool" ? t.v === "true" : t.k === "num" ? Number(t.v) : t.v;
        return { k: "lit", v };
      }
      if (eat("(")) {
        const e = cond();
        req(")");
        return e;
      }
      if (eat("[")) return { k: "call", n: "[]", a: seq("]") };
      if (t.k !== "id") throw new Error(badTok(t));
      pos++;
      if (eat("(")) return { k: "call", n: t.v, a: seq(")") };
      const s = [t.v];
      while (eat(".")) {
        const seg = peek();
        if (seg.k !== "id") throw new Error(badTok(seg));
        pos++;
        if (eat("(")) return { k: "call", n: seg.v, a: seq(")"), m: s };
        s.push(seg.v);
      }
      return { k: "path", s };
    });
  const ast = cond();
  if (peek().k !== "eof") throw new Error(badTok(peek()));
  return ast;
}
const RULE_SCHEMA: Required<PolicyContext> = {
  tool: { name: "" },
  intent: "read",
  bot: { id: "" },
  actor: { id: "" },
  initiator: { kind: "person", id: "" },
  page: { url: "", host: "" },
  element: { ref: "", role: "", name: "", type: "" },
  key: "",
  file: { path: "", name: "", extension: "" },
  command: "",
  mcp: { server: "", tool: "", effect: "" },
};
function readOwnPath(root: object, segs: readonly string[]): unknown {
  let cur: unknown = root;
  for (const seg of segs) {
    if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, seg))
      return undefined;
    cur = Reflect.get(cur, seg);
  }
  return cur;
}
const needBool = (v: unknown, op: string): boolean => {
  if (typeof v !== "boolean") throw new Error(`${op} expects true or false`);
  return v;
};
function evalExpr(node: Expr, ctx: object): unknown {
  if (node.k === "lit") return node.v;
  if (node.k === "path") {
    const val = readOwnPath(ctx, node.s);
    if (val === undefined)
      throw new Error(`unbound identifier: ${node.s.join(".")}`);
    return val;
  }
  if (node.m) throw new Error(`method ${node.n}() unsupported`);
  const { n, a } = node;
  if (n === "has") {
    if (a.length !== 1 || a[0]?.k !== "path")
      throw new Error("has() expects a field path");
    return readOwnPath(ctx, a[0].s) !== undefined;
  }
  if (n === "&&" || n === "||") {
    const [e0, e1] = a;
    if (!e0 || !e1) throw new Error(`${n} expects two operands`);
    const l = needBool(evalExpr(e0, ctx), n);
    return (n === "&&" ? !l : l) ? l : needBool(evalExpr(e1, ctx), n);
  }
  if (n === "?:") {
    const [e0, e1, e2] = a;
    if (!e0 || !e1 || !e2) throw new Error("?: expects three operands");
    return evalExpr(needBool(evalExpr(e0, ctx), "?:") ? e1 : e2, ctx);
  }
  const v = a.map((x) => evalExpr(x, ctx));
  if (n === "[]") return v;
  if (n === "!") return !needBool(v[0], "!");
  if (n === "==" || n === "!=") return (v[0] === v[1]) === (n === "==");
  if (n === "in") {
    if (!Array.isArray(v[1])) throw new Error("in expects a list");
    return v[1].includes(v[0]);
  }
  if (n === "contains" && v.length === 2)
    return String(v[0]).toLowerCase().includes(String(v[1]).toLowerCase());
  if (n === "matches" && v.length === 2) {
    const pat = String(v[1]);
    if (unsafeRegex(pat)) throw new Error(`unsafe pattern: ${pat}`);
    try {
      return new RegExp(pat, "i").test(String(v[0]));
    } catch {
      throw new Error(`not a valid pattern: ${pat}`);
    }
  }
  const [a0, a1] = v;
  if (
    n === "size" &&
    v.length === 1 &&
    (typeof a0 === "string" || Array.isArray(a0))
  )
    return a0.length;
  if (
    (typeof a0 === "number" && typeof a1 === "number") ||
    (typeof a0 === "string" && typeof a1 === "string")
  ) {
    if (n === "<" || n === "<=") return n === "<" ? a0 < a1 : a0 <= a1;
    if (n === ">" || n === ">=") return n === ">" ? a0 > a1 : a0 >= a1;
  }
  throw new Error(`invalid call or operands for ${n}`);
}
const logErr = (type: string, error: unknown, extra?: object) =>
  console.error(JSON.stringify({ type, ...extra, error: String(error) }));
const NO_ALLOW =
  "No rule in this deployment's policy permits that action, so it was refused. An administrator can add one.";
function matches(expr: string, ctx: PolicyContext, onError: boolean): boolean {
  try {
    const ast = parseExpression(expr);
    const bad = namingProblem(ast);
    if (bad) throw new Error(bad);
    const res = evalExpr(ast, ctx);
    if (typeof res === "boolean") return res;
    throw new Error(
      `expected boolean, got ${res === null ? "null" : typeof res}`,
    );
  } catch (e) {
    logErr("computer-policy-expression-error", e, {
      expression: expr,
      treatedAs: onError,
    });
    return onError;
  }
}
export function evaluateActionPolicy(
  policy: ActionPolicy | null | undefined,
  context: PolicyContext,
): PolicyDecision {
  if (overlay) {
    try {
      const hit = overlay(context);
      if (hit) return hit;
    } catch (e) {
      logErr("enterprise-policy-overlay-error", e);
      return {
        allowed: false,
        mode: "enforce",
        matched: "enterprise:unavailable",
        source: "deny",
        forward: false,
        reason:
          "This deployment's enterprise controls could not be checked, so the action was refused.",
      };
    }
  }
  return evaluateBoundaryRules(policy, context);
}
export function evaluateBoundaryRules(
  policy: ActionPolicy | null | undefined,
  context: PolicyContext,
): PolicyDecision {
  const mode: PolicyMode = policy?.mode ?? "enforce";
  const labels = policy?.labels;
  const pick = (
    s: PolicyDecision["source"],
    m: string | null,
    reason: string,
  ) => {
    const rn =
      m && labels && Object.hasOwn(labels, m) ? labels[m]?.name : undefined;
    return {
      allowed: s === "allow",
      mode,
      matched: m,
      ...(rn ? { ruleName: rn } : {}),
      source: s,
      forward: s === "allow" || mode === "dry-run",
      reason,
    };
  };
  for (const expr of policy?.deny ?? [])
    if (matches(expr, context, true))
      return pick("deny", expr, describeRefusal(context, expr));
  for (const expr of policy?.allow ?? [])
    if (matches(expr, context, false))
      return pick("allow", expr, "Permitted by policy.");
  return pick("default", null, NO_ALLOW);
}
function describeRefusal(ctx: PolicyContext, expr: string): string {
  const what = ctx.command
    ? `the command \`${ctx.command}\``
    : ctx.mcp?.server || ctx.mcp?.tool
      ? `${ctx.mcp.tool} on ${ctx.mcp.server}`
      : ctx.file?.path
        ? `the file ${ctx.file.path}`
        : `${ctx.element?.name ? `“${ctx.element.name}”` : `a ${ctx.tool.name.replace("computer_", "")} action`} on ${ctx.page.host}`;
  return `This deployment's policy does not allow that: ${what} is blocked by the rule \`${expr}\`.`;
}
const listed = (n: readonly string[]) =>
  n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n.at(-1)}`;
function pathProblem(segs: readonly string[]): string | null {
  const root = segs[0] ?? "";
  if (!Object.hasOwn(RULE_SCHEMA, root))
    return `A rule can't check "${root}". It can check ${listed(Object.keys(RULE_SCHEMA))}.`;
  let cur: unknown = Reflect.get(RULE_SCHEMA, root);
  let path = root;
  for (const f of segs.slice(1)) {
    if (!cur || typeof cur !== "object")
      return `A rule can't check "${path}.${f}". ${path} is text, so compare it with == or use contains(${path}, "…").`;
    if (!Object.hasOwn(cur, f))
      return `A rule can't check "${path}.${f}". ${path} has ${listed(Object.keys(cur))}.`;
    cur = Reflect.get(cur, f);
    path = `${path}.${f}`;
  }
  return null;
}
function namingProblem(node: Expr): string | null {
  if (node.k === "lit") return null;
  if (node.k === "path") return pathProblem(node.s);
  if (node.m) {
    const p = node.m.join(".");
    return (
      pathProblem(node.m) ??
      (node.n === "contains" || node.n === "matches"
        ? `Write ${node.n}(${p}, "…"), not ${p}.${node.n}("…").`
        : `A rule can't call ${node.n}() on ${p}. Use contains(${p}, "…") or matches(${p}, "…").`)
    );
  }
  if (!OPS.has(node.n) && !FUNCS.includes(node.n))
    return `A rule can't use ${node.n}(). It can use ${listed(FUNCS.map((f) => `${f}()`))}.`;
  return node.a.map(namingProblem).find(Boolean) ?? null;
}
export function checkPolicyRule(
  rule: string,
): { ok: true } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!rule.trim()) return fail("A rule can't be empty.");
  try {
    const ast = parseExpression(rule);
    const bad = namingProblem(ast);
    if (bad) return fail(bad);
    const ans = evalExpr(ast, RULE_SCHEMA);
    if (typeof ans === "boolean") return { ok: true };
    const t = typeof ans;
    const w = ans === null ? "nothing" : t === "string" ? "text" : `a ${t}`;
    return fail(
      `This rule gives ${w}, not true or false. Compare a value with == or use contains(…).`,
    );
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return fail(
      m.startsWith("This rule") || m.startsWith("Use ==")
        ? m
        : `This rule can't be evaluated: ${m.replace(/\.$/, "")}.`,
    );
  }
}
export function uncheckableRule(
  policy: Pick<ActionPolicy, "deny" | "allow">,
  inForce?: Pick<ActionPolicy, "deny" | "allow">,
): { rule: string; error: string } | null {
  const skip = new Set([...(inForce?.deny ?? []), ...(inForce?.allow ?? [])]);
  for (const rule of [...policy.deny, ...policy.allow]) {
    if (skip.has(rule)) continue;
    const c = checkPolicyRule(rule);
    if (!c.ok) return { rule, error: c.error };
  }
  return null;
}
export const ActionPolicyEvaluator = {
  evaluate: evaluateActionPolicy,
  evaluateBoundary: evaluateBoundaryRules,
  evaluateStructured: evaluateComputerAction,
  checkRule: checkPolicyRule,
  uncheckableRule,
} as const;
