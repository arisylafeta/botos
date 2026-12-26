#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export type RegistryKind = "tools" | "cards" | "providers" | "agents";

export interface RegistryTarget {
  readonly kind: RegistryKind;
  readonly glob: string;
  readonly barrelPath: string;
  readonly validateManifest: (filePath: string) => Promise<void>;
}

export interface SyncResult {
  readonly ok: boolean;
  readonly checked: number;
  readonly written: readonly string[];
  readonly drifted: readonly string[];
  readonly errors: readonly string[];
}

type TsKind = Exclude<RegistryKind, "agents">;
const ROOT = path.resolve(import.meta.dir, "..");
const BANNER = "// GENERATED FILE — DO NOT EDIT. Run: bun run sync:registries";
const SPECS: Record<TsKind, readonly [string, string, string, string]> = {
  tools: [
    "server/src/tools/**/*.tool.ts",
    "server/src/tools/registry.generated.ts",
    "REGISTERED_TOOLS",
    "name",
  ],
  cards: [
    "shared/action-cards/archetypes/**/*.card.ts",
    "shared/action-cards/registry.generated.ts",
    "REGISTERED_ACTION_CARDS",
    "kind",
  ],
  providers: [
    "server/src/runtime/providers/**/*.provider.ts",
    "server/src/runtime/providers/registry.generated.ts",
    "REGISTERED_PROVIDERS",
    "id",
  ],
};

const posix = (p: string) => p.split(path.sep).join("/");

function checkTs(k: TsKind, rel: string, src: string, seen: Set<string>) {
  if (/\bregistry\.register\s*\(/.test(src))
    throw new Error(`[Side-effect in ${rel}] — Fix: export default manifest`);
  if (k === "tools" && /\b(?:z\.toJSONSchema|Type\.Object)\s*\(/.test(src))
    throw new Error(`[Manual schema in ${rel}] — Fix: use z.object().strict()`);
  if (!/\bexport\s+default\b/.test(src))
    throw new Error(`[Missing default export in ${rel}] — Fix: export default`);
  const objs = src.match(/\bz\.object\s*\(/g)?.length ?? 0;
  const stricts = src.match(/\.strict\s*\(/g)?.length ?? 0;
  if (objs > stricts)
    throw new Error(`[Non-strict schema in ${rel}] — Fix: chain .strict()`);
  const f = SPECS[k][3];
  const id = new RegExp(`\\b${f}\\s*:\\s*["']([^"']+)["']`).exec(src)?.[1];
  if (!id) throw new Error(`[Missing ${f} in ${rel}] — Fix: set ${f}`);
  if (seen.has(id))
    throw new Error(`[Duplicate ${k} "${id}" in ${rel}] — Fix: rename ${f}`);
  seen.add(id);
}

function scan(root: string, pattern: string): string[] {
  const base = pattern.split("*")[0]?.replace(/\/$/, "") ?? "";
  if (base && !existsSync(path.join(root, base))) return [];
  const skip = /\.(?:test|spec|generated)\.ts$/;
  return [...new Bun.Glob(pattern).scanSync({ cwd: root, onlyFiles: true })]
    .map(posix)
    .filter((p) => !p.includes("/node_modules/") && !skip.test(p))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function render(k: TsKind, barrel: string, files: readonly string[]): string {
  const dir = path.dirname(barrel);
  const imps = files.map((f, i) => {
    const r = posix(path.relative(dir, f)).replace(/\.tsx?$/, "");
    return `import item${i} from "${r.startsWith(".") ? r : `./${r}`}";`;
  });
  const names = files.map((_, i) => `item${i}`);
  const one = `export const ${SPECS[k][2]} = [${names.join(", ")}] as const;`;
  const exp =
    one.length <= 80
      ? [one]
      : [
          `export const ${SPECS[k][2]} = [`,
          ...names.map((n) => `  ${n},`),
          "] as const;",
        ];
  return [BANNER, "", ...imps, "", ...exp, ""].join("\n");
}

export function createRegistryTargets(root: string): readonly RegistryTarget[] {
  const tsKinds: readonly TsKind[] = ["tools", "cards", "providers"];
  return [
    ...tsKinds.map((kind): RegistryTarget => {
      const seen = new Set<string>();
      const [glob, barrelPath] = SPECS[kind];
      return {
        kind,
        glob,
        barrelPath,
        validateManifest: async (abs) => {
          const rel = posix(path.relative(root, abs));
          checkTs(kind, rel, readFileSync(abs, "utf8"), seen);
        },
      };
    }),
    {
      kind: "agents",
      glob: "shared/background-agents/registry/*/agent.json",
      barrelPath: "shared/background-agents/registry/index.ts",
      validateManifest: async (abs) => {
        const raw: unknown = JSON.parse(readFileSync(abs, "utf8"));
        if (!raw || typeof raw !== "object" || !("id" in raw))
          throw new Error(`[Invalid agent ${abs}] — Fix: set id`);
      },
    },
  ];
}

export async function syncRegistries(
  opts: { readonly rootDir?: string; readonly check?: boolean } = {},
): Promise<SyncResult> {
  const root = path.resolve(opts.rootDir ?? ROOT);
  const check = opts.check ?? false;
  const written: string[] = [];
  const drifted: string[] = [];
  const errors: string[] = [];
  let checked = 0;

  for (const t of createRegistryTargets(root)) {
    if (t.kind === "agents") {
      const bg = path.join(root, "scripts/build-background-agents-registry.ts");
      if (!existsSync(bg)) continue;
      const cmd = [process.execPath, "run", bg, ...(check ? ["--check"] : [])];
      const p = Bun.spawnSync({
        cmd,
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
      });
      checked += scan(root, t.glob).length;
      if (p.exitCode !== 0) {
        const msg = p.stderr.toString().trim() || p.stdout.toString().trim();
        drifted.push(t.barrelPath);
        errors.push(`[Agents drift] — ${msg} — Fix: bun run sync:registries`);
      } else if (!check) written.push(t.barrelPath);
      continue;
    }
    const matches = scan(root, t.glob);
    const abs = path.join(root, t.barrelPath);
    for (const rel of matches) {
      checked++;
      await t.validateManifest(path.join(root, rel));
    }
    if (!matches.length) {
      if (existsSync(abs)) {
        drifted.push(t.barrelPath);
        errors.push(`[Stale ${t.barrelPath}] — Fix: remove barrel`);
      }
      continue;
    }
    const exp = render(t.kind, t.barrelPath, matches);
    const act = existsSync(abs) ? readFileSync(abs, "utf8") : null;
    if (check && act !== exp) {
      drifted.push(t.barrelPath);
      errors.push(`[Drift: ${t.barrelPath}] — Fix: bun run sync:registries`);
    } else if (!check && act !== exp) {
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, exp, "utf8");
      written.push(t.barrelPath);
    }
  }
  return { ok: !errors.length, checked, written, drifted, errors };
}

if (import.meta.main) {
  const a = process.argv.slice(2);
  const check = a.includes("--check");
  const idx = a.indexOf("--root");
  const r = await syncRegistries({
    rootDir: idx >= 0 ? a[idx + 1] : ROOT,
    check,
  });
  if (!r.ok) {
    for (const e of r.errors) console.error(e);
    process.exit(1);
  }
  const summary = check
    ? `Registries clean (${r.checked}).`
    : `Registries synced (${r.checked}, ${r.written.length} updated).`;
  console.log(summary);
}
