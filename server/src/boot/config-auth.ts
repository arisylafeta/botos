import { listenPort } from "@openbot/shared/listen-port";
import {
  addressesBeyondThisMachine,
  deploymentAddresses,
  isLoopbackHost,
} from "@openbot/shared/this-machine";
import { normalizeDomain, normalizeEmail } from "../auth/email-domain";
import {
  type SingleUserAccess,
  singleUserEnabled,
} from "../security/trust-types";
import {
  commaSeparated,
  firstOf,
  isProduction,
  optional,
  publicUrlSetting,
  url,
} from "./config-env";
import type {
  AuthConfig,
  Environment,
  GithubAppConfig,
  MicrosoftAuthConfig,
  OAuthClient,
} from "./config-types";

type Reach = "loopback" | "private" | "public";

const MULTI_TENANT_AUDIENCES = new Set([
  "common",
  "organizations",
  "consumers",
]);

const ENTRA_CLIENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function namesNoDirectory(tenantId: string | undefined): boolean {
  return (
    tenantId !== undefined &&
    MULTI_TENANT_AUDIENCES.has(tenantId.trim().toLowerCase())
  );
}

export function oauthClient(
  environment: Environment,
  provider: "GOOGLE" | "MICROSOFT" | "OKTA",
): OAuthClient | undefined {
  const clientId = optional(environment, `${provider}_OAUTH_CLIENT_ID`);
  const clientSecret = optional(environment, `${provider}_OAUTH_CLIENT_SECRET`);
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error(
      `${provider}_OAUTH_CLIENT_ID and ${provider}_OAUTH_CLIENT_SECRET must be set together`,
    );
  }
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

export function githubAppConfig(
  environment: Environment,
): GithubAppConfig | undefined {
  const clientId = optional(environment, "GITHUB_APP_CLIENT_ID");
  const clientSecret = optional(environment, "GITHUB_APP_CLIENT_SECRET");
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error(
      "GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET must be set together",
    );
  }
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

function allowedEntraClients(environment: Environment): string[] {
  const named = commaSeparated(environment, "MICROSOFT_OAUTH_ALLOWED_CLIENTS");
  const wrong = named.find(
    (client) => !ENTRA_CLIENT_ID.test(client.toLowerCase()),
  );
  if (wrong !== undefined) {
    throw new Error(
      `MICROSOFT_OAUTH_ALLOWED_CLIENTS names \`${wrong}\`, which is not an application (client) id. Give each app's client id, a GUID from its app registration, separated by commas.`,
    );
  }
  return named.map((client) => client.toLowerCase());
}

function microsoftAuth(
  environment: Environment,
): MicrosoftAuthConfig | undefined {
  const client = oauthClient(environment, "MICROSOFT");
  if (!client) return undefined;
  return {
    ...client,
    tenantId: optional(environment, "MICROSOFT_OAUTH_TENANT_ID") ?? "common",
    apiScope:
      optional(environment, "MICROSOFT_OAUTH_API_SCOPE") ??
      `api://${client.clientId}/.default`,
    allowedClients: allowedEntraClients(environment),
  };
}

function oktaAuth(
  environment: Environment,
): (OAuthClient & { issuer: string }) | undefined {
  const client = oauthClient(environment, "OKTA");
  const issuer = url(environment, "OKTA_OAUTH_ISSUER");
  if (!client) {
    if (issuer) {
      throw new Error(
        "OKTA_OAUTH_ISSUER is set but OKTA_OAUTH_CLIENT_ID and OKTA_OAUTH_CLIENT_SECRET are not",
      );
    }
    return undefined;
  }
  if (!issuer) {
    throw new Error(
      "Okta sign-in requires OKTA_OAUTH_ISSUER, such as https://example.okta.com/oauth2/default",
    );
  }
  return { ...client, issuer };
}

export function authConfig(
  environment: Environment,
  google: OAuthClient | undefined,
): AuthConfig | undefined {
  const microsoft = microsoftAuth(environment);
  const okta = oktaAuth(environment);
  const secret = optional(environment, "BETTER_AUTH_SECRET");
  const baseUrl = url(environment, "BETTER_AUTH_URL");

  if (!google && !microsoft && !okta) {
    if (secret || baseUrl) {
      throw new Error(
        "BETTER_AUTH_SECRET or BETTER_AUTH_URL is set but no identity provider is. Configure GOOGLE_OAUTH_*, MICROSOFT_OAUTH_* or OKTA_OAUTH_*, or unset both",
      );
    }
    return undefined;
  }
  if (!secret) throw new Error("Sign-in requires BETTER_AUTH_SECRET");
  if (secret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET must be at least 32 characters");
  }
  if (!baseUrl) throw new Error("Sign-in requires BETTER_AUTH_URL");

  const initialAdminEmails = commaSeparated(
    environment,
    "INITIAL_ADMIN_EMAILS",
  );
  if (initialAdminEmails.length === 0) {
    throw new Error(
      "Sign-in requires INITIAL_ADMIN_EMAILS naming at least one administrator. Nothing else grants the role, and no screen can promote somebody once the deployment is running",
    );
  }

  const rawAllowedEmails = firstOf(
    environment,
    "SUPABOTS_ALLOWED_EMAILS",
    "SIGNIN_ALLOWED_EMAILS",
  );
  const allowedEmails = (rawAllowedEmails ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .map(normalizeEmail)
    .filter((email): email is string => email !== undefined);

  if (rawAllowedEmails !== undefined && allowedEmails.length === 0) {
    throw new Error(
      "SUPABOTS_ALLOWED_EMAILS / SIGNIN_ALLOWED_EMAILS is set but names no valid email address, so every sign-in would be refused. Write it as alice@example.com,bob@example.com",
    );
  }

  const namedDomains = commaSeparated(
    environment,
    "SIGNIN_ALLOWED_EMAIL_DOMAINS",
  );
  const allowedEmailDomains = namedDomains
    .map(normalizeDomain)
    .filter((domain): domain is string => domain !== undefined);

  if (namedDomains.length > 0 && allowedEmailDomains.length === 0) {
    throw new Error(
      "SIGNIN_ALLOWED_EMAIL_DOMAINS is set but names no domain, so every sign-in would be refused. Write it as example.com,example.co.uk",
    );
  }

  if (allowedEmailDomains.length > 0 && namesNoDirectory(microsoft?.tenantId)) {
    throw new Error(
      `SIGNIN_ALLOWED_EMAIL_DOMAINS names domains, but MICROSOFT_OAUTH_TENANT_ID is \`${microsoft?.tenantId}\`, which names no directory and admits accounts from any of them: the address the list is checked against is one the signing-in tenant writes for itself, so the list cannot hold. Set your directory GUID.`,
    );
  }

  if (
    isProduction(environment) &&
    allowedEmailDomains.length === 0 &&
    namesNoDirectory(microsoft?.tenantId)
  ) {
    console.warn(
      "MICROSOFT_OAUTH_TENANT_ID is unset, so it is `common` and any Microsoft account may sign in, including personal ones, and SIGNIN_ALLOWED_EMAIL_DOMAINS names no domain either. Set your directory GUID, or name the domains you admit.",
    );
  }

  const trustedOrigins = commaSeparated(environment, "TRUSTED_ORIGINS");
  return {
    baseUrl,
    secret,
    trustedOrigins: trustedOrigins.length
      ? trustedOrigins
      : ["http://127.0.0.1:3010", "http://[::1]:3010", "http://localhost:3010"],
    initialAdminEmails,
    allowedEmails,
    allowedEmailDomains,
    ...(google ? { google } : {}),
    ...(microsoft ? { microsoft } : {}),
    ...(okta ? { okta } : {}),
  };
}

export function reachOf(raw: string): Reach {
  let bare: string;
  try {
    bare = new URL(raw).hostname.toLowerCase();
  } catch {
    return "public";
  }
  bare = bare.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!bare) return "public";
  if (isLoopbackHost(bare)) return "loopback";
  if (bare.includes(":")) {
    return /^f[cd]/.test(bare) || /^fe[89ab]/.test(bare) ? "private" : "public";
  }
  const octets = bare.split(".");
  if (octets.length === 4 && octets.every((part) => /^\d{1,3}$/.test(part))) {
    const [a, b] = octets.map(Number) as [number, number, number, number];
    const privateV4 =
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127);
    return privateV4 ? "private" : "public";
  }
  const privateName =
    !bare.includes(".") ||
    bare.endsWith(".local") ||
    bare.endsWith(".internal") ||
    bare.endsWith(".lan") ||
    bare.endsWith(".home.arpa");
  return privateName ? "private" : "public";
}

export function singleUserAllowed(
  environment: Environment,
  hasProvider: boolean,
): boolean {
  if (!singleUserEnabled(environment, hasProvider)) return false;

  const reachable = [
    publicUrlSetting(environment),
    optional(environment, "SUPABOTS_APP_URL"),
    ...commaSeparated(environment, "TRUSTED_ORIGINS"),
  ].filter((value): value is string => value !== undefined);

  const published = reachable.filter((value) => reachOf(value) === "public");
  if (published.length > 0) {
    throw new Error(
      `[SUPABOTS_SINGLE_USER refused on public address] — SUPABOTS_SINGLE_USER admits every request as one administrator with no sign-in, so it cannot be combined with an address the public internet reaches: ${published.join(", ")} — Fix: configure GOOGLE_OAUTH_*, MICROSOFT_OAUTH_* or OKTA_OAUTH_* with BETTER_AUTH_SECRET and BETTER_AUTH_URL, or serve it somewhere only you reach.`,
    );
  }

  const shared = reachable.filter((value) => reachOf(value) === "private");
  if (shared.length > 0) {
    console.warn(
      `SUPABOTS_SINGLE_USER admits every request as one administrator with no sign-in, and this deployment answers on an address beyond this machine: ${shared.join(", ")}. Anybody on that network is that administrator. Configure a sign-in provider before anybody else is on it.`,
    );
  }

  return true;
}

export function singleUserAccess(environment: Environment): SingleUserAccess {
  const inContainer = optional(environment, "SUPABOTS_IN_CONTAINER") === "true";
  const hosts = new Set<string>();
  for (const address of deploymentAddresses(environment)) {
    try {
      const { hostname } = new URL(address);
      if (hostname) hosts.add(hostname.toLowerCase().replace(/\.+$/, ""));
    } catch {}
  }
  return {
    thisMachineOnly:
      !inContainer && addressesBeyondThisMachine(environment).length === 0,
    hosts: [...hosts],
  };
}

export function browserOrigins(
  environment: Environment,
  input: {
    publicUrl: string | undefined;
    appUrl: string | undefined;
    auth: AuthConfig | undefined;
    singleUser: boolean;
  },
): string[] {
  const appPort = listenPort(environment.APP_PORT, 3010);
  const port = appPort.ok ? appPort.port : 3010;
  const configured = [
    input.publicUrl,
    input.appUrl,
    input.auth?.baseUrl,
    ...commaSeparated(environment, "TRUSTED_ORIGINS"),
    ...(input.auth?.trustedOrigins ?? []),
  ].flatMap((value) => {
    if (!value) return [];
    try {
      const parsed = new URL(value);
      return parsed.origin === "null" ? [] : [parsed];
    } catch {
      return [];
    }
  });
  const origins = new Set(configured.map((parsed) => parsed.origin));
  if (input.singleUser) {
    for (const host of [
      new URL("http://127.0.0.1"),
      new URL("http://localhost"),
      new URL("http://[::1]"),
      ...configured,
    ]) {
      const app = new URL(host.origin);
      app.port = String(port);
      origins.add(app.origin);
    }
  }
  return [...origins];
}
