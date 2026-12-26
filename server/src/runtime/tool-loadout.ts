import type { VerifiedOrgScope } from "@openbot/toolkit/tool";
import type { AnyToolSpec } from "./tool-adapter";

export const FOUND_TURNS = 3;
export const FOUND_LIMIT = 24;
export const MAX_CORE_TOOLS = 12;
export const TOOLS_FOUND_LINE_PREFIX = "[supabots:tools_found]";
export const HARNESS_PROMOTION_SYMBOL = Symbol.for(
  "supabots:tools-found-proof",
);

const TRUSTED = new Set(["search_tools", "skill_view"]);
const SAFE_RE = /^[a-zA-Z0-9_.:-]{1,128}$/;

export interface ToolSummary {
  readonly name: string;
  readonly label: string;
  readonly toolset: string;
  readonly status: "active" | "deferred";
  readonly summary: string;
}
export interface HarnessPromotionDetails {
  readonly [HARNESS_PROMOTION_SYMBOL]: readonly string[];
  readonly promoted: readonly string[];
  readonly [key: string]: unknown;
}
export interface ToolLoadout {
  readonly scope: VerifiedOrgScope;
  readonly coreTools: readonly AnyToolSpec[];
  readonly deferredByName: ReadonlyMap<string, AnyToolSpec>;
  promote(names: readonly string[], turnIndex: number): readonly AnyToolSpec[];
  prune(turnIndex: number): boolean;
  activeTools(turnIndex?: number): readonly AnyToolSpec[];
  activePromotedTools(turnIndex?: number): readonly AnyToolSpec[];
  isAuthorizedActive(name: string, turnIndex?: number): boolean;
  search(query: string, limit?: number): readonly AnyToolSpec[];
  list(opts?: {
    readonly toolset?: string;
    readonly includeActive?: boolean;
    readonly includeDeferred?: boolean;
  }): readonly ToolSummary[];
  applyToolResult(input: {
    readonly toolName: string;
    readonly content: string;
    readonly details?: unknown;
    readonly turnIndex: number;
  }): { readonly promoted: readonly AnyToolSpec[]; readonly changed: boolean };
}

function cleanNames(names: readonly string[]): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const t = raw.trim();
    if (!SAFE_RE.test(t) || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= FOUND_LIMIT) break;
  }
  return Object.freeze(out);
}

export function formatToolsFoundLine(names: readonly string[]): string {
  const safe = cleanNames(names);
  return safe.length > 0 ? `${TOOLS_FOUND_LINE_PREFIX} ${safe.join(", ")}` : "";
}

export function parseToolsFoundLine(text: string): readonly string[] {
  const nl = text.search(/\r?\n/);
  const line0 = nl === -1 ? text : text.slice(0, nl);
  const pfx = `${TOOLS_FOUND_LINE_PREFIX} `;
  return line0.startsWith(pfx)
    ? cleanNames(line0.slice(pfx.length).split(","))
    : [];
}

export function createToolsFoundPayload(
  names: readonly string[],
  body: string,
  meta?: Record<string, unknown>,
): { content: string; details: HarnessPromotionDetails } {
  const safe = cleanNames(names);
  const hdr = formatToolsFoundLine(safe);
  const content = hdr ? (body ? `${hdr}\n${body}` : hdr) : body;
  const details: HarnessPromotionDetails = Object.freeze({
    ...(meta ?? {}),
    promoted: safe,
    [HARNESS_PROMOTION_SYMBOL]: safe,
  });
  return { content, details };
}

export function isHarnessPromotionDetails(
  details: unknown,
): details is HarnessPromotionDetails {
  if (!details || typeof details !== "object") return false;
  const proof = (details as Record<symbol, unknown>)[HARNESS_PROMOTION_SYMBOL];
  return (
    Array.isArray(proof) &&
    proof.every((v) => typeof v === "string" && SAFE_RE.test(v))
  );
}

export function extractHarnessPromotedNames(input: {
  readonly toolName: string;
  readonly content: string;
  readonly details?: unknown;
}): readonly string[] {
  if (
    !TRUSTED.has(input.toolName) ||
    !isHarnessPromotionDetails(input.details)
  ) {
    return [];
  }
  const proof = input.details[HARNESS_PROMOTION_SYMBOL];
  if (proof.length === 0) return [];
  const hdr = new Set(parseToolsFoundLine(input.content));
  return cleanNames(proof.filter((n) => hdr.has(n)));
}

const tokenize = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1)
    .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));

function scoreTool(terms: readonly string[], spec: AnyToolSpec): number {
  const nameT = new Set(tokenize(spec.name));
  const metaT = new Set(
    tokenize(`${spec.toolset} ${spec.category ?? ""} ${spec.label}`),
  );
  const descT = new Set(tokenize(`${spec.promptSnippet} ${spec.description}`));
  const low = spec.name.toLowerCase();
  let score = 0;
  for (const t of terms) {
    if (nameT.has(t)) score += 6;
    else if (low.includes(t)) score += 3;
    if (metaT.has(t)) score += 4;
    if (descT.has(t)) score += 1;
  }
  return score;
}

export function createToolLoadout(input: {
  readonly scope: VerifiedOrgScope;
  readonly coreTools: readonly AnyToolSpec[];
  readonly deferredTools?: readonly AnyToolSpec[];
}): ToolLoadout {
  const coreList: AnyToolSpec[] = [];
  const coreNames = new Set<string>();
  const deferredMap = new Map<string, AnyToolSpec>();
  for (const s of input.coreTools) {
    if (s.deferred || s.deferLoading) {
      if (!coreNames.has(s.name) && !deferredMap.has(s.name))
        deferredMap.set(s.name, s);
    } else if (!coreNames.has(s.name)) {
      coreNames.add(s.name);
      coreList.push(s);
    }
  }
  if (coreList.length > MAX_CORE_TOOLS) {
    throw new Error(
      `ToolLoadout core tool budget exceeded: ${coreList.length} > ${MAX_CORE_TOOLS}.`,
    );
  }
  for (const s of input.deferredTools ?? []) {
    if (!coreNames.has(s.name) && !deferredMap.has(s.name))
      deferredMap.set(s.name, s);
  }
  const coreTools = Object.freeze(coreList);
  const deferredByName: ReadonlyMap<string, AnyToolSpec> = new Map(deferredMap);
  const promotedTurns = new Map<string, number>();

  const prune = (turn: number): boolean => {
    let changed = false;
    for (const [n, found] of promotedTurns) {
      if (turn - found >= FOUND_TURNS) {
        promotedTurns.delete(n);
        changed = true;
      }
    }
    return changed;
  };
  const activePromotedTools = (turn?: number): readonly AnyToolSpec[] => {
    if (turn !== undefined) prune(turn);
    return [...promotedTurns.keys()]
      .map((n) => deferredByName.get(n))
      .filter((s): s is AnyToolSpec => s !== undefined);
  };
  const promote = (names: readonly string[], turn: number) => {
    prune(turn);
    for (const raw of names) {
      const n = raw.trim();
      if (!deferredByName.has(n)) continue;
      promotedTurns.delete(n);
      promotedTurns.set(n, turn);
    }
    while (promotedTurns.size > FOUND_LIMIT) {
      let oldest: string | undefined;
      let minT = Number.POSITIVE_INFINITY;
      for (const [n, t] of promotedTurns) {
        if (t < minT) {
          minT = t;
          oldest = n;
        }
      }
      if (!oldest) break;
      promotedTurns.delete(oldest);
    }
    return activePromotedTools();
  };

  return {
    scope: input.scope,
    coreTools,
    deferredByName,
    prune,
    promote,
    activePromotedTools,
    activeTools: (turn) => [...coreTools, ...activePromotedTools(turn)],
    isAuthorizedActive(name, turn) {
      if (coreNames.has(name)) return true;
      if (turn !== undefined) prune(turn);
      return promotedTurns.has(name);
    },
    search(query, limit = 8) {
      const cap = Math.max(1, Math.min(Math.floor(limit), FOUND_LIMIT));
      const terms = [...new Set(tokenize(query))];
      if (terms.length === 0) return [];
      return [...deferredByName.values()]
        .map((spec) => ({ spec, score: scoreTool(terms, spec) }))
        .filter((x) => x.score > 0)
        .sort(
          (a, b) => b.score - a.score || a.spec.name.localeCompare(b.spec.name),
        )
        .slice(0, cap)
        .map((x) => x.spec);
    },
    list(opts) {
      const ts = opts?.toolset?.trim().toLowerCase();
      const incAct = opts?.includeActive !== false;
      const incDef = opts?.includeDeferred !== false;
      const ok = (s: AnyToolSpec) => !ts || s.toolset.toLowerCase() === ts;
      const toRow = (
        s: AnyToolSpec,
        status: "active" | "deferred",
      ): ToolSummary => ({
        name: s.name,
        label: s.label,
        toolset: s.toolset,
        status,
        summary: s.promptSnippet,
      });
      return [
        ...(incAct ? coreTools.filter(ok).map((s) => toRow(s, "active")) : []),
        ...[...deferredByName.values()].filter(ok).flatMap((s) => {
          const act = promotedTurns.has(s.name);
          return (act ? incAct : incDef)
            ? [toRow(s, act ? "active" : "deferred")]
            : [];
        }),
      ];
    },
    applyToolResult({ toolName, content, details, turnIndex }) {
      const prev = [...promotedTurns.keys()].join("\0");
      const promoted = promote(
        extractHarnessPromotedNames({ toolName, content, details }),
        turnIndex,
      );
      return {
        promoted,
        changed: prev !== [...promotedTurns.keys()].join("\0"),
      };
    },
  };
}
