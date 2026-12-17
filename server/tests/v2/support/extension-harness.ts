import { expect } from "bun:test";
import type { ZodType } from "zod";
import { createApp } from "../../../src/app";
import { loadConfig } from "../../../src/config";
import { testEnvironment } from "../../support/environment";

/**
 * Shared harness for the `/api/v2` extension contract tests (T5).
 *
 * Builds the real `createApp` (v1 routes + `/api/v2` adapter) with a signed-in admin, a signed-in
 * member, or nobody, plus whatever v1 stores a test injects by `createApp` positional index.
 * Stores left out leave their v1 routes unmounted, which is how the "feature not configured"
 * fallbacks are exercised.
 */

export const ORG = "http://openbot.test/api/v2/organizations/default";

export const ADMIN = {
  id: "user-admin-1",
  email: "ada@botos.test",
  name: "Ada Lovelace",
  image: null,
};

export const MEMBER = {
  id: "user-member-1",
  email: "grace@botos.test",
  name: "Grace Hopper",
  image: null,
};

export type HarnessOptions = {
  /** `"admin"` (default), `"member"`, or `null` for signed out. */
  as?: "admin" | "member" | null;
  /** Positional `createApp` arguments to inject, by index (see `createApp` in src/app.ts). */
  args?: Record<number, unknown>;
  /** Extra environment for `loadConfig`. */
  env?: Record<string, string | undefined>;
};

export function createExtensionHarness(options: HarnessOptions = {}) {
  const as = options.as === undefined ? "admin" : options.as;
  const user = as === "member" ? MEMBER : as === "admin" ? ADMIN : null;
  const args: unknown[] = Array.from({ length: 39 });
  args[0] = loadConfig(testEnvironment(options.env ?? {}));
  args[1] = {
    handler: () => new Response(null, { status: 204 }),
    api: { getSession: async () => (user ? { user } : null) },
  };
  args[2] = {
    rolesForUser: async () => (as === "admin" ? ["admin"] : ["user"]),
  };
  for (const [index, value] of Object.entries(options.args ?? {})) {
    args[Number(index)] = value;
  }
  const app = createApp(...(args as Parameters<typeof createApp>));

  async function call(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    const init: RequestInit = {
      method,
      headers: {
        origin: "http://openbot.test",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    return app.request(path.startsWith("http") ? path : `${ORG}${path}`, init);
  }

  return { app, call, user };
}

/** Asserts an RFC-9457 problem response and returns its body. */
export async function assertProblem(
  response: Response,
  expectedStatus: number,
  expectedCode?: string,
): Promise<Record<string, unknown>> {
  expect(response.headers.get("content-type")).toContain(
    "application/problem+json",
  );
  const body = (await response.json()) as Record<string, unknown>;
  expect({ status: response.status, body }).toMatchObject({
    status: expectedStatus,
  });
  expect(typeof body.type).toBe("string");
  expect(typeof body.title).toBe("string");
  expect(body.status).toBe(expectedStatus);
  expect(typeof body.detail).toBe("string");
  if (expectedCode) expect(body.code).toBe(expectedCode);
  return body;
}

/**
 * Asserts a 2xx JSON response whose body satisfies the generated zod response schema the app
 * validates against (`app/src/lib/api/generated/**\/*.zod.ts`). Returns the parsed body.
 */
export async function expectSchema<T = Record<string, unknown>>(
  response: Response,
  schema: ZodType,
  expectedStatus = 200,
): Promise<T> {
  const text = await response.text();
  expect({ status: response.status, text }).toMatchObject({
    status: expectedStatus,
  });
  const body = JSON.parse(text) as unknown;
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new Error(
      `Response does not match schema: ${JSON.stringify(parsed.error.issues, null, 2)}\nBody: ${text}`,
    );
  }
  return body as T;
}
