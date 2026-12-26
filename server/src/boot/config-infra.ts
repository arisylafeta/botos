import { randomBytes } from "node:crypto";
import { intelligenceApiKey } from "@openbot/shared/intelligence-key";
import { BROWSER_URL_ENV } from "@openbot/shared/openbot-browser";
import type { ActionPolicy } from "../computer/policy";
import { parseActionPolicy } from "../computer/policy-store";
import {
  commaSeparated,
  durationMs,
  isProduction,
  onOrOff,
  optional,
  publicUrlSetting,
  url,
} from "./config-env";
import {
  type AuthProviderId,
  type ComputerConfig,
  configuredAuthProviders,
  type DeploymentConfig,
  type Environment,
  type IntelligenceSettings,
  type RuntimeCapabilities,
} from "./config-types";

const EMBEDDED_SCHEMA_PATTERN = /^[a-z_][a-z0-9_]*$/;

const PROVIDER_VARIABLE: Record<AuthProviderId, string> = {
  google: "GOOGLE_OAUTH_CLIENT_ID",
  microsoft: "MICROSOFT_OAUTH_CLIENT_ID",
  okta: "OKTA_OAUTH_CLIENT_ID",
};

function proxiedClientSocketUrl(publicUrl?: string): string {
  if (!publicUrl) return "/ws/intelligence";
  const parsed = new URL(publicUrl);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = `${parsed.pathname.replace(/\/+$/, "")}/ws/intelligence`;
  return parsed.toString();
}

function embeddedThreadsSchema(environment: Environment): string {
  const schema =
    optional(environment, "INTELLIGENCE_SCHEMA") ?? "intelligence_lite";
  if (!EMBEDDED_SCHEMA_PATTERN.test(schema) || schema.length > 63) {
    throw new Error(
      "INTELLIGENCE_SCHEMA must be a lowercase identifier of at most 63 characters.",
    );
  }
  return schema;
}

function embeddedThreadsPort(environment: Environment): number {
  const raw =
    optional(environment, "THREADS_PORT") ??
    optional(environment, "INTELLIGENCE_EMBEDDED_PORT");
  if (raw === undefined) return 0;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("THREADS_PORT must be an integer from 0 to 65535.");
  }
  return port;
}

export function runtimeCapabilities(
  environment: Environment,
): RuntimeCapabilities {
  const settings = {
    apiUrl: url(environment, "INTELLIGENCE_API_URL"),
    gatewayWsUrl: url(environment, "INTELLIGENCE_GATEWAY_WS_URL"),
    apiKey: intelligenceApiKey(environment),
  };
  const browserGatewayWsUrl = url(
    environment,
    "INTELLIGENCE_BROWSER_GATEWAY_WS_URL",
  );
  const gatewayProxyRaw = optional(environment, "INTELLIGENCE_GATEWAY_PROXY");
  const gatewayProxy = onOrOff(environment, "INTELLIGENCE_GATEWAY_PROXY");
  if (gatewayProxy && browserGatewayWsUrl) {
    throw new Error(
      "INTELLIGENCE_GATEWAY_PROXY=on and INTELLIGENCE_BROWSER_GATEWAY_WS_URL both say where the browser reaches the Intelligence gateway. Set one of them.",
    );
  }

  const publicUrl = publicUrlSetting(environment);
  if (!settings.apiUrl && !settings.gatewayWsUrl) {
    const embeddedSchema = embeddedThreadsSchema(environment);
    const embeddedPort = embeddedThreadsPort(environment);
    const useGatewayProxy =
      gatewayProxy || (gatewayProxyRaw === undefined && !browserGatewayWsUrl);
    return {
      mode: "intelligence",
      durableHistory: true,
      intelligence: {
        apiUrl: `http://127.0.0.1:${embeddedPort}`,
        gatewayWsUrl: `ws://127.0.0.1:${embeddedPort}`,
        apiKey: settings.apiKey ?? randomBytes(32).toString("hex"),
        embedded: true as const,
        embeddedSchema,
        embeddedPort,
        ...(useGatewayProxy
          ? {
              browserGatewayWsUrl: proxiedClientSocketUrl(publicUrl),
              gatewayProxy: true as const,
            }
          : browserGatewayWsUrl
            ? { browserGatewayWsUrl }
            : {}),
      },
    };
  }

  const missing = Object.entries({
    INTELLIGENCE_API_URL: settings.apiUrl,
    INTELLIGENCE_GATEWAY_WS_URL: settings.gatewayWsUrl,
    "CPK_INTELLIGENCE_API_KEY (or INTELLIGENCE_API_KEY)": settings.apiKey,
  })
    .filter(([, value]) => !value)
    .map(([name]) => name);

  if (missing.length > 0) {
    throw new Error(
      `External thread backend is incomplete. Missing: ${missing.join(", ")}`,
    );
  }

  return {
    mode: "intelligence",
    durableHistory: true,
    intelligence: {
      ...(settings as IntelligenceSettings),
      ...(gatewayProxy
        ? {
            browserGatewayWsUrl: proxiedClientSocketUrl(publicUrl),
            gatewayProxy: true as const,
          }
        : browserGatewayWsUrl
          ? { browserGatewayWsUrl }
          : {}),
    },
  };
}

function normalizeAllowedHost(entry: string, host: string): string {
  if (!host.startsWith("[")) return host;
  const close = host.indexOf("]");
  const address = close === -1 ? host : host.slice(0, close + 1);
  const port = close === -1 ? "" : host.slice(close + 1);
  const refusal = () =>
    new Error(
      `AGENT_ENDPOINT_ALLOWED_HOSTS entry "${entry}" must be a host, optionally with a port, and not a URL.`,
    );
  if (port && !/^:\d{1,5}$/.test(port)) throw refusal();
  let hostname: string;
  try {
    hostname = new URL(`http://${address}`).hostname;
  } catch {
    throw refusal();
  }
  return `${hostname}${port}`;
}

export function agentEndpointAllowedHosts(
  environment: Environment,
): ReadonlySet<string> {
  const named = commaSeparated(environment, "AGENT_ENDPOINT_ALLOWED_HOSTS");
  const hosts = new Set<string>();
  for (const entry of named) {
    const host = entry.trim().toLowerCase();
    if (!host) continue;
    if (host.includes("/") || host.includes("://")) {
      throw new Error(
        `AGENT_ENDPOINT_ALLOWED_HOSTS entry "${entry}" must be a host, optionally with a port, and not a URL.`,
      );
    }
    if (host.includes("*")) {
      throw new Error(
        `AGENT_ENDPOINT_ALLOWED_HOSTS entry "${entry}" must name one host. Patterns are not accepted: list each address instead.`,
      );
    }
    hosts.add(normalizeAllowedHost(entry, host));
  }
  return hosts;
}

export function thisMachineHost(environment: Environment): {
  thisMachineHost?: string;
} {
  const host = optional(environment, "SUPABOTS_THIS_MACHINE_HOST")
    ?.trim()
    .toLowerCase();
  if (!host) return {};
  if (!/^[a-z0-9.-]+$/.test(host)) {
    throw new Error(
      `SUPABOTS_THIS_MACHINE_HOST "${host}" must be a host name, without a scheme, port or path.`,
    );
  }
  return { thisMachineHost: host };
}

function privateHostsAllowed(environment: Environment): boolean {
  if (optional(environment, "AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS") !== "true") {
    return false;
  }
  if (isProduction(environment)) {
    throw new Error(
      "AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true is for local development only: it lets a Bot reach this deployment's own network. Remove it from this deployment's environment.",
    );
  }
  console.warn(
    "AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true lets a Bot reach this machine's own services. Fine locally, and for local development only. Remove it before deploying.",
  );
  return true;
}

function actionPolicy(environment: Environment): ActionPolicy | undefined {
  const raw = optional(environment, "AGENT_COMPUTER_POLICY");
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("AGENT_COMPUTER_POLICY must be valid JSON");
  }
  const result = parseActionPolicy(parsed);
  if (!result.ok) {
    throw new Error(`AGENT_COMPUTER_POLICY is invalid: ${result.error}`);
  }
  return result.policy;
}

export function browserConfig(
  environment: Environment,
): Pick<DeploymentConfig, "browser"> {
  const address = url(environment, BROWSER_URL_ENV);
  if (!address) return {};
  const token = optional(environment, "COMPUTER_TOKEN");
  return { browser: { url: address, ...(token ? { token } : {}) } };
}

export function computerConfig(
  environment: Environment,
): ComputerConfig | undefined {
  const supervisorAddress = optional(environment, "COMPUTER_SUPERVISOR_URL");
  const sharedAddress = optional(environment, "AGENT_COMPUTER_URL");
  const sandboxNamespace = optional(environment, "COMPUTER_SANDBOX_NAMESPACE");
  if (!supervisorAddress && !sharedAddress && !sandboxNamespace) {
    return undefined;
  }
  const computerToken = optional(environment, "COMPUTER_TOKEN");
  const allowPrivateHosts = privateHostsAllowed(environment);
  const policy = actionPolicy(environment);

  if (sandboxNamespace) {
    return {
      provider: "sandbox",
      namespace: sandboxNamespace,
      idleAfterMs: durationMs(
        optional(environment, "COMPUTER_SANDBOX_IDLE_AFTER") ?? "30m",
      ),
      templateFile:
        optional(environment, "COMPUTER_SANDBOX_TEMPLATE_FILE") ??
        "/etc/openbot/sandbox-template.json",
      allowPrivateHosts,
      ...(computerToken ? { token: computerToken } : {}),
      ...(policy ? { policy } : {}),
    };
  }

  const supervisorUrl = url(environment, "COMPUTER_SUPERVISOR_URL");
  if (supervisorUrl) {
    const supervisorToken = optional(environment, "SUPERVISOR_TOKEN");
    return {
      provider: "docker",
      baseUrl: supervisorUrl,
      allowPrivateHosts,
      ...(supervisorToken ? { supervisorToken } : {}),
      ...(computerToken ? { token: computerToken } : {}),
      ...(policy ? { policy } : {}),
    };
  }

  const baseUrl = url(environment, "AGENT_COMPUTER_URL");
  if (!baseUrl) return undefined;

  return {
    provider: "shared",
    baseUrl,
    allowPrivateHosts,
    ...(computerToken ? { token: computerToken } : {}),
    ...(policy ? { policy } : {}),
  };
}

export function personalEditionRequirements(
  environment: Environment,
  resolved: Pick<
    DeploymentConfig,
    "auth" | "organizationAuthUrl" | "singleUser" | "computer" | "loopbackDev"
  >,
): void {
  const providers = configuredAuthProviders(resolved.auth);
  if (providers.length > 0) {
    throw new Error(
      `SUPABOTS_EDITION=personal has nobody signing in, so remove ${providers.map((provider) => PROVIDER_VARIABLE[provider]).join(", ")} and the rest of that provider's settings.`,
    );
  }
  if (resolved.organizationAuthUrl) {
    throw new Error(
      "SUPABOTS_EDITION=personal has nobody signing in, so remove SUPABOTS_ORGANIZATION_AUTH_URL.",
    );
  }
  if (!resolved.singleUser) {
    throw new Error(
      "SUPABOTS_EDITION=personal needs SUPABOTS_SINGLE_USER=true.",
    );
  }
  if (resolved.loopbackDev?.enabled) return;
  if (resolved.computer?.provider === "shared") return;
  const named = optional(environment, "COMPUTER_SANDBOX_NAMESPACE")
    ? "COMPUTER_SANDBOX_NAMESPACE"
    : optional(environment, "COMPUTER_SUPERVISOR_URL")
      ? "COMPUTER_SUPERVISOR_URL"
      : undefined;
  throw new Error(
    named
      ? `SUPABOTS_EDITION=personal runs one computer, so remove ${named} and set AGENT_COMPUTER_URL instead.`
      : "SUPABOTS_EDITION=personal runs one computer. Set AGENT_COMPUTER_URL to its address.",
  );
}
