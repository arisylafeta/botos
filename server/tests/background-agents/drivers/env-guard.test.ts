import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BANNED_SERVER_ENV_VARS,
  BANNED_SUBPROCESS_ENV_VARS,
  buildSafeChildEnv,
  isBannedServerEnvVar,
  resolveConfinedWorkspace,
  resolveDriverWorkspace,
  SUBPROCESS_RUNTIME_CALLBACK_ENV_VARS,
  WorkspaceConfinementError,
} from "../../../src/background-agents/drivers/env-guard";

describe("env-guard: buildSafeChildEnv", () => {
  test("never inherits process secrets or arbitrary unallowlisted vars", () => {
    const fakeSourceEnv: Record<string, string> = {
      PATH: "/usr/bin:/bin",
      HOME: "/home/tester",
      DATABASE_URL: "postgres://super-secret",
      KEY_ENCRYPTION_KEY: "0xdeadbeef",
      BETTER_AUTH_SECRET: "auth-secret-123",
      AGENT_TOOL_TOKEN: "tool-token-456",
      DESKTOP_HOST_TOKEN: "desktop-secret",
      OPENBOT_INTERNAL_CUSTOM: "internal-secret",
      UNLISTED_VENDOR_SECRET: "should-not-pass",
      ALLOWED_CUSTOM_VAR: "allowed-value",
    };

    const env = buildSafeChildEnv(
      [
        "ALLOWED_CUSTOM_VAR",
        "DATABASE_URL",
        "KEY_ENCRYPTION_KEY",
        "BETTER_AUTH_SECRET",
        "AGENT_TOOL_TOKEN",
        "database_url",
      ],
      {
        SUPABOTS_CALLBACK_URL: "http://127.0.0.1:3000/mcp",
        DATABASE_URL: "attempt-via-extras",
        KEY_ENCRYPTION_KEY: "attempt-via-extras",
        BETTER_AUTH_SECRET: "attempt-via-extras",
        AGENT_TOOL_TOKEN: "attempt-via-extras",
      },
      "api_key",
      fakeSourceEnv,
    );

    expect(env.PATH).toBe("/usr/bin:/bin");
    expect(env.HOME).toBe("/home/tester");
    expect(env.ALLOWED_CUSTOM_VAR).toBe("allowed-value");
    expect(env.SUPABOTS_CALLBACK_URL).toBe("http://127.0.0.1:3000/mcp");

    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.database_url).toBeUndefined();
    expect(env.KEY_ENCRYPTION_KEY).toBeUndefined();
    expect(env.BETTER_AUTH_SECRET).toBeUndefined();
    expect(env.AGENT_TOOL_TOKEN).toBeUndefined();
    expect(env.DESKTOP_HOST_TOKEN).toBeUndefined();
    expect(env.OPENBOT_INTERNAL_CUSTOM).toBeUndefined();
    expect(env.UNLISTED_VENDOR_SECRET).toBeUndefined();

    for (const banned of BANNED_SERVER_ENV_VARS) {
      expect(isBannedServerEnvVar(banned)).toBe(true);
      expect(env[banned]).toBeUndefined();
    }
  });

  test("explicitly strips ANTHROPIC_API_KEY when authMode === 'consumer_oauth'", () => {
    const fakeSourceEnv: Record<string, string> = {
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: "sk-ant-from-env",
      OPENAI_API_KEY: "sk-openai-ok",
    };

    const oauthEnv = buildSafeChildEnv(
      ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"],
      {
        ANTHROPIC_API_KEY: "sk-ant-from-extras",
        anthropic_api_key: "sk-ant-lowercase",
      },
      "consumer_oauth",
      fakeSourceEnv,
    );

    expect(oauthEnv.ANTHROPIC_API_KEY).toBeUndefined();
    expect(oauthEnv.anthropic_api_key).toBeUndefined();
    expect(oauthEnv.OPENAI_API_KEY).toBe("sk-openai-ok");

    const apiKeyEnv = buildSafeChildEnv(
      ["ANTHROPIC_API_KEY"],
      undefined,
      "api_key",
      fakeSourceEnv,
    );
    expect(apiKeyEnv.ANTHROPIC_API_KEY).toBe("sk-ant-from-env");
  });

  test("enforces canonical shared banned vars/prefixes/suffixes while allowing ephemeral callback vars and extraBlockedKeys", () => {
    const fakeSourceEnv: Record<string, string> = {
      PATH: "/usr/bin",
      POSTGRES_PASSWORD: "pg-secret-password",
      DESKTOP_HOST_TOKEN: "desktop-secret-token",
      REDIS_URL: "redis://secret",
      STRIPE_SECRET_KEY: "sk_live_secret",
      CUSTOM_SIGNING_SECRET: "sig-secret",
      custom_master_key: "lower-master-key",
      OPENAI_API_KEY: "sk-openai-strip-me",
      openai_api_key: "sk-openai-lower",
      SAFE_CUSTOM_VAR: "ok-123",
    };

    const extras: Record<string, string> = {
      POSTGRES_PASSWORD: "attempt-via-extras",
      DESKTOP_HOST_TOKEN: "attempt-via-extras",
      OPENAI_API_KEY: "attempt-via-extras",
    };
    for (const callbackVar of SUBPROCESS_RUNTIME_CALLBACK_ENV_VARS) {
      extras[callbackVar] = `ephemeral-${callbackVar}`;
    }

    const env = buildSafeChildEnv(
      Object.keys(fakeSourceEnv),
      extras,
      "consumer_oauth",
      fakeSourceEnv,
      ["OPENAI_API_KEY"],
    );

    expect(env.SAFE_CUSTOM_VAR).toBe("ok-123");
    expect(env.POSTGRES_PASSWORD).toBeUndefined();
    expect(env.DESKTOP_HOST_TOKEN).toBeUndefined();
    expect(env.REDIS_URL).toBeUndefined();
    expect(env.STRIPE_SECRET_KEY).toBeUndefined();
    expect(env.CUSTOM_SIGNING_SECRET).toBeUndefined();
    expect(env.custom_master_key).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.openai_api_key).toBeUndefined();

    for (const callbackVar of SUBPROCESS_RUNTIME_CALLBACK_ENV_VARS) {
      expect(env[callbackVar]).toBe(`ephemeral-${callbackVar}`);
    }
    expect(BANNED_SERVER_ENV_VARS.size).toBe(BANNED_SUBPROCESS_ENV_VARS.length);
  });
});

describe("env-guard: realpathSync workspace confinement", () => {
  let tmpRoot: string;
  let allowedDir: string;
  let nestedDir: string;
  let siblingEvilDir: string;
  let outsideDir: string;

  beforeEach(() => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), "bg-env-guard-"));
    allowedDir = path.join(tmpRoot, "workspace");
    nestedDir = path.join(allowedDir, "sub", "repo");
    siblingEvilDir = path.join(tmpRoot, "workspace-evil");
    outsideDir = path.join(tmpRoot, "outside-secret");

    mkdirSync(nestedDir, { recursive: true });
    mkdirSync(siblingEvilDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("allows root and nested paths inside allowedWorkspaces", () => {
    const rootResolved = resolveConfinedWorkspace(allowedDir, [allowedDir]);
    expect(rootResolved).toEndWith("workspace");

    const nestedResolved = resolveConfinedWorkspace(nestedDir, [allowedDir]);
    expect(nestedResolved).toStartWith(rootResolved);
  });

  test("rejects '..' traversal, prefix sibling collision, and symlink escapes", () => {
    const traversal = path.join(nestedDir, "..", "..", "..", "outside-secret");
    expect(() => resolveConfinedWorkspace(traversal, [allowedDir])).toThrow(
      WorkspaceConfinementError,
    );

    // Classic prefix collision: /tmp/.../workspace-evil starts with /tmp/.../workspace
    expect(() =>
      resolveConfinedWorkspace(siblingEvilDir, [allowedDir]),
    ).toThrow(WorkspaceConfinementError);

    // Symlink inside allowed workspace pointing to outside secret directory
    const escapeLink = path.join(allowedDir, "escape-link");
    symlinkSync(outsideDir, escapeLink);
    expect(() => resolveConfinedWorkspace(escapeLink, [allowedDir])).toThrow(
      WorkspaceConfinementError,
    );
  });

  test("rejects empty allowlist, NUL bytes, non-directories, and non-existent paths", () => {
    expect(() => resolveConfinedWorkspace(allowedDir, [])).toThrow(
      WorkspaceConfinementError,
    );
    expect(() =>
      resolveConfinedWorkspace(`${allowedDir}\0evil`, [allowedDir]),
    ).toThrow(WorkspaceConfinementError);
    expect(() =>
      resolveConfinedWorkspace(path.join(allowedDir, "does-not-exist"), [
        allowedDir,
      ]),
    ).toThrow(WorkspaceConfinementError);

    const regularFile = path.join(allowedDir, "not-a-directory.txt");
    writeFileSync(regularFile, "hello", "utf8");
    expect(() => resolveConfinedWorkspace(regularFile, [allowedDir])).toThrow(
      WorkspaceConfinementError,
    );
  });

  test("resolveDriverWorkspace fails closed when requested cwd has no allowlist", () => {
    expect(resolveDriverWorkspace(undefined, null)).toBeUndefined();
    expect(() => resolveDriverWorkspace(nestedDir, { command: "agy" })).toThrow(
      WorkspaceConfinementError,
    );
    expect(() =>
      resolveDriverWorkspace(nestedDir, { allowedWorkspaces: [] }),
    ).toThrow(WorkspaceConfinementError);

    const ok = resolveDriverWorkspace(nestedDir, {
      allowedWorkspaces: [allowedDir],
    });
    expect(ok).toEndWith(path.join("workspace", "sub", "repo"));
  });
});
