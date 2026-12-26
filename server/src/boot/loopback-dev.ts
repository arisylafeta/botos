import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  bindHostOf,
  isProduction,
  optional,
  publicUrlSetting,
} from "./config-env";
import type { Environment, LoopbackDevInfo } from "./config-types";

const ANSI_YELLOW = "\x1b[33m";
const ANSI_BOLD = "\x1b[1m";
const ANSI_RESET = "\x1b[0m";

const LLM_KEY_ENV_VARS = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "XAI_API_KEY",
  "AWS_ACCESS_KEY_ID",
] as const;

const LOOPBACK_BIND_HOSTS = new Set(["127.0.0.1", "::1", "[::1]"]);

export function isStrictLoopbackBindHost(host: string): boolean {
  return LOOPBACK_BIND_HOSTS.has(host.trim().toLowerCase());
}

export function hasConfiguredLlmKey(environment: Environment): boolean {
  return LLM_KEY_ENV_VARS.some(
    (name) => optional(environment, name) !== undefined,
  );
}

function hasAnyIdentityEnv(environment: Environment): boolean {
  return Boolean(
    optional(environment, "GOOGLE_OAUTH_CLIENT_ID") ||
      optional(environment, "GOOGLE_OAUTH_CLIENT_SECRET") ||
      optional(environment, "MICROSOFT_OAUTH_CLIENT_ID") ||
      optional(environment, "MICROSOFT_OAUTH_CLIENT_SECRET") ||
      optional(environment, "OKTA_OAUTH_CLIENT_ID") ||
      optional(environment, "OKTA_OAUTH_CLIENT_SECRET") ||
      optional(environment, "BETTER_AUTH_SECRET") ||
      optional(environment, "BETTER_AUTH_URL") ||
      optional(environment, "SUPABOTS_ORGANIZATION_AUTH_URL"),
  );
}

/**
 * Ensures a `0600` 32-byte base64 dev key exists at `<stateDir>/dev.key`.
 * Never uses a static checked-in key; generates a unique local key once and locks permissions to 0600.
 */
export function ensureLoopbackDevKey(stateDir: string): {
  readonly key: string;
  readonly devKeyPath: string;
  readonly created: boolean;
} {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const devKeyPath = join(stateDir, "dev.key");
  if (existsSync(devKeyPath)) {
    const existing = readFileSync(devKeyPath, "utf8").trim();
    const decoded = Buffer.from(existing, "base64");
    if (decoded.byteLength === 32 && decoded.toString("base64") === existing) {
      chmodSync(devKeyPath, 0o600);
      return { key: existing, devKeyPath, created: false };
    }
  }
  const key = randomBytes(32).toString("base64");
  writeFileSync(devKeyPath, `${key}\n`, { encoding: "utf8", mode: 0o600 });
  chmodSync(devKeyPath, 0o600);
  return { key, devKeyPath, created: true };
}

export function formatLoopbackDevBanner(info: {
  readonly bindHost: string;
  readonly devKeyPath: string;
  readonly tenantPackageDirectory: string;
  readonly demoLlmFallback: boolean;
}): string {
  const lines = [
    "======================================================================",
    "  SUPABOTS 0-ENV LOOPBACK DEV MODE (LOCAL MACHINE ONLY)",
    `  Bind host : ${info.bindHost} (strict loopback — non-loopback fails closed)`,
    `  Dev key   : ${info.devKeyPath} (0600 auto-minted)`,
    `  Defaults  : ${info.tenantPackageDirectory}`,
    `  LLM mode  : ${info.demoLlmFallback ? "faux demo fallback (set OPENAI_API_KEY / ANTHROPIC_API_KEY for live models)" : "configured provider key"}`,
    "  Not for production. Set DATABASE_URL, KEY_ENCRYPTION_KEY & OAuth to deploy.",
    "======================================================================",
  ];
  return `${ANSI_YELLOW}${ANSI_BOLD}${lines.join("\n")}${ANSI_RESET}`;
}

export type LoopbackResolution =
  | {
      readonly kind: "loopback-dev";
      readonly info: LoopbackDevInfo;
      readonly keyEncryptionKey: string;
      readonly databaseUrl: string;
      readonly tenantPackageDirectory: string;
    }
  | {
      readonly kind: "standard";
      readonly bindHost: string;
    };

/**
 * Enforces the Loopback-Dev vs. Network/Prod Iron Wall.
 *
 * - Strict loopback dev (`NODE_ENV !== "production"`, bind host `127.0.0.1` or `::1`,
 *   `SUPABOTS_PUBLIC_URL` unset, `SUPABOTS_EDITION !== "team"`, not in container, no OAuth/secrets)
 *   auto-mints `0600` `.supabots/dev.key`, selects `defaults/personal`, and enables `faux` LLM fallback.
 * - Any non-loopback bind (`0.0.0.0`, LAN IP), `NODE_ENV=production`, `SUPABOTS_EDITION=team`, or
 *   `SUPABOTS_PUBLIC_URL` set without required secrets FAILS CLOSED with `[WHAT] — [WHY] — Fix: <cmd>`.
 */
export function resolveLoopbackOrFailClosed(
  environment: Environment,
  options: { readonly stateDir?: string; readonly silentBanner?: boolean } = {},
): LoopbackResolution {
  const bindHost = bindHostOf(environment);
  const prod = isProduction(environment);
  const publicUrl = publicUrlSetting(environment);
  const rawEdition = optional(environment, "SUPABOTS_EDITION")?.toLowerCase();
  const inContainer = optional(environment, "SUPABOTS_IN_CONTAINER") === "true";
  const hasKey = optional(environment, "KEY_ENCRYPTION_KEY") !== undefined;
  const hasDb = optional(environment, "DATABASE_URL") !== undefined;
  const explicitSingleUserOff =
    optional(environment, "SUPABOTS_SINGLE_USER") === "false";
  const strictlyLoopback = isStrictLoopbackBindHost(bindHost);

  // If operator configured both required core secrets, defer to standard strict validation.
  if (hasKey && hasDb) {
    return { kind: "standard", bindHost };
  }

  // Missing required secrets: check whether strict 0-env loopback dev is allowed.
  const missingSecrets = [
    ...(!hasDb ? ["DATABASE_URL"] : []),
    ...(!hasKey ? ["KEY_ENCRYPTION_KEY"] : []),
  ];

  if (prod) {
    throw new Error(
      `[Production boot missing required secrets: ${missingSecrets.join(", ")}] — NODE_ENV=production forbids 0-env loopback dev and fails closed — Fix: export KEY_ENCRYPTION_KEY="$(openssl rand -base64 32)" DATABASE_URL="postgres://..." and configure OAuth (or SUPABOTS_SINGLE_USER=true on a private network).`,
    );
  }
  if (!strictlyLoopback) {
    throw new Error(
      `[Non-loopback bind host "${bindHost}" missing required secrets: ${missingSecrets.join(", ")}] — 0-env loopback dev only permits 127.0.0.1 or ::1; binding "${bindHost}" exposes the server beyond this machine — Fix: bind SUPABOTS_HOST=127.0.0.1 for local dev, or set KEY_ENCRYPTION_KEY="$(openssl rand -base64 32)", DATABASE_URL, and an identity provider.`,
    );
  }
  if (publicUrl) {
    throw new Error(
      `[Public deployment (${publicUrl}) missing required secrets: ${missingSecrets.join(", ")}] — Setting SUPABOTS_PUBLIC_URL disables 0-env loopback dev and fails closed — Fix: unset SUPABOTS_PUBLIC_URL for loopback dev, or set KEY_ENCRYPTION_KEY="$(openssl rand -base64 32)", DATABASE_URL, and OAuth credentials.`,
    );
  }
  if (rawEdition === "team") {
    throw new Error(
      `[Team edition boot missing required secrets: ${missingSecrets.join(", ")}] — SUPABOTS_EDITION=team requires explicit secrets and identity configuration — Fix: set KEY_ENCRYPTION_KEY="$(openssl rand -base64 32)", DATABASE_URL, and GOOGLE_OAUTH_*/MICROSOFT_OAUTH_*/OKTA_OAUTH_* with BETTER_AUTH_SECRET and BETTER_AUTH_URL.`,
    );
  }
  if (inContainer) {
    throw new Error(
      `[Container boot missing required secrets: ${missingSecrets.join(", ")}] — SUPABOTS_IN_CONTAINER=true receives traffic over container networking, disabling 0-env loopback dev — Fix: pass KEY_ENCRYPTION_KEY="$(openssl rand -base64 32)" and DATABASE_URL to the container.`,
    );
  }
  if (hasAnyIdentityEnv(environment) || explicitSingleUserOff) {
    // Let standard config loaders emit the exact missing-variable / auth error.
    return { kind: "standard", bindHost };
  }

  const stateDir = options.stateDir ?? resolve(process.cwd(), ".supabots");
  const { key, devKeyPath } = ensureLoopbackDevKey(stateDir);
  const tenantPackageDirectory =
    optional(environment, "TENANT_PACKAGE_DIR") ?? "defaults/personal";
  const demoLlmFallback = !hasConfiguredLlmKey(environment);
  const banner = formatLoopbackDevBanner({
    bindHost,
    devKeyPath,
    tenantPackageDirectory,
    demoLlmFallback,
  });
  if (!options.silentBanner) {
    console.warn(banner);
  }

  return {
    kind: "loopback-dev",
    keyEncryptionKey: key,
    databaseUrl:
      optional(environment, "DATABASE_URL") ??
      "postgres://supabots:supabots@127.0.0.1:5432/supabots",
    tenantPackageDirectory,
    info: {
      enabled: true,
      bindHost,
      devKeyPath,
      demoLlmFallback,
      demoProvider: demoLlmFallback ? "faux" : null,
      banner,
    },
  };
}
