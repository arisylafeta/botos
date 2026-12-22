import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { CliError } from "./args.js";
import {
  DEFAULT_OLLAMA_URL,
  hasSignIn,
  PROVIDERS,
  publicUrl,
  type Secrets,
  type SetupConfig,
} from "./config.js";

/** Parses the dotenv subset Compose and the server agree on: `KEY=value`, quotes, `#` comments. */
export function parseEnv(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(
      line,
    );
    if (!match) continue;
    const key = match[1] as string;
    let value = match[2] as string;
    if (value.startsWith("'")) {
      const end = value.indexOf("'", 1);
      value = end === -1 ? value.slice(1) : value.slice(1, end);
    } else if (value.startsWith('"')) {
      const end = value.indexOf('"', 1);
      value = (end === -1 ? value.slice(1) : value.slice(1, end)).replace(
        /\\n/g,
        "\n",
      );
    } else {
      const hash = value.search(/\s#/);
      if (hash !== -1) value = value.slice(0, hash);
      value = value.trim();
    }
    result[key] = value;
  }
  return result;
}

export function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  return parseEnv(readFileSync(path, "utf8"));
}

/**
 * Plain when safe, else single-quoted. Single quotes are literal in Compose's `.env`, which matters:
 * an unquoted or double-quoted `$` is interpolated.
 */
export function formatEnvValue(key: string, value: string): string {
  if (/[\r\n]/.test(value)) throw new CliError(`${key} must be a single line`);
  if (/^[A-Za-z0-9_\-.:/+=@,]*$/.test(value)) return value;
  if (value.includes("'"))
    throw new CliError(`${key} must not contain a single quote`);
  return `'${value}'`;
}

type Line = string | [key: string, value: string | undefined];

function serialize(lines: Line[]): string {
  return `${lines
    .map((line) => {
      if (typeof line === "string") return line;
      const [key, value] = line;
      return `${key}=${formatEnvValue(key, value ?? "")}`;
    })
    .join("\n")}\n`;
}

/** The `.env` a setup writes. Pure, so the tests can read every variant. */
export function renderEnv(
  config: SetupConfig,
  secrets: Secrets,
  now = new Date(),
): string {
  const spec = PROVIDERS[config.provider];
  const profiles = [
    config.domain ? "caddy" : undefined,
    config.withComputer ? "computer" : undefined,
  ]
    .filter(Boolean)
    .join(",");
  const lines: Line[] = [
    `# BotOS — written by \`botos setup\` on ${now.toISOString()}.`,
    "# Holds this deployment's secrets: keep it private (mode 600) and out of version control.",
    "# Re-running `botos setup` keeps the generated secrets below.",
    "",
    "# ── Stack ──",
    ["COMPOSE_PROJECT_NAME", "botos"],
    ["COMPOSE_PROFILES", profiles],
    ["SUPABOTS_IMAGE", config.image],
    ["SUPABOTS_COMPUTER_IMAGE", config.computerImage],
  ];
  if (config.source) lines.push(["SUPABOTS_SOURCE", config.source]);
  lines.push(["SUPABOTS_HTTP_PORT", String(config.port)]);
  if (config.domain) lines.push(["SUPABOTS_DOMAIN", config.domain]);

  lines.push(
    "",
    "# ── Generated secrets ──",
    ["POSTGRES_PASSWORD", secrets.POSTGRES_PASSWORD],
    ["KEY_ENCRYPTION_KEY", secrets.KEY_ENCRYPTION_KEY],
    "",
    "# ── Model provider ──",
    ["SUPABOTS_PROVIDER", spec.runtimeProvider],
  );
  if (config.model) lines.push(["SUPABOTS_MODEL", config.model]);
  if (spec.credentialKey) {
    if (config.credential) lines.push([spec.credentialKey, config.credential]);
    else
      lines.push(
        `# ${spec.credentialKey}=   <- add your key here, then run \`botos up\``,
      );
  } else {
    lines.push(["OLLAMA_BASE_URL", config.ollamaUrl ?? DEFAULT_OLLAMA_URL]);
  }

  lines.push("", "# ── Access ──");
  if (config.domain) {
    const url = publicUrl(config);
    lines.push(["SUPABOTS_PUBLIC_URL", url]);
    if (hasSignIn(config)) {
      lines.push(
        ["BETTER_AUTH_URL", url],
        ["BETTER_AUTH_SECRET", secrets.BETTER_AUTH_SECRET],
        ["GOOGLE_OAUTH_CLIENT_ID", config.googleClientId],
        ["GOOGLE_OAUTH_CLIENT_SECRET", config.googleClientSecret],
      );
    } else {
      lines.push(
        "# A public address needs a sign-in provider: BotOS refuses to start without one.",
        `# Create a Google OAuth client with redirect URI ${url}/api/auth/callback/google,`,
        "# fill in the two GOOGLE_OAUTH_* lines, uncomment all four, then run `botos up`.",
        `# BETTER_AUTH_URL=${url}`,
        `# BETTER_AUTH_SECRET=${secrets.BETTER_AUTH_SECRET}`,
        "# GOOGLE_OAUTH_CLIENT_ID=",
        "# GOOGLE_OAUTH_CLIENT_SECRET=",
      );
    }
  } else {
    lines.push(
      "# One administrator, no sign-in. Safe only because the port is bound to 127.0.0.1.",
      ["SUPABOTS_SINGLE_USER", "true"],
    );
  }

  lines.push("", "# ── Agent computer ──");
  if (config.withComputer) {
    lines.push(
      ["AGENT_COMPUTER_URL", "http://agent-computer:4100"],
      ["COMPUTER_TOKEN", secrets.COMPUTER_TOKEN],
    );
  } else {
    lines.push(
      "# Off. Run `botos setup --with-computer` to give Bots a browser and shell.",
    );
  }

  lines.push("", "# ── Privacy ──", ["COPILOTKIT_TELEMETRY_DISABLED", "true"]);
  return serialize(lines);
}

/** Writes atomically with mode 0600, and tightens an existing file that was looser. */
export function writePrivateFile(path: string, contents: string): void {
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, contents, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
  chmodSync(path, 0o600);
}
