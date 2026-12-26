import { decryptOAuthToken, setTokenUtil } from "better-auth/oauth2";
import { eq } from "drizzle-orm";
import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import { createEnterpriseStore } from "../admin/settings-store";
import {
  type AuthConfig,
  type MicrosoftAuthConfig,
  namesNoDirectory,
} from "../config";
import type { Database } from "../db/client";
import { sessions } from "../db/schema";
import { emailAllowed } from "./email-domain";
import { EntraTokenRefusedError } from "./entra-refusal";
import {
  bearerJwt,
  ENTRA_ASSERTION_MARGIN_MS,
  ENTRA_AUTHORITY,
  ENTRA_JWT_BEARER,
  ENTRA_REUSE_MARGIN_MS,
  heldTokens,
  type MintedEntraToken,
  requestEntraToken,
  resourceOf,
} from "./entra-tokens";
import type { AuthService } from "./guards";
import type { createAuth } from "./index";
import { decideSignInMethod } from "./sign-in-policy";

export { heldTokens };

type Session = {
  user: {
    id: string;
    email: string;
    name?: string | null;
    image?: string | null;
  };
};

/**
 * Microsoft Entra inbound bearer verification and downstream on-behalf-of token exchange.
 */
export function createEntra(options: {
  microsoft: MicrosoftAuthConfig;
  authConfig: AuthConfig;
  auth: ReturnType<typeof createAuth>;
  database: Database;
  isRevoked?: (email: string) => Promise<boolean>;
}) {
  const { microsoft, authConfig, auth } = options;
  const enterprise = createEnterpriseStore(options.database);
  const tenant = microsoft.tenantId;

  const acceptsInbound = !namesNoDirectory(tenant);
  const issuer = `${ENTRA_AUTHORITY}/${tenant}/v2.0`;
  const audiences = [microsoft.clientId, resourceOf(microsoft.apiScope)];
  const allowedClients = new Set(microsoft.allowedClients);
  const keys = createRemoteJWKSet(
    new URL(`${ENTRA_AUTHORITY}/${tenant}/discovery/v2.0/keys`),
  );

  const inbound = heldTokens();
  const issued = heldTokens();
  const pending = new Map<string, Promise<string>>();
  const vouched = new Set<string>();

  async function context() {
    return (await auth.$context) as unknown as Parameters<
      typeof decryptOAuthToken
    >[1];
  }

  async function admits(email: string): Promise<boolean> {
    const verdict = await decideSignInMethod({
      method: "oauth",
      email,
      ssoRequired: async () => (await enterprise.settings()).ssoRequired,
      initialAdminEmails: authConfig.initialAdminEmails,
    });
    if (verdict === "refuse") return false;
    if (
      !emailAllowed(
        email,
        authConfig.allowedEmails ?? [],
        authConfig.allowedEmailDomains,
      )
    ) {
      return false;
    }
    return !(await options.isRevoked?.(email));
  }

  async function owner(claims: { iss: string; oid: string }) {
    const found = await (await context()).internalAdapter.findAccountOwnerByKey(
      { issuer: claims.iss, accountId: claims.oid },
    );
    return found?.kind === "owned" ? found.user : null;
  }

  function forget(userId: string): void {
    inbound.delete(userId);
    for (const key of issued.keys()) {
      if (key.startsWith(`${userId}\n`)) issued.delete(key);
    }
  }

  async function reused(
    key: string,
    mint: () => Promise<MintedEntraToken>,
  ): Promise<string> {
    const held = issued.get(key);
    if (held && held.expiresAt - ENTRA_REUSE_MARGIN_MS > Date.now()) {
      return held.token;
    }
    const waiting = pending.get(key);
    if (waiting) return await waiting;
    const minting = mint().then(({ token, expiresAt }) => {
      issued.set(key, { token, expiresAt });
      return token;
    });
    pending.set(key, minting);
    try {
      return await minting;
    } finally {
      pending.delete(key);
    }
  }

  async function sessionFrom(headers: Headers): Promise<Session | null> {
    const token = acceptsInbound ? bearerJwt(headers) : null;
    if (!token) return null;
    try {
      if (decodeJwt(token).iss !== issuer) return null;
    } catch {
      return null;
    }

    let claims: { iss: string; oid: string; exp: number };
    let client: string;
    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer,
        audience: audiences,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "oid", "scp"],
      });
      if (typeof payload.oid !== "string" || typeof payload.scp !== "string") {
        return null;
      }
      claims = { iss: issuer, oid: payload.oid, exp: payload.exp as number };
      client = typeof payload.azp === "string" ? payload.azp.toLowerCase() : "";
    } catch {
      return null;
    }

    if (!allowedClients.has(client)) {
      console.warn(
        JSON.stringify({
          type: "entra-token-client-not-allowed",
          note: "A valid Entra token arrived from an app MICROSOFT_OAUTH_ALLOWED_CLIENTS does not list, and was refused.",
          client: client || null,
        }),
      );
      return null;
    }

    let user = await owner(claims);
    if (user) {
      if (!(await admits(user.email))) {
        forget(user.id);
        return null;
      }
    } else {
      vouched.add(token);
      let signedIn: Awaited<ReturnType<typeof auth.api.signInSocial>>;
      try {
        signedIn = await auth.api.signInSocial({
          body: { provider: "microsoft", idToken: { token } },
        });
      } catch (error) {
        console.warn(
          JSON.stringify({
            type: "entra-token-sign-in-refused",
            note: "A valid Entra token arrived for somebody Supabots has not seen, and signing them in was refused.",
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        return null;
      } finally {
        vouched.delete(token);
      }
      if ("token" in signedIn && typeof signedIn.token === "string") {
        await options.database
          .delete(sessions)
          .where(eq(sessions.token, signedIn.token));
      }
      user = await owner(claims);
      if (!user) return null;
    }

    inbound.set(user.id, { token, expiresAt: claims.exp * 1_000 });
    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        image: user.image ?? null,
      },
    };
  }

  async function assertionFor(userId: string): Promise<string> {
    const sent = inbound.get(userId);
    if (sent && sent.expiresAt - ENTRA_ASSERTION_MARGIN_MS > Date.now()) {
      return sent.token;
    }

    return await reused(`${userId}\n${microsoft.apiScope}`, async () => {
      const ctx = await context();
      const account = (await ctx.internalAdapter.findAccounts(userId))
        .filter((row) => row.providerId === "microsoft" && row.refreshToken)
        .sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt))[0];
      if (!account?.refreshToken) {
        throw new EntraTokenRefusedError(
          "no-sign-in",
          "This person has no Microsoft sign-in stored.",
        );
      }
      const refreshToken = await decryptOAuthToken(account.refreshToken, ctx);
      const minted = await requestEntraToken(
        microsoft,
        tenant,
        {
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          scope: microsoft.apiScope,
        },
        "sign-in",
      );
      if (minted.refreshToken && minted.refreshToken !== refreshToken) {
        await ctx.internalAdapter.updateAccount(account.id, {
          refreshToken: await setTokenUtil(minted.refreshToken, ctx),
        });
      }
      return minted;
    });
  }

  async function tokenFor(userId: string, scope: string): Promise<string> {
    const person = await (await context()).internalAdapter.findUserById(userId);
    if (!person || !(await admits(person.email))) {
      forget(userId);
      throw new EntraTokenRefusedError(
        "not-admitted",
        "This person may no longer use Supabots.",
      );
    }
    return await reused(`${userId}\n${scope}`, async () => {
      const assertion = await assertionFor(userId);
      const { tid } = decodeJwt(assertion);
      return await requestEntraToken(
        microsoft,
        typeof tid === "string" && tid ? tid : tenant,
        {
          grant_type: ENTRA_JWT_BEARER,
          assertion,
          scope,
          requested_token_use: "on_behalf_of",
        },
        "on-behalf-of",
      );
    });
  }

  return {
    sessionFrom,
    tokenFor,
    vouches: (token: string) => vouched.has(token),
  };
}

export function withEntraBearer(
  auth: AuthService,
  entra: Pick<ReturnType<typeof createEntra>, "sessionFrom">,
): AuthService {
  return {
    handler: (request) => auth.handler(request),
    api: {
      getSession: async (input) =>
        (await entra.sessionFrom(input.headers)) ??
        (await auth.api.getSession(input)),
    },
  };
}
