import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  BackgroundAgentDriverId,
  DriverConnectionContext,
  DriverStartInput,
} from "../../../src/background-agents/drivers/types";

export interface TestStartInputOverrides
  extends Omit<Partial<DriverStartInput>, "callbacks"> {
  callbacks?: Partial<DriverStartInput["callbacks"]>;
}

/**
 * Builds a complete `DriverStartInput` fixture with deterministic callback URLs
 * and credentials. Caller overrides are shallow-merged (with `callbacks` merged deeply).
 */
export function createTestStartInput(
  overrides: TestStartInputOverrides = {},
  baseOrigin = "http://127.0.0.1:8787",
): DriverStartInput {
  const sessionId = overrides.sessionId ?? "bgs_test_1";
  const { callbacks: callbackOverrides, ...rest } = overrides;
  const origin = baseOrigin.replace(/\/+$/, "");

  return {
    sessionId,
    runId: "bgr_test_1",
    idempotencyKey: `idem_${sessionId}`,
    prompt: "Investigate and fix the failing test",
    permissionMode: "worktree_auto",
    callbacks: {
      mcpSessionUrl: `${origin}/api/background-agents/mcp/${sessionId}`,
      webhookUrl: `${origin}/api/background-agents/callbacks/${sessionId}`,
      claudeHookBaseUrl: `${origin}/api/background-agents/hooks/claude/${sessionId}`,
      ephemeralToken: `tok_${sessionId}`,
      runAssertion: `assert_${sessionId}`,
      ...callbackOverrides,
    },
    signal: new AbortController().signal,
    ...rest,
  };
}

/**
 * Builds a complete `DriverConnectionContext` fixture for any driver id.
 */
export function createTestDriverContext(
  driver: BackgroundAgentDriverId,
  overrides: Partial<DriverConnectionContext> = {},
): DriverConnectionContext {
  const isRemote =
    driver === "acp_remote" ||
    driver === "a2a_http" ||
    driver === "hermes_gateway" ||
    driver === "openclaw_gateway" ||
    driver === "http_async";
  const slug = `test-${driver.replaceAll("_", "-")}`;

  return {
    connectionId: `conn_${driver}_1`,
    slug,
    name: `Test ${driver}`,
    driver,
    executionLocality: isRemote ? "remote_http" : "local_host",
    authMode: isRemote ? "service_token" : "consumer_oauth",
    ...overrides,
  };
}

/**
 * Polls `predicate` until it returns a truthy value or throws after `timeoutMs`.
 */
export async function waitForCondition<T>(
  predicate: () => T | undefined | false,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) return val;
    await Bun.sleep(15);
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

export interface TempEnvScope {
  set(vars: Record<string, string | undefined>): void;
  restore(): void;
}

/**
 * Scoped `process.env` mutator that snapshots original values and restores them cleanly
 * in `afterEach`.
 */
export function createTempEnvScope(): TempEnvScope {
  const saved = new Map<string, string | undefined>();
  return {
    set(vars) {
      for (const [key, value] of Object.entries(vars)) {
        if (!saved.has(key)) {
          saved.set(key, process.env[key]);
        }
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    },
    restore() {
      for (const [key, value] of saved) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
      saved.clear();
    },
  };
}

export interface WorkspaceFixture {
  tempDir: string;
  allowedDir: string;
  outsideDir: string;
  escapeSymlink: string;
  cleanup(): void;
}

/**
 * Creates isolated `tempDir`, `allowedDir`, `outsideDir`, and a symlink inside `allowedDir`
 * pointing to `outsideDir` for testing fail-closed realpath workspace confinement.
 */
export function createWorkspaceFixture(prefix: string): WorkspaceFixture {
  const tempDir = mkdtempSync(join(tmpdir(), `${prefix}-tmp-`));
  const allowedDir = mkdtempSync(join(tmpdir(), `${prefix}-allowed-`));
  const outsideDir = mkdtempSync(join(tmpdir(), `${prefix}-outside-`));
  const escapeSymlink = join(allowedDir, "escape-link");
  symlinkSync(outsideDir, escapeSymlink);

  return {
    tempDir,
    allowedDir,
    outsideDir,
    escapeSymlink,
    cleanup() {
      rmSync(tempDir, { recursive: true, force: true });
      rmSync(allowedDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    },
  };
}
