import {
  type Env,
  Hono,
  type MiddlewareHandler,
  type Schema,
  type ValidationTargets,
} from "hono";
import { createFactory } from "hono/factory";
import type { HonoBase } from "hono/hono-base";
import { validator } from "hono/validator";
import type { z } from "zod";
import type { AppVariables } from "../auth/guards";
import type { FrontDoorBindings } from "../request-trust";

/**
 * Layer 3 Transport Kernel — ZERO `db/` or `drizzle-orm` imports.
 */
export const ROUTE_TRUST_TIERS = [
  "public-allowlisted",
  "authenticated",
  "org-scoped",
  "admin-only",
  "machine-callback",
] as const;

export type RouteTrustTier = (typeof ROUTE_TRUST_TIERS)[number];

export interface AppEnv {
  Variables: AppVariables;
  Bindings: Partial<FrontDoorBindings>;
}

export type ValidationTarget = keyof ValidationTargets;

export interface MountableRouter {
  readonly routes: readonly unknown[];
}

export interface RouteModuleSpec<
  TEnv extends Env = Env,
  TSchema extends Schema = Schema,
  TBasePath extends string = string,
> {
  readonly name: string;
  readonly basePath: string;
  readonly trustTier: RouteTrustTier;
  readonly publicApi?: boolean;
  /** True when the mounted router enforces auth/callbacks internally (e.g. legacy routers). */
  readonly selfGuarded?: boolean;
  readonly router: HonoBase<TEnv, TSchema, TBasePath>;
}

export interface RouteModule {
  readonly name: string;
  readonly basePath: string;
  readonly trustTier: RouteTrustTier;
  readonly publicApi?: boolean;
  readonly selfGuarded?: boolean;
  readonly router: MountableRouter;
  readonly mount: (app: Hono<AppEnv>, guard?: MiddlewareHandler) => void;
}

export const factory = createFactory<AppEnv>();

export function isRouteTrustTier(value: unknown): value is RouteTrustTier {
  return (
    typeof value === "string" &&
    (ROUTE_TRUST_TIERS as readonly string[]).includes(value)
  );
}

export function defineRouteModule<
  TEnv extends Env,
  TSchema extends Schema,
  TBasePath extends string,
>(spec: RouteModuleSpec<TEnv, TSchema, TBasePath>): Readonly<RouteModule> {
  if (!spec.name.trim()) {
    throw new Error(
      "[Invalid RouteModule name] — Every RouteModule must have a non-empty name — Fix: provide a kebab-case route name.",
    );
  }
  if (!spec.basePath.startsWith("/")) {
    throw new Error(
      `[Invalid RouteModule basePath "${spec.basePath}" on "${spec.name}"] — RouteModule.basePath must start with "/" — Fix: prefix basePath with "/".`,
    );
  }
  if (!isRouteTrustTier(spec.trustTier)) {
    throw new Error(
      `[Missing or invalid RouteModule.trustTier on "${spec.name}"] — Law 10 requires every RouteModule to declare an explicit trustTier — Fix: set trustTier to one of ${ROUTE_TRUST_TIERS.join(" | ")}.`,
    );
  }
  return Object.freeze({
    name: spec.name,
    basePath: spec.basePath,
    trustTier: spec.trustTier,
    ...(spec.publicApi !== undefined ? { publicApi: spec.publicApi } : {}),
    ...(spec.selfGuarded !== undefined
      ? { selfGuarded: spec.selfGuarded }
      : {}),
    router: spec.router,
    mount: (app: Hono<AppEnv>, guard?: MiddlewareHandler) => {
      if (guard) {
        const guarded = new Hono<AppEnv>();
        guarded.use("*", guard);
        guarded.route("/", spec.router);
        app.route(spec.basePath, guarded);
        return;
      }
      app.route(spec.basePath, spec.router);
    },
  });
}

/**
 * Lightweight Zod 4 request validator over `hono/validator` emitting RFC-9457 400 responses.
 */
export function zodValidator<
  Target extends ValidationTarget,
  T extends z.ZodType,
>(target: Target, schema: T) {
  return validator(target, (raw, context) => {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const fieldPath = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
      const detail = issue
        ? `${fieldPath}${issue.message}`
        : "Request validation failed.";
      const issues = parsed.error.issues.map((item) => ({
        path: item.path.join("."),
        message: item.message,
      }));
      return context.json(
        {
          type: "about:blank",
          title: "Bad Request",
          status: 400,
          code: "invalid_request",
          detail,
          error: detail,
          issues,
        },
        400,
        { "content-type": "application/problem+json; charset=utf-8" },
      );
    }
    return parsed.data;
  });
}
