import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { completeSimple } from "@mariozechner/pi-ai";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { createApp } from "../../src/app";
import type { AppVariables } from "../../src/auth/guards";
import {
  FAUX_DEMO_MODEL_ID,
  registerFauxDemoProvider,
} from "../../src/boot/faux-demo-provider";
import {
  type CreateAppOptions,
  type ServerModule,
  startServerModules,
} from "../../src/boot/module";
import { createGroupsModule } from "../../src/boot/routes-coworker";
import { loadConfig } from "../../src/config";
import {
  CROSS_SITE_REFUSAL,
  createOriginGuard,
  createSingleUserGate,
  SINGLE_USER_HOST_REFUSAL,
  SINGLE_USER_MACHINE_REFUSAL,
} from "../../src/request-trust";
import { loadTenantPackage } from "../../src/tenant-package";
import {
  type AppEnv,
  defineRouteModule,
  factory,
  type RouteTrustTier,
  zodValidator,
} from "../../src/transport/factory";

const ACTIONABLE_ERROR_PATTERN = /^\[.+\]\s*—\s*.+\s*—\s*Fix:/;
const SERVER_ROOT = resolve(import.meta.dir, "..", "..");
const tempDirs: string[] = [];

function makeTempStateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "supabots-loopback-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("0-env loopback dev mode", () => {
  test("boots with 0 env vars on 127.0.0.1, auto-mints 0600 dev.key, loads defaults/personal, enables faux demo fallback, and emits yellow banner", async () => {
    const stateDir = makeTempStateDir();
    const startedAt = performance.now();
    const config = loadConfig({}, { stateDir });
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
    const secondBoot = loadConfig({}, { stateDir });
    expect(secondBoot.keyEncryptionKey).toBe(config.keyEncryptionKey);
    expect(statSync(devKeyPath).mode & 0o777).toBe(0o600);

    // Loads relocated server/defaults/personal and server/defaults/fintech packages cleanly
    expect(config.tenantPackageDirectory).toBe("defaults/personal");
    const personal = await loadTenantPackage(
      resolve(SERVER_ROOT, config.tenantPackageDirectory),
    );
    const fintech = await loadTenantPackage(
      resolve(SERVER_ROOT, "defaults/fintech"),
    );
    expect(personal.tenantId).toBeTruthy();
    expect(personal.agents.length).toBeGreaterThan(0);
    expect(fintech.tenantId).toBeTruthy();
    expect(fintech.agents.length).toBeGreaterThan(0);
  });

  test("permits IPv6 strict loopback ::1 via SUPABOTS_BIND_HOST or SUPABOTS_HOST and disables faux fallback when an LLM key is configured", () => {
    const stateDir = makeTempStateDir();
    const config = loadConfig(
      {
        SUPABOTS_BIND_HOST: "::1",
        OPENAI_API_KEY: "sk-test-local-key",
      },
      { stateDir },
    );
    expect(config.bindHost).toBe("::1");
    expect(config.loopbackDev?.enabled).toBe(true);
    expect(config.loopbackDev?.demoLlmFallback).toBe(false);
    expect(config.loopbackDev?.demoProvider).toBeNull();
  });

  test("registerFauxDemoProvider answers multiple offline turns without network calls", async () => {
    const handle = registerFauxDemoProvider();
    try {
      const model = handle.registration.getModel(FAUX_DEMO_MODEL_ID);
      expect(model).toBeDefined();
      if (!model) return;

      const first = await completeSimple(model, {
        messages: [
          { role: "user", content: "Hello demo", timestamp: Date.now() },
        ],
      });
      const firstText = first.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
      expect(firstText).toContain("Loopback Demo LLM");
      expect(firstText).toContain("Hello demo");

      const second = await completeSimple(model, {
        messages: [
          { role: "user", content: "Second turn", timestamp: Date.now() },
        ],
      });
      const secondText = second.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
      expect(secondText).toContain("Second turn");
    } finally {
      handle.unregister();
    }
  });
});

describe("fail-closed network & production Iron Wall", () => {
  for (const envKey of ["SUPABOTS_BIND_HOST", "SUPABOTS_HOST", "HOST"]) {
    for (const host of ["0.0.0.0", "::", "192.168.1.42", "myhost.local"]) {
      test(`fails closed with [WHAT] — [WHY] — Fix: when ${envKey}=${host} without secrets`, () => {
        const stateDir = makeTempStateDir();
        expect(() => loadConfig({ [envKey]: host }, { stateDir })).toThrow(
          ACTIONABLE_ERROR_PATTERN,
        );
        expect(existsSync(join(stateDir, "dev.key"))).toBe(false);
      });
    }
  }

  test("fails closed when NODE_ENV=production lacks required secrets or uses placeholder key", () => {
    const stateDir = makeTempStateDir();
    expect(() => loadConfig({ NODE_ENV: "production" }, { stateDir })).toThrow(
      ACTIONABLE_ERROR_PATTERN,
    );
    expect(existsSync(join(stateDir, "dev.key"))).toBe(false);

    expect(() =>
      loadConfig(
        {
          NODE_ENV: "production",
          DATABASE_URL: "postgres://supabots:supabots@127.0.0.1:5432/supabots",
          KEY_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
          SUPABOTS_SINGLE_USER: "true",
        },
        { stateDir },
      ),
    ).toThrow(ACTIONABLE_ERROR_PATTERN);
  });

  test("fails closed when SUPABOTS_EDITION=team lacks required secrets", () => {
    const stateDir = makeTempStateDir();
    expect(() =>
      loadConfig({ SUPABOTS_EDITION: "team" }, { stateDir }),
    ).toThrow(ACTIONABLE_ERROR_PATTERN);
    expect(existsSync(join(stateDir, "dev.key"))).toBe(false);
  });

  test("fails closed when SUPABOTS_PUBLIC_URL is set without required secrets", () => {
    const stateDir = makeTempStateDir();
    expect(() =>
      loadConfig(
        { SUPABOTS_PUBLIC_URL: "https://supabots.example.com" },
        { stateDir },
      ),
    ).toThrow(ACTIONABLE_ERROR_PATTERN);
    expect(existsSync(join(stateDir, "dev.key"))).toBe(false);
  });

  test("fails closed when SUPABOTS_IN_CONTAINER=true lacks required secrets", () => {
    const stateDir = makeTempStateDir();
    expect(() =>
      loadConfig({ SUPABOTS_IN_CONTAINER: "true" }, { stateDir }),
    ).toThrow(ACTIONABLE_ERROR_PATTERN);
    expect(existsSync(join(stateDir, "dev.key"))).toBe(false);
  });

  test("binds 0.0.0.0 by default inside a container when required secrets are configured", () => {
    const stateDir = makeTempStateDir();
    const config = loadConfig(
      {
        SUPABOTS_IN_CONTAINER: "true",
        DATABASE_URL: "postgres://supabots:secret@postgres:5432/supabots",
        KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
        SUPABOTS_SINGLE_USER: "true",
      },
      { stateDir },
    );
    expect(config.bindHost).toBe("0.0.0.0");
    expect(config.loopbackDev).toBeUndefined();
  });

  test("honors explicit SUPABOTS_BIND_HOST inside a container", () => {
    const stateDir = makeTempStateDir();
    const config = loadConfig(
      {
        SUPABOTS_IN_CONTAINER: "true",
        SUPABOTS_BIND_HOST: "127.0.0.1",
        DATABASE_URL: "postgres://supabots:secret@postgres:5432/supabots",
        KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
        SUPABOTS_SINGLE_USER: "true",
      },
      { stateDir },
    );
    expect(config.bindHost).toBe("127.0.0.1");
  });
});

describe("declarative RouteModule trustTier, allowlist, and front-door enforcement", () => {
  function buildDeclarativeOptions(modules: ServerModule[]): CreateAppOptions {
    const stateDir = makeTempStateDir();
    const config = loadConfig({}, { stateDir });
    return {
      config,
      modules,
      trustGuards: {
        originGuard: createOriginGuard(config),
        singleUserGate: createSingleUserGate(config.singleUserAccess),
      },
      authMiddleware: {
        authenticated: async (c, next) => {
          if (c.req.header("x-test-user") !== "alice") {
            return c.json({ error: "Unauthorized" }, 401);
          }
          await next();
        },
        "org-scoped": async (c, next) => {
          if (c.req.header("x-test-org") !== "org-1") {
            return c.json({ error: "Forbidden org" }, 403);
          }
          await next();
        },
        "admin-only": async (c, next) => {
          if (c.req.header("x-test-role") !== "admin") {
            return c.json({ error: "Admin required" }, 403);
          }
          await next();
        },
        "machine-callback": async (_c, next) => next(),
      },
    };
  }

  test("throws fail-closed at boot when a RouteModule omits or spoofs trustTier", () => {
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

    expect(() =>
      defineRouteModule({
        name: "bad-tier",
        basePath: "/api/bad-tier",
        trustTier: "anonymous" as RouteTrustTier,
        router,
      }),
    ).toThrow(/Missing or invalid RouteModule\.trustTier/);
  });

  test("throws fail-closed at boot for un-allowlisted or path-spoofed public-allowlisted routes", () => {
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

    // Allowlisted route name mounted at an un-allowlisted basePath must also fail closed.
    const spoofedPath = defineRouteModule({
      name: "health",
      basePath: "/api/secrets",
      trustTier: "public-allowlisted",
      router,
    });
    expect(() =>
      createApp(
        buildDeclarativeOptions([{ name: "spoof", routes: [spoofedPath] }]),
      ),
    ).toThrow(/Un-allowlisted public route "health"/);
  });

  test("enforces originGuard, singleUserGate (remote peer & DNS rebind), scoped trustTier auth, and RFC-9457 zodValidator", async () => {
    const health = factory.createApp().get("/", (c) => c.json({ ok: true }));
    const items = factory
      .createApp()
      .post(
        "/create",
        zodValidator("json", z.object({ title: z.string().min(2) })),
        (c) => c.json({ created: c.req.valid("json").title }, 201),
      );
    const admin = new Hono<AppEnv>().get("/panel", (c) =>
      c.json({ secret: true }),
    );

    const app = createApp(
      buildDeclarativeOptions([
        {
          name: "core",
          routes: [
            defineRouteModule({
              name: "health",
              basePath: "/health",
              trustTier: "public-allowlisted",
              router: health,
            }),
            defineRouteModule({
              name: "items",
              basePath: "/api/items",
              trustTier: "authenticated",
              router: items,
            }),
            defineRouteModule({
              name: "admin-panel",
              basePath: "/api/admin-panel",
              trustTier: "admin-only",
              router: admin,
            }),
          ],
        },
      ]),
    );

    const loopbackEnv = { caller: { address: "127.0.0.1" } };

    // 1. Public allowlisted route works without auth.
    const healthRes = await app.fetch(
      new Request("http://127.0.0.1:3001/health"),
      loopbackEnv,
    );
    expect(healthRes.status).toBe(200);

    // 2. Cross-site POST blocked by createOriginGuard ahead of auth & handler.
    const csrfRes = await app.fetch(
      new Request("http://127.0.0.1:3001/api/items/create", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
          "sec-fetch-site": "cross-site",
          "x-test-user": "alice",
        },
        body: JSON.stringify({ title: "valid" }),
      }),
      loopbackEnv,
    );
    expect(csrfRes.status).toBe(403);
    expect(await csrfRes.json()).toEqual({ error: CROSS_SITE_REFUSAL });

    // 3. Remote peer IP and DNS-rebinding Host blocked by createSingleUserGate.
    const remoteRes = await app.fetch(
      new Request("http://127.0.0.1:3001/api/admin-panel/panel", {
        headers: { "x-test-role": "admin" },
      }),
      { caller: { address: "203.0.113.10" } },
    );
    expect(remoteRes.status).toBe(403);
    expect(await remoteRes.json()).toEqual({
      error: SINGLE_USER_MACHINE_REFUSAL,
    });

    const rebindRes = await app.fetch(
      new Request("http://127.0.0.1:3001/api/admin-panel/panel", {
        headers: { host: "evil.example:3001", "x-test-role": "admin" },
      }),
      loopbackEnv,
    );
    expect(rebindRes.status).toBe(403);
    expect(await rebindRes.json()).toEqual({
      error: SINGLE_USER_HOST_REFUSAL,
    });

    // 4. Protected routes mechanically enforce trustTier auth middleware.
    const adminDenied = await app.fetch(
      new Request("http://127.0.0.1:3001/api/admin-panel/panel"),
      loopbackEnv,
    );
    expect(adminDenied.status).toBe(403);

    const adminOk = await app.fetch(
      new Request("http://127.0.0.1:3001/api/admin-panel/panel", {
        headers: { "x-test-role": "admin" },
      }),
      loopbackEnv,
    );
    expect(adminOk.status).toBe(200);

    // 5. zodValidator fails closed with RFC-9457 application/problem+json on invalid input.
    const badBody = await app.fetch(
      new Request("http://127.0.0.1:3001/api/items/create", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-test-user": "alice",
        },
        body: JSON.stringify({ title: "a" }),
      }),
      loopbackEnv,
    );
    expect(badBody.status).toBe(400);
    expect(badBody.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    const problem = (await badBody.json()) as {
      status: number;
      code: string;
      issues: unknown[];
    };
    expect(problem.status).toBe(400);
    expect(problem.code).toBe("invalid_request");
    expect(problem.issues.length).toBeGreaterThan(0);

    // 6. Valid body passes through zodValidator.
    const goodBody = await app.fetch(
      new Request("http://127.0.0.1:3001/api/items/create", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-test-user": "alice",
        },
        body: JSON.stringify({ title: "Valid Item" }),
      }),
      loopbackEnv,
    );
    expect(goodBody.status).toBe(201);
    expect(await goodBody.json()).toEqual({ created: "Valid Item" });
  });

  test("exempts /api/model-provider/* from single-user gate for container callbacks", async () => {
    const stateDir = makeTempStateDir();
    const config = loadConfig({}, { stateDir });
    const app = createApp(config);
    const res = await app.fetch(
      new Request("http://127.0.0.1:3001/api/model-provider/v1/models"),
      { caller: { address: "172.17.0.2" } },
    );
    // Passes singleUserGate (404 because no proxy configured, NEVER 403 single-user refusal)
    expect(res.status).not.toBe(403);
  });

  test("preserves groupsModule at /api/groups with authenticated trustTier", () => {
    const fakeGroups = {
      list: async () => [],
    } as unknown as Parameters<typeof createGroupsModule>[0];
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      _c,
      next,
    ) => next();
    const groupsModule = createGroupsModule(fakeGroups, requireUser);

    expect(groupsModule.name).toBe("groups");
    expect(groupsModule.routes).toHaveLength(1);
    expect(groupsModule.routes?.[0]?.basePath).toBe("/api/groups");
    expect(groupsModule.routes?.[0]?.trustTier).toBe("authenticated");
  });

  test("startServerModules starts in order, rolls back on partial failure, and stops idempotently", async () => {
    const events: string[] = [];
    let stopped = false;
    const modules: ServerModule[] = [
      {
        name: "first",
        async start() {
          events.push("start:first");
        },
        sweeps: [
          {
            name: "s1",
            start() {
              events.push("sweep:start:s1");
              return {
                stop() {
                  if (!stopped) {
                    stopped = true;
                    events.push("sweep:stop:s1");
                  }
                },
              };
            },
          },
        ],
        async stop() {
          events.push("stop:first");
        },
      },
      {
        name: "second",
        async start() {
          events.push("start:second");
        },
        async stop() {
          events.push("stop:second");
        },
      },
    ];

    const started = await startServerModules(modules);
    expect(events).toEqual(["start:first", "sweep:start:s1", "start:second"]);

    await started.stop();
    expect(events).toEqual([
      "start:first",
      "sweep:start:s1",
      "start:second",
      "sweep:stop:s1",
      "stop:second",
      "stop:first",
    ]);

    // Rollback on failure tears down already-started modules and sweeps.
    const rollbackEvents: string[] = [];
    await expect(
      startServerModules([
        {
          name: "ok-mod",
          async start() {
            rollbackEvents.push("start:ok");
          },
          sweeps: [
            {
              name: "ok-sweep",
              start() {
                rollbackEvents.push("sweep:start");
                return {
                  stop() {
                    rollbackEvents.push("sweep:stop");
                  },
                };
              },
            },
          ],
          async stop() {
            rollbackEvents.push("stop:ok");
          },
        },
        {
          name: "boom-mod",
          async start() {
            throw new Error("boom");
          },
        },
      ]),
    ).rejects.toThrow("boom");
    expect(rollbackEvents).toEqual([
      "start:ok",
      "sweep:start",
      "sweep:stop",
      "stop:ok",
    ]);
  });
});
