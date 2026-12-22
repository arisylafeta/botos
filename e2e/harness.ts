import { existsSync, readdirSync } from "node:fs";
import net from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { type LlmStubHandle, startLlmStub } from "./llm-stub";

const REPO_ROOT = join(import.meta.dir, "..");
const SERVER_DIR = join(REPO_ROOT, "server");
const APP_DIST_DIR = join(REPO_ROOT, "app", "dist");
const TENANT_PACKAGE_DIR = join(REPO_ROOT, "examples", "fintech");

// Deterministic 32-byte base64 encryption key solely for ephemeral E2E runs.
const E2E_KEY_ENCRYPTION_KEY = Buffer.from(
  "0123456789abcdef0123456789abcdef",
).toString("base64");

export interface E2EEnvironment {
  baseUrl: string;
  port: number;
  llmStub: LlmStubHandle;
  teardown: () => Promise<void>;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Could not allocate an ephemeral port."));
        return;
      }
      const { port } = address;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function sanitizedChildEnv(
  overrides: Record<string, string>,
): Record<string, string> {
  const blockedPrefixes = [
    "OPENAI_",
    "ANTHROPIC_",
    "GEMINI_",
    "GOOGLE_",
    "OPENROUTER_",
    "COMPOSIO_",
    "ARCADE_",
    "MICROSOFT_OAUTH_",
    "OKTA_OAUTH_",
    "BETTER_AUTH_",
    "CLAUDE_CODE_",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "http_proxy",
    "https_proxy",
    "NO_PROXY",
    "no_proxy",
  ];

  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (blockedPrefixes.some((prefix) => key.startsWith(prefix))) continue;
    clean[key] = value;
  }
  return { ...clean, ...overrides };
}

async function waitForServer(
  baseUrl: string,
  proc: ReturnType<typeof Bun.spawn>,
  logs: string[],
  timeoutMs = 45_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let exited = false;
  void proc.exited.then(() => {
    exited = true;
  });

  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(
        `BotOS server exited early with code ${proc.exitCode}.\nLogs:\n${logs.join("")}`,
      );
    }
    try {
      const response = await fetch(`${baseUrl}/api/me`, {
        signal: AbortSignal.timeout(1_500),
      });
      if (response.ok) return;
    } catch {
      // Server still booting.
    }
    await Bun.sleep(250);
  }

  throw new Error(
    `BotOS server did not become ready at ${baseUrl} within ${timeoutMs}ms.\nLogs:\n${logs.join("")}`,
  );
}

async function pumpStream(
  stream: ReadableStream<Uint8Array> | null,
  logs: string[],
  prefix: string,
): Promise<void> {
  if (!stream) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      logs.push(`[${prefix}] ${decoder.decode(value, { stream: true })}`);
      if (logs.length > 200) logs.shift();
    }
  } catch {
    // Process terminated.
  } finally {
    reader.releaseLock();
  }
}

/**
 * Resolves a Chromium binary cleanly across CI (exact Playwright version) and
 * local machines whose `~/.cache/ms-playwright` holds an adjacent revision.
 */
export function resolveChromiumExecutablePath(): string | undefined {
  const override = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();
  if (override) return override;

  try {
    const defaultPath = chromium.executablePath();
    if (defaultPath && existsSync(defaultPath)) return undefined;
  } catch {
    // Fall through to cache discovery.
  }

  const cacheDir = join(
    process.env.PLAYWRIGHT_BROWSERS_PATH?.trim() ||
      join(homedir(), ".cache", "ms-playwright"),
  );
  if (!existsSync(cacheDir)) return undefined;

  const entries = readdirSync(cacheDir).sort().reverse();
  for (const entry of entries) {
    if (entry.startsWith("chromium_headless_shell-")) {
      const candidate = join(
        cacheDir,
        entry,
        "chrome-headless-shell-linux64",
        "chrome-headless-shell",
      );
      if (existsSync(candidate)) return candidate;
    }
    if (entry.startsWith("chromium-")) {
      const candidate = join(cacheDir, entry, "chrome-linux64", "chrome");
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * Boots an ephemeral real BotOS server against `DATABASE_URL` (or `TEST_DATABASE_URL`),
 * serving the built `app/dist` bundle with a deterministic loopback LLM stub.
 */
export async function startE2EEnvironment(): Promise<E2EEnvironment> {
  const databaseUrl =
    process.env.DATABASE_URL?.trim() || process.env.TEST_DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL (or TEST_DATABASE_URL) must be set to run Tier 3 Playwright E2E tests.",
    );
  }

  if (!existsSync(join(APP_DIST_DIR, "index.html"))) {
    throw new Error(
      `Built frontend bundle missing at ${APP_DIST_DIR}/index.html. Run: bun run --filter supabots-avatars build && bun run --filter app build`,
    );
  }

  const llmStub = startLlmStub();
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const logs: string[] = [];

  const env = sanitizedChildEnv({
    DATABASE_URL: databaseUrl,
    PORT: String(port),
    APP_DIST_DIR,
    TENANT_PACKAGE_DIR,
    SUPABOTS_SINGLE_USER: "true",
    SUPABOTS_APP_URL: baseUrl,
    TRUSTED_ORIGINS: baseUrl,
    KEY_ENCRYPTION_KEY: E2E_KEY_ENCRYPTION_KEY,
    OPENAI_BASE_URL: `${llmStub.url}/v1`,
    OPENAI_API_KEY: "sk-e2e-stub",
    COPILOTKIT_OPENAI_API: "chat",
    SUPABOTS_OPENAI_API: "chat",
    SUPABOTS_PROVIDER: "openai",
    SUPABOTS_MODEL: "gpt-4o-mini",
    SUPABOTS_PROACTIVE_DEFAULTS: "false",
    SUPABOTS_MEMORY_SOURCE_DEFAULTS: "false",
    SUPABOTS_SELF_HOST_BANNER: "false",
  });

  const proc = Bun.spawn(["bun", "src/index.ts"], {
    cwd: SERVER_DIR,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });

  void pumpStream(proc.stdout, logs, "server:out");
  void pumpStream(proc.stderr, logs, "server:err");

  try {
    await waitForServer(baseUrl, proc, logs);
    // Announce gallery components so server-side headless execution authorizes showBarChart.
    const announceResponse = await fetch(
      `${baseUrl}/api/v2/organizations/default/components/announce`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          components: [
            {
              name: "showBarChart",
              title: "Bar chart",
              kind: "chart",
              description:
                "Show values as a bar chart comparing named categories.",
            },
          ],
        }),
      },
    );
    if (!announceResponse.ok) {
      throw new Error(
        `Failed to announce showBarChart component: HTTP ${announceResponse.status} ${await announceResponse.text()}`,
      );
    }
  } catch (error) {
    proc.kill("SIGTERM");
    await proc.exited.catch(() => {});
    llmStub.stop();
    throw error;
  }

  return {
    baseUrl,
    port,
    llmStub,
    async teardown() {
      proc.kill("SIGTERM");
      const exited = await Promise.race([
        proc.exited.then(() => true),
        Bun.sleep(5_000).then(() => false),
      ]);
      if (!exited) {
        proc.kill("SIGKILL");
        await proc.exited.catch(() => {});
      }
      llmStub.stop();
    },
  };
}
