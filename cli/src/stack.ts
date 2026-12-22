import { existsSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "./args.js";
import { DEFAULT_PORT, localUrl, parsePort } from "./config.js";
import { readEnvFile } from "./env-file.js";
import type { Runtime } from "./runtime.js";

export const DEPLOYMENT_PATH = "/api/v2/organizations/default/deployment";

export interface Stack {
  home: string;
  envPath: string;
  composePath: string;
  env: Record<string, string>;
  port: number;
  /** Where this machine reaches the server: always the loopback port. */
  localUrl: string;
  /** Where a person opens BotOS: the domain when there is one. */
  url: string;
}

export function stackPaths(home: string) {
  return {
    envPath: join(home, ".env"),
    composePath: join(home, "compose.yaml"),
    caddyfilePath: join(home, "Caddyfile"),
  };
}

export function loadStack(home: string): Stack {
  const { envPath, composePath } = stackPaths(home);
  const env = readEnvFile(envPath);
  let port = DEFAULT_PORT;
  try {
    port = parsePort(env.SUPABOTS_HTTP_PORT);
  } catch {
    // doctor reports a bad port; everything else falls back to the default.
  }
  const domain = env.SUPABOTS_DOMAIN?.trim();
  return {
    home,
    envPath,
    composePath,
    env,
    port,
    localUrl: localUrl(port),
    url: domain ? `https://${domain}` : localUrl(port),
  };
}

export function requireStack(home: string): Stack {
  const stack = loadStack(home);
  if (!existsSync(stack.composePath) || !existsSync(stack.envPath)) {
    throw new CliError(
      `No BotOS setup in ${home}. Run \`botos setup\` first (or pass --home / set SUPABOTS_HOME).`,
    );
  }
  return stack;
}

export function composeArgs(
  stack: Pick<Stack, "home" | "composePath">,
  ...rest: string[]
) {
  return [
    "compose",
    "--project-directory",
    stack.home,
    "-f",
    stack.composePath,
    ...rest,
  ];
}

export async function compose(
  runtime: Runtime,
  stack: Stack,
  ...rest: string[]
): Promise<void> {
  const code = await runtime.runInherit("docker", composeArgs(stack, ...rest), {
    cwd: stack.home,
  });
  if (code !== 0) {
    throw new CliError(
      `docker compose ${rest.join(" ")} failed (exit ${code})`,
      code,
    );
  }
}

export async function probe(
  runtime: Runtime,
  url: string,
  timeoutMs = 5000,
): Promise<{ ok: boolean; status?: number; body?: unknown; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await runtime.fetch(url, { signal: controller.signal });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // not JSON; keep the text
    }
    return { ok: response.ok, status: response.status, body };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Waits for `/health` to answer 200. The image's first start runs migrations, so allow minutes. */
export async function waitForHealth(
  runtime: Runtime,
  stack: Stack,
  timeoutSeconds: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  while (Date.now() < deadline) {
    const result = await probe(runtime, `${stack.localUrl}/health`, 3000);
    if (result.ok) return true;
    await runtime.sleep(2000);
  }
  return false;
}

export interface ServiceState {
  service: string;
  state: string;
  health: string;
}

/** `docker compose ps --format json` prints one object per line on newer Compose, an array on older. */
export function parseComposePs(stdout: string): ServiceState[] {
  const trimmed = stdout.trim();
  if (trimmed === "") return [];
  const rows: Record<string, unknown>[] = [];
  if (trimmed.startsWith("[")) {
    rows.push(...(JSON.parse(trimmed) as Record<string, unknown>[]));
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.trim()) rows.push(JSON.parse(line) as Record<string, unknown>);
    }
  }
  return rows.map((row) => ({
    service: String(row.Service ?? row.Name ?? ""),
    state: String(row.State ?? "").toLowerCase(),
    health: String(row.Health ?? "").toLowerCase(),
  }));
}

export async function serviceStates(
  runtime: Runtime,
  stack: Stack,
): Promise<ServiceState[] | undefined> {
  const result = await runtime.run(
    "docker",
    composeArgs(stack, "ps", "--all", "--format", "json"),
    {
      cwd: stack.home,
    },
  );
  if (result.code !== 0) return undefined;
  try {
    return parseComposePs(result.stdout);
  } catch {
    return undefined;
  }
}

/** One line about the deployment route's answer, for `status` and `doctor`. */
export function summarizeDeployment(body: unknown): string {
  if (!body || typeof body !== "object") return "unexpected response";
  const d = body as Record<string, unknown>;
  const parts = [`edition ${String(d.edition ?? "?")}`];
  if (Array.isArray(d.authProviders)) {
    parts.push(
      d.authProviders.length
        ? `sign-in: ${d.authProviders.join(", ")}`
        : "sign-in: none (single user)",
    );
  }
  if (typeof d.builtInBots === "boolean")
    parts.push(`built-in Bots: ${d.builtInBots ? "yes" : "no"}`);
  if (typeof d.botComputers === "boolean")
    parts.push(`computers: ${d.botComputers ? "yes" : "no"}`);
  return parts.join(", ");
}
