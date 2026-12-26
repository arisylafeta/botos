import type { MicrosoftAuthConfig } from "../config";
import { OAUTH_REQUEST_TIMEOUT_MS } from "../timeouts";
import { type EntraRefusal, EntraTokenRefusedError } from "./entra-refusal";

export const ENTRA_AUTHORITY = "https://login.microsoftonline.com";
export const ENTRA_REUSE_MARGIN_MS = 5 * 60_000;
export const ENTRA_ASSERTION_MARGIN_MS = 60_000;
export const ENTRA_JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";

const SWEEP_EVERY_MS = 60_000;

export type MintedEntraToken = {
  token: string;
  expiresAt: number;
  refreshToken?: string;
};

export type HeldEntraToken = { token: string; expiresAt: number };

/** Bounded token cache dropping expired entries at most once per minute on writes. */
export function heldTokens(now: () => number = Date.now) {
  const held = new Map<string, HeldEntraToken>();
  let sweptAt = now();
  return {
    get: (key: string): HeldEntraToken | undefined => held.get(key),
    set(key: string, value: HeldEntraToken): void {
      const at = now();
      if (at - sweptAt >= SWEEP_EVERY_MS) {
        sweptAt = at;
        for (const [stale, { expiresAt }] of held) {
          if (expiresAt <= at) held.delete(stale);
        }
      }
      held.set(key, value);
    },
    delete: (key: string): boolean => held.delete(key),
    keys: (): IterableIterator<string> => held.keys(),
  };
}

/** `api://hr-api/.default` -> `api://hr-api`. */
export function resourceOf(scope: string): string {
  const slash = scope.lastIndexOf("/");
  return slash > "api://".length ? scope.slice(0, slash) : scope;
}

/** Extracts a JWT-shaped bearer token from `Authorization`, or returns null. */
export function bearerJwt(headers: Headers): string | null {
  const match = headers
    .get("authorization")
    ?.match(/^Bearer\s+([\w-]+\.[\w-]+\.[\w-]+)$/i);
  return match?.[1] ?? null;
}

/** Exchanges credentials/assertions directly against Entra's v2.0 token endpoint. */
export async function requestEntraToken(
  microsoft: Pick<MicrosoftAuthConfig, "clientId" | "clientSecret">,
  directory: string,
  params: Record<string, string>,
  step: "sign-in" | "on-behalf-of",
): Promise<MintedEntraToken> {
  const response = await fetch(
    `${ENTRA_AUTHORITY}/${encodeURIComponent(directory)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: microsoft.clientId,
        client_secret: microsoft.clientSecret,
        ...params,
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
    },
  );
  const body = (await response.json().catch(() => null)) as {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
    error?: unknown;
    error_codes?: unknown;
    suberror?: unknown;
  } | null;

  if (!response.ok) {
    const error = typeof body?.error === "string" ? body.error : null;
    const codes = Array.isArray(body?.error_codes) ? body.error_codes : [];
    console.warn(
      JSON.stringify({
        type: "entra-token-refused",
        step,
        status: response.status,
        error,
        errorCodes: codes,
        suberror: typeof body?.suberror === "string" ? body.suberror : null,
      }),
    );
    const consent =
      codes.includes(65001) || body?.suberror === "consent_required";
    const reason: EntraRefusal = consent
      ? step === "sign-in"
        ? "no-api-consent"
        : "no-consent"
      : step === "sign-in" &&
          (codes.includes(500011) || error === "invalid_resource")
        ? "no-api"
        : error === "invalid_grant" || error === "interaction_required"
          ? "sign-in-expired"
          : "refused";
    throw new EntraTokenRefusedError(
      reason,
      `Microsoft would not issue the token (${response.status}${error ? `, ${error}` : ""}).`,
    );
  }
  if (typeof body?.access_token !== "string" || !body.access_token) {
    throw new EntraTokenRefusedError(
      "refused",
      "Microsoft answered with no token.",
    );
  }
  return {
    token: body.access_token,
    expiresAt:
      Date.now() +
      (typeof body.expires_in === "number" ? body.expires_in : 3_600) * 1_000,
    ...(typeof body.refresh_token === "string" && body.refresh_token
      ? { refreshToken: body.refresh_token }
      : {}),
  };
}
