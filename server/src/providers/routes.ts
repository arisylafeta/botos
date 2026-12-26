/**
 * HTTP routes for Web Model Provider OAuth and encrypted Provider API Keys.
 */

import type {
  ProviderKeyMutationResponse,
  ProviderKeysStatusResponse,
} from "@openbot/shared/provider-registry";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { type AppVariables, requireAdmin } from "../auth/guards";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "../chat/types";
import {
  deleteProviderApiKey,
  normalizeVaultKeyProvider,
  resolveAllProviderKeyStatuses,
  resolveProviderKeyStatus,
  saveProviderApiKey,
  validateProviderApiKey,
} from "./keys";
import type { CredentialAdminService } from "./vault-crypto";
import type { WebProviderOAuthService } from "./web-providers";
import {
  DEFAULT_ORG_ID,
  isWebOAuthProviderId,
  renderProviderOAuthPopupHtml,
  WebProviderOAuthError,
} from "./web-types";

type OAuthErrorStatus = 400 | 401 | 403 | 404 | 429 | 502 | 503 | 504;
type AuthContext = Context<{ Variables: AppVariables }>;

export type WebProviderOAuthRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  service: WebProviderOAuthService;
  resolveOrganizationId?: (headers: Headers) => string | undefined;
};

export type ProviderKeyRouteDeps = {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  credentialService?: CredentialAdminService;
  env?: Readonly<Record<string, string | undefined>>;
  onProviderKeyChanged?: () => void;
};

function organizationIdOf(
  headers: Headers,
  resolver?: (headers: Headers) => string | undefined,
): string {
  return (
    resolver?.(headers)?.trim() ||
    headers.get("openbot-organization")?.trim() ||
    DEFAULT_ORG_ID
  );
}

function guardAdminMutation(context: AuthContext): Response | null {
  context.header("Cache-Control", "no-store");
  const denied = requireAdmin(context);
  if (denied) return denied;
  if (context.req.header(CHAT_CSRF_HEADER) !== CHAT_CSRF_VALUE) {
    return context.json(
      { error: "Missing required CSRF protection header." },
      403,
    );
  }
  return null;
}

function oauthErrorResponse(context: AuthContext, error: unknown): Response {
  if (error instanceof WebProviderOAuthError) {
    return context.json(
      { error: error.message },
      error.status as OAuthErrorStatus,
    );
  }
  throw error;
}

function htmlPopupResponse(html: string, status: number): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export function createWebProviderOAuthRoutes(deps: WebProviderOAuthRouteDeps) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const orgOf = (c: AuthContext) =>
    organizationIdOf(c.req.raw.headers, deps.resolveOrganizationId);

  routes.get(
    "/api/providers/oauth/status",
    deps.requireUser,
    async (context) => {
      context.header("Cache-Control", "no-store");
      const denied = requireAdmin(context);
      if (denied) return denied;
      return context.json(await deps.service.getStatus());
    },
  );

  routes.get(
    "/api/providers/oauth/sessions/:sessionId",
    deps.requireUser,
    async (context) => {
      context.header("Cache-Control", "no-store");
      const denied = requireAdmin(context);
      if (denied) return denied;
      try {
        return context.json(
          deps.service.getRelaySession({
            sessionId: context.req.param("sessionId"),
            actorId: context.var.actor.id,
            organizationId: orgOf(context),
          }),
        );
      } catch (error) {
        return oauthErrorResponse(context, error);
      }
    },
  );

  routes.post(
    "/api/providers/oauth/sessions/:sessionId/code",
    deps.requireUser,
    async (context) => {
      const blocked = guardAdminMutation(context);
      if (blocked) return blocked;
      const body = (await context.req.json().catch(() => null)) as {
        code?: unknown;
      } | null;
      if (!body || typeof body.code !== "string" || !body.code.trim()) {
        return context.json(
          { error: "Provide the authorization code or redirect URL." },
          400,
        );
      }
      try {
        return context.json(
          await deps.service.submitRelayCode({
            sessionId: context.req.param("sessionId"),
            code: body.code,
            actorId: context.var.actor.id,
            organizationId: orgOf(context),
          }),
        );
      } catch (error) {
        return oauthErrorResponse(context, error);
      }
    },
  );

  routes.delete(
    "/api/providers/oauth/sessions/:sessionId",
    deps.requireUser,
    async (context) => {
      const blocked = guardAdminMutation(context);
      if (blocked) return blocked;
      try {
        return context.json(
          deps.service.cancelRelaySession({
            sessionId: context.req.param("sessionId"),
            actorId: context.var.actor.id,
            organizationId: orgOf(context),
          }),
        );
      } catch (error) {
        return oauthErrorResponse(context, error);
      }
    },
  );

  routes.post(
    "/api/providers/oauth/:provider/start",
    deps.requireUser,
    async (context) => {
      const blocked = guardAdminMutation(context);
      if (blocked) return blocked;
      const rawProvider = context.req.param("provider");
      if (!isWebOAuthProviderId(rawProvider)) {
        return context.json(
          { error: "Unsupported OAuth model provider." },
          404,
        );
      }
      const body = (await context.req.json().catch(() => null)) as {
        enterpriseDomain?: unknown;
      } | null;
      const enterpriseDomain =
        typeof body?.enterpriseDomain === "string"
          ? body.enterpriseDomain
          : undefined;
      try {
        return context.json(
          await deps.service.startAuthorization({
            provider: rawProvider,
            actorId: context.var.actor.id,
            organizationId: orgOf(context),
            ...(enterpriseDomain ? { enterpriseDomain } : {}),
          }),
        );
      } catch (error) {
        return oauthErrorResponse(context, error);
      }
    },
  );

  routes.get(
    "/api/providers/oauth/:provider/callback",
    deps.requireUser,
    async (context) => {
      const denied = requireAdmin(context);
      if (denied) return denied;
      const rawProvider = context.req.param("provider");
      if (!isWebOAuthProviderId(rawProvider)) {
        return htmlPopupResponse(
          renderProviderOAuthPopupHtml({
            provider: rawProvider,
            status: "failed",
            error: "Unsupported OAuth model provider.",
            fallbackUrl: deps.service.fallbackSettingsUrl,
          }),
          404,
        );
      }
      const outcome = await deps.service.handleCallback({
        provider: rawProvider,
        code: context.req.query("code"),
        state: context.req.query("state"),
        error: context.req.query("error"),
        actorId: context.var.actor.id,
        organizationId: orgOf(context),
      });
      if (!outcome.ok) {
        return htmlPopupResponse(
          renderProviderOAuthPopupHtml({
            provider: rawProvider,
            status: "failed",
            error: outcome.error,
            fallbackUrl: deps.service.fallbackSettingsUrl,
          }),
          outcome.status,
        );
      }
      return htmlPopupResponse(
        renderProviderOAuthPopupHtml({
          provider: rawProvider,
          status: "connected",
          ...(outcome.email ? { email: outcome.email } : {}),
          fallbackUrl: deps.service.fallbackSettingsUrl,
        }),
        200,
      );
    },
  );

  routes.delete(
    "/api/providers/oauth/:provider",
    deps.requireUser,
    async (context) => {
      const blocked = guardAdminMutation(context);
      if (blocked) return blocked;
      const rawProvider = context.req.param("provider");
      if (!isWebOAuthProviderId(rawProvider)) {
        return context.json(
          { error: "Unsupported OAuth model provider." },
          404,
        );
      }
      return context.json(
        await deps.service.disconnect({
          provider: rawProvider,
          actorId: context.var.actor.id,
          organizationId: orgOf(context),
        }),
      );
    },
  );

  return routes;
}

export function createProviderKeyRoutes(deps: ProviderKeyRouteDeps) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const env = deps.env ?? process.env;

  routes.get("/api/providers/keys", deps.requireUser, async (context) => {
    context.header("Cache-Control", "no-store");
    const credentials = deps.credentialService
      ? await deps.credentialService.list()
      : [];
    const response: ProviderKeysStatusResponse = {
      providers: resolveAllProviderKeyStatuses({
        credentials,
        env,
        deploymentModelKey: deps.credentialService?.modelKey,
      }),
      canEdit: context.var.actor.role === "admin",
    };
    return context.json(response);
  });

  routes.put(
    "/api/providers/keys/:provider",
    deps.requireUser,
    async (context) => {
      const blocked = guardAdminMutation(context);
      if (blocked) return blocked;
      if (!deps.credentialService) {
        return context.json(
          { error: "Credential storage is not configured." },
          503,
        );
      }
      const provider = normalizeVaultKeyProvider(context.req.param("provider"));
      if (!provider) {
        return context.json({ error: "Unsupported model provider." }, 404);
      }
      const body = (await context.req.json().catch(() => null)) as {
        apiKey?: unknown;
      } | null;
      const checked = validateProviderApiKey(body?.apiKey);
      if (!checked.ok) return context.json({ error: checked.error }, 400);

      await saveProviderApiKey({
        credentialService: deps.credentialService,
        provider,
        apiKey: checked.apiKey,
        actorUserId: context.var.actor.id,
      });
      deps.onProviderKeyChanged?.();
      const credentials = await deps.credentialService.list();
      const response: ProviderKeyMutationResponse = {
        provider: resolveProviderKeyStatus({
          provider,
          credentials,
          env,
          deploymentModelKey: deps.credentialService.modelKey,
        }),
      };
      return context.json(response);
    },
  );

  routes.delete(
    "/api/providers/keys/:provider",
    deps.requireUser,
    async (context) => {
      const blocked = guardAdminMutation(context);
      if (blocked) return blocked;
      if (!deps.credentialService) {
        return context.json(
          { error: "Credential storage is not configured." },
          503,
        );
      }
      const provider = normalizeVaultKeyProvider(context.req.param("provider"));
      if (!provider) {
        return context.json({ error: "Unsupported model provider." }, 404);
      }
      const removed = await deleteProviderApiKey({
        credentialService: deps.credentialService,
        provider,
        actorUserId: context.var.actor.id,
      });
      if (removed) deps.onProviderKeyChanged?.();
      const credentials = await deps.credentialService.list();
      const response: ProviderKeyMutationResponse = {
        provider: resolveProviderKeyStatus({
          provider,
          credentials,
          env,
          deploymentModelKey: deps.credentialService.modelKey,
        }),
        removed,
      };
      return context.json(response);
    },
  );

  return routes;
}
