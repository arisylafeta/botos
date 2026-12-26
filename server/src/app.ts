/**
 * Declarative HTTP Application Composition (`<= 120 LOC`).
 *
 * Accepts either:
 * 1. Canonical declarative `{ config, modules, trustGuards, authMiddleware }` (`CreateAppOptions`),
 *    validating every `RouteModule.trustTier` against `server/src/security/public-routes.allowlist.json`
 *    fail-closed at boot and mounting mandatory `originGuard` + `singleUserGate` ahead of `/api/*`.
 * 2. Backwards-compatible legacy positional `(config, auth?, roleRepository?, ...)` signature
 *    delegated to `server/src/boot/compat-app.ts`, which mounts the exact same declarative
 *    `ServerModule[]` pipeline.
 */
import { Hono } from "hono";
import type { AppVariables } from "./auth/guards";
import {
  buildCreateAppOptionsFromLegacy,
  unpackLegacyArgs,
} from "./boot/compat-app";
import type { LegacyCreateAppTail } from "./boot/compat-types";
import {
  type CreateAppOptions,
  mountServerModules,
  type ServerModule,
} from "./boot/module";
import { UPLOAD_BODY_LIMIT_BYTES } from "./boot/routes-coworker";
import type { DeploymentConfig } from "./config";
import type { AppEnv } from "./transport/factory";

export type { AppVariables, CreateAppOptions, ServerModule };
export { UPLOAD_BODY_LIMIT_BYTES };

function isDeclarativeOptions(
  first: CreateAppOptions | DeploymentConfig,
): first is CreateAppOptions {
  return (
    typeof first === "object" &&
    first !== null &&
    "modules" in first &&
    "trustGuards" in first &&
    "authMiddleware" in first
  );
}

export function createApp(options: CreateAppOptions): Hono<AppEnv>;
export function createApp(
  config: DeploymentConfig,
  ...legacyTail: LegacyCreateAppTail
): Hono<AppEnv>;
export function createApp(
  first: CreateAppOptions | DeploymentConfig,
  ...legacyTail: LegacyCreateAppTail
): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const options = isDeclarativeOptions(first)
    ? first
    : buildCreateAppOptionsFromLegacy(
        unpackLegacyArgs(first, legacyTail),
        () => app,
      );
  mountServerModules(app, options);
  return app;
}
