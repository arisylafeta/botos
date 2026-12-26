import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { buildAvailableSkillsIndex } from "../../skills/loader";
import { SKILL_INDEX_MAX_CHARS } from "../../skills/types";
import { UNTRUSTED_GUIDANCE } from "../../untrusted-content";
import type { AnyToolSpec } from "../tool-adapter";

export const MAX_SKILL_INDEX_CHARS = SKILL_INDEX_MAX_CHARS;

export interface PromptExtraSection {
  readonly tag: string;
  readonly body: string;
}
export interface SystemPromptSectionsInput {
  readonly botName: string;
  readonly botTitle?: string;
  readonly framework?: string;
  readonly rolePrompt: string;
  readonly activeTools: readonly AnyToolSpec[];
  readonly skillsIndex: string;
  readonly standingInstructions?: string | null;
  readonly extraSections?: readonly PromptExtraSection[];
  readonly runModeGuidance?: string;
  readonly modelGuidance?: string;
  readonly todayGuidance?: string;
}

const sec = (tag: string, body?: string | null) => {
  const t = body?.trim();
  return t ? `<${tag}>\n${t}\n</${tag}>` : null;
};

function boundSkills(raw: string): string {
  const t = raw.trim();
  if (!t || t.length <= MAX_SKILL_INDEX_CHARS) return t;
  const close = "</available_skills>";
  const cut = t
    .slice(0, Math.max(0, MAX_SKILL_INDEX_CHARS - close.length - 1))
    .trimEnd();
  return t.includes(close) ? `${cut}\n${close}` : cut;
}

function toolsSection(activeTools: readonly AnyToolSpec[]): string | null {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const t of activeTools) {
    if (seen.has(t.name)) continue;
    seen.add(t.name);
    lines.push(`- ${t.name}: ${t.promptSnippet.trim().slice(0, 160)}`);
    for (const r of (t.promptGuidelines ?? []).slice(0, 3)) {
      if (r.trim()) lines.push(`  - ${r.trim()}`);
    }
  }
  return lines.length > 0 ? sec("tools", lines.join("\n")) : null;
}

export function resolveSkillRoots(base: string | readonly string[]): string[] {
  const dirs = typeof base === "string" ? [base] : base;
  const out = new Set<string>();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    out.add(dir);
    try {
      for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (e.name.startsWith(".") || !e.isDirectory()) continue;
        const sub = path.join(dir, e.name);
        if (!existsSync(path.join(sub, "SKILL.md"))) out.add(sub);
      }
    } catch {}
  }
  return [...out];
}

export function buildDefaultSkillsIndex(
  baseDir = path.resolve(import.meta.dir, "../../../../skills"),
  maxChars = MAX_SKILL_INDEX_CHARS,
): string {
  const roots = resolveSkillRoots(baseDir);
  if (roots.length === 0) return "";
  const idx = buildAvailableSkillsIndex(roots, { maxChars });
  return idx.totalSkills > 0 ? idx.xml : "";
}

export const estimateTokenCount = (text: string) => Math.ceil(text.length / 4);

export function buildSystemPromptSections(
  i: SystemPromptSectionsInput,
): string {
  const sub = i.botTitle?.trim();
  const named = /\bbot$/i.test(i.botName.trim())
    ? `the ${i.botName}`
    : `the ${i.botName} Bot`;
  const idBody = [
    `You are ${i.botName}, a Bot in Supabots.`,
    ...(sub ? [/[.!?]$/.test(sub) ? sub : `${sub}.`] : []),
    `People call you "${i.botName}" or "${named}". Requests for ${i.botName} are for you.`,
    ...(i.framework
      ? [`The agent framework you run on is ${i.framework}.`]
      : []),
  ].join(" ");
  const skills = boundSkills(i.skillsIndex);
  const skillsSec = skills
    ? skills.startsWith("<available_skills")
      ? skills
      : `<available_skills>\n${skills}\n</available_skills>`
    : null;
  return [
    sec("security", UNTRUSTED_GUIDANCE),
    sec("identity", idBody),
    sec("role", i.rolePrompt),
    toolsSection(i.activeTools),
    skillsSec,
    sec("instructions", i.standingInstructions),
    ...(i.extraSections ?? []).map((e) => sec(e.tag, e.body)),
    i.runModeGuidance?.trim() || null,
    i.modelGuidance?.trim() || null,
    i.todayGuidance?.trim() || null,
  ]
    .filter((p): p is string => Boolean(p))
    .join("\n\n");
}
