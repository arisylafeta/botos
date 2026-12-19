import { afterEach, describe, expect, test } from "bun:test";
import { setEdition } from "../src/edition";
import {
  type DefaultAppsMemory,
  ensurePersonalDefaultApps,
  type PersonalDefaultsDeps,
} from "../src/plugins/personal-defaults";
import {
  createTinyFishGrantedTools,
  createTinyFishTools,
  TINYFISH_FETCH_URL,
  TINYFISH_SEARCH_URL,
  WEB_FETCH_MAX_BYTES,
  WEB_SEARCH_MAX_BYTES,
} from "../src/web/tinyfish-tools";

const SECRET_KEY = "tf_live_super_secret_key_987654321";

function toolByName(
  tools: ReturnType<typeof createTinyFishTools>,
  name: string,
) {
  const found = tools.find((t) => t.definition.name === name);
  if (!found) throw new Error(`Missing tool ${name}`);
  return found;
}

describe("createTinyFishTools", () => {
  test("web_search sends GET with X-API-Key and all supported query params", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    const mockFetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          results: [{ title: "BotOS", url: "https://example.com" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const tools = createTinyFishTools(SECRET_KEY, mockFetch);
    const search = toolByName(tools, "web_search");

    const output = await search.execute(
      {
        query: "latest AI benchmarks",
        purpose: "competitive analysis",
        domain_type: "news",
        recency_minutes: 1440.9,
        language: "en",
        location: "US",
      },
      { toolCallId: "tc-1", signal: new AbortController().signal },
    );

    const parsedUrl = new URL(capturedUrl);
    expect(parsedUrl.origin).toBe(new URL(TINYFISH_SEARCH_URL).origin);
    expect(parsedUrl.searchParams.get("query")).toBe("latest AI benchmarks");
    expect(parsedUrl.searchParams.get("purpose")).toBe("competitive analysis");
    expect(parsedUrl.searchParams.get("domain_type")).toBe("news");
    expect(parsedUrl.searchParams.get("recency_minutes")).toBe("1440");
    expect(parsedUrl.searchParams.get("language")).toBe("en");
    expect(parsedUrl.searchParams.get("location")).toBe("US");
    expect(capturedInit?.method).toBe("GET");
    const headers = capturedInit?.headers as Record<string, string> | undefined;
    expect(headers?.["X-API-Key"]).toBe(SECRET_KEY);
    expect(output).toContain("BotOS");
  });

  test("web_fetch sends POST JSON body { urls, format: 'markdown', ttl: 0 } with X-API-Key", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    const mockFetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          pages: [{ url: "https://example.com", markdown: "# Hello" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const tools = createTinyFishTools(SECRET_KEY, mockFetch);
    const webFetch = toolByName(tools, "web_fetch");

    const output = await webFetch.execute(
      { urls: ["https://example.com", "https://example.org/docs"] },
      { toolCallId: "tc-2", signal: new AbortController().signal },
    );

    expect(capturedUrl).toBe(TINYFISH_FETCH_URL);
    expect(capturedInit?.method).toBe("POST");
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers["X-API-Key"]).toBe(SECRET_KEY);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(capturedInit?.body))).toEqual({
      urls: ["https://example.com", "https://example.org/docs"],
      format: "markdown",
      ttl: 0,
    });
    expect(output).toContain("# Hello");
  });

  test("sanitizes API key from HTTP and network errors for both tools", async () => {
    const httpErrorFetch = (async () =>
      new Response(
        `Unauthorized: invalid key ${SECRET_KEY} in header X-API-Key: ${SECRET_KEY}`,
        { status: 401 },
      )) as unknown as typeof fetch;

    const networkErrorFetch = (async () => {
      throw new Error(`dial failed with X-API-Key=${SECRET_KEY}`);
    }) as unknown as typeof fetch;

    const [searchHttp, fetchHttp] = createTinyFishTools(
      SECRET_KEY,
      httpErrorFetch,
    );
    const [searchNet, fetchNet] = createTinyFishTools(
      SECRET_KEY,
      networkErrorFetch,
    );

    const ctx = { toolCallId: "tc-err", signal: new AbortController().signal };

    const sHttpOut = String(await searchHttp!.execute({ query: "test" }, ctx));
    const fHttpOut = String(
      await fetchHttp!.execute({ urls: ["https://example.com"] }, ctx),
    );
    const sNetOut = String(await searchNet!.execute({ query: "test" }, ctx));
    const fNetOut = String(
      await fetchNet!.execute({ urls: ["https://example.com"] }, ctx),
    );

    for (const out of [sHttpOut, fHttpOut, sNetOut, fNetOut]) {
      expect(out).not.toContain(SECRET_KEY);
      expect(out).toContain("[REDACTED]");
    }
  });

  test("bounds web_search output to 16 KB and web_fetch output to 24 KB", async () => {
    const hugePayload = "é".repeat(30_000); // 60,000 UTF-8 bytes
    const mockFetch = (async () =>
      new Response(hugePayload, { status: 200 })) as unknown as typeof fetch;

    const [search, webFetch] = createTinyFishTools(SECRET_KEY, mockFetch);
    const ctx = { toolCallId: "tc-big", signal: new AbortController().signal };

    const searchOut = String(await search!.execute({ query: "big" }, ctx));
    const fetchOut = String(
      await webFetch!.execute({ urls: ["https://example.com"] }, ctx),
    );

    expect(Buffer.byteLength(searchOut, "utf8")).toBeLessThanOrEqual(
      WEB_SEARCH_MAX_BYTES,
    );
    expect(searchOut).toContain("…[truncated]");

    expect(Buffer.byteLength(fetchOut, "utf8")).toBeLessThanOrEqual(
      WEB_FETCH_MAX_BYTES,
    );
    expect(fetchOut).toContain("…[truncated]");
  });

  test("validates web_fetch url count (1..5) and protocol", async () => {
    const mockFetch = (async () => {
      throw new Error("should not be called");
    }) as unknown as typeof fetch;

    const [, webFetch] = createTinyFishTools(SECRET_KEY, mockFetch);
    const ctx = { toolCallId: "tc-val", signal: new AbortController().signal };

    expect(String(await webFetch!.execute({ urls: [] }, ctx))).toContain(
      "between 1 and 5",
    );
    expect(
      String(
        await webFetch!.execute(
          {
            urls: [
              "https://a.example",
              "https://b.example",
              "https://c.example",
              "https://d.example",
              "https://e.example",
              "https://f.example",
            ],
          },
          ctx,
        ),
      ),
    ).toContain("between 1 and 5");
    expect(
      String(await webFetch!.execute({ urls: ["file:///etc/passwd"] }, ctx)),
    ).toContain("http(s)");
  });

  test("createTinyFishGrantedTools exposes concurrent read tools with tinyfish refs", async () => {
    const mockFetch = (async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
      })) as unknown as typeof fetch;

    const granted = createTinyFishGrantedTools(SECRET_KEY, mockFetch);
    expect(granted.map((t) => t.name)).toEqual(["web_search", "web_fetch"]);
    expect(granted.map((t) => t.ref)).toEqual([
      "tinyfish/web_search",
      "tinyfish/web_fetch",
    ]);
    expect(granted.every((t) => t.concurrent && t.reads)).toBe(true);

    const res = await granted[0]!.execute({ query: "hello" });
    expect(res).toBe('{"ok":true}');
  });
});

describe("ensurePersonalDefaultApps with TINYFISH_API_KEY", () => {
  const originalKey = process.env.TINYFISH_API_KEY;

  afterEach(() => {
    if (originalKey === undefined) {
      delete process.env.TINYFISH_API_KEY;
    } else {
      process.env.TINYFISH_API_KEY = originalKey;
    }
    setEdition("team");
  });

  test("skips auto-installing parallel when TINYFISH_API_KEY is configured", async () => {
    setEdition("personal");
    process.env.TINYFISH_API_KEY = SECRET_KEY;

    const addedServers: string[] = [];
    const store = {
      async serverAddress() {
        return null;
      },
      async addServer(input: { key: string; by: string }) {
        addedServers.push(input.key);
      },
      async refreshTools() {
        return { tools: 0 };
      },
    };
    const deps = {
      async tools() {
        return [];
      },
    } as unknown as PersonalDefaultsDeps;
    const memory: DefaultAppsMemory = {
      async added() {
        return new Set();
      },
      async remember() {},
    };

    const waiting = await ensurePersonalDefaultApps(store, deps, memory);
    expect(waiting).toEqual([]);
    expect(addedServers).toEqual([]);
  });
});
