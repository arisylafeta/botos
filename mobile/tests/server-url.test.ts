/**
 * The phone connects straight to any self-hosted BotOS: the address a person types or a build names is normalised and
 * checked here, and a server is probed at /health and its deployment before it is kept.
 */
import { describe, expect, test } from "bun:test";
import {
  configuredServerUrl,
  isPrivateHost,
  normalizeServerUrl,
  probeServer,
  startingServerUrl,
} from "../src/server-url";

const release = { allowHttp: false };
const dev = { allowHttp: true };

describe("normalizeServerUrl", () => {
  test("keeps an https origin and drops a trailing slash", () => {
    expect(
      normalizeServerUrl("https://bots.arisylafeta.com/", release),
    ).toEqual({ ok: true, url: "https://bots.arisylafeta.com" });
  });

  test("assumes https when no scheme is typed, and trims", () => {
    expect(normalizeServerUrl("  Bots.Example.com:8443 ", release)).toEqual({
      ok: true,
      url: "https://bots.example.com:8443",
    });
  });

  test("allows plain http on the person's own network in a release build", () => {
    for (const address of [
      "http://192.168.1.20:3200",
      "http://10.0.0.5:3200",
      "http://172.20.1.1",
      "http://100.101.102.103:3200",
      "http://localhost:3200",
      "http://botos.local:3200",
      "http://[::1]:3200",
    ])
      expect(normalizeServerUrl(address, release).ok).toBe(true);
    expect(normalizeServerUrl("http://192.168.1.20:3200", release)).toEqual({
      ok: true,
      url: "http://192.168.1.20:3200",
    });
  });

  test("refuses plain http to a public host, except in a development build", () => {
    const refused = normalizeServerUrl("http://bots.example.com", release);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toContain("https://");
    expect(normalizeServerUrl("http://bots.example.com", dev)).toEqual({
      ok: true,
      url: "http://bots.example.com",
    });
  });

  test("refuses other schemes, credentials, queries, fragments, paths and empty input", () => {
    for (const address of [
      "",
      "   ",
      "ftp://bots.example.com",
      "ws://bots.example.com",
      "https://me:secret@bots.example.com",
      "https://bots.example.com/?x=1",
      "https://bots.example.com/#top",
      "https://bots.example.com/app",
      "https://",
      "not a url at all",
    ])
      expect({ address, ok: normalizeServerUrl(address, dev).ok }).toEqual({
        address,
        ok: false,
      });
  });
});

describe("isPrivateHost", () => {
  test("tells private and public hosts apart", () => {
    expect(isPrivateHost("192.168.0.1")).toBe(true);
    expect(isPrivateHost("172.15.0.1")).toBe(false);
    expect(isPrivateHost("172.32.0.1")).toBe(false);
    expect(isPrivateHost("8.8.8.8")).toBe(false);
    expect(isPrivateHost("fd12:3456::1")).toBe(true);
    expect(isPrivateHost("2001:db8::1")).toBe(false);
    expect(isPrivateHost("bots.arisylafeta.com")).toBe(false);
  });
});

describe("which server the app starts with", () => {
  test("EXPO_PUBLIC_BOTOS_URL wins over the older names, which still work", () => {
    expect(
      configuredServerUrl({
        EXPO_PUBLIC_BOTOS_URL: "https://bots.example.com",
        EXPO_PUBLIC_OPENBOT_URL: "https://old.example.com",
        EXPO_PUBLIC_SERVER_URL: "https://older.example.com",
      }),
    ).toBe("https://bots.example.com");
    expect(
      configuredServerUrl({
        EXPO_PUBLIC_BOTOS_URL: " ",
        EXPO_PUBLIC_OPENBOT_URL: "https://old.example.com",
      }),
    ).toBe("https://old.example.com");
    expect(
      configuredServerUrl({
        EXPO_PUBLIC_SERVER_URL: "https://older.example.com",
      }),
    ).toBe("https://older.example.com");
    expect(configuredServerUrl({})).toBeNull();
  });

  test("a server chosen on the phone wins over the build's; an unusable one is skipped", () => {
    const env = { EXPO_PUBLIC_BOTOS_URL: "https://bots.example.com/" };
    expect(startingServerUrl("http://192.168.1.20:3200", env, release)).toBe(
      "http://192.168.1.20:3200",
    );
    expect(startingServerUrl(null, env, release)).toBe(
      "https://bots.example.com",
    );
    expect(startingServerUrl("http://public.example.com", env, release)).toBe(
      "https://bots.example.com",
    );
    expect(startingServerUrl(null, {}, release)).toBeNull();
  });
});

describe("probeServer", () => {
  function server(
    answers: Record<string, () => Response | Promise<Response>>,
  ): { fetch: typeof fetch; asked: string[] } {
    const asked: string[] = [];
    const fake = (async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      const answer = answers[new URL(url).pathname];
      if (!answer) return new Response("not found", { status: 404 });
      return answer();
    }) as typeof fetch;
    return { fetch: fake, asked };
  }

  test("a BotOS server answers /health and its deployment", async () => {
    const { fetch, asked } = server({
      "/health": () => new Response("ok"),
      "/api/v2/organizations/default/deployment": () =>
        Response.json({ api: ["v2"], authProviders: ["google"] }),
    });
    expect(await probeServer("https://bots.example.com", { fetch })).toEqual({
      ok: true,
      url: "https://bots.example.com",
    });
    expect(asked).toEqual([
      "https://bots.example.com/health",
      "https://bots.example.com/api/v2/organizations/default/deployment",
    ]);
  });

  test("nothing answering, a failing health check, or no deployment is refused", async () => {
    const down = (async () => {
      throw new TypeError("Network request failed");
    }) as unknown as typeof fetch;
    const unreachable = await probeServer("http://192.168.1.20:3200", {
      fetch: down,
    });
    expect(unreachable.ok).toBe(false);
    if (!unreachable.ok)
      expect(unreachable.reason).toContain("Nothing answered");

    const unhealthy = await probeServer("https://bots.example.com", {
      fetch: server({ "/health": () => new Response("", { status: 503 }) })
        .fetch,
    });
    expect(unhealthy.ok).toBe(false);

    const notBotos = await probeServer("https://example.com", {
      fetch: server({ "/health": () => new Response("ok") }).fetch,
    });
    expect(notBotos.ok).toBe(false);
    if (!notBotos.ok) expect(notBotos.reason).toContain("404");

    const html = await probeServer("https://example.com", {
      fetch: server({
        "/health": () => new Response("ok"),
        "/api/v2/organizations/default/deployment": () =>
          new Response("<html></html>"),
      }).fetch,
    });
    expect(html.ok).toBe(false);
  });

  test("a server that never answers times out", async () => {
    const hang = ((_: unknown, init?: RequestInit) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      })) as unknown as typeof fetch;
    const result = await probeServer("https://bots.example.com", {
      fetch: hang,
      timeoutMs: 20,
    });
    expect(result.ok).toBe(false);
  });
});
