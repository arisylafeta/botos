import { SEARCH_TOOLS } from "@openbot/shared/tool-search";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { researchRoleFor } from "../plugins/catalogue";
import { isAlwaysOn } from "../plugins/personal-defaults";

export { SEARCH_TOOLS };

/** Tool count floor past which app tools are ranked/deferred. */
export const TOOL_SEARCH_FLOOR = 12;

const SEARCH_RESULTS = 8;
const FILLER = new Set(
  "my the an to for of in on me and from with all some any".split(" "),
);
const EVERYDAY: Record<string, readonly string[]> = Object.fromEntries(
  Object.entries({
    inbox: "email mail message thread",
    email: "mail message",
    mail: "email message",
    check: "list fetch get read",
    show: "list get fetch",
    find: "search list get",
    look: "search get find",
    schedule: "create event calendar",
    meeting: "event calendar",
    appointment: "event calendar",
    ticket: "issue task",
    bug: "issue",
    file: "create",
    add: "create insert",
    make: "create",
    new: "create",
    remove: "delete",
    change: "update edit",
    edit: "update",
    doc: "document file",
    sheet: "spreadsheet",
    chat: "message channel",
    text: "message sms",
    customer: "contact client",
    people: "contact user",
    say: "message conversation",
    said: "message conversation",
    wrote: "message",
    dm: "conversation message",
  }).map(([k, v]) => [k, v.split(" ")]),
);

const staysInFront = (t: GrantedTool): boolean =>
  !t.searchable || researchRoleFor(t.ref) !== null || isAlwaysOn(t.ref);

/** The system a tool belongs to: `shopify` for `mcp__shopify__LIST_ORDERS`. */
export function systemOf(name: string): string {
  const parts = name.replace(/^mcp__/, "").split("__");
  return parts.length > 1 ? (parts[0] as string) : "this deployment";
}

function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !FILLER.has(w))
    .map((w) =>
      w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w,
    );
}

const askedWords = (text: string): string[] =>
  words(text.replace(/(^|\s)#(?=[a-z0-9])/gi, "$1channel "));

function argumentNames(tool: GrantedTool): string[] {
  try {
    const schema = z.toJSONSchema(tool.parameters, { unrepresentable: "any" });
    const props = (schema as { properties?: Record<string, unknown> })
      .properties;
    return props ? Object.keys(props) : [];
  } catch {
    return [];
  }
}

type Indexed = { tool: GrantedTool; name: Set<string>; rest: Set<string> };

const indexed = (tool: GrantedTool): Indexed => ({
  tool,
  name: new Set(words(tool.name)),
  rest: new Set([
    ...words(tool.description),
    ...argumentNames(tool).flatMap(words),
  ]),
});

function expandWeights(said: readonly string[]): Map<string, number> {
  const weight = new Map<string, number>(said.map((w) => [w, 1]));
  for (const w of said)
    for (const m of EVERYDAY[w] ?? []) if (!weight.has(m)) weight.set(m, 0.5);
  return weight;
}

function scoreIndexed(query: string, index: readonly Indexed[]) {
  const said = [...new Set(askedWords(query))];
  if (said.length === 0)
    return index.map((entry) => ({ tool: entry.tool, score: 0 }));
  const weight = expandWeights(said);
  const asked = [...weight.keys()];
  const rarity = new Map(
    asked.map((w) => [
      w,
      Math.log(
        1 +
          index.length /
            (1 + index.filter((e) => e.name.has(w) || e.rest.has(w)).length),
      ),
    ]),
  );
  return index.map((e) => ({
    tool: e.tool,
    score: asked.reduce(
      (sum, w) =>
        sum +
        (rarity.get(w) ?? 0) *
          (weight.get(w) ?? 0) *
          ((e.name.has(w) ? 3 : 0) + (e.rest.has(w) ? 1 : 0)),
      0,
    ),
  }));
}

export function rankTools(
  query: string,
  tools: readonly GrantedTool[],
  limit = SEARCH_RESULTS,
): GrantedTool[] {
  return scoreIndexed(query, tools.map(indexed))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((m) => m.tool);
}

function nameOf(tool: GrantedTool): { verb?: string; object: string[] } {
  const app = words(systemOf(tool.name));
  const action = words(tool.name.split("__").at(-1) ?? tool.name);
  const start = action.findIndex((w) => !app.some((p) => p.startsWith(w)));
  return start < 0
    ? { object: [] }
    : { verb: action[start], object: action.slice(start + 1) };
}

function inTurn<T>(lists: readonly (readonly T[])[]): T[] {
  const out: T[] = [];
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i += 1)
    for (const list of lists) if (list[i] !== undefined) out.push(list[i] as T);
  return out;
}

/** Rank app tools round-robin per app, prioritizing asked verbs, reads, and matched nouns. */
export function appToolsInOrder(
  text: string,
  candidates: readonly GrantedTool[],
): GrantedTool[] {
  if (candidates.length === 0) return [];
  const said = new Set(askedWords(text));
  const weight = expandWeights([...said]);
  const score = new Map(
    scoreIndexed(text, candidates.map(indexed)).map((m) => [m.tool, m.score]),
  );
  const scoreOf = (t: GrantedTool) => score.get(t) ?? 0;
  const actsOn = new Map(
    candidates.map((t) => [
      t,
      nameOf(t).object.reduce((s, w) => s + (weight.get(w) ?? 0), 0),
    ]),
  );
  const best = (list: readonly GrantedTool[]) =>
    [...list].sort(
      (a, b) =>
        (actsOn.get(b) ?? 0) - (actsOn.get(a) ?? 0) || scoreOf(b) - scoreOf(a),
    );
  const byApp = new Map<string, GrantedTool[]>();
  for (const t of candidates) {
    const app = systemOf(t.name);
    byApp.set(app, [...(byApp.get(app) ?? []), t]);
  }
  const apps = [...byApp]
    .map(([app, held], position) => {
      const matched = held.filter((t) => scoreOf(t) > 0);
      const asked = best(matched.filter((t) => said.has(nameOf(t).verb ?? "")));
      const rest = matched.filter((t) => !asked.includes(t));
      return {
        position,
        named: words(app).some((w) => said.has(w)),
        top: Math.max(0, ...matched.map(scoreOf)),
        front: [
          ...asked,
          ...inTurn([
            best(rest.filter((t) => t.reads)),
            best(rest.filter((t) => !t.reads)),
          ]),
        ],
        back: [
          ...held.filter((t) => scoreOf(t) === 0 && t.reads),
          ...held.filter((t) => scoreOf(t) === 0 && !t.reads),
        ],
      };
    })
    .sort(
      (a, b) =>
        Number(b.named) - Number(a.named) ||
        b.top - a.top ||
        a.position - b.position,
    );
  return [
    ...inTurn(apps.filter((a) => a.named).map((a) => a.front)),
    ...inTurn(apps.filter((a) => !a.named).map((a) => a.front)),
    ...inTurn(
      [...apps].sort((a, b) => a.position - b.position).map((a) => a.back),
    ),
  ];
}

/** Cap a turn's tools to `limit`, prioritizing core tools, pinned tools, and ranked app tools. */
export function fitToolLimit(
  tools: readonly GrantedTool[],
  options: { limit: number; text: string; pinned?: ReadonlySet<string> },
): GrantedTool[] {
  const limit = Math.max(0, options.limit);
  if (tools.length <= limit) return [...tools];
  const pinned = options.pinned ?? new Set<string>();
  const kept = new Set<GrantedTool>();
  const keep = (candidates: readonly GrantedTool[]) => {
    for (const t of candidates) {
      if (kept.size >= limit) return;
      kept.add(t);
    }
  };
  const core = tools.filter(staysInFront);
  if (core.length > limit) {
    const matched = rankTools(options.text, core, core.length);
    const matchedSet = new Set(matched);
    keep([...matched, ...core.filter((t) => !matchedSet.has(t))]);
  } else keep(core);
  keep(tools.filter((t) => !kept.has(t) && pinned.has(t.name)));
  keep(
    appToolsInOrder(
      options.text,
      tools.filter((t) => !kept.has(t)),
    ),
  );
  return tools.filter((t) => kept.has(t));
}
