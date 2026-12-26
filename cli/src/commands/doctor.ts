import { existsSync, statSync } from "node:fs";
import { CliError, type ParsedArgs } from "../args.js";
import {
  PROVIDERS,
  parsePort,
  readProviderCredential,
  resolveHome,
} from "../config.js";
import type { Runtime } from "../runtime.js";
import {
  DEPLOYMENT_PATH,
  loadStack,
  probe,
  type Stack,
  serviceStates,
  summarizeDeployment,
} from "../stack.js";
import { providerFromEnv } from "./setup.js";

export type CheckStatus = "ok" | "warn" | "fail";

export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
}

const REQUIRED_KEYS = [
  "POSTGRES_PASSWORD",
  "KEY_ENCRYPTION_KEY",
  "SUPABOTS_HTTP_PORT",
  "SUPABOTS_PROVIDER",
];

function envChecks(stack: Stack, runtime: Runtime): Check[] {
  const checks: Check[] = [];
  if (!existsSync(stack.envPath)) {
    checks.push({
      name: ".env",
      status: "fail",
      detail: `${stack.envPath} not found — run \`botos setup\``,
    });
    return checks;
  }
  checks.push({ name: ".env", status: "ok", detail: stack.envPath });

  if (runtime.platform !== "win32") {
    const mode = statSync(stack.envPath).mode & 0o777;
    checks.push(
      mode & 0o077
        ? {
            name: ".env permissions",
            status: "fail",
            detail: `mode ${mode.toString(8)} lets other users read your secrets — run: chmod 600 ${stack.envPath}`,
          }
        : {
            name: ".env permissions",
            status: "ok",
            detail: `mode ${mode.toString(8).padStart(3, "0")}`,
          },
    );
  }

  const env = stack.env;
  const missing = REQUIRED_KEYS.filter((key) => !env[key]?.trim());
  checks.push(
    missing.length
      ? {
          name: "required settings",
          status: "fail",
          detail: `missing ${missing.join(", ")}`,
        }
      : {
          name: "required settings",
          status: "ok",
          detail: REQUIRED_KEYS.join(", "),
        },
  );

  if (env.KEY_ENCRYPTION_KEY) {
    const bytes = Buffer.from(env.KEY_ENCRYPTION_KEY, "base64");
    if (bytes.length !== 32) {
      checks.push({
        name: "KEY_ENCRYPTION_KEY",
        status: "fail",
        detail: "must be a base64-encoded 32-byte key",
      });
    }
  }

  if (env.SUPABOTS_HTTP_PORT) {
    try {
      parsePort(env.SUPABOTS_HTTP_PORT);
    } catch (error) {
      checks.push({
        name: "SUPABOTS_HTTP_PORT",
        status: "fail",
        detail: (error as Error).message,
      });
    }
  }

  const provider = providerFromEnv(env);
  if (!provider) {
    checks.push({
      name: "model provider",
      status: "fail",
      detail: `SUPABOTS_PROVIDER "${env.SUPABOTS_PROVIDER ?? ""}" is not one botos sets up`,
    });
  } else {
    const spec = PROVIDERS[provider];
    if (spec.credentialKey) {
      const found = readProviderCredential(spec, env);
      checks.push(
        found
          ? {
              name: "model provider",
              status: "ok",
              detail: `${spec.label}, ${found.key} set`,
            }
          : {
              name: "model provider",
              status: "warn",
              detail: `${spec.credentialKey} is empty — Bots cannot answer until it is set in .env`,
            },
      );
    } else {
      checks.push({
        name: "model provider",
        status: "ok",
        detail: `Ollama at ${env.OLLAMA_BASE_URL ?? "(default)"}`,
      });
    }
  }

  if (env.SUPABOTS_DOMAIN) {
    const signIn = Boolean(
      env.GOOGLE_OAUTH_CLIENT_ID &&
        env.GOOGLE_OAUTH_CLIENT_SECRET &&
        env.BETTER_AUTH_SECRET,
    );
    checks.push(
      signIn
        ? {
            name: "sign-in",
            status: "ok",
            detail: `Google sign-in for https://${env.SUPABOTS_DOMAIN}`,
          }
        : {
            name: "sign-in",
            status: "fail",
            detail: `https://${env.SUPABOTS_DOMAIN} has no sign-in provider; BotOS will refuse to start. Fill in GOOGLE_OAUTH_* and BETTER_AUTH_* in .env`,
          },
    );
  } else if (env.SUPABOTS_SINGLE_USER === "true") {
    checks.push({
      name: "sign-in",
      status: "ok",
      detail: "single user on loopback, no sign-in",
    });
  }

  return checks;
}

export async function runDoctor(
  stack: Stack,
  runtime: Runtime,
): Promise<Check[]> {
  const checks: Check[] = [];

  const info = await runtime.run("docker", [
    "info",
    "--format",
    "{{.ServerVersion}}",
  ]);
  const dockerUp = info.code === 0;
  checks.push(
    dockerUp
      ? {
          name: "Docker daemon",
          status: "ok",
          detail: `Docker ${info.stdout.trim()}`,
        }
      : {
          name: "Docker daemon",
          status: "fail",
          detail:
            info.code === 127
              ? "docker is not installed — https://docs.docker.com/get-docker/"
              : `not reachable: ${(info.stderr || info.stdout).trim().split("\n")[0] ?? ""}`,
        },
  );

  const composeVersion = await runtime.run("docker", [
    "compose",
    "version",
    "--short",
  ]);
  const version = composeVersion.stdout.trim().replace(/^v/, "");
  checks.push(
    composeVersion.code === 0 && Number.parseInt(version, 10) >= 2
      ? { name: "Docker Compose", status: "ok", detail: `v${version}` }
      : {
          name: "Docker Compose",
          status: "fail",
          detail:
            composeVersion.code === 0
              ? `v${version} found, v2 or newer needed`
              : "Compose v2 plugin not found",
        },
  );

  checks.push(...envChecks(stack, runtime));

  if (!existsSync(stack.composePath)) {
    checks.push({
      name: "compose.yaml",
      status: "fail",
      detail: `${stack.composePath} not found — run \`botos setup\``,
    });
    return checks;
  }
  checks.push({
    name: "compose.yaml",
    status: "ok",
    detail: stack.composePath,
  });

  const states = dockerUp ? await serviceStates(runtime, stack) : undefined;
  const botos = states?.find(
    (s) => s.service === "botos" || s.service === "server",
  );
  const running = botos?.state === "running";

  if (!dockerUp || states === undefined) {
    checks.push({
      name: "containers",
      status: "warn",
      detail: "could not list containers",
    });
  } else if (!running) {
    const free = await runtime.isPortFree(stack.port);
    checks.push({
      name: "containers",
      status: "warn",
      detail: botos
        ? `botos is ${botos.state} — run \`botos up\``
        : "not started — run `botos up`",
    });
    checks.push(
      free
        ? { name: `port ${stack.port}`, status: "ok", detail: "free" }
        : {
            name: `port ${stack.port}`,
            status: "fail",
            detail:
              "in use by another program — pick another with `botos setup --port <n>`",
          },
    );
    // Nothing to probe while the server is not running; that is not a fault yet.
    return checks;
  } else {
    const unhealthy = states.filter(
      (s) => s.state !== "running" || s.health === "unhealthy",
    );
    checks.push(
      unhealthy.length
        ? {
            name: "containers",
            status: "fail",
            detail: unhealthy
              .map(
                (s) =>
                  `${s.service} ${s.state}${s.health ? `/${s.health}` : ""}`,
              )
              .join(", "),
          }
        : {
            name: "containers",
            status: "ok",
            detail: states
              .map((s) => `${s.service} ${s.health || s.state}`)
              .join(", "),
          },
    );
  }

  const health = await probe(runtime, `${stack.localUrl}/health`);
  checks.push(
    health.ok
      ? { name: "/health", status: "ok", detail: `200 from ${stack.localUrl}` }
      : {
          name: "/health",
          status: "fail",
          detail: `${health.status ?? health.error ?? "no answer"} from ${stack.localUrl}`,
        },
  );

  const deployment = await probe(
    runtime,
    `${stack.localUrl}${DEPLOYMENT_PATH}`,
  );
  checks.push(
    deployment.ok
      ? {
          name: "deployment",
          status: "ok",
          detail: summarizeDeployment(deployment.body),
        }
      : {
          name: "deployment",
          status: "fail",
          detail: `${DEPLOYMENT_PATH} answered ${deployment.status ?? deployment.error}`,
        },
  );

  return checks;
}

const ICON: Record<CheckStatus, string> = { ok: "✔", warn: "!", fail: "✖" };

export async function doctor(
  args: ParsedArgs,
  runtime: Runtime,
): Promise<void> {
  const stack = loadStack(resolveHome(args.values.home, runtime.env));
  runtime.out(`BotOS doctor — ${stack.home}\n`);
  const checks = await runDoctor(stack, runtime);
  for (const check of checks) {
    runtime.out(
      `${ICON[check.status]} ${check.name.padEnd(20)} ${check.detail}`,
    );
  }
  const failed = checks.filter((c) => c.status === "fail").length;
  const warned = checks.filter((c) => c.status === "warn").length;
  runtime.out("");
  if (failed)
    throw new CliError(`${failed} problem(s) found, ${warned} warning(s).`);
  runtime.out(
    warned ? `No problems, ${warned} warning(s).` : "All checks passed.",
  );
}
