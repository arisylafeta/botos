import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { ZodType } from "zod";
import * as generated from "../../../app/src/lib/api/generated/index.zod";
import {
  assertProblem,
  createExtensionHarness,
} from "./support/extension-harness";

/**
 * T5 contract sweep: every OpenAPI operation the extension modules and enterprise stubs own is
 * mounted under `/api/v2/organizations/:organizationId`, refuses a signed-out caller with an
 * RFC-9457 401, never falls through to the v2 "Endpoint not found" catch-all, answers every error
 * as `application/problem+json`, and answers every successful read with a body that satisfies the
 * generated zod schema the app validates against.
 *
 * Runs against a harness with no optional v1 stores, which is the "feature not configured" shape:
 * the extension routes must still answer cleanly (empty pages / disabled refusals), never 404.
 */

/** OpenAPI tags owned by T5 (server/src/v2/{skills,memory,routines,capabilities,computers,deliveries,enterprise-stubs}.ts). */
export const T5_TAGS = [
  // skills.ts
  "Skills",
  "Apps",
  "Bot grants",
  "Shared use",
  "App access requests",
  // memory.ts
  "Memory",
  "Learning",
  // routines.ts
  "Routines",
  "Check-ins",
  "Follow-ups",
  "Goals",
  "Tasks",
  // capabilities.ts
  "Capabilities",
  "Approvals",
  "Approval rules",
  "Boundaries",
  "Network policies",
  // computers.ts
  "Computers",
  "Browsers",
  "Components",
  "Host access",
  "Recorder",
  "Saved logins",
  "Sign-in requests",
  "Credentials",
  // deliveries.ts
  "Deliveries",
  "Destinations",
  "Devices",
  "Notification settings",
  "Voice",
  "Product events",
  // enterprise-stubs.ts
  "Audit events",
  "Identity providers",
  "Reviewer guidance",
  "Team Bots",
  "Teams",
  "What-if",
] as const;

type Operation = {
  method: string;
  path: string;
  operationId: string;
  tag: string;
  security?: unknown[];
  responses: Record<string, unknown>;
};

const PREFIX = "/api/v2/organizations/{organizationId}";

function loadOperations(): Operation[] {
  const spec = parse(
    readFileSync(join(import.meta.dir, "../../../api/openapi.yaml"), "utf8"),
  ) as {
    security?: unknown[];
    paths: Record<string, Record<string, Record<string, unknown>>>;
  };
  const ops: Operation[] = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(item)) {
      if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;
      const tag = ((op.tags as string[] | undefined) ?? [])[0] ?? "";
      if (!(T5_TAGS as readonly string[]).includes(tag)) continue;
      ops.push({
        method: method.toUpperCase(),
        path,
        operationId: String(op.operationId),
        tag,
        security: (op.security as unknown[] | undefined) ?? spec.security,
        responses: (op.responses as Record<string, unknown>) ?? {},
      });
    }
  }
  return ops;
}

const SAMPLE_PARAMS: Record<string, string> = {
  organizationId: "default",
  personId: "me",
  botId: "bot-1",
  kind: "text",
  skillName: "sample-skill",
  skillId: "sample-skill",
  group: "engineering",
};

function concretePath(path: string): string {
  return path.replace(/\{(\w+)\}/g, (_m, name: string) =>
    encodeURIComponent(SAMPLE_PARAMS[name] ?? "sample-1"),
  );
}

function pascal(operationId: string): string {
  return operationId.charAt(0).toUpperCase() + operationId.slice(1);
}

function responseSchema(operationId: string): ZodType | undefined {
  return (generated as Record<string, unknown>)[
    `${pascal(operationId)}Response`
  ] as ZodType | undefined;
}

/** Operations a signed-out caller may reach: they authenticate with a code or a Recorder token. */
function isPublic(op: Operation): boolean {
  if (!Array.isArray(op.security)) return false;
  return !op.security.some(
    (scheme) =>
      typeof scheme === "object" && scheme !== null && "webSession" in scheme,
  );
}

const OPERATIONS = loadOperations();

describe("API v2 Extensions — OpenAPI coverage sweep", () => {
  test("the spec has T5 operations for every owned tag", () => {
    const tags = new Set(OPERATIONS.map((op) => op.tag));
    for (const tag of T5_TAGS) expect(tags.has(tag)).toBe(true);
    expect(OPERATIONS.length).toBeGreaterThan(200);
  });

  test("every T5 operation is mounted, answers problem+json on error, and validates on success", async () => {
    const { call } = createExtensionHarness();
    const failures: string[] = [];
    for (const op of OPERATIONS) {
      const url = `http://openbot.test${concretePath(op.path)}`;
      const response = await call(
        op.method,
        url,
        op.method === "GET" || op.method === "DELETE" ? undefined : {},
      );
      const label = `${op.method} ${op.path} [${op.operationId}] -> ${response.status}`;
      const contentType = response.headers.get("content-type") ?? "";
      if (response.status >= 400) {
        if (!contentType.includes("application/problem+json")) {
          failures.push(`${label}: error is not problem+json (${contentType})`);
          continue;
        }
        const body = (await response.json()) as Record<string, unknown>;
        if (
          response.status === 404 &&
          (body.code === "not_found" ||
            String(body.detail ?? "").startsWith("Endpoint not found"))
        ) {
          failures.push(`${label}: route is not mounted`);
        }
        if (response.status === 404 && body.detail === "404 Not Found") {
          failures.push(`${label}: raw v1 404 leaked through`);
        }
        continue;
      }
      if (response.status === 204) continue;
      if (!contentType.includes("json")) continue; // binary (screenshots, exports)
      const schema = responseSchema(op.operationId);
      if (!schema) continue;
      const body = (await response.json()) as unknown;
      const parsed = schema.safeParse(body);
      if (!parsed.success) {
        failures.push(
          `${label}: body fails ${pascal(op.operationId)}Response: ${JSON.stringify(parsed.error.issues.slice(0, 3))} body=${JSON.stringify(body).slice(0, 300)}`,
        );
      }
    }
    expect(failures).toEqual([]);
  }, 60_000);

  test("every authenticated T5 operation refuses a signed-out caller with a 401 problem", async () => {
    const { call } = createExtensionHarness({ as: null });
    const failures: string[] = [];
    for (const op of OPERATIONS.filter((candidate) => !isPublic(candidate))) {
      const response = await call(
        op.method,
        `http://openbot.test${concretePath(op.path)}`,
        op.method === "GET" || op.method === "DELETE" ? undefined : {},
      );
      const contentType = response.headers.get("content-type") ?? "";
      if (
        response.status !== 401 ||
        !contentType.includes("application/problem+json")
      ) {
        failures.push(
          `${op.method} ${op.path} [${op.operationId}] -> ${response.status} ${contentType}`,
        );
      }
    }
    expect(failures).toEqual([]);
  }, 60_000);

  test("an unknown organization is a 404 problem on extension routes", async () => {
    const { call } = createExtensionHarness();
    const response = await call(
      "GET",
      "http://openbot.test/api/v2/organizations/nope/skills",
    );
    await assertProblem(response, 404, "organization_not_found");
  });
});

describe("API v2 Extensions — prefix sanity", () => {
  test(`every T5 operation lives under ${PREFIX}`, () => {
    const outside = OPERATIONS.filter((op) => !op.path.startsWith(PREFIX));
    expect(outside.map((op) => `${op.method} ${op.path}`)).toEqual([]);
  });
});
