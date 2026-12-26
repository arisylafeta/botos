import { createHash, randomBytes } from "node:crypto";
import { seal, unseal } from "../auth/signed-value";
import type { CatalogueAuth } from "./catalogue";

export {
  decodeJwtClaims,
  extractAccountLabelFromClaims,
  extractAccountLabelFromTokenResponse,
  fetchAccountLabelFromUserinfo,
  isSafeOAuthEndpoint,
  type OAuthFetch,
  type RedeemedGrant,
  redeemAuthorizationCode,
  registerDynamicClient,
  revokeOAuthToken,
  sanitizeAccountLabel,
} from "./oauth-exchange";

const CONNECT_LABEL = "mcp-oauth-connect";
const STATE_TTL_MS = 10 * 60_000;
const CALLBACK_PATH = "/api/plugins/oauth/callback";

export type ConnectOrigin = "settings" | "admin" | "desktop" | "popup";

export type ConnectState = {
  userId: string;
  serverId: string;
  verifier: string;
  returnTo?: ConnectOrigin;
};

type SealedState = ConnectState & { exp: number };

export function redirectUriFor(publicUrl: string): string {
  return `${publicUrl.replace(/\/+$/, "")}${CALLBACK_PATH}`;
}

export function desktopReturnUrlFor(
  appUrl: string | undefined,
  serverId: string,
): string {
  const origin = appUrl?.replace(/\/+$/, "") ?? "";
  return `${origin}/desktop-return?app=${encodeURIComponent(serverId)}`;
}

export function popupReturnUrlFor(
  appUrl: string | undefined,
  serverId: string,
): string {
  const origin = appUrl?.replace(/\/+$/, "") ?? "";
  return `${origin}/api/plugins/oauth/popup-complete/${encodeURIComponent(serverId)}`;
}

export function connectedAccountsUrlFor(
  appUrl: string | undefined,
  where: { serverId: string } | { failed: true },
  returnTo: ConnectOrigin = "settings",
): string {
  const origin = appUrl?.replace(/\/+$/, "") ?? "";
  if (returnTo === "desktop" && "serverId" in where) {
    return desktopReturnUrlFor(appUrl, where.serverId);
  }
  if (returnTo === "popup" && "serverId" in where) {
    return popupReturnUrlFor(appUrl, where.serverId);
  }
  if (returnTo === "admin" && "serverId" in where) {
    return `${origin}/admin/plugins/${encodeURIComponent(where.serverId)}`;
  }
  const base = `${origin}/connections`;
  if ("serverId" in where) {
    return `${base}/${encodeURIComponent(where.serverId)}`;
  }
  return `${base}?connected=failed`;
}

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function renderOAuthPopupCompleteHtml(input: {
  appId: string;
  status: "connected" | "failed";
}): string {
  const payload = safeInlineJson({
    type: "supabots:oauth-complete",
    appId: input.appId,
    status: input.status,
  });
  const broadcastPayload = safeInlineJson({
    type: "app-connected",
    serverId: input.appId,
  });
  const message =
    input.status === "connected"
      ? "Connected! You can close this window."
      : "Connection wasn&#39;t completed. You can close this window and try again.";
  const title =
    input.status === "connected" ? "Connected" : "Connection incomplete";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>${title}</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 14px;
      color: CanvasText;
      background: Canvas;
      padding: 24px;
      text-align: center;
    }
    p { margin: 0; opacity: 0.85; }
  </style>
</head>
<body>
  <p>${message}</p>
  <script>
    (function () {
      var payload = ${payload};
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(payload, window.location.origin);
        }
      } catch (_err) {}
      try {
        if (payload.status === "connected" && typeof BroadcastChannel !== "undefined") {
          var channel = new BroadcastChannel("supabots-app-connect");
          channel.postMessage(${broadcastPayload});
          channel.close();
        }
      } catch (_err) {}
      try {
        window.close();
      } catch (_err) {}
    })();
  </script>
</body>
</html>`;
}

export function createVerifier(): string {
  return randomBytes(48).toString("base64url");
}

export function challengeFor(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export async function sealConnectState(
  state: ConnectState,
  encryptionKey: string,
  now: number = Date.now(),
): Promise<string> {
  const payload: SealedState = { ...state, exp: now + STATE_TTL_MS };
  return seal(JSON.stringify(payload), encryptionKey, CONNECT_LABEL);
}

export async function readConnectState(
  sealed: string,
  encryptionKey: string,
  now: number = Date.now(),
): Promise<ConnectState | null> {
  const value = await unseal(sealed, encryptionKey, CONNECT_LABEL);
  if (!value) return null;
  try {
    const payload = JSON.parse(value) as Partial<SealedState>;
    if (
      typeof payload.userId !== "string" ||
      !payload.userId ||
      typeof payload.serverId !== "string" ||
      !payload.serverId ||
      typeof payload.verifier !== "string" ||
      !payload.verifier ||
      typeof payload.exp !== "number" ||
      payload.exp <= now
    ) {
      return null;
    }
    return {
      userId: payload.userId,
      serverId: payload.serverId,
      verifier: payload.verifier,
      returnTo:
        payload.returnTo === "admin" ||
        payload.returnTo === "desktop" ||
        payload.returnTo === "popup"
          ? payload.returnTo
          : "settings",
    };
  } catch {
    return null;
  }
}

const RESERVED_AUTHORIZATION_PARAMS: ReadonlySet<string> = new Set([
  "client_id",
  "redirect_uri",
  "response_type",
  "state",
  "code_challenge",
  "code_challenge_method",
]);

export function authorizationUrlFor(input: {
  auth: Extract<CatalogueAuth, { kind: "user-oauth" }>;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(input.auth.authorizationUrl);
  const params = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
  });
  if (input.auth.scopes.length > 0) {
    params.set("scope", input.auth.scopes.join(" "));
  }
  for (const [name, value] of Object.entries(
    input.auth.authorizationParams ?? {},
  )) {
    if (RESERVED_AUTHORIZATION_PARAMS.has(name)) {
      throw new Error(
        `authorizationParams may not set "${name}": it is one of the flow's own security ` +
          "parameters (client_id, redirect_uri, response_type, state, code_challenge, " +
          "code_challenge_method) and must never be rewritten by a catalogue entry.",
      );
    }
    params.set(name, value);
  }
  url.search = params.toString();
  return url.toString();
}
