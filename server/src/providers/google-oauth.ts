/**
 * Unified Google Gemini OAuth 2.0 client config, scope checks, authorize URL builder,
 * and safeFetch-backed token exchange/refresh/userinfo/revoke helpers.
 */

import { SafeFetchRefusedError } from "../net/safe-fetch";
import { type OAuthKit, OAuthTokenExchangeError } from "./oauth-kit";

export { googleRequest } from "./google-wire";

export const GOOGLE_AUTHORIZE_URL =
  "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const GOOGLE_USERINFO_URL =
  "https://openidconnect.googleapis.com/v1/userinfo";

export const GOOGLE_WEB_OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/generative-language.retriever",
  "https://www.googleapis.com/auth/cloud-platform",
  "openid",
  "email",
] as const;

const GOOGLE_GEMINI_REQUIRED_ANY_SCOPES: ReadonlySet<string> = new Set([
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/generative-language.retriever",
  "https://www.googleapis.com/auth/generative-language",
]);

export type GoogleOAuthClientConfig = {
  clientId: string;
  clientSecret: string;
  quotaProject?: string;
};

/** Returns true when Google's granted `scope` string includes Gemini/Cloud API access. */
export function hasRequiredGoogleGeminiScope(rawScope: string): boolean {
  return rawScope
    .split(/\s+/)
    .some((scope) => GOOGLE_GEMINI_REQUIRED_ANY_SCOPES.has(scope));
}

export function resolveGoogleOAuthClient(
  env: Readonly<Record<string, string | undefined>>,
): GoogleOAuthClientConfig | null {
  const dedicatedId = env.SUPABOTS_GOOGLE_MODEL_OAUTH_CLIENT_ID?.trim();
  const dedicatedSecret = env.SUPABOTS_GOOGLE_MODEL_OAUTH_CLIENT_SECRET?.trim();
  const quotaProject =
    env.SUPABOTS_GOOGLE_MODEL_OAUTH_QUOTA_PROJECT?.trim() ||
    env.GOOGLE_CLOUD_PROJECT?.trim() ||
    undefined;

  if (dedicatedId) {
    if (!dedicatedSecret) return null;
    return {
      clientId: dedicatedId,
      clientSecret: dedicatedSecret,
      ...(quotaProject ? { quotaProject } : {}),
    };
  }

  const sharedId = env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const sharedSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  if (!sharedId || !sharedSecret) return null;
  return {
    clientId: sharedId,
    clientSecret: sharedSecret,
    ...(quotaProject ? { quotaProject } : {}),
  };
}

export function buildGoogleAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_WEB_OAUTH_SCOPES.join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export function extractEmailFromIdToken(
  idToken: string | undefined,
): string | undefined {
  if (!idToken) return undefined;
  const parts = idToken.split(".");
  if (parts.length < 2 || !parts[1]) return undefined;
  try {
    const parsed = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as { email?: unknown };
    if (typeof parsed.email === "string" && parsed.email.includes("@")) {
      return parsed.email.trim();
    }
  } catch {
    // Malformed id_token; caller falls back to userinfo endpoint.
  }
  return undefined;
}

export async function fetchGoogleUserEmail(
  kit: OAuthKit,
  accessToken: string,
): Promise<string | undefined> {
  try {
    const response = await kit.safeFetchHttps(GOOGLE_USERINFO_URL, {
      method: "GET",
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: "application/json",
      },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const data = (await response.json()) as { email?: unknown };
    if (typeof data.email === "string" && data.email.includes("@")) {
      return data.email.trim();
    }
  } catch {
    // Best-effort display metadata only.
  }
  return undefined;
}

export async function revokeGoogleToken(
  kit: OAuthKit,
  token: string,
): Promise<void> {
  try {
    const response = await kit.safeFetchHttps(
      GOOGLE_REVOKE_URL,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }),
      },
      5_000,
    );
    await response.body?.cancel();
  } catch {
    // Best-effort remote revoke; local vault revocation always completes.
  }
}

export async function exchangeGoogleToken(
  kit: OAuthKit,
  params: URLSearchParams,
): Promise<
  | {
      ok: true;
      accessToken: string;
      refreshToken?: string;
      expiresIn?: number;
      scope?: string;
      idToken?: string;
    }
  | { ok: false; kind: "network" | "http" | "parse" | "token_type" }
> {
  try {
    const tokens = await kit.exchangeToken({
      tokenUrl: GOOGLE_TOKEN_URL,
      body: params,
      contentType: "form",
    });
    if (!tokens.accessToken) return { ok: false, kind: "parse" };
    return {
      ok: true,
      accessToken: tokens.accessToken,
      ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
      ...(tokens.expiresIn !== undefined
        ? { expiresIn: tokens.expiresIn }
        : {}),
      ...(tokens.scope !== undefined ? { scope: tokens.scope } : {}),
      ...(tokens.idToken ? { idToken: tokens.idToken } : {}),
    };
  } catch (error) {
    if (error instanceof SafeFetchRefusedError) {
      return { ok: false, kind: "network" };
    }
    if (error instanceof OAuthTokenExchangeError) {
      return { ok: false, kind: error.code };
    }
    return { ok: false, kind: "network" };
  }
}
