import type { BrokerProvider } from "../plugins/access";
import type { Environment, HandoffCaps } from "./config-types";

const DEFAULT_PORT = 3001;
const PLACEHOLDER_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

export function optional(
  environment: Environment,
  name: string,
): string | undefined {
  const value = environment[name]?.trim();
  return value ? value : undefined;
}

export function required(environment: Environment, name: string): string {
  const value = optional(environment, name);
  if (!value) {
    throw new Error(
      `[Missing required environment variable ${name}] — Server cannot boot safely without ${name} — Fix: set ${name} in your environment or .env file.`,
    );
  }
  return value;
}

export function firstOf(
  environment: Environment,
  ...names: string[]
): string | undefined {
  for (const name of names) {
    const value = optional(environment, name);
    if (value !== undefined) return value;
  }
  return undefined;
}

export function commaSeparated(
  environment: Environment,
  name: string,
): string[] {
  return (optional(environment, name) ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function url(
  environment: Environment,
  name: string,
): string | undefined {
  const value = optional(environment, name);
  if (!value) return undefined;
  try {
    new URL(value);
  } catch {
    throw new Error(`${name} must be a valid URL`);
  }
  return value;
}

export function isProduction(environment: Environment): boolean {
  return optional(environment, "NODE_ENV") === "production";
}

export function publicUrlSetting(environment: Environment): string | undefined {
  return firstOf(environment, "SUPABOTS_PUBLIC_URL");
}

export function botosModel(environment: Environment): string | undefined {
  return optional(environment, "SUPABOTS_MODEL");
}

export function bindHostOf(environment: Environment): string {
  const raw = firstOf(
    environment,
    "SUPABOTS_BIND_HOST",
    "SUPABOTS_HOST",
    "HOST",
  );
  if (raw) return raw.toLowerCase();
  return optional(environment, "SUPABOTS_IN_CONTAINER") === "true"
    ? "0.0.0.0"
    : "127.0.0.1";
}

export function brokerProvider(
  environment: Environment,
): BrokerProvider | undefined {
  const raw = optional(environment, "SUPABOTS_BROKER_PROVIDER");
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower === "composio" || lower === "arcade") return lower;
  throw new Error('SUPABOTS_BROKER_PROVIDER must be "composio" or "arcade"');
}

export function keyEncryptionKey(environment: Environment): string {
  const value = required(environment, "KEY_ENCRYPTION_KEY");
  const decoded = Buffer.from(value, "base64");

  if (decoded.byteLength !== 32 || decoded.toString("base64") !== value) {
    throw new Error("KEY_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  }

  if (value === PLACEHOLDER_KEY) {
    if (isProduction(environment)) {
      throw new Error(
        "[KEY_ENCRYPTION_KEY is still the example key from .env.example] — The example key is public and forbidden in production — Fix: generate one with `openssl rand -base64 32`.",
      );
    }
    console.warn(
      "KEY_ENCRYPTION_KEY is the example key from .env.example, which is public. Fine locally. Generate a real one before deploying: openssl rand -base64 32",
    );
  }

  return value;
}

export function onOrOff(environment: Environment, name: string): boolean {
  const value = optional(environment, name);
  if (value === undefined || value === "off") return false;
  if (value === "on") return true;
  throw new Error(`${name} must be "on" or "off".`);
}

export function switchedOn(environment: Environment, name: string): boolean {
  const value = optional(environment, name);
  return value !== "false" && value !== "0";
}

export function durationMs(value: string): number {
  const match = /^(\d+)\s*(ms|s|m|h)?$/i.exec(value.trim());
  if (!match) {
    throw new Error(
      `"${value}" is not a duration. Write it as 30s, 30m, 2h, or a plain number of milliseconds.`,
    );
  }
  const amount = Number(match[1]);
  switch (match[2]?.toLowerCase()) {
    case "h":
      return amount * 3_600_000;
    case "m":
      return amount * 60_000;
    case "s":
      return amount * 1_000;
    default:
      return amount;
  }
}

export function handoffCaps(environment: Environment): HandoffCaps {
  const read = (name: string, fallback: number): number => {
    const raw = optional(environment, name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`${name} must be a whole number, 0 or greater.`);
    }
    return value;
  };
  return {
    maxDepth: read("BOT_HANDOFF_MAX_DEPTH", 1),
    maxPerRun: read("BOT_HANDOFF_MAX_PER_RUN", 3),
  };
}

export function serverPort(environment: Environment): number {
  const read = (name: string): number | undefined => {
    const raw = optional(environment, name);
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      throw new Error(`${name} must be a whole number between 1 and 65535`);
    }
    return value;
  };
  const botosPort = read("SUPABOTS_PORT");
  const port = read("PORT");
  const serverPortVal = read("SERVER_PORT");
  if (
    port !== undefined &&
    serverPortVal !== undefined &&
    port !== serverPortVal
  ) {
    throw new Error(
      `PORT (${port}) and SERVER_PORT (${serverPortVal}) disagree: set one or set both to the same value`,
    );
  }
  return botosPort ?? port ?? serverPortVal ?? DEFAULT_PORT;
}

export function accessibilityEnabled(environment: Environment): boolean {
  const off = optional(environment, "SUPABOTS_ACCESSIBILITY_DISABLED");
  return off !== "true" && off !== "1";
}

export function generativeUiEnabled(environment: Environment): boolean {
  const value = optional(environment, "SUPABOTS_GENERATIVE_UI");
  return value !== "false" && value !== "0";
}

export function selfHostBannerEnabled(environment: Environment): boolean {
  const value = optional(environment, "SUPABOTS_SELF_HOST_BANNER");
  return value !== "false" && value !== "0";
}

export function auditRetentionDays(
  environment: Environment,
): number | undefined {
  const raw = optional(environment, "AUDIT_RETENTION_DAYS");
  if (!raw) return undefined;
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1) {
    throw new Error(
      "AUDIT_RETENTION_DAYS must be a whole number of days, at least 1. Leave it unset to keep the audit trail forever.",
    );
  }
  return days;
}

export function agentStallTimeoutMs(environment: Environment): number {
  const raw = optional(environment, "AGENT_STALL_TIMEOUT_MS");
  if (!raw) return 0;
  const milliseconds = Number(raw);
  if (!Number.isInteger(milliseconds) || milliseconds < 0) {
    throw new Error(
      "AGENT_STALL_TIMEOUT_MS must be a whole number of milliseconds, or 0 to switch the watchdog off",
    );
  }
  return milliseconds;
}

export function recorderExtraExtensionIds(environment: Environment): string[] {
  const value = optional(environment, "SUPABOTS_RECORDER_EXTRA_EXTENSION_IDS");
  if (!value) return [];
  const ids = value.split(",").map((id) => id.trim());
  for (const id of ids) {
    if (!/^[a-p]{32}$/.test(id)) {
      throw new Error(
        `SUPABOTS_RECORDER_EXTRA_EXTENSION_IDS lists "${id}", which is not an extension id. An id is 32 letters from a to p; separate several with commas.`,
      );
    }
  }
  return ids;
}
