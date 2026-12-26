import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Hono } from "hono";
import { createApp } from "../../src/app";
import type { ServerModule } from "../../src/boot/module";
import { createGroupsModule } from "../../src/boot/routes-coworker";
import { loadConfig } from "../../src/config";
import {
  createOriginGuard,
  createSingleUserGate,
} from "../../src/request-trust";
import { loadTenantPackage } from "../../src/tenant-package";
import { type AppEnv, defineRouteModule } from "../../src/transport/factory";

const ACTIONABLE_ERROR_PATTERN = /^\[.+\]\s*—\s*.+\s*—\s*Fix:/;
const SERVER_ROOT = resolve(import.meta.dir, "..", "..");

function makeTempStateDir(): string {
  return mkdtempSync(join(tmpdir(), "supabots-loopback-test-"));
}

describe("0-env loopback dev mode", () => {
  test("boots with 0 env vars on 127.0.0.1, auto-mints 0600 dev.key, loads defaults/personal, enables faux demo fallback, and emits yellow banner", async () => {
    const stateDir = makeTempStateDir();
    try {
      const startedAt = performance.now();
      const config = loadConfig({}, { stateDir, silentBanner: true });
      const elapsedMs = performance.now() - startedAt;

      expect(elapsedMs).toBeLessThan(5_000);
      expect(config.bindHost).toBe("127.0.0.1");
      expect(config.singleUser).toBe(true);
      expect(config.singleUserAccess?.thisMachineOnly).toBe(true);
      expect(config.edition).toBe("personal");
      expect(config.loopbackDev?.enabled).toBe(true);
      expect(config.loopbackDev?.demoLlmFallback).toBe(true);
      expect(config.loopbackDev?.demoProvider).toBe("faux");
      expect(config.loopbackDev?.banner).toContain("\x1b[33m");
      expect(config.loopbackDev?.banner).toContain("LOOPBACK DEV MODE");

      // Auto-minted 0600 key at <stateDir>/dev.key (32 random bytes base64)
      const devKeyPath = join(stateDir, "dev.key");
      expect(config.loopbackDev?.devKeyPath).toBe(devKeyPath);
      const mode = statSync(devKeyPath).mode & 0o777;
      expect(mode).toBe(0o600);
      const persisted = readFileSync(devKeyPath, "utf8").trim();
      expect(persisted).toBe(config.keyEncryptionKey);
      expect(Buffer.from(persisted, "base64").byteLength).toBe(32);

      // Reuses the persisted dev.key across restarts
      const secondBoot = loadConfig({}, { stateDir, silentBanner: true });
      expect(secondBoot.keyEncryptionKey).toBe(config.keyEncryptionKey);

      // Loads relocated server/defaults/personal tenant package cleanly
      expect(config.tenantPackageDirectory).toBe("defaults/personal");
      const pkg = await loadTenantPackage(
        resolve(SERVER_ROOT, config.tenantPackageDirectory),
      );
      expect(pkg.tenantId).toBeTruthy();
      expect(pkg.agents.length).toBeGreaterThan(0);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test("permits IPv6 strict loopback ::1 in 0-env dev mode and disables faux fallback when an LLM key is configured", () => {
    const stateDir = makeTempStateDir();
    try {
      const config = loadConfig(
        {
          SUPABOTS_HOST: "::1",
          OPENAI_API_KEY: "sk-test-local-key",
        },
        { stateDir, silentBanner: true },
      );
      expect(config.bindHost).toBe("::1");
      expect(config.loopbackDev?.enabled).toBe(true);
      expect(config.loopbackDev?.demoLlmFallback).toBe(false);
      expect(config.loopbackDev?.demoProvider).toBeNull();
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

describe("fail-closed network & production Iron Wall", () => {
  test("fails closed with [WHAT] — [WHY] — Fix: when binding 0.0.0.0 without secrets", () => {
    const stateDir = makeTempStateDir();
    try {
      expect(() =>
        loadConfig({ HOST: "0.0.0.0" }, { stateDir, silentBanner: true }),
      ).toThrow(ACTIONABLE_ERROR_PATTERN);

      expect(() =>
        loadConfig(
          { SUPABOTS_HOST: "0.0.0.0" },
          { stateDir, silentBanner: true },
        ),
      ).toThrow(ACTIONABLE_ERROR_PATTERN);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test("fails closed when binding a LAN IP without secrets", () => {
    const stateDir = makeTempStateDir();
    try {
      expect(() =>
        loadConfig({ HOST: "192.168.1.42" }, { stateDir, silentBanner: true }),
      ).toThrow(ACTIONABLE_ERROR_PATTERN);

      expect(() =>
        loadConfig(
          { SUPABOTS_HOST: "10.0.0.12" },
          { stateDir, silentBanner: true },
        ),
      ).toThrow(ACTIONABLE_ERROR_PATTERN);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test("fails closed when NODE_ENV=production lacks required secrets", () => {
    const stateDir = makeTempStateDir();
    try {
      expect(() =>
        loadConfig(
          { NODE_ENV: "production" },
          { stateDir, silentBanner: true },
        ),
      ).toThrow(ACTIONABLE_ERROR_PATTERN);

      expect(() =>
        loadConfig(
          {
            NODE_ENV: "production",
            DATABASE_URL:
              "postgres://supabots:supabots@127.0.0.1:5432/supabots",
          },
          { stateDir, silentBanner: true },
        ),
      ).toThrow(ACTIONABLE_ERROR_PATTERN);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test("fails closed when SUPABOTS_EDITION=team lacks required secrets", () => {
    const stateDir = makeTempStateDir();
    try {
      expect(() =>
        loadConfig(
          { SUPABOTS_EDITION: "team" },
          { stateDir, silentBanner: true },
        ),
      ).toThrow(ACTIONABLE_ERROR_PATTERN);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test("fails closed when SUPABOTS_PUBLIC_URL is set without required secrets", () => {
    const stateDir = makeTempStateDir();
    try {
      expect(() =>
        loadConfig(
          { SUPABOTS_PUBLIC_URL: "https://supabots.example.com" },
          { stateDir, silentBanner: true },
        ),
      ).toThrow(ACTIONABLE_ERROR_PATTERN);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test("fails closed when SUPABOTS_IN_CONTAINER=true lacks required secrets", () => {
    const stateDir = makeTempStateDir();
    try {
      expect(() =>
        loadConfig(
          { SUPABOTS_IN_CONTAINER: "true" },
          { stateDir, silentBanner: true },
        ),
      ).toThrow(ACTIONABLE_ERROR_PATTERN);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

describe("declarative RouteModule trustTier & allowlist enforcement", () => {
  function buildDeclarativeOptions(modules: ServerModule[]) {
    const stateDir = makeTempStateDir();
    const config = loadConfig({}, { stateDir, silentBanner: true });
    rmSync(stateDir, { recursive: true, force: true });
    const allow = async (_c: unknown, next: () => Promise<void>) => next();
    return {
      config,
      modules,
      trustGuards: {
        originGuard: createOriginGuard(config),
        singleUserGate: createSingleUserGate(config.singleUserAccess),
      },
      authMiddleware: {
        authenticated: allow,
        "org-scoped": allow,
        "admin-only": allow,
        "machine-callback": allow,
      },
    };
  }

  test("throws fail-closed at boot when a RouteModule omits trustTier", () => {
    const router = new Hono<AppEnv>();
    router.get("/ping", (c) => c.json({ ok: true }));
    const brokenRoute = {
      name: "missing-tier",
      basePath: "/api/missing-tier",
      trustTier: undefined,
      router,
    } as unknown as NonNullable<ServerModule["routes"]>[number];

    expect(() =>
      createApp(
        buildDeclarativeOptions([{ name: "broken", routes: [brokenRoute] }]),
      ),
    ).toThrow(/Missing or invalid RouteModule\.trustTier/);
  });

  test("throws fail-closed at boot when a public-allowlisted route is not in public-routes.allowlist.json", () => {
    const router = new Hono<AppEnv>();
    router.get("/", (c) => c.json({ leaked: true }));
    const roguePublic = defineRouteModule({
      name: "rogue-public-route",
      basePath: "/api/rogue-public",
      trustTier: "public-allowlisted",
      router,
    });

    expect(() =>
      createApp(
        buildDeclarativeOptions([{ name: "rogue", routes: [roguePublic] }]),
      ),
    ).toThrow(/Un-allowlisted public route "rogue-public-route"/);
  });

  test("mounts an allowlisted public route and enforces originGuard ahead of /api/*", async () => {
    const router = new Hono<AppEnv>();
    router.get("/", (c) => c.json({ status: "ok" }));
    const healthRoute = defineRouteModule({
      name: "health",
      basePath: "/health",
      trustTier: "public-allowlisted",
      router,
    });
    const authedRouter = new Hono<AppEnv>();
    authedRouter.post("/mutate", (c) => c.json({ ok: true }));
    const authedRoute = defineRouteModule({
      name: "demo-authed",
      basePath: "/api/demo",
      trustTier: "authenticated",
      router: authedRouter,
    });

    const app = createApp(
      buildDeclarativeOptions([
        { name: "public-core", routes: [healthRoute] },
        { name: "demo", routes: [authedRoute] },
      ]),
    );

    const healthRes = await app.request("http://127.0.0.1:4000/health");
    expect(healthRes.status).toBe(200);

    // Cross-site POST to /api/* must be refused by mandatory originGuard
    const crossSite = await app.request(
      "http://127.0.0.1:4000/api/demo/mutate",
      {
        method: "POST",
        headers: {
          Origin: "https://evil.example.com",
          "Sec-Fetch-Site": "cross-site",
        },
      },
    );
    expect(crossSite.status).toBe(403);
  });

  test("preserves groupsModule at /api/groups with authenticated trustTier", () => {
    const fakeGroups = {
      list: async () => [],
    } as unknown as Parameters<typeof createGroupsModule>[0];
    const requireUser = async (_c: unknown, next: () => Promise<void>) =>
      next();
    const groupsModule = createGroupsModule(fakeGroups, requireUser as never);

    expect(groupsModule.name).toBe("groups");
    expect(groupsModule.routes).toHaveLength(1);
    expect(groupsModule.routes?.[0]?.basePath).toBe("/api/groups");
    expect(groupsModule.routes?.[0]?.trustTier).toBe("authenticated");
  });
});
