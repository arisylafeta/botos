import { afterEach, describe, expect, test } from "bun:test";
import { CLIENT_HEADER } from "@openbot/shared/client-version";
import {
  createDomainClient,
  createDomainClientWith,
  decodeProblemDetails,
  type FetchLike,
  parseProblemDetails,
  SUPABOTS_ORG_HEADER,
} from "@/lib/api/hc-client";
import { CLIENT_NAME, ClientError } from "@/lib/client";
import { setCurrentOrganization } from "@/lib/organizations/current";

interface CapturedRequest {
  readonly url: string;
  readonly init: RequestInit | undefined;
  readonly headers: Headers;
}

function makeMockFetch(
  responder: (req: CapturedRequest) => Response | Promise<Response>,
): { fetch: FetchLike; calls: CapturedRequest[] } {
  const calls: CapturedRequest[] = [];
  const fetch: FetchLike = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const headers = new Headers(init?.headers);
    const captured: CapturedRequest = { url, init, headers };
    calls.push(captured);
    return responder(captured);
  };
  return { fetch, calls };
}

afterEach(() => {
  setCurrentOrganization(undefined);
});

describe("hc-client org-header propagation", () => {
  test("propagates x-supabots-org dynamically from current organization on every request", async () => {
    setCurrentOrganization("org-alpha");
    const { fetch, calls } = makeMockFetch(
      () =>
        new Response(JSON.stringify({ bots: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    const api = createDomainClient("/api/bots", { fetch });
    await api.json<{ bots: unknown[] }>("/");
    expect(calls[0]?.url).toBe("/api/bots/");
    expect(calls[0]?.headers.get(SUPABOTS_ORG_HEADER)).toBe("org-alpha");
    expect(calls[0]?.headers.get(CLIENT_HEADER)).toBe(CLIENT_NAME);
    expect(calls[0]?.init?.credentials).toBe("include");

    // Switching organizations updates subsequent requests without recreating the client.
    setCurrentOrganization("org-beta");
    await api.json<{ bots: unknown[] }>("/active");
    expect(calls[1]?.url).toBe("/api/bots/active");
    expect(calls[1]?.headers.get(SUPABOTS_ORG_HEADER)).toBe("org-beta");
  });

  test("allows caller header override and merges extra headers cleanly", async () => {
    setCurrentOrganization("org-default");
    const { fetch, calls } = makeMockFetch(
      () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    const api = createDomainClient("/api/routines/", {
      fetch,
      headers: () => ({ "x-trace-id": "trace-123" }),
    });

    await api.json("run", {
      method: "POST",
      json: { dryRun: true },
      headers: { [SUPABOTS_ORG_HEADER]: "org-override" },
    });

    expect(calls[0]?.url).toBe("/api/routines/run");
    expect(calls[0]?.headers.get(SUPABOTS_ORG_HEADER)).toBe("org-override");
    expect(calls[0]?.headers.get("x-trace-id")).toBe("trace-123");
    expect(calls[0]?.headers.get("content-type")).toBe("application/json");
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ dryRun: true }));
  });

  test("fails closed when organization is unset", async () => {
    setCurrentOrganization(undefined);
    const { fetch, calls } = makeMockFetch(() => new Response("ok"));
    const api = createDomainClient("/api/bots", { fetch });

    await expect(api.request("/")).rejects.toThrow(
      /organization is not known/i,
    );
    expect(calls).toHaveLength(0);
  });

  test("createDomainClientWith passes hc-compatible fetch and headers supplier", async () => {
    const { fetch, calls } = makeMockFetch(
      () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    let currentOrg = "org-one";

    const wrapped = createDomainClientWith(
      "/api/channels",
      (basePath, init) => ({
        basePath,
        getHeaders: init.headers,
        ping: () => init.fetch(`${basePath}/ping`),
      }),
      { fetch, getOrganizationId: () => currentOrg },
    );

    expect(wrapped.basePath).toBe("/api/channels");
    expect(wrapped.getHeaders()).toEqual({ [SUPABOTS_ORG_HEADER]: "org-one" });

    currentOrg = "org-two";
    await wrapped.ping();
    expect(calls[0]?.url).toBe("/api/channels/ping");
    expect(calls[0]?.headers.get(SUPABOTS_ORG_HEADER)).toBe("org-two");
    expect(calls[0]?.headers.get(CLIENT_HEADER)).toBe(CLIENT_NAME);
  });
});

describe("hc-client RFC-9457 error decoding", () => {
  test("decodes RFC-9457 application/problem+json into ClientError with detail, status, code, and extensions", async () => {
    const problemPayload = {
      type: "https://supabots.dev/problems/approval-required",
      title: "Approval required",
      status: 403,
      detail: "This action requires admin approval before execution.",
      instance: "/api/bots/bot-1/run",
      code: "APPROVAL_REQUIRED",
      ruleId: "rule-42",
    };

    const { fetch } = makeMockFetch(
      () =>
        new Response(JSON.stringify(problemPayload), {
          status: 403,
          headers: { "content-type": "application/problem+json" },
        }),
    );

    const api = createDomainClient("/api/bots", {
      fetch,
      getOrganizationId: () => "org-1",
    });

    let caught: unknown;
    try {
      await api.request("/bot-1/run", {
        method: "POST",
        fallback: "Couldn't run Bot.",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ClientError);
    const err = caught as ClientError;
    expect(err.status).toBe(403);
    expect(err.message).toBe(
      "This action requires admin approval before execution.",
    );
    expect(err.code).toBe("APPROVAL_REQUIRED");
    expect(err.body?.type).toBe(problemPayload.type);
    expect(err.body?.title).toBe("Approval required");
    expect(err.body?.instance).toBe("/api/bots/bot-1/run");
    expect(err.body?.ruleId).toBe("rule-42");
  });

  test("falls back to RFC-9457 title when detail and error are absent", async () => {
    const response = new Response(
      JSON.stringify({
        type: "https://supabots.dev/problems/rate-limited",
        title: "Too many requests",
        status: 429,
        code: "RATE_LIMITED",
      }),
      {
        status: 429,
        headers: { "content-type": "application/problem+json" },
      },
    );

    const err = await decodeProblemDetails(response, "Fallback sentence.");
    expect(err).toBeInstanceOf(ClientError);
    expect(err.status).toBe(429);
    expect(err.message).toBe("Too many requests");
    expect(err.code).toBe("RATE_LIMITED");
  });

  test("supports legacy { error, code } payloads and non-JSON fallbacks", async () => {
    const legacy = new Response(
      JSON.stringify({ error: "Bot not found.", code: "NOT_FOUND" }),
      {
        status: 404,
        headers: { "content-type": "application/json" },
      },
    );
    const legacyErr = await decodeProblemDetails(legacy, "Couldn't load Bot.");
    expect(legacyErr.status).toBe(404);
    expect(legacyErr.message).toBe("Bot not found.");
    expect(legacyErr.code).toBe("NOT_FOUND");

    const htmlFailure = new Response("<html>502 Bad Gateway</html>", {
      status: 502,
      headers: { "content-type": "text/html" },
    });
    const htmlErr = await decodeProblemDetails(
      htmlFailure,
      "Couldn't load your Bots.",
    );
    expect(htmlErr.status).toBe(502);
    expect(htmlErr.message).toBe("Couldn't load your Bots.");
    expect(htmlErr.code).toBeUndefined();
    expect(htmlErr.body).toBeUndefined();
  });

  test("parseProblemDetails rejects primitives and arrays", () => {
    expect(parseProblemDetails(null)).toBeNull();
    expect(parseProblemDetails("error")).toBeNull();
    expect(parseProblemDetails([1, 2])).toBeNull();
    expect(parseProblemDetails({ detail: "Bad input", status: 400 })).toEqual({
      detail: "Bad input",
      status: 400,
    });
  });

  test("handles 204 No Content in json() cleanly", async () => {
    const { fetch } = makeMockFetch(() => new Response(null, { status: 204 }));
    const api = createDomainClient("/api/bots", {
      fetch,
      getOrganizationId: () => "org-1",
    });

    const result = await api.json<void>("/bot-1", { method: "DELETE" });
    expect(result).toBeUndefined();
  });
});
