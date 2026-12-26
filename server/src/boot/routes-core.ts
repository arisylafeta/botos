import { Hono, type MiddlewareHandler } from "hono";
import { serveStatic } from "hono/bun";
import { enterpriseControls } from "../admin/controls";
import { createEnterpriseGate } from "../admin/gate";
import {
  type AuditEventType,
  type AuditStore,
  recordAuditEvent,
} from "../audit";
import type { AppVariables, AuthService, RoleRepository } from "../auth/guards";
import type { IdentityProviderStore } from "../auth/identity-provider-store";
import { desktopAuthPage } from "../auth/native-browser";
import { configuredAuthProviders, type DeploymentConfig } from "../config";
import { createEditionGate } from "../edition-routes";
import { createReleaseStatusRoutes } from "../release-status";
import { defineRouteModule, type RouteModule } from "../transport/factory";
import {
  DIRECTORY_PATH as WEB_BOT_AUTH_DIRECTORY_PATH,
  directoryResponse as webBotAuthDirectory,
} from "../web-bot-auth";
import type { ServerModule } from "./module";

const ADMIN_ONLY_AUTH_ROUTES = new Set([
  "/api/auth/sso/register",
  "/api/auth/sso/update-provider",
  "/api/auth/sso/delete-provider",
]);

const AUTH_ROUTE_EVENTS: Record<string, AuditEventType | undefined> = {
  "/api/auth/sso/register": "identity_provider.registered",
  "/api/auth/sso/delete-provider": "identity_provider.removed",
};

export function createPublicCoreModule(deps: {
  config: DeploymentConfig;
  identityProviders?: IdentityProviderStore;
}): ServerModule {
  const { config, identityProviders } = deps;
  const health = new Hono().get("/", (c) => c.json({ status: "ok" }));
  const capabilities = new Hono().get("/", async (c) =>
    c.json({
      mode: config.runtime.mode,
      durableHistory: config.runtime.durableHistory,
      generativeUi: config.generativeUi,
      selfHostBanner:
        config.edition === "personal" ? false : config.selfHostBanner,
      localEvaluation: config.singleUser,
      edition: config.edition,
      transcription: Boolean(config.transcription),
      voice: Boolean(config.voice),
      authProviders: configuredAuthProviders(config.auth),
      ssoConfigured: ((await identityProviders?.list()) ?? []).length > 0,
      ssoRequired:
        enterpriseControls()?.snapshot()?.settings.ssoRequired === true,
    }),
  );

  const routes: RouteModule[] = [
    defineRouteModule({
      name: "health",
      basePath: "/health",
      trustTier: "public-allowlisted",
      router: health,
    }),
    defineRouteModule({
      name: "release-status",
      basePath: "/",
      trustTier: "public-allowlisted",
      router: createReleaseStatusRoutes(),
    }),
  ];

  const webBotAuth = config.webBotAuth;
  if (webBotAuth) {
    const dir = new Hono().get("/", (c) =>
      webBotAuthDirectory(c.req.raw, webBotAuth),
    );
    routes.push(
      defineRouteModule({
        name: "web-bot-auth-directory",
        basePath: WEB_BOT_AUTH_DIRECTORY_PATH,
        trustTier: "public-allowlisted",
        router: dir,
      }),
    );
  }

  routes.push(
    defineRouteModule({
      name: "capabilities",
      basePath: "/api/capabilities",
      trustTier: "public-allowlisted",
      router: capabilities,
    }),
  );

  return { name: "public-core", routes };
}

export function createEditionAndAuthModule(deps: {
  config: DeploymentConfig;
  auth?: AuthService;
  roleRepository?: RoleRepository;
  auditStore?: AuditStore;
}): ServerModule {
  const { config, auth, roleRepository, auditStore } = deps;
  const authRouter = new Hono();

  authRouter.on(["GET", "POST"], "/*", async (context) => {
    const pathname = new URL(context.req.url).pathname;
    if (
      context.req.method === "GET" &&
      pathname === "/api/auth/desktop" &&
      !config.organizationAuthUrl
    ) {
      return desktopAuthPage(
        context.req.raw,
        configuredAuthProviders(config.auth),
      );
    }
    if (!auth) {
      if (
        config.singleUser &&
        context.req.method === "POST" &&
        pathname === "/api/auth/sign-out"
      ) {
        return context.json({ success: true });
      }
      return context.json(
        { error: "No identity provider is configured." },
        503,
      );
    }

    if (ADMIN_ONLY_AUTH_ROUTES.has(pathname)) {
      const session = await auth.api.getSession({
        headers: context.req.raw.headers,
        query: { disableCookieCache: true },
      });
      const roles = session?.user
        ? ((await roleRepository?.rolesForUser(session.user.id)) ?? [])
        : [];
      if (!roles.includes("admin")) {
        return context.json(
          { error: "Only an admin can change identity providers." },
          403,
        );
      }
    }

    const eventType = AUTH_ROUTE_EVENTS[pathname] ?? undefined;
    const named =
      auditStore && eventType
        ? ((await context.req.raw
            .clone()
            .json()
            .catch(() => null)) as { providerId?: unknown } | null)
        : null;

    const answer = await auth.handler(context.req.raw);

    if (auditStore && eventType && answer.ok) {
      const session = await auth.api.getSession({
        headers: context.req.raw.headers,
        query: { disableCookieCache: true },
      });
      await recordAuditEvent(auditStore, {
        eventType,
        targetType: "identity_provider",
        ...(typeof named?.providerId === "string"
          ? { targetId: named.providerId }
          : {}),
        ...(session?.user ? { actorUserId: session.user.id } : {}),
        payload: {
          ...(typeof named?.providerId === "string"
            ? { providerId: named.providerId }
            : {}),
          ...(session?.user?.email ? { by: session.user.email } : {}),
        },
      });
    }
    return answer;
  });

  return {
    name: "edition-and-auth",
    middleware: [
      { path: "/api/*", handler: createEditionGate(config.edition) },
    ],
    routes: [
      defineRouteModule({
        name: "auth",
        basePath: "/api/auth",
        trustTier: "public-allowlisted",
        router: authRouter,
      }),
    ],
  };
}

export function createEnterpriseGateModule(deps: {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  auth?: AuthService;
}): ServerModule {
  const scimRouter = new Hono();
  scimRouter.on(["PUT", "PATCH", "DELETE"], "/*", (context) =>
    deps.auth
      ? deps.auth.handler(context.req.raw)
      : context.json({ error: "No identity provider is configured." }, 503),
  );
  return {
    name: "enterprise-gate",
    middleware: [
      { path: "/api/*", handler: createEnterpriseGate(deps.requireUser) },
    ],
    routes: [
      defineRouteModule({
        name: "auth-scim",
        basePath: "/api/auth/scim",
        trustTier: "machine-callback",
        selfGuarded: true,
        router: scimRouter,
      }),
    ],
  };
}

export function createSpaStaticModule(
  appDistDir: string | undefined,
): ServerModule | null {
  if (!appDistDir) return null;
  const root = appDistDir;
  const isStaging =
    process.env.SUPABOTS_ENV?.trim().toLowerCase() === "staging";
  const appendFrameSrcSelf = (existing: string | null): string => {
    if (!existing?.trim()) return "frame-src 'self' blob:";
    if (/\bframe-src\b/i.test(existing)) return existing;
    return `${existing.trim().replace(/;\s*$/, "")}; frame-src 'self' blob:`;
  };
  const serveIndexHtml = async () => {
    const index = Bun.file(`${root}/index.html`);
    if (!(await index.exists())) return null;
    const headers = {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache, no-store, must-revalidate",
      "content-security-policy": "frame-src 'self' blob:",
    };
    if (!isStaging) return new Response(index, { headers });
    const html = (await index.text())
      .replace("<html", '<html data-supabots-env="staging"')
      .replace('href="/favicon.svg"', 'href="/favicon-staging.svg"')
      .replace("<title>Supabots</title>", "<title>[STAGING] Supabots</title>");
    return new Response(html, { headers });
  };

  const spa = new Hono();
  spa.use("/*", async (context, next) => {
    const path = context.req.path;
    if (isStaging && (path === "/" || path === "/index.html")) {
      const res = await serveIndexHtml();
      if (res) return res;
    }
    await next();
    if (path === "/" || path === "/index.html" || path === "/sw.js") {
      context.header("cache-control", "no-cache, no-store, must-revalidate");
    }
    if (path === "/" || path === "/index.html") {
      context.header(
        "content-security-policy",
        appendFrameSrcSelf(context.res.headers.get("content-security-policy")),
      );
    }
  });
  spa.use("/*", serveStatic({ root }));
  spa.get("*", async (context) => {
    if (
      context.req.path.startsWith("/api") ||
      context.req.path.startsWith("/assets/")
    ) {
      context.header("cache-control", "no-store");
      return context.notFound();
    }
    const res = await serveIndexHtml();
    return res ?? context.notFound();
  });

  return {
    name: "spa-static",
    routes: [
      defineRouteModule({
        name: "spa-static",
        basePath: "/",
        trustTier: "public-allowlisted",
        router: spa,
      }),
    ],
  };
}
