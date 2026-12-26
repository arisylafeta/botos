import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { loadConfig } from "../src/config";
import { entitlementAdvice } from "../src/setup/checklist";
import { createV2MemoryRoutes } from "../src/v2/memory";
import type { V2Deps, V2Variables } from "../src/v2/org";

const REPO_ROOT = path.resolve(import.meta.dir, "../..");
const SERVER_SRC = path.join(REPO_ROOT, "server/src");

function walkTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

/** Strip line and block comments so checks target executable runtime code. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

describe("A05 post-LIB-4 CopilotKit/Intelligence & zombie cleanup", () => {
  const FORBIDDEN_RUNTIME_TOKENS = [
    "CopilotKit Intelligence",
    "COPILOTKIT_LICENSE_TOKEN",
    "runtimeKeyClient",
  ] as const;

  test("server/src has zero runtime references to CopilotKit Intelligence, COPILOTKIT_LICENSE_TOKEN, or runtimeKeyClient", () => {
    const files = walkTsFiles(SERVER_SRC);
    expect(files.length).toBeGreaterThan(100);
    const hits: string[] = [];
    for (const file of files) {
      const code = stripComments(readFileSync(file, "utf8"));
      for (const token of FORBIDDEN_RUNTIME_TOKENS) {
        if (code.includes(token)) {
          hits.push(`${path.relative(REPO_ROOT, file)}: ${token}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  test("all purged post-LIB-4 zombie modules and learning scripts are deleted", () => {
    const deletedPaths = [
      "server/src/learning",
      "server/src/telemetry/product.ts",
      "server/src/telemetry/product-boundaries.ts",
      "server/src/telemetry/product-routes.ts",
      "server/src/desktop-telemetry.ts",
      "server/src/desktop-telemetry.test.ts",
      "server/src/channels/stall-guard.ts",
      "server/src/channels/turn-watchdog.ts",
      "server/src/channels/thread-routes.ts",
      "server/src/channels/thread-status.ts",
      "server/src/self-host-banner.ts",
      "server/src/memory/intelligence.ts",
      "server/src/intelligence-types.ts",
      "server/src/recorder/trajectory-gate.ts",
      "server/src/agents/bot-answers.ts",
      "scripts/learning-container.ts",
      "scripts/learning-key.ts",
      "scripts/local-intelligence-cli.ts",
      "scripts/self-hosted-learning.ts",
      "scripts/setup-learning.ts",
    ];
    for (const rel of deletedPaths) {
      expect(existsSync(path.join(REPO_ROOT, rel))).toBe(false);
    }
  });

  test("protected Groups modules remain untouched", () => {
    expect(
      existsSync(path.join(REPO_ROOT, "server/src/channels/group.ts")),
    ).toBe(true);
    expect(
      existsSync(path.join(REPO_ROOT, "server/src/db/schema/group.ts")),
    ).toBe(true);
  });

  test("server/src/memory/types.ts is a leaf module with zero sibling imports", () => {
    const typesSource = readFileSync(
      path.join(SERVER_SRC, "memory/types.ts"),
      "utf8",
    );
    expect(typesSource).not.toMatch(/from\s+["']\.\//);
    const defaultsSource = readFileSync(
      path.join(SERVER_SRC, "memory/defaults.ts"),
      "utf8",
    );
    expect(defaultsSource).not.toMatch(/from\s+["']\.\/ingestion["']/);
    const ingestionSource = readFileSync(
      path.join(SERVER_SRC, "memory/ingestion.ts"),
      "utf8",
    );
    expect(ingestionSource).not.toMatch(/from\s+["']\.\/store["']/);
  });

  test("setup checklist entitlement advice never recommends COPILOTKIT_LICENSE_TOKEN", () => {
    for (const code of [
      "RUNTIME_ENTITLEMENTS_SELF_HOSTED_MISCONFIGURED",
      "RUNTIME_ENTITLEMENTS_SELF_HOSTED_EXPIRED",
      "RUNTIME_ENTITLEMENTS_MANAGED_UNAVAILABLE",
    ]) {
      const advice = entitlementAdvice({ status: "misconfigured", code });
      expect(advice).not.toContain("COPILOTKIT_LICENSE_TOKEN");
      expect(advice).not.toContain("CopilotKit");
    }
  });

  test("v2/memory removed Learning endpoints return RFC-9457 410 Gone", async () => {
    const config = loadConfig({
      DATABASE_URL: "postgres://openbot:openbot@127.0.0.1:5432/openbot",
      KEY_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      SUPABOTS_SINGLE_USER: "true",
    });
    const deps: V2Deps = {
      config,
      requireUser: async (_c, next) => next(),
      v1Fetch: async () => new Response(null, { status: 404 }),
    };
    const app = new Hono<{ Variables: V2Variables }>();
    app.use("*", async (c, next) => {
      c.set("actor", {
        id: "admin-1",
        email: "admin@example.test",
        name: "Admin",
        role: "admin",
        image: null,
      });
      c.set("organizationId", "default");
      await next();
    });
    app.route("/", createV2MemoryRoutes(deps));

    for (const [method, endpoint] of [
      ["GET", "/settings/learning"],
      ["PATCH", "/settings/learning"],
      ["POST", "/settings/learning/runs"],
      ["GET", "/people/me/learning-settings"],
      ["POST", "/people/me/learning-runs"],
    ] as const) {
      const res = await app.request(`http://openbot.test${endpoint}`, {
        method,
      });
      expect(res.status).toBe(410);
      expect(res.headers.get("content-type")).toContain(
        "application/problem+json",
      );
      const body = (await res.json()) as {
        status: number;
        title: string;
        code: string;
      };
      expect(body.status).toBe(410);
      expect(body.title).toBe("Gone");
      expect(body.code).toBe("learning_removed");
    }
  });
});
