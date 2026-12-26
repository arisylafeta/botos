import type { Hono, MiddlewareHandler } from "hono";
import type { DeploymentConfig } from "../config";
import publicAllowlistData from "../security/public-routes.allowlist.json";
import {
  type AppEnv,
  isRouteTrustTier,
  ROUTE_TRUST_TIERS,
  type RouteModule,
  type RouteTrustTier,
} from "../transport/factory";

export interface SweepDescriptor {
  readonly name: string;
  readonly start: () => { stop: () => void };
}

export interface ModuleMiddleware {
  readonly path: string;
  readonly handler: MiddlewareHandler;
}

export interface ServerModule {
  readonly name: string;
  readonly middleware?: readonly ModuleMiddleware[];
  readonly routes?: readonly RouteModule[];
  readonly sweeps?: readonly SweepDescriptor[];
  start?(): Promise<void>;
  stop?(): Promise<void>;
}

export interface PublicRouteAllowlistEntry {
  readonly name: string;
  readonly basePath: string;
  readonly reason: string;
}

export interface CreateAppOptions {
  readonly config: DeploymentConfig;
  readonly modules: readonly ServerModule[];
  readonly trustGuards: {
    readonly originGuard: MiddlewareHandler;
    readonly singleUserGate?: MiddlewareHandler;
  };
  readonly authMiddleware: Record<
    Exclude<RouteTrustTier, "public-allowlisted">,
    MiddlewareHandler
  >;
  readonly publicAllowlist?: readonly PublicRouteAllowlistEntry[];
  readonly onConfigurePreRoutes?: (app: Hono<AppEnv>) => void;
  readonly onConfigurePostRoutes?: (app: Hono<AppEnv>) => void;
}

const DEFAULT_PUBLIC_ALLOWLIST: readonly PublicRouteAllowlistEntry[] =
  publicAllowlistData.routes;

function normalizeBasePath(basePath: string): string {
  if (basePath === "/") return "/";
  return basePath.replace(/\/+$/, "");
}

function allowlistKey(name: string, basePath: string): string {
  return `${name}::${normalizeBasePath(basePath)}`;
}

/**
 * Validates every `RouteModule` fail-closed at boot:
 * 1. `trustTier` MUST be present and one of the 5 canonical tiers.
 * 2. Any `public-allowlisted` route MUST appear by exact `(name, basePath)` in
 *    `server/src/security/public-routes.allowlist.json`.
 */
export function validateRouteModule(
  route: RouteModule,
  allowlist: readonly PublicRouteAllowlistEntry[] = DEFAULT_PUBLIC_ALLOWLIST,
): void {
  const name = typeof route?.name === "string" ? route.name.trim() : "";
  const basePath =
    typeof route?.basePath === "string" ? route.basePath.trim() : "";
  if (!name || !basePath.startsWith("/")) {
    throw new Error(
      `[Invalid RouteModule declaration "${name || "<unnamed>"}"] — Every RouteModule must specify a non-empty name and a basePath starting with "/" — Fix: pass a valid RouteModule created via defineRouteModule().`,
    );
  }
  if (!isRouteTrustTier(route.trustTier)) {
    throw new Error(
      `[Missing or invalid RouteModule.trustTier on "${name}" (${basePath})] — Law 10 requires every RouteModule to declare an explicit trustTier — Fix: set trustTier to one of ${ROUTE_TRUST_TIERS.join(" | ")}.`,
    );
  }
  if (route.trustTier === "public-allowlisted") {
    const allowed = new Set(
      allowlist.map((entry) => allowlistKey(entry.name, entry.basePath)),
    );
    if (!allowed.has(allowlistKey(name, basePath))) {
      throw new Error(
        `[Un-allowlisted public route "${name}" at "${basePath}"] — Every public-allowlisted RouteModule must be explicitly approved in server/src/security/public-routes.allowlist.json — Fix: tighten trustTier to "authenticated"|"org-scoped"|"admin-only"|"machine-callback" or add an approved entry to server/src/security/public-routes.allowlist.json.`,
      );
    }
  }
}

function tierPatternFor(basePath: string): readonly string[] {
  const normalized = normalizeBasePath(basePath);
  if (normalized === "/") return ["/*"];
  return [normalized, `${normalized}/*`];
}

export function mountServerModules(
  app: Hono<AppEnv>,
  options: CreateAppOptions,
): void {
  const allowlist = options.publicAllowlist ?? DEFAULT_PUBLIC_ALLOWLIST;

  // Validate ALL route modules up front before mounting any route (fail-closed boot).
  for (const mod of options.modules) {
    for (const route of mod.routes ?? []) {
      validateRouteModule(route, allowlist);
    }
  }

  // Mandatory front-door trust guards ahead of `/api/*`.
  app.use("/api/*", options.trustGuards.originGuard);
  if (options.trustGuards.singleUserGate) {
    app.use("/api/*", options.trustGuards.singleUserGate);
  }

  options.onConfigurePreRoutes?.(app);

  for (const mod of options.modules) {
    for (const mw of mod.middleware ?? []) {
      app.use(mw.path, mw.handler);
    }
    for (const route of mod.routes ?? []) {
      if (route.trustTier !== "public-allowlisted" && !route.selfGuarded) {
        const guard = options.authMiddleware[route.trustTier];
        for (const pattern of tierPatternFor(route.basePath)) {
          app.use(pattern, guard);
        }
      }
      route.mount(app);
    }
  }

  options.onConfigurePostRoutes?.(app);
}

export interface StartedModules {
  stop(): Promise<void>;
}

export async function startServerModules(
  modules: readonly ServerModule[],
): Promise<StartedModules> {
  const startedModules: ServerModule[] = [];
  const runningSweeps: Array<{ name: string; stop: () => void }> = [];

  try {
    for (const mod of modules) {
      if (mod.start) await mod.start();
      startedModules.push(mod);
      for (const sweep of mod.sweeps ?? []) {
        const handle = sweep.start();
        runningSweeps.push({ name: sweep.name, stop: handle.stop });
      }
    }
  } catch (error) {
    for (const sweep of runningSweeps.reverse()) {
      try {
        sweep.stop();
      } catch {}
    }
    for (const mod of startedModules.reverse()) {
      await mod.stop?.().catch(() => {});
    }
    throw error;
  }

  return {
    async stop() {
      for (const sweep of [...runningSweeps].reverse()) {
        try {
          sweep.stop();
        } catch {}
      }
      await Promise.allSettled(
        [...startedModules].reverse().map((mod) => mod.stop?.()),
      );
    },
  };
}
