import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BACKGROUND_AGENT_SLUG_REGEX,
  BANNED_SUBPROCESS_ENV_VARS,
  BackgroundAgentManifestSchema,
  BUILTIN_BACKGROUND_AGENT_MANIFESTS,
  getBuiltinBackgroundAgentManifest,
  HERMES_PROFILE_REGEX,
  HermesProfileSchema,
  listBuiltinBackgroundAgentManifests,
  parseOrAdaptBackgroundAgentManifest,
} from "./index";

const REGISTRY_DIR = new URL("./registry/", import.meta.url).pathname;
const REGISTRY_JSON = new URL("./registry.json", import.meta.url).pathname;
const MARKS_DIR = new URL("../marks/", import.meta.url).pathname;

const EXPECTED_BUILTIN_IDS = [
  "claude-code",
  "antigravity",
  "codex",
  "pi",
  "hermes",
  "openclaw",
  "opencode",
  "gemini-cli",
  "goose",
  "cursor-cli",
  "factory-droid",
] as const;

describe("shared/background-agents OSS 1-file registry", () => {
  test("ships and validates all 11 built-in 1-file manifests", async () => {
    const dirs = (await readdir(REGISTRY_DIR, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect(dirs).toEqual([...EXPECTED_BUILTIN_IDS].sort());
    expect(BUILTIN_BACKGROUND_AGENT_MANIFESTS).toHaveLength(
      EXPECTED_BUILTIN_IDS.length,
    );

    const seenIds = new Set<string>();
    for (const dir of dirs) {
      const filePath = join(REGISTRY_DIR, dir, "agent.json");
      expect(existsSync(filePath)).toBe(true);
      const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
      const parsed = BackgroundAgentManifestSchema.parse(raw);

      expect(parsed.id).toBe(dir);
      expect(BACKGROUND_AGENT_SLUG_REGEX.test(parsed.id)).toBe(true);
      expect(seenIds.has(parsed.id)).toBe(false);
      seenIds.add(parsed.id);

      expect(getBuiltinBackgroundAgentManifest(parsed.id)).toEqual(parsed);
    }
  });

  test("compiled registry.json matches every 1-file manifest verbatim", async () => {
    const compiled = JSON.parse(await readFile(REGISTRY_JSON, "utf8")) as {
      schemaVersion: number;
      agents: unknown[];
    };
    expect(compiled.schemaVersion).toBe(1);
    expect(compiled.agents).toEqual([...listBuiltinBackgroundAgentManifests()]);
  });

  test("every non-null mark resolves to an existing SVG in shared/marks/", () => {
    for (const manifest of BUILTIN_BACKGROUND_AGENT_MANIFESTS) {
      if (manifest.mark !== null) {
        const markPath = join(MARKS_DIR, `${manifest.mark}.svg`);
        expect(existsSync(markPath)).toBe(true);
      }
    }
  });

  test("enforces ToS policy on every manifest supporting consumer_oauth", () => {
    for (const manifest of BUILTIN_BACKGROUND_AGENT_MANIFESTS) {
      if (manifest.supportedAuthModes.includes("consumer_oauth")) {
        expect(manifest.tosPolicy.allowConsumerOAuthInTeam).toBe(false);
        expect(manifest.tosPolicy.notice?.trim().length).toBeGreaterThan(10);
      }
    }
  });

  test("blocks banned server secrets from every manifest envAllowlist", () => {
    const bannedUpper = new Set<string>(
      BANNED_SUBPROCESS_ENV_VARS.map((name) => name.toUpperCase()),
    );
    for (const manifest of BUILTIN_BACKGROUND_AGENT_MANIFESTS) {
      const allowlist = manifest.local?.spawn.envAllowlist ?? [];
      for (const envVar of allowlist) {
        expect(bannedUpper.has(envVar.toUpperCase())).toBe(false);
      }
    }

    // Schema must reject banned secrets even if a community PR attempts to add one.
    const claude = structuredClone(
      getBuiltinBackgroundAgentManifest("claude-code")!,
    );
    claude.local!.spawn.envAllowlist.push("DATABASE_URL");
    const badDb = BackgroundAgentManifestSchema.safeParse(claude);
    expect(badDb.success).toBe(false);

    const claude2 = structuredClone(
      getBuiltinBackgroundAgentManifest("claude-code")!,
    );
    claude2.local!.spawn.envAllowlist.push("KEY_ENCRYPTION_KEY");
    expect(BackgroundAgentManifestSchema.safeParse(claude2).success).toBe(
      false,
    );

    const claude3 = structuredClone(
      getBuiltinBackgroundAgentManifest("claude-code")!,
    );
    claude3.local!.spawn.envAllowlist.push("BETTER_AUTH_SECRET");
    expect(BackgroundAgentManifestSchema.safeParse(claude3).success).toBe(
      false,
    );

    const claude4 = structuredClone(
      getBuiltinBackgroundAgentManifest("claude-code")!,
    );
    claude4.local!.spawn.envAllowlist.push("AGENT_TOOL_TOKEN");
    expect(BackgroundAgentManifestSchema.safeParse(claude4).success).toBe(
      false,
    );
  });

  test("rejects consumer_oauth manifests missing tosPolicy.notice or enabling team pooling", () => {
    const badNotice = structuredClone(
      getBuiltinBackgroundAgentManifest("antigravity")!,
    );
    delete badNotice.tosPolicy.notice;
    expect(BackgroundAgentManifestSchema.safeParse(badNotice).success).toBe(
      false,
    );

    const badTeam = structuredClone(
      getBuiltinBackgroundAgentManifest("claude-code")!,
    );
    badTeam.tosPolicy.allowConsumerOAuthInTeam = true;
    expect(BackgroundAgentManifestSchema.safeParse(badTeam).success).toBe(
      false,
    );
  });

  test("validates slug and Hermes profile regexes strictly", () => {
    expect(BACKGROUND_AGENT_SLUG_REGEX.test("claude-code")).toBe(true);
    expect(BACKGROUND_AGENT_SLUG_REGEX.test("agent-01")).toBe(true);
    expect(BACKGROUND_AGENT_SLUG_REGEX.test("Bad_Slug")).toBe(false);
    expect(BACKGROUND_AGENT_SLUG_REGEX.test("../escape")).toBe(false);

    expect(HERMES_PROFILE_REGEX.test("work.prod_1-east")).toBe(true);
    expect(HERMES_PROFILE_REGEX.test("a".repeat(64))).toBe(true);
    expect(HERMES_PROFILE_REGEX.test("a".repeat(65))).toBe(false);
    expect(HERMES_PROFILE_REGEX.test("foo/bar")).toBe(false);
    expect(HERMES_PROFILE_REGEX.test("")).toBe(false);
    expect(HERMES_PROFILE_REGEX.test("bad space")).toBe(false);
    expect(HermesProfileSchema.safeParse("work.prod_1-east").success).toBe(
      true,
    );
    expect(HermesProfileSchema.safeParse("..").success).toBe(false);
    expect(HermesProfileSchema.safeParse(".").success).toBe(false);
    expect(HermesProfileSchema.safeParse("foo/bar").success).toBe(false);
  });

  test("adapts raw upstream ACP Registry entries with zero translation", () => {
    const upstreamAcp = {
      id: "community-acp-coder",
      name: "Community ACP Coder",
      version: "1.2.3",
      description:
        "An external ACP-compliant coding agent from the upstream registry.",
      repository: "https://github.com/example/community-acp-coder",
      license: "MIT",
      distribution: {
        npx: {
          package: "@example/community-acp-coder@1.2.3",
          args: ["--stdio"],
        },
      },
    };

    const parsed = parseOrAdaptBackgroundAgentManifest(upstreamAcp);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.adaptedFromAcp).toBe(true);
      expect(parsed.manifest.id).toBe("community-acp-coder");
      expect(parsed.manifest.driver).toBe("acp_stdio");
      expect(parsed.manifest.distribution?.npx?.package).toBe(
        "@example/community-acp-coder@1.2.3",
      );
    }
  });

  test("openclaw callback snippet explicitly sets streamable-http transport", () => {
    const openclaw = getBuiltinBackgroundAgentManifest("openclaw");
    expect(openclaw?.remote?.callbackSnippetTemplate?.template).toContain(
      '"transport": "streamable-http"',
    );
  });
});
