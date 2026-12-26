import { checkAgentEndpoint } from "../agents/endpoint";
import { OAUTH_REQUEST_TIMEOUT_MS } from "../timeouts";
import { customUrlRefusal } from "./catalogue";

export type OAuthFetch = (
  url: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export type RedeemedGrant = {
  refreshToken: string;
  scope: string;
  accountLabel?: string | null;
};

const USERINFO_TIMEOUT_MS = 2_500;
const REVOKE_TIMEOUT_MS = 4_000;
const MAX_ACCOUNT_LABEL = 120;
const MAX_JWT_PAYLOAD_LENGTH = 16_384;

export function sanitizeAccountLabel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    cleaned += code < 0x20 || code === 0x7f ? " " : raw[i];
  }
  const normalized = cleaned.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  return normalized.slice(0, MAX_ACCOUNT_LABEL).trim() || null;
}

export function decodeJwtClaims(
  token: unknown,
): Record<string, unknown> | null {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (
    parts.length !== 3 ||
    !parts[1] ||
    parts[1].length > MAX_JWT_PAYLOAD_LENGTH
  ) {
    return null;
  }
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function extractAccountLabelFromClaims(
  claims: Record<string, unknown> | null | undefined,
): string | null {
  if (!claims || typeof claims !== "object") return null;
  for (const key of ["email", "preferred_username", "name", "sub"] as const) {
    const label = sanitizeAccountLabel(claims[key]);
    if (label) return label;
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function extractAccountLabelFromTokenResponse(
  body: Record<string, unknown> | null | undefined,
): string | null {
  if (!body || typeof body !== "object") return null;
  const fromIdToken = extractAccountLabelFromClaims(
    decodeJwtClaims(body.id_token),
  );
  if (fromIdToken) return fromIdToken;
  const owner = asRecord(body.owner);
  const ownerUser = asRecord(owner?.user);
  const ownerPerson = asRecord(ownerUser?.person);
  const user = asRecord(body.user);
  const account = asRecord(body.account);
  const team = asRecord(body.team);
  const candidates: unknown[] = [
    body.email,
    body.account_email,
    body.user_email,
    body.preferred_username,
    body.username,
    ownerPerson?.email,
    user?.email,
    account?.email,
    body.workspace_name,
    owner?.workspace_name,
    body.account_name,
    ownerUser?.name,
    user?.preferred_username,
    user?.username,
    user?.name,
    account?.name,
    account?.label,
    team?.name,
    body.name,
  ];
  for (const candidate of candidates) {
    const label = sanitizeAccountLabel(candidate);
    if (label) return label;
  }
  return null;
}

export function isSafeOAuthEndpoint(url: string): boolean {
  if (!url || !URL.canParse(url)) return false;
  if (customUrlRefusal(url) !== null) return false;
  if (!checkAgentEndpoint(url, { allowPrivateHosts: false }).allowed) {
    return false;
  }
  return true;
}

export async function fetchAccountLabelFromUserinfo(input: {
  userinfoUrl: string;
  accessToken: string;
  fetchFn?: OAuthFetch;
}): Promise<string | null> {
  if (!input.userinfoUrl || !input.accessToken) return null;
  if (!isSafeOAuthEndpoint(input.userinfoUrl)) return null;
  const doFetch: OAuthFetch = input.fetchFn ?? fetch;
  try {
    const response = await doFetch(input.userinfoUrl, {
      method: "GET",
      headers: {
        authorization: `Bearer ${input.accessToken}`,
        accept: "application/json",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(USERINFO_TIMEOUT_MS),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return null;
    }
    const body = asRecord(await response.json().catch(() => null));
    if (!body) return null;
    return (
      extractAccountLabelFromClaims(body) ??
      extractAccountLabelFromTokenResponse(body)
    );
  } catch {
    return null;
  }
}

export async function revokeOAuthToken(input: {
  revokeUrl: string;
  token: string;
  tokenTypeHint?: "refresh_token" | "access_token";
  clientId?: string;
  clientSecret?: string;
  authMethod?: string;
  fetchFn?: OAuthFetch;
}): Promise<boolean> {
  if (!input.revokeUrl || !input.token) return false;
  if (!isSafeOAuthEndpoint(input.revokeUrl)) return false;
  const params = new URLSearchParams({ token: input.token });
  if (input.tokenTypeHint) params.set("token_type_hint", input.tokenTypeHint);
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
  };
  if (
    input.authMethod === "client_secret_basic" &&
    input.clientId &&
    input.clientSecret
  ) {
    const basic = Buffer.from(
      `${encodeURIComponent(input.clientId)}:${encodeURIComponent(input.clientSecret)}`,
    ).toString("base64");
    headers.authorization = `Basic ${basic}`;
  } else if (input.clientId) {
    params.set("client_id", input.clientId);
    if (input.clientSecret) params.set("client_secret", input.clientSecret);
  }
  const doFetch: OAuthFetch = input.fetchFn ?? fetch;
  try {
    const response = await doFetch(input.revokeUrl, {
      method: "POST",
      headers,
      body: params,
      redirect: "manual",
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
    void response.body?.cancel().catch(() => {});
    return response.ok;
  } catch {
    return false;
  }
}

export async function redeemAuthorizationCode(input: {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  verifier: string;
  userinfoUrl?: string;
  fetchFn?: OAuthFetch;
}): Promise<RedeemedGrant | null> {
  const params = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    code_verifier: input.verifier,
  });
  if (input.clientSecret) params.set("client_secret", input.clientSecret);
  if (!URL.canParse(input.tokenUrl)) {
    console.error(
      JSON.stringify({
        type: "oauth-token-endpoint-unusable",
        tokenUrl: input.tokenUrl,
        note: "This vendor's token endpoint is not a usable address, so nobody can connect it until the catalogue is fixed.",
      }),
    );
    return null;
  }
  const doFetch: OAuthFetch = input.fetchFn ?? fetch;
  let response: Response;
  try {
    response = await doFetch(input.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: params,
      redirect: "manual",
      signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "oauth-token-endpoint-unreachable",
        tokenUrl: input.tokenUrl,
        note: "A person's consent could not be redeemed. They were sent back to Settings with a failure.",
        error: String(error),
      }),
    );
    return null;
  }
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as
    | (Record<string, unknown> & {
        refresh_token?: unknown;
        access_token?: unknown;
        scope?: unknown;
      })
    | null;
  if (typeof body?.refresh_token !== "string" || !body.refresh_token) {
    return null;
  }
  let accountLabel = extractAccountLabelFromTokenResponse(body);
  if (
    !accountLabel &&
    input.userinfoUrl &&
    typeof body.access_token === "string" &&
    body.access_token
  ) {
    accountLabel = await fetchAccountLabelFromUserinfo({
      userinfoUrl: input.userinfoUrl,
      accessToken: body.access_token,
      fetchFn: input.fetchFn,
    });
  }
  return {
    refreshToken: body.refresh_token,
    scope: typeof body.scope === "string" ? body.scope.slice(0, 512) : "",
    ...(accountLabel ? { accountLabel } : {}),
  };
}

export async function registerDynamicClient(input: {
  registrationUrl: string;
  redirectUri: string;
}): Promise<{ clientId: string; clientSecret: string } | null> {
  if (!URL.canParse(input.registrationUrl)) {
    console.error(
      JSON.stringify({
        type: "oauth-registration-endpoint-unusable",
        registrationUrl: input.registrationUrl,
        note: "This vendor's registration endpoint is not a usable address, so this deployment can never introduce itself.",
      }),
    );
    return null;
  }
  let response: Response;
  try {
    response = await fetch(input.registrationUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [input.redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        client_name: "Supabots",
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "oauth-registration-endpoint-unreachable",
        registrationUrl: input.registrationUrl,
        note: "This deployment could not introduce itself to the vendor. Connect answered 502.",
        error: String(error),
      }),
    );
    return null;
  }
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as {
    client_id?: unknown;
    client_secret?: unknown;
  } | null;
  if (typeof body?.client_id !== "string" || !body.client_id) return null;
  return {
    clientId: body.client_id,
    clientSecret:
      typeof body.client_secret === "string" ? body.client_secret : "",
  };
}
