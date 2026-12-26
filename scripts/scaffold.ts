#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const SCAFFOLD_KINDS = [
  "tool",
  "agent",
  "card",
  "provider",
  "skill",
  "route",
] as const;

export type ScaffoldKind = (typeof SCAFFOLD_KINDS)[number];

export interface ScaffoldOptions {
  readonly kind: ScaffoldKind;
  readonly slug: string;
  readonly dryRun?: boolean;
  readonly force?: boolean;
  readonly rootDir?: string;
}

export interface ScaffoldedFile {
  readonly path: string;
  readonly content: string;
}

export interface ScaffoldResult {
  readonly kind: ScaffoldKind;
  readonly slug: string;
  readonly files: readonly ScaffoldedFile[];
  readonly nextCommand: string;
}

const DEFAULT_ROOT = path.resolve(import.meta.dir, "..");
const TEMPLATES_DIR = path.join(DEFAULT_ROOT, "templates");

const KEBAB_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SNAKE_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

function isScaffoldKind(value: string): value is ScaffoldKind {
  return (SCAFFOLD_KINDS as readonly string[]).includes(value);
}

function toWords(raw: string): string[] {
  return raw
    .split(/[-_/]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function toLabel(raw: string): string {
  return toWords(raw)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function toPascal(raw: string): string {
  return toWords(raw)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
}

function toCamel(raw: string): string {
  const pascal = toPascal(raw);
  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}

function toSnake(raw: string): string {
  return toWords(raw).join("_").toLowerCase();
}

function toKebab(raw: string): string {
  return toWords(raw).join("-").toLowerCase();
}

function renderTemplate(
  templateRelPath: string,
  vars: Readonly<Record<string, string>>,
): string {
  const abs = path.join(TEMPLATES_DIR, templateRelPath);
  if (!existsSync(abs)) {
    throw new Error(
      `[Missing template ${templateRelPath}] — Template directory is incomplete — Fix: restore templates/${templateRelPath}`,
    );
  }
  let text = readFileSync(abs, "utf8");
  for (const [key, value] of Object.entries(vars)) {
    text = text.replaceAll(`{{${key}}}`, value);
  }
  return text;
}

function assertSafeSlug(slug: string, kind: ScaffoldKind): void {
  if (
    !slug ||
    slug.includes("..") ||
    slug.startsWith("/") ||
    slug.includes("\\")
  ) {
    throw new Error(
      `[Invalid ${kind} slug "${slug}"] — Slugs cannot contain path traversal or leading slashes — Fix: pass a clean slug such as "my_${kind}" or "my-${kind}"`,
    );
  }
}

function planScaffold(
  kind: ScaffoldKind,
  rawSlug: string,
): { readonly files: readonly ScaffoldedFile[]; readonly nextCommand: string } {
  assertSafeSlug(rawSlug, kind);
  const parts = rawSlug.split("/").filter(Boolean);

  if (kind === "tool") {
    const toolset = parts.length === 2 ? (parts[0] ?? "general") : "general";
    const name = parts.length === 2 ? (parts[1] ?? "") : (parts[0] ?? "");
    if (parts.length > 2 || !KEBAB_RE.test(toolset) || !SNAKE_RE.test(name)) {
      throw new Error(
        `[Invalid tool slug "${rawSlug}"] — Expected "<toolset>/<snake_name>" or "<snake_name>" — Fix: run \`bun run scaffold tool board/list_open_decisions\``,
      );
    }
    const vars = {
      NAME: name,
      TOOLSET: toolset,
      LABEL: toLabel(name),
    };
    return {
      files: [
        {
          path: `server/src/tools/${toolset}/${name}.tool.ts`,
          content: renderTemplate("tool/tool.ts.tmpl", vars),
        },
        {
          path: `server/src/tools/${toolset}/${name}.tool.test.ts`,
          content: renderTemplate("tool/tool.test.ts.tmpl", vars),
        },
      ],
      nextCommand: `bun run sync:registries && bun test server/src/tools/${toolset}/${name}.tool.test.ts`,
    };
  }

  if (kind === "agent") {
    if (parts.length !== 1 || !KEBAB_RE.test(rawSlug)) {
      throw new Error(
        `[Invalid agent slug "${rawSlug}"] — Expected kebab-case slug — Fix: run \`bun run scaffold agent code-reviewer\``,
      );
    }
    const vars = { SLUG: rawSlug, LABEL: toLabel(rawSlug) };
    return {
      files: [
        {
          path: `shared/background-agents/registry/${rawSlug}/agent.json`,
          content: renderTemplate("agent/agent.json.tmpl", vars),
        },
      ],
      nextCommand:
        "bun run sync:registries && bun test shared/background-agents/",
    };
  }

  if (kind === "card") {
    const name = toSnake(rawSlug);
    if (parts.length !== 1 || !SNAKE_RE.test(name)) {
      throw new Error(
        `[Invalid card slug "${rawSlug}"] — Expected snake_case or kebab-case slug — Fix: run \`bun run scaffold card merge_request\``,
      );
    }
    const vars = { NAME: name, LABEL: toLabel(name) };
    return {
      files: [
        {
          path: `shared/action-cards/archetypes/${name}.card.ts`,
          content: renderTemplate("card/card.ts.tmpl", vars),
        },
        {
          path: `shared/action-cards/archetypes/${name}.card.test.ts`,
          content: renderTemplate("card/card.test.ts.tmpl", vars),
        },
      ],
      nextCommand: `bun run sync:registries && bun test shared/action-cards/archetypes/${name}.card.test.ts`,
    };
  }

  if (kind === "provider") {
    if (parts.length !== 1 || !KEBAB_RE.test(rawSlug)) {
      throw new Error(
        `[Invalid provider slug "${rawSlug}"] — Expected kebab-case slug — Fix: run \`bun run scaffold provider my-provider\``,
      );
    }
    const vars = {
      SLUG: rawSlug,
      LABEL: toLabel(rawSlug),
      ENV_KEY: toSnake(rawSlug).toUpperCase(),
    };
    return {
      files: [
        {
          path: `server/src/runtime/providers/${rawSlug}.provider.ts`,
          content: renderTemplate("provider/provider.ts.tmpl", vars),
        },
        {
          path: `server/src/runtime/providers/${rawSlug}.provider.test.ts`,
          content: renderTemplate("provider/provider.test.ts.tmpl", vars),
        },
      ],
      nextCommand: `bun run sync:registries && bun test server/src/runtime/providers/${rawSlug}.provider.test.ts`,
    };
  }

  if (kind === "skill") {
    const category = parts.length === 2 ? (parts[0] ?? "general") : "general";
    const slug = parts.length === 2 ? (parts[1] ?? "") : (parts[0] ?? "");
    if (parts.length > 2 || !KEBAB_RE.test(category) || !KEBAB_RE.test(slug)) {
      throw new Error(
        `[Invalid skill slug "${rawSlug}"] — Expected "<category>/<kebab-slug>" or "<kebab-slug>" — Fix: run \`bun run scaffold skill ops/release-checklist\``,
      );
    }
    const vars = { SLUG: slug, CATEGORY: category, LABEL: toLabel(slug) };
    return {
      files: [
        {
          path: `skills/${category}/${slug}/SKILL.md`,
          content: renderTemplate("skill/SKILL.md.tmpl", vars),
        },
      ],
      nextCommand: `cat skills/${category}/${slug}/SKILL.md`,
    };
  }

  // kind === "route"
  const slug = toKebab(rawSlug);
  if (parts.length !== 1 || !KEBAB_RE.test(slug)) {
    throw new Error(
      `[Invalid route slug "${rawSlug}"] — Expected kebab-case slug — Fix: run \`bun run scaffold route action-board\``,
    );
  }
  const vars = {
    SLUG: slug,
    PASCAL_NAME: toPascal(slug),
    CAMEL_NAME: toCamel(slug),
  };
  return {
    files: [
      {
        path: `server/src/transport/${slug}.routes.ts`,
        content: renderTemplate("route/routes.ts.tmpl", vars),
      },
      {
        path: `server/src/transport/${slug}.routes.test.ts`,
        content: renderTemplate("route/routes.test.ts.tmpl", vars),
      },
    ],
    nextCommand: `bun test server/src/transport/${slug}.routes.test.ts`,
  };
}

export function scaffold(options: ScaffoldOptions): ScaffoldResult {
  const rootDir = path.resolve(options.rootDir ?? DEFAULT_ROOT);
  const plan = planScaffold(options.kind, options.slug);

  if (!options.dryRun) {
    for (const file of plan.files) {
      const abs = path.join(rootDir, file.path);
      if (existsSync(abs) && !options.force) {
        throw new Error(
          `[Target already exists: ${file.path}] — Refusing to overwrite existing source file — Fix: pass --force or pick a new slug`,
        );
      }
    }
    for (const file of plan.files) {
      const abs = path.join(rootDir, file.path);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, file.content, "utf8");
    }
  }

  return {
    kind: options.kind,
    slug: options.slug,
    files: plan.files,
    nextCommand: plan.nextCommand,
  };
}

function printUsage(): void {
  console.log(
    [
      "Usage: bun run scaffold <kind> <slug> [--dry-run] [--force] [--root <dir>]",
      "",
      `Kinds: ${SCAFFOLD_KINDS.join(" | ")}`,
      "",
      "Examples:",
      "  bun run scaffold tool board/list_open_decisions",
      "  bun run scaffold agent code-reviewer",
      "  bun run scaffold card merge_request",
      "  bun run scaffold provider my-provider",
      "  bun run scaffold skill ops/release-checklist",
      "  bun run scaffold route action-board",
    ].join("\n"),
  );
}

function main(): number {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
    printUsage();
    return 0;
  }

  let dryRun = false;
  let force = false;
  let rootDir = DEFAULT_ROOT;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg) continue;
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--root") {
      const next = args[i + 1];
      if (!next) {
        console.error(
          "[Missing --root value] — Expected directory path — Fix: pass --root <dir>",
        );
        return 2;
      }
      rootDir = path.resolve(next);
      i++;
    } else if (arg.startsWith("--root=")) {
      rootDir = path.resolve(arg.slice("--root=".length));
    } else if (arg.startsWith("-")) {
      console.error(
        `[Unknown flag "${arg}"] — Unsupported scaffold option — Fix: run \`bun run scaffold --help\``,
      );
      return 2;
    } else {
      positional.push(arg);
    }
  }

  const [rawKind, slug] = positional;
  if (!rawKind || !slug || !isScaffoldKind(rawKind)) {
    console.error(
      `[Invalid scaffold arguments] — Expected <kind> <slug> where kind is one of: ${SCAFFOLD_KINDS.join(", ")} — Fix: run \`bun run scaffold --help\``,
    );
    return 2;
  }

  try {
    const startedAt = performance.now();
    const res = scaffold({ kind: rawKind, slug, dryRun, force, rootDir });
    const elapsedMs = Math.round(performance.now() - startedAt);
    const verb = dryRun ? "Would create" : "Created";
    console.log(
      `${verb} ${res.files.length} file(s) for ${res.kind} "${res.slug}" in ${elapsedMs} ms:`,
    );
    for (const file of res.files) {
      console.log(`  - ${file.path}`);
    }
    console.log(`Next: ${res.nextCommand}`);
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

if (import.meta.main) {
  process.exit(main());
}
