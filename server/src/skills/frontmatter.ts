import type { SkillFrontmatter, SkillIndexEntry } from "./types";

const DEFAULT_CATEGORY = "general";

export function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseListValue(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed
      .slice(1, -1)
      .split(",")
      .map((item) => unquote(item))
      .filter(Boolean);
  }
  return trimmed
    .split(",")
    .map((item) => unquote(item))
    .filter(Boolean);
}

/** Parses optional YAML-style frontmatter from a `SKILL.md` document. */
export function parseSkillDocument(
  raw: string,
  fallbackName: string,
): { frontmatter: SkillFrontmatter; body: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  let body = normalized;
  let name = fallbackName;
  let description = "";
  let category = DEFAULT_CATEGORY;
  const tags: string[] = [];
  const tools: string[] = [];

  if (normalized.startsWith("---\n")) {
    const end = normalized.indexOf("\n---", 4);
    if (end !== -1) {
      const header = normalized.slice(4, end);
      body = normalized.slice(end + 4).replace(/^\n+/, "");
      let activeList: "tags" | "tools" | null = null;
      for (const line of header.split("\n")) {
        const listMatch = /^\s*-\s+(.+)$/.exec(line);
        if (listMatch && activeList) {
          const item = unquote(listMatch[1] ?? "");
          if (item) {
            if (activeList === "tags") tags.push(item);
            else tools.push(item);
          }
          continue;
        }
        activeList = null;
        const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
        if (!kv) continue;
        const key = (kv[1] ?? "").toLowerCase();
        const val = (kv[2] ?? "").trim();
        if (key === "name" && val) name = unquote(val);
        else if (key === "description" && val) description = unquote(val);
        else if (key === "category" && val) category = unquote(val);
        else if (key === "tags") {
          if (val) tags.push(...parseListValue(val));
          else activeList = "tags";
        } else if (key === "tools") {
          if (val) tools.push(...parseListValue(val));
          else activeList = "tools";
        }
      }
    }
  }

  if (!description) {
    const firstParagraph = body
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith("#"));
    description = firstParagraph ?? `Skill ${name}`;
  }

  return {
    frontmatter: {
      name,
      description: description.replace(/\s+/g, " ").trim(),
      category: category.trim() || DEFAULT_CATEGORY,
      tags: Object.freeze([...new Set(tags)]),
      tools: Object.freeze([...new Set(tools)]),
    },
    body: body.trim(),
  };
}

export function renderFullXml(entries: readonly SkillIndexEntry[]): string {
  const lines = ['<available_skills posture="full">'];
  for (const entry of entries) {
    const name = escapeXml(entry.name);
    const category = escapeXml(entry.category);
    const desc = escapeXml(entry.description);
    lines.push(
      `  <skill name="${name}" category="${category}">${desc}</skill>`,
    );
  }
  lines.push("</available_skills>");
  return lines.join("\n");
}

export function renderCompactXml(
  entries: readonly SkillIndexEntry[],
  maxChars: number,
): { xml: string; includedSkills: number; truncated: boolean } {
  const byCategory = new Map<string, SkillIndexEntry[]>();
  for (const entry of entries) {
    const list = byCategory.get(entry.category) ?? [];
    list.push(entry);
    byCategory.set(entry.category, list);
  }
  const categories = [...byCategory.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  const open = '<available_skills posture="compact_categories">';
  const close = "</available_skills>";
  const lines: string[] = [open];
  let includedSkills = 0;
  let truncated = false;

  const measure = (extraLine?: string, omitted?: number) => {
    const parts = [...lines];
    if (extraLine) parts.push(extraLine);
    if (omitted && omitted > 0) {
      parts.push(`  <truncated omitted="${omitted}"/>`);
    }
    parts.push(close);
    return parts.join("\n");
  };

  for (const [category, items] of categories) {
    const catEsc = escapeXml(category);
    const fullNames = items.map((item) => escapeXml(item.name)).join(", ");
    const fullLine = `  <category name="${catEsc}">${fullNames}</category>`;
    const remainingAfter = entries.length - (includedSkills + items.length);
    if (
      measure(fullLine, remainingAfter > 0 ? remainingAfter : 0).length <=
      maxChars
    ) {
      lines.push(fullLine);
      includedSkills += items.length;
      continue;
    }
    const fitted: string[] = [];
    for (const item of items) {
      const next = [...fitted, escapeXml(item.name)];
      const candidateLine = `  <category name="${catEsc}">${next.join(", ")}</category>`;
      const omitted = entries.length - (includedSkills + next.length);
      if (measure(candidateLine, omitted).length <= maxChars) {
        fitted.push(escapeXml(item.name));
      } else {
        break;
      }
    }
    if (fitted.length > 0) {
      lines.push(
        `  <category name="${catEsc}">${fitted.join(", ")}</category>`,
      );
      includedSkills += fitted.length;
    }
    truncated = true;
    break;
  }

  const omitted = entries.length - includedSkills;
  if (omitted > 0) {
    truncated = true;
    const notice = `  <truncated omitted="${omitted}"/>`;
    if (measure(notice).length <= maxChars) lines.push(notice);
  }
  lines.push(close);
  let xml = lines.join("\n");
  if (xml.length > maxChars) {
    xml = `${open}\n${close}`.slice(0, maxChars);
    includedSkills = 0;
    truncated = entries.length > 0;
  }
  return { xml, includedSkills, truncated };
}
