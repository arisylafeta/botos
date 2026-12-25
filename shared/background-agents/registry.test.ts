import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BACKGROUND_AGENT_SLUG_REGEX,
  BANNED_SUBPROCESS_ENV_PREFIXES,
  BANNED_SUBPROCESS_ENV_SUFFIXES,
  BANNED_SUBPROCESS_ENV_VARS,
  BackgroundAgentLimitsConfigSchema,
  BackgroundAgentManifestSchema,
  BUILTIN_BACKGROUND_AGENT_MANIFESTS,
  getBackgroundAgentManifestJsonSchema,
  getBuiltinBackgroundAgentManifest,
  HERMES_PROFILE_REGEX,
  HermesProfileSchema,
  isBannedSubprocessEnvVar,
  listBuiltinBackgroundAgentManifests,
  parseOrAdaptBackgroundAgentManifest,
  RemoteHttpEndpointSpecSchema,
  SUBPROCESS_RUNTIME_CALLBACK_ENV_VARS,
} from "./index";

const REGISTRY_DIR = new URL("./registry/", import.meta.url).pathname;
const REGISTRY_JSON = new URL("./registry.json", import.meta.url).pathname;
const SCHEMA_JSON = new URL("./agent.schema.json", import.meta.url).pathname;
const MARKS_DIR = new URL("../marks/", import.meta.url).pathname;

const CORE_BUILTIN_IDS = [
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

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

describe("shared/background-agents OSS 1-file registry", () => {
  test("discovers and validates every 1-file manifest dynamically", async () => {
    const dirs = (await readdir(REGISTRY_DIR, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort(asciiCompare);

    expect(dirs.length).toBeGreaterThanOrEqual(CORE_BUILTIN_IDS.length);
    for (const coreId of CORE_BUILTIN_IDS) {
      expect(dirs).toContain(coreId);
    }

    expect(BUILTIN_BACKGROUND_AGENT_MANIFESTS.map((m) => m.id)).toEqual(dirs);

    const seenIds = new Set<string>();
    for (const dir of dirs) {
      const filePath = join(REGISTRY_DIR, dir, "agent.json");
      expect(existsSync(filePath)).toBe(true);
      const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
      const parsed = BackgroundAgentManifestSchema.parse(raw);

      expect(parsed.$schema).toBe("../../agent.schema.json");
      expect(parsed.id).toBe(dir);
      expect(BACKGROUND_AGENT_SLUG_REGEX.test(parsed.id)).toBe(true);
      expect(seenIds.has(parsed.id)).toBe(false);
      seenIds.add(parsed.id);

      expect(getBuiltinBackgroundAgentManifest(parsed.id)).toEqual(parsed);
    }
  });

  test("compiled registry.json and agent.schema.json match generated outputs", async () => {
    const compiled = JSON.parse(await readFile(REGISTRY_JSON, "utf8")) as {
      schemaVersion: number;
      agents: unknown[];
    };
    expect(compiled.schemaVersion).toBe(1);
    expect(compiled.agents).toEqual([...listBuiltinBackgroundAgentManifests()]);

    expect(existsSync(SCHEMA_JSON)).toBe(true);
    const diskSchema = JSON.parse(
      await readFile(SCHEMA_JSON, "utf8"),
    ) as Record<string, unknown>;
    expect(diskSchema.$schema).toBe(
      "https://json-schema.org/draft/2020-12/schema",
    );
    expect(diskSchema).toEqual(getBackgroundAgentManifestJsonSchema());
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

  test("manifest capabilities match driver implementations", () => {
    expect(
      getBuiltinBackgroundAgentManifest("claude-code")?.capabilities
        .nativeMidTurnSteer,
    ).toBe(false);
    expect(
      getBuiltinBackgroundAgentManifest("antigravity")?.capabilities
        .nativeMidTurnSteer,
    ).toBe(true);
    expect(
      getBuiltinBackgroundAgentManifest("openclaw")?.local?.detect.authCheck
        ?.loginHint,
    ).toBeTruthy();
  });

  test("blocks banned server secrets, prefixes, and suffixes case-insensitively", () => {
    for (const manifest of BUILTIN_BACKGROUND_AGENT_MANIFESTS) {
      const allowlist = manifest.local?.spawn.envAllowlist ?? [];
      for (const envVar of allowlist) {
        expect(isBannedSubprocessEnvVar(envVar)).toBe(false);
      }
    }

    for (const secret of BANNED_SUBPROCESS_ENV_VARS) {
      expect(isBannedSubprocessEnvVar(secret)).toBe(true);
      expect(isBannedSubprocessEnvVar(secret.toLowerCase())).toBe(true);
    }

    for (const prefix of BANNED_SUBPROCESS_ENV_PREFIXES) {
      expect(isBannedSubprocessEnvVar(`${prefix}CUSTOM_VALUE`)).toBe(true);
      expect(
        isBannedSubprocessEnvVar(`${prefix.toLowerCase()}custom_value`),
      ).toBe(true);
    }

    for (const suffix of BANNED_SUBPROCESS_ENV_SUFFIXES) {
      expect(isBannedSubprocessEnvVar(`CUSTOM${suffix}`)).toBe(true);
      expect(isBannedSubprocessEnvVar(`custom${suffix.toLowerCase()}`)).toBe(
        true,
      );
    }

    expect(isBannedSubprocessEnvVar("")).toBe(true);
    expect(isBannedSubprocessEnvVar("   ")).toBe(true);
    expect(isBannedSubprocessEnvVar("LEGACY_INTERNAL_TOKEN")).toBe(true);

    // Ephemeral per-run callback vars injected by drivers remain allowed.
    for (const runtimeVar of SUBPROCESS_RUNTIME_CALLBACK_ENV_VARS) {
      expect(isBannedSubprocessEnvVar(runtimeVar)).toBe(false);
    }

    // Standard model provider API keys and cloud region vars remain allowed.
    for (const safeVar of [
      "PATH",
      "HOME",
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "GEMINI_API_KEY",
      "AWS_REGION",
      "AWS_PROFILE",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "DBUS_SESSION_BUS_ADDRESS",
    ]) {
      expect(isBannedSubprocessEnvVar(safeVar)).toBe(false);
    }

    // Schema must reject banned secrets even if a community PR attempts to add one.
    for (const forbidden of [
      "DATABASE_URL",
      "database_url",
      "KEY_ENCRYPTION_KEY",
      "BETTER_AUTH_SECRET",
      "AGENT_TOOL_TOKEN",
      "REDIS_URL",
      "STRIPE_SECRET_KEY",
      "SUPABOTS_ENCRYPTION_KEY",
      "CUSTOM_SIGNING_SECRET",
    ]) {
      const claude = structuredClone(
        getBuiltinBackgroundAgentManifest("claude-code")!,
      );
      claude.local!.spawn.envAllowlist.push(forbidden);
      expect(BackgroundAgentManifestSchema.safeParse(claude).success).toBe(
        false,
      );
    }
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

  test("supports extended http_async endpoint verbs, output paths, and botGrantPolicies", () => {
    const parsedEndpoints = RemoteHttpEndpointSpecSchema.parse({
      createRun: {
        method: "PUT",
        path: "/v1/runs/{{runId}}",
        bodyTemplate: { prompt: "{{prompt}}" },
        runIdPath: "data.id",
        sessionIdPath: "data.session_id",
      },
      getRun: {
        method: "GET",
        path: "/v1/runs/{{externalRunId}}",
        statusPath: "data.status",
        statusMap: { done: "completed", failed: "failed" },
        outputPath: "data.output",
        errorPath: "data.error.message",
      },
      steerRun: {
        method: "PATCH",
        path: "/v1/runs/{{externalRunId}}",
        bodyTemplate: { instruction: "{{instruction}}" },
      },
      cancelRun: {
        method: "PATCH",
        path: "/v1/runs/{{externalRunId}}/cancel",
      },
    });
    expect(parsedEndpoints.createRun.sessionIdPath).toBe("data.session_id");
    expect(parsedEndpoints.getRun.outputPath).toBe("data.output");
    expect(parsedEndpoints.getRun.errorPath).toBe("data.error.message");

    const parsedLimits = BackgroundAgentLimitsConfigSchema.parse({
      botGrantPolicies: { bot_alpha: "auto", bot_beta: "ask" },
    });
    expect(parsedLimits.botGrantPolicies).toEqual({
      bot_alpha: "auto",
      bot_beta: "ask",
    });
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
