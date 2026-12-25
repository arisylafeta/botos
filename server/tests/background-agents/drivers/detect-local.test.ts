import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { BUILTIN_BACKGROUND_AGENT_MANIFESTS } from "@openbot/shared/background-agents";
import {
  detectLocalBackgroundAgents,
  LOCAL_AGENT_TARGETS,
} from "../../../src/background-agents/drivers/detect-local";

function writeExecutable(
  dir: string,
  name: string,
  scriptBody: string,
): string {
  const full = path.join(dir, name);
  writeFileSync(full, `#!/usr/bin/env bash\n${scriptBody}\n`, "utf8");
  chmodSync(full, 0o755);
  return full;
}

describe("detectLocalBackgroundAgents", () => {
  let tmpRoot: string;
  let binDir: string;
  let homeDir: string;

  beforeEach(() => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), "bg-detect-local-"));
    binDir = path.join(tmpRoot, "bin");
    homeDir = path.join(tmpRoot, "home");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(homeDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("detects all 10 supported CLIs, probes versions & auth safely, and NEVER leaks secrets", async () => {
    const leakedEnvLog = path.join(tmpRoot, "leaked-env.txt");

    // 1. agy: authenticated (and echoes a sensitive-looking token that MUST NOT appear in output)
    writeExecutable(
      binDir,
      "agy",
      `if [ "$1" = "--version" ]; then echo "agy 1.5.30"; exit 0; fi
if [ "$1" = "login" ] && [ "$2" = "--status" ]; then
  echo "DATABASE_URL=$DATABASE_URL KEY_ENCRYPTION_KEY=$KEY_ENCRYPTION_KEY POSTGRES_PASSWORD=$POSTGRES_PASSWORD DESKTOP_HOST_TOKEN=$DESKTOP_HOST_TOKEN" > "${leakedEnvLog}"
  echo "Signed in as user@example.com token=SECRET_AGY_TOKEN_DO_NOT_LEAK"
  exit 0
fi`,
    );

    // 2. claude: auth status --json returning loggedIn: true + fake secret token
    writeExecutable(
      binDir,
      "claude",
      `if [ "$1" = "--version" ]; then echo "2.1.330 (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  echo '{"loggedIn":true,"accessToken":"SECRET_CLAUDE_TOKEN_DO_NOT_LEAK"}'
  exit 0
fi`,
    );

    // 3. codex: not logged in -> needs_auth
    writeExecutable(
      binDir,
      "codex",
      `if [ "$1" = "--version" ]; then echo "codex-cli 0.180.0"; exit 0; fi
if [ "$1" = "login" ] && [ "$2" = "status" ]; then
  echo "Not logged in"
  exit 0
fi`,
    );

    // 4. pi: ready via ~/.pi/agent/auth.json file existence (never read!)
    writeExecutable(binDir, "pi", `echo "pi 1.4.2"`);
    mkdirSync(path.join(homeDir, ".pi", "agent"), { recursive: true });
    writeFileSync(
      path.join(homeDir, ".pi", "agent", "auth.json"),
      JSON.stringify({
        anthropic: { key: "SECRET_PI_FILE_TOKEN_DO_NOT_LEAK" },
      }),
    );

    // 5. opencode: ready via ~/.local/share/opencode/opencode.db existence
    writeExecutable(binDir, "opencode", `echo "opencode 1.17.13"`);
    mkdirSync(path.join(homeDir, ".local", "share", "opencode"), {
      recursive: true,
    });
    writeFileSync(
      path.join(homeDir, ".local", "share", "opencode", "opencode.db"),
      "sqlite-placeholder",
    );

    // 6. gemini: ready via GEMINI_API_KEY env var
    writeExecutable(binDir, "gemini", `echo "0.24.0"`);

    // 7. hermes: needs_auth (no ~/.hermes/.env and no provider keys in env)
    writeExecutable(binDir, "hermes", `echo "hermes 0.8.1"`);

    // 8. goose: ready via ~/.config/goose/config.yaml
    writeExecutable(binDir, "goose", `echo "goose 1.2.0"`);
    mkdirSync(path.join(homeDir, ".config", "goose"), { recursive: true });
    writeFileSync(
      path.join(homeDir, ".config", "goose", "config.yaml"),
      "provider: openai\n",
    );

    // 9. agent (Cursor CLI): ready via `agent status` exit 0
    writeExecutable(
      binDir,
      "agent",
      `if [ "$1" = "--version" ]; then echo "agent 0.5.4"; exit 0; fi
echo "Authenticated"
exit 0`,
    );

    // 10. droid (Factory Droid): ready via FACTORY_API_KEY env var
    writeExecutable(binDir, "droid", `echo "droid 3.1.0"`);

    // 11. openclaw: derived automatically from BUILTIN_BACKGROUND_AGENT_MANIFESTS
    writeExecutable(binDir, "openclaw", `echo "openclaw 2026.12.0"`);
    mkdirSync(path.join(homeDir, ".openclaw"), { recursive: true });
    writeFileSync(
      path.join(homeDir, ".openclaw", "openclaw.json"),
      JSON.stringify({ gateway: { port: 18789 } }),
    );

    const results = await detectLocalBackgroundAgents({
      env: {
        PATH: `${binDir}:/usr/bin:/bin`,
        HOME: homeDir,
        GEMINI_API_KEY: "SECRET_GEMINI_ENV_DO_NOT_LEAK",
        FACTORY_API_KEY: "SECRET_FACTORY_ENV_DO_NOT_LEAK",
        DATABASE_URL: "postgres://super-secret-db",
        KEY_ENCRYPTION_KEY: "super-secret-enc-key",
        BETTER_AUTH_SECRET: "super-secret-better-auth",
        AGENT_TOOL_TOKEN: "super-secret-tool-token",
        POSTGRES_PASSWORD: "super-secret-pg-password",
        DESKTOP_HOST_TOKEN: "super-secret-desktop-token",
      },
      homeDir,
      includeFallbackPaths: false,
      timeoutMs: 2_000,
    });

    const expectedManifestIds = BUILTIN_BACKGROUND_AGENT_MANIFESTS.filter((m) =>
      Boolean(m.local),
    ).map((m) => m.id);
    expect(LOCAL_AGENT_TARGETS.map((t) => t.id)).toEqual(expectedManifestIds);
    expect(results).toHaveLength(LOCAL_AGENT_TARGETS.length);
    const byId = new Map(results.map((r) => [r.id, r]));

    expect(byId.get("antigravity")).toMatchObject({
      installed: true,
      binary: "agy",
      version: "1.5.30",
      authStatus: "ready",
      authSource: "cli_status",
    });
    expect(byId.get("claude-code")).toMatchObject({
      installed: true,
      binary: "claude",
      version: "2.1.330",
      authStatus: "ready",
      authSource: "cli_status",
    });
    expect(byId.get("codex")).toMatchObject({
      installed: true,
      binary: "codex",
      version: "0.180.0",
      authStatus: "needs_auth",
    });
    expect(byId.get("codex")?.loginHint).toContain("codex login");
    expect(byId.get("pi")).toMatchObject({
      installed: true,
      version: "1.4.2",
      authStatus: "ready",
      authSource: "config_file",
    });
    expect(byId.get("opencode")).toMatchObject({
      installed: true,
      version: "1.17.13",
      authStatus: "ready",
      authSource: "config_file",
    });
    expect(byId.get("gemini-cli")).toMatchObject({
      installed: true,
      version: "0.24.0",
      authStatus: "ready",
      authSource: "env_var",
    });
    expect(byId.get("hermes")).toMatchObject({
      installed: true,
      version: "0.8.1",
      authStatus: "needs_auth",
    });
    expect(byId.get("goose")).toMatchObject({
      installed: true,
      version: "1.2.0",
      authStatus: "ready",
      authSource: "config_file",
    });
    expect(byId.get("cursor-cli")).toMatchObject({
      installed: true,
      binary: "agent",
      version: "0.5.4",
      authStatus: "ready",
      authSource: "cli_status",
    });
    expect(byId.get("factory-droid")).toMatchObject({
      installed: true,
      version: "3.1.0",
      authStatus: "ready",
      authSource: "env_var",
    });
    expect(byId.get("openclaw")).toMatchObject({
      installed: true,
      binary: "openclaw",
      version: "2026.12.0",
      driver: "acp_stdio",
      nativeUpgradeDriver: "openclaw_gateway",
      authStatus: "ready",
      authSource: "config_file",
    });

    // CRITICAL SECURITY CHECK: Zero secrets anywhere in serialized detection output
    const serialized = JSON.stringify(results);
    expect(serialized).not.toContain("SECRET_AGY_TOKEN_DO_NOT_LEAK");
    expect(serialized).not.toContain("SECRET_CLAUDE_TOKEN_DO_NOT_LEAK");
    expect(serialized).not.toContain("SECRET_PI_FILE_TOKEN_DO_NOT_LEAK");
    expect(serialized).not.toContain("SECRET_GEMINI_ENV_DO_NOT_LEAK");
    expect(serialized).not.toContain("SECRET_FACTORY_ENV_DO_NOT_LEAK");
    expect(serialized).not.toContain("super-secret");

    // Verify server secrets were NEVER passed into probed subprocess env
    const envLog = await Bun.file(leakedEnvLog).text();
    expect(envLog.trim()).toBe(
      "DATABASE_URL= KEY_ENCRYPTION_KEY= POSTGRES_PASSWORD= DESKTOP_HOST_TOKEN=",
    );
  });

  test("handles missing binaries and kills hung probes within short timeout", async () => {
    writeExecutable(binDir, "agy", `sleep 10`);

    const start = Date.now();
    const results = await detectLocalBackgroundAgents({
      env: { PATH: `${binDir}:/usr/bin:/bin`, HOME: homeDir },
      homeDir,
      includeFallbackPaths: false,
      agentIds: ["antigravity", "claude-code"],
      timeoutMs: 200,
    });
    const elapsed = Date.now() - start;

    expect(elapsed).toBeLessThan(2_000);
    const agy = results.find((r) => r.id === "antigravity");
    const claude = results.find((r) => r.id === "claude-code");

    expect(agy?.installed).toBe(true);
    expect(agy?.version).toBeUndefined();
    expect(agy?.authStatus).toBe("needs_auth");

    expect(claude?.installed).toBe(false);
    expect(claude?.authStatus).toBe("unknown");
  });

  test("non-JSON non-zero `claude auth status --json` reports needs_auth even when stale credentials file exists", async () => {
    writeExecutable(
      binDir,
      "claude",
      `if [ "$1" = "--version" ]; then echo "2.1.330"; exit 0; fi
echo "Not logged in"
exit 1`,
    );
    mkdirSync(path.join(homeDir, ".claude"), { recursive: true });
    writeFileSync(
      path.join(homeDir, ".claude", ".credentials.json"),
      JSON.stringify({ expired: true }),
    );

    const results = await detectLocalBackgroundAgents({
      env: { PATH: `${binDir}:/usr/bin:/bin`, HOME: homeDir },
      homeDir,
      includeFallbackPaths: false,
      agentIds: ["claude-code"],
      timeoutMs: 2_000,
    });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: "claude-code",
      installed: true,
      version: "2.1.330",
      authStatus: "needs_auth",
      authSource: "none",
    });
  });
});
