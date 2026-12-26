import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import {
  type AuthorizationServerMetadata,
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
  OAuthMetadataSchema,
  type OAuthTokens,
  OpenIdProviderDiscoveryMetadataSchema,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { checkResourceAllowed } from "@modelcontextprotocol/sdk/shared/auth-utils.js";
import type { RemoteOAuthConfig } from "../db/schema/remote-oauth-config";
import { OAUTH_REQUEST_TIMEOUT_MS } from "../timeouts";
import {
  type CatalogueAuth,
  type CatalogueEntry,
  customUrlRefusal,
} from "./catalogue";
import {
  extractAccountLabelFromTokenResponse,
  fetchAccountLabelFromUserinfo,
} from "./oauth";
import type { OAuthClient } from "./plugin-store/model";

export type { RemoteOAuthConfig };

export class RemoteServerRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RemoteServerRefusedError";
  }
}

function safeHost(address: string): string {
  try {
    return new URL(address).host || "an address";
  } catch {
    return "an address";
  }
}

export const guardedFetch = async (
  url: string | URL,
  init?: RequestInit,
): Promise<Response> => {
  const address = String(url);
  const refusal = customUrlRefusal(address);
  if (refusal) {
    throw new RemoteServerRefusedError(
      `The server pointed Supabots at ${safeHost(address)}, which Supabots won't reach.`,
    );
  }
  return fetch(address, {
    ...init,
    redirect: "manual",
    signal: init?.signal ?? AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
  });
};

export type RemoteProbe =
  | { kind: "open" }
  | { kind: "oauth"; config: RemoteOAuthConfig }
  | { kind: "key" };

const PROBE_BODY = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "openbot", version: "1.0.0" },
  },
});

export async function probeRemoteServer(
  url: string,
  fetchFn: typeof guardedFetch = guardedFetch,
): Promise<RemoteProbe> {
  const host = safeHost(url);
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: PROBE_BODY,
    });
  } catch (error) {
    if (error instanceof RemoteServerRefusedError) throw error;
    throw new RemoteServerRefusedError(
      `Couldn't reach ${host}. Check the address and try again.`,
    );
  }
  void response.body?.cancel().catch(() => {});
  if (response.ok) return { kind: "open" };
  if (response.status !== 401 && response.status !== 403) {
    throw new RemoteServerRefusedError(
      response.status === 404 || response.status === 405
        ? `${host} didn't answer as an MCP server. Check the address. It usually ends in /mcp.`
        : `${host} didn't answer as an MCP server (it said ${response.status}). Check the address and try again.`,
    );
  }
  const challenge = extractWWWAuthenticateParams(response);
  let info: Awaited<ReturnType<typeof discoverOAuthServerInfo>>;
  try {
    info = await discoverOAuthServerInfo(url, {
      ...(challenge.resourceMetadataUrl
        ? { resourceMetadataUrl: challenge.resourceMetadataUrl }
        : {}),
      fetchFn,
    });
  } catch (error) {
    if (error instanceof RemoteServerRefusedError) throw error;
    return { kind: "key" };
  }
  const metadata = info.authorizationServerMetadata;
  if (!metadata) return { kind: "key" };
  const trimmed = (value: string) => value.replace(/\/+$/, "");
  if (trimmed(metadata.issuer) !== trimmed(info.authorizationServerUrl)) {
    throw new RemoteServerRefusedError(
      `${host}'s sign-in details don't match the server that published them, so Supabots won't use them.`,
    );
  }
  let resource = url;
  if (info.resourceMetadata?.resource) {
    if (
      !checkResourceAllowed({
        requestedResource: url,
        configuredResource: info.resourceMetadata.resource,
      })
    ) {
      throw new RemoteServerRefusedError(
        `${host} says its sign-in is for a different address, so Supabots won't use it.`,
      );
    }
    resource = info.resourceMetadata.resource;
  }
  for (const endpoint of [
    metadata.token_endpoint,
    metadata.registration_endpoint,
  ]) {
    if (endpoint && customUrlRefusal(endpoint)) {
      throw new RemoteServerRefusedError(
        `${host} signs people in at ${safeHost(endpoint)}, which Supabots won't reach.`,
      );
    }
  }
  if (!/^https?:$/.test(new URL(metadata.authorization_endpoint).protocol)) {
    throw new RemoteServerRefusedError(
      `${host} names a sign-in page Supabots can't open.`,
    );
  }
  if (!metadata.registration_endpoint) {
    throw new RemoteServerRefusedError(
      `${host} signs people in, but it doesn't let apps like Supabots register themselves, so Supabots can't connect to it yet.`,
    );
  }
  const scope =
    challenge.scope ??
    (info.resourceMetadata?.scopes_supported?.length
      ? info.resourceMetadata.scopes_supported.join(" ")
      : undefined);
  return {
    kind: "oauth",
    config: {
      metadata: { ...metadata },
      authorizationServer: info.authorizationServerUrl,
      resource,
      ...(scope ? { scope } : {}),
    },
  };
}

function metadataOf(config: RemoteOAuthConfig): AuthorizationServerMetadata {
  const raw = config.metadata;
  const oidc = OpenIdProviderDiscoveryMetadataSchema.safeParse(raw);
  if (oidc.success) return oidc.data;
  const oauth = OAuthMetadataSchema.safeParse(raw);
  if (oauth.success) return oauth.data;
  const fallback = OAuthMetadataSchema.safeParse({
    issuer: config.authorizationServer,
    response_types_supported: ["code"],
    ...raw,
  });
  if (fallback.success) return fallback.data;
  throw new RemoteServerRefusedError("Stored OAuth metadata is incomplete.");
}

function clientInformation(client: OAuthClient): OAuthClientInformationMixed {
  return {
    client_id: client.clientId,
    ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
    ...(client.authMethod
      ? { token_endpoint_auth_method: client.authMethod }
      : {}),
  } as OAuthClientInformationMixed;
}

export async function registerRemoteClient(input: {
  config: RemoteOAuthConfig;
  redirectUri: string;
  serverTitle: string;
  fetchFn?: typeof guardedFetch;
}): Promise<OAuthClient> {
  const metadata = metadataOf(input.config);
  const supported = metadata.token_endpoint_auth_methods_supported ?? [];
  const method =
    supported.length === 0 || supported.includes("none")
      ? "none"
      : supported.includes("client_secret_post")
        ? "client_secret_post"
        : "client_secret_basic";
  const loopback = /^http:\/\/(127\.0\.0\.1|\[::1\])(:|\/)/.test(
    input.redirectUri,
  );
  const clientMetadata = {
    client_name: "Supabots",
    redirect_uris: [input.redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: method,
    application_type: loopback ? "native" : "web",
  } as OAuthClientMetadata;
  try {
    const registered = await registerClient(input.config.authorizationServer, {
      metadata,
      clientMetadata,
      ...(input.config.scope ? { scope: input.config.scope } : {}),
      fetchFn: input.fetchFn ?? guardedFetch,
    });
    return {
      clientId: registered.client_id,
      clientSecret: registered.client_secret ?? "",
      authMethod: registered.token_endpoint_auth_method ?? method,
    };
  } catch (error) {
    if (error instanceof RemoteServerRefusedError) throw error;
    console.error(
      JSON.stringify({
        type: "remote-mcp-registration-refused",
        server: input.config.resource,
        error: error instanceof Error ? error.message.slice(0, 400) : "",
      }),
    );
    throw new RemoteServerRefusedError(
      `${input.serverTitle} didn't let Supabots register to sign you in. Some servers only accept apps they've approved.`,
    );
  }
}

export async function startRemoteAuthorization(input: {
  config: RemoteOAuthConfig;
  client: OAuthClient;
  redirectUri: string;
}): Promise<{ authorizationUrl: URL; verifier: string }> {
  const started = await startAuthorization(input.config.authorizationServer, {
    metadata: metadataOf(input.config),
    clientInformation: clientInformation(input.client),
    redirectUrl: input.redirectUri,
    state: "pending",
    resource: new URL(input.config.resource),
    ...(input.config.scope ? { scope: input.config.scope } : {}),
  });
  return {
    authorizationUrl: started.authorizationUrl,
    verifier: started.codeVerifier,
  };
}

export function issuerMatches(
  config: RemoteOAuthConfig,
  iss: string | undefined,
): boolean {
  const metadata = config.metadata as {
    issuer?: unknown;
    authorization_response_iss_parameter_supported?: unknown;
  };
  if (iss === undefined || iss === "") {
    return metadata.authorization_response_iss_parameter_supported !== true;
  }
  return typeof metadata.issuer === "string" && metadata.issuer === iss;
}

export type RemoteTokenSet = {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
};

const EXPIRY_MARGIN_MS = 60_000;

export function tokenSetFrom(
  tokens: OAuthTokens,
  previous?: RemoteTokenSet,
  now: number = Date.now(),
): RemoteTokenSet {
  const refreshToken = tokens.refresh_token ?? previous?.refreshToken;
  return {
    accessToken: tokens.access_token,
    ...(refreshToken ? { refreshToken } : {}),
    ...(typeof tokens.expires_in === "number"
      ? { expiresAt: now + tokens.expires_in * 1000 }
      : {}),
  };
}

export function serializeTokenSet(set: RemoteTokenSet): string {
  return JSON.stringify({
    v: 1,
    accessToken: set.accessToken,
    ...(set.refreshToken ? { refreshToken: set.refreshToken } : {}),
    ...(typeof set.expiresAt === "number" ? { expiresAt: set.expiresAt } : {}),
  });
}

export function parseTokenSet(raw: string): RemoteTokenSet | null {
  try {
    const value = JSON.parse(raw) as Partial<RemoteTokenSet> & { v?: number };
    if (value?.v !== 1 || typeof value.accessToken !== "string") return null;
    return {
      accessToken: value.accessToken,
      ...(typeof value.refreshToken === "string"
        ? { refreshToken: value.refreshToken }
        : {}),
      ...(typeof value.expiresAt === "number"
        ? { expiresAt: value.expiresAt }
        : {}),
    };
  } catch {
    return null;
  }
}

export function accessTokenLive(
  set: RemoteTokenSet,
  now: number = Date.now(),
): boolean {
  return set.expiresAt === undefined || set.expiresAt - EXPIRY_MARGIN_MS > now;
}

export type RedeemedRemoteCode = RemoteTokenSet & {
  accountLabel?: string | null;
};

export async function redeemRemoteCode(input: {
  config: RemoteOAuthConfig;
  client: OAuthClient;
  code: string;
  verifier: string;
  redirectUri: string;
  fetchFn?: typeof guardedFetch;
}): Promise<RedeemedRemoteCode> {
  const baseFetch = input.fetchFn ?? guardedFetch;
  let rawTokenBody: Record<string, unknown> | null = null;
  const capturingFetch: typeof guardedFetch = async (url, init) => {
    const response = await baseFetch(url, init);
    if (response.ok) {
      try {
        const parsed: unknown = await response.clone().json();
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          rawTokenBody = parsed as Record<string, unknown>;
        }
      } catch {}
    }
    return response;
  };
  const tokens = await exchangeAuthorization(input.config.authorizationServer, {
    metadata: metadataOf(input.config),
    clientInformation: clientInformation(input.client),
    authorizationCode: input.code,
    codeVerifier: input.verifier,
    redirectUri: input.redirectUri,
    resource: new URL(input.config.resource),
    fetchFn: capturingFetch,
  });
  const set = tokenSetFrom(tokens);
  let accountLabel = extractAccountLabelFromTokenResponse(
    rawTokenBody ?? { ...tokens },
  );
  const userinfoEndpoint = (
    input.config.metadata as { userinfo_endpoint?: unknown }
  ).userinfo_endpoint;
  if (
    !accountLabel &&
    typeof userinfoEndpoint === "string" &&
    userinfoEndpoint &&
    set.accessToken
  ) {
    accountLabel = await fetchAccountLabelFromUserinfo({
      userinfoUrl: userinfoEndpoint,
      accessToken: set.accessToken,
      fetchFn: input.fetchFn ? baseFetch : undefined,
    });
  }
  return {
    ...set,
    ...(accountLabel ? { accountLabel } : {}),
  };
}

export class RemoteGrantEndedError extends Error {
  constructor() {
    super("The server no longer honours this sign-in.");
    this.name = "RemoteGrantEndedError";
  }
}

export async function refreshRemoteTokens(input: {
  config: RemoteOAuthConfig;
  client: OAuthClient;
  set: RemoteTokenSet;
  fetchFn?: typeof guardedFetch;
}): Promise<RemoteTokenSet> {
  if (!input.set.refreshToken) throw new RemoteGrantEndedError();
  try {
    const tokens = await refreshAuthorization(
      input.config.authorizationServer,
      {
        metadata: metadataOf(input.config),
        clientInformation: clientInformation(input.client),
        refreshToken: input.set.refreshToken,
        resource: new URL(input.config.resource),
        fetchFn: input.fetchFn ?? guardedFetch,
      },
    );
    return tokenSetFrom(tokens, input.set);
  } catch (error) {
    const code = (error as { errorCode?: unknown }).errorCode;
    if (code === "invalid_grant" || code === "invalid_client") {
      throw new RemoteGrantEndedError();
    }
    throw error;
  }
}

export function remoteOAuthAuth(
  config: RemoteOAuthConfig,
): Extract<CatalogueAuth, { kind: "user-oauth" }> {
  const raw = config.metadata;
  const str = (key: string): string => {
    const value = raw[key];
    return typeof value === "string" ? value : "";
  };
  const registrationUrl = str("registration_endpoint");
  return {
    kind: "user-oauth",
    authorizationUrl: str("authorization_endpoint"),
    tokenUrl: str("token_endpoint"),
    revokeUrl: str("revocation_endpoint"),
    scopes: config.scope ? config.scope.split(" ").filter(Boolean) : [],
    clientRegistration: "dynamic",
    ...(registrationUrl ? { registrationUrl } : {}),
  };
}

export function authOf(
  entry: CatalogueEntry | null,
  row: { oauth?: RemoteOAuthConfig | null },
): CatalogueAuth | null {
  if (entry) return entry.auth;
  return row.oauth ? remoteOAuthAuth(row.oauth) : null;
}
