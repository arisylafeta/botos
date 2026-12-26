/** Unified OAuth 2.0 + PKCE + Sealed State + Popup HTML + Serialized Refresh Kit over `safeFetch`. */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { z } from "zod";
import {
  type DnsLookup,
  SafeFetchRefusedError,
  safeFetch,
} from "../net/safe-fetch";
import { OAUTH_REQUEST_TIMEOUT_MS } from "../timeouts";
import {
  escapeHtml,
  type PopupCompleteResult,
  renderPopupCompleteHtml,
  safeInlineJson,
} from "./popup-html";

export {
  escapeHtml,
  type PopupCompleteResult,
  renderPopupCompleteHtml,
  SafeFetchRefusedError,
  safeInlineJson,
};

const STATE_VERSION = "v1";
const STATE_AAD = Buffer.from("supabots:oauth-state:v1", "utf8");
const STATE_KEY_DOMAIN = ":supabots-oauth-state-v1";

const oauthStatePayloadSchema = z.object({
  provider: z.string().min(1),
  actorId: z.string().min(1),
  organizationId: z.string().min(1),
  codeVerifier: z.string().min(1),
  redirectUri: z.string().min(1),
  nonce: z.string().min(1),
  issuedAt: z.number().finite(),
  expiresAt: z.number().finite(),
});

export type OAuthStatePayload = z.infer<typeof oauthStatePayloadSchema>;

export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
  readonly method: "S256";
}

export interface TokenExchangeRequest {
  readonly tokenUrl: string;
  readonly body: URLSearchParams | Record<string, unknown>;
  readonly contentType?: "form" | "json";
  readonly headers?: Record<string, string>;
  readonly timeoutMs?: number;
}

export interface OAuthTokenSet {
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly expiresIn?: number;
  readonly scope?: string;
  readonly tokenType?: string;
  readonly idToken?: string;
  readonly apiKey?: string;
  readonly raw: Record<string, unknown>;
}

export interface OAuthKit {
  createPkcePair(): PkcePair;
  sealState(payload: OAuthStatePayload): string;
  openState(token: string): OAuthStatePayload;
  renderPopupCompleteHtml(result: PopupCompleteResult): string;
  exchangeToken(req: TokenExchangeRequest): Promise<OAuthTokenSet>;
  safeFetchHttps(
    url: string,
    init?: RequestInit,
    timeoutMs?: number,
  ): Promise<Response>;
  withRefreshLock<T>(key: string, fn: () => Promise<T>): Promise<T>;
  clearRefreshLock(key: string): void;
}

export interface OAuthKitOptions {
  readonly encryptionKey: string;
  readonly fetchImpl?: typeof fetch;
  readonly dnsLookup?: DnsLookup;
  readonly now?: () => number;
}

export class OAuthStateError extends Error {
  constructor(
    message: string,
    readonly code: "invalid" | "tampered" | "expired",
  ) {
    super(message);
    this.name = "OAuthStateError";
  }
}

export class OAuthTokenExchangeError extends Error {
  constructor(
    message: string,
    readonly code: "network" | "http" | "parse" | "token_type",
    readonly status?: number,
  ) {
    super(message);
    this.name = "OAuthTokenExchangeError";
  }
}

export const pkceChallengeS256 = (verifier: string): string =>
  createHash("sha256").update(verifier, "ascii").digest("base64url");

export function createPkcePair(): PkcePair {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: pkceChallengeS256(verifier), method: "S256" };
}

export const createOpaqueToken = (byteLength = 32): string =>
  randomBytes(byteLength).toString("base64url");

export function createRefreshLock() {
  const inflight = new Map<string, Promise<unknown>>();
  return {
    async withRefreshLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
      const existing = inflight.get(key) as Promise<T> | undefined;
      if (existing) return existing;
      const work = Promise.resolve().then(fn);
      inflight.set(key, work);
      try {
        return await work;
      } finally {
        if (inflight.get(key) === work) inflight.delete(key);
      }
    },
    clear: (key: string) => void inflight.delete(key),
  };
}

const offlineInjectedFetchDns: DnsLookup = async (hostname) => {
  const lower = hostname.toLowerCase().replace(/\.+$/, "");
  const priv =
    lower === "localhost" ||
    /\.(localhost|local|internal|localdomain|home\.arpa|lan|home|corp|intranet)$/.test(
      lower,
    );
  return [{ address: priv ? "127.0.0.1" : "93.184.216.34" }];
};

function parseTokenSet(raw: unknown): OAuthTokenSet {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new OAuthTokenExchangeError("Non-object token response.", "parse");
  }
  const o = raw as Record<string, unknown>;
  const tokenType = typeof o.token_type === "string" ? o.token_type : undefined;
  if (tokenType && tokenType.toLowerCase() !== "bearer") {
    throw new OAuthTokenExchangeError("Unsupported token type.", "token_type");
  }
  const s = (k: string) =>
    typeof o[k] === "string" && o[k] ? (o[k] as string) : undefined;
  const exp = o.expires_in;
  return {
    ...(s("access_token") ? { accessToken: s("access_token") } : {}),
    ...(s("refresh_token") ? { refreshToken: s("refresh_token") } : {}),
    ...(typeof exp === "number" && Number.isFinite(exp) && exp > 0
      ? { expiresIn: exp }
      : {}),
    ...(typeof o.scope === "string" ? { scope: o.scope } : {}),
    ...(tokenType ? { tokenType } : {}),
    ...(typeof o.id_token === "string" ? { idToken: o.id_token } : {}),
    ...(s("key") ? { apiKey: s("key") } : {}),
    raw: o,
  };
}

function decodeCanonical(val: string | undefined, len?: number): Buffer {
  const buf = val ? Buffer.from(val, "base64url") : Buffer.alloc(0);
  if (
    (len ? buf.length !== len : !buf.length) ||
    buf.toString("base64url") !== val
  ) {
    throw new OAuthStateError("Invalid OAuth state envelope.", "invalid");
  }
  return buf;
}

export function createOAuthKit(options: OAuthKitOptions): OAuthKit {
  const stateKey = createHash("sha256")
    .update(options.encryptionKey)
    .update(STATE_KEY_DOMAIN)
    .digest();
  const now = options.now ?? Date.now;
  const lock = createRefreshLock();
  const effectiveDns =
    options.dnsLookup ??
    (options.fetchImpl ? offlineInjectedFetchDns : undefined);

  function sealState(payload: OAuthStatePayload): string {
    const validated = oauthStatePayloadSchema.parse(payload);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", stateKey, iv);
    cipher.setAAD(STATE_AAD);
    const ct = Buffer.concat([
      cipher.update(JSON.stringify(validated), "utf8"),
      cipher.final(),
    ]);
    return `${STATE_VERSION}.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${ct.toString("base64url")}`;
  }

  function openState(token: string): OAuthStatePayload {
    const parts = token.trim().split(".");
    if (parts.length !== 4 || parts[0] !== STATE_VERSION) {
      throw new OAuthStateError("Invalid OAuth state format.", "invalid");
    }
    const iv = decodeCanonical(parts[1], 12);
    const tag = decodeCanonical(parts[2], 16);
    const ct = decodeCanonical(parts[3]);
    let plaintext: string;
    try {
      const decipher = createDecipheriv("aes-256-gcm", stateKey, iv);
      decipher.setAAD(STATE_AAD);
      decipher.setAuthTag(tag);
      plaintext = Buffer.concat([
        decipher.update(ct),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      throw new OAuthStateError("OAuth state auth failed.", "tampered");
    }
    let parsed: OAuthStatePayload;
    try {
      parsed = oauthStatePayloadSchema.parse(JSON.parse(plaintext));
    } catch {
      throw new OAuthStateError("OAuth state payload is invalid.", "invalid");
    }
    if (parsed.expiresAt <= now()) {
      throw new OAuthStateError("OAuth state has expired.", "expired");
    }
    return parsed;
  }

  const safeFetchHttps = (
    url: string,
    init?: RequestInit,
    timeoutMs = OAUTH_REQUEST_TIMEOUT_MS,
  ) =>
    safeFetch(url, init, {
      allowedProtocols: ["https:"],
      maxRedirects: 0,
      timeoutMs,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(effectiveDns ? { dnsLookup: effectiveDns } : {}),
    });

  async function exchangeToken(
    req: TokenExchangeRequest,
  ): Promise<OAuthTokenSet> {
    const isJson =
      req.contentType === "json" || !(req.body instanceof URLSearchParams);
    const body = isJson
      ? JSON.stringify(
          req.body instanceof URLSearchParams
            ? Object.fromEntries(req.body.entries())
            : req.body,
        )
      : req.body;
    const headers: Record<string, string> = {
      "content-type": isJson
        ? "application/json"
        : "application/x-www-form-urlencoded",
      accept: "application/json",
      ...req.headers,
    };
    let response: Response;
    try {
      response = await safeFetchHttps(
        req.tokenUrl,
        { method: "POST", headers, body },
        req.timeoutMs ?? OAUTH_REQUEST_TIMEOUT_MS,
      );
    } catch (error) {
      if (error instanceof SafeFetchRefusedError) throw error;
      throw new OAuthTokenExchangeError(
        "Token endpoint unreachable.",
        "network",
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new OAuthTokenExchangeError(
        `Token endpoint answered ${response.status}.`,
        "http",
        response.status,
      );
    }
    try {
      return parseTokenSet(await response.json());
    } catch (err) {
      if (err instanceof OAuthTokenExchangeError) throw err;
      throw new OAuthTokenExchangeError("Invalid token JSON.", "parse");
    }
  }

  return {
    createPkcePair,
    sealState,
    openState,
    renderPopupCompleteHtml,
    exchangeToken,
    safeFetchHttps,
    withRefreshLock: lock.withRefreshLock,
    clearRefreshLock: lock.clear,
  };
}
