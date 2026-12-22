/**
 * The launcher connects straight to a self-hosted BotOS server: the address a person types or the build names
 * (`SUPABOTS_SERVER_URL`) is normalised and chosen here, and the server is checked to answer before the window goes there.
 */
import { describe, expect, test } from "bun:test";
import {
  isPrivateHost,
  keepRemoteServer,
  normalizeRemoteServer,
  REMOTE_SERVER_KEY,
  reachRemoteServer,
  remoteServerFrom,
  savedRemoteServer,
  THIS_COMPUTER,
} from "./remoteServerUrl";

describe("normalizeRemoteServer", () => {
  test("keeps an https origin, assumes https with no scheme, and trims", () => {
    expect(normalizeRemoteServer("https://bots.arisylafeta.com/")).toEqual({
      ok: true,
      url: "https://bots.arisylafeta.com",
    });
    expect(normalizeRemoteServer("  Bots.Example.com:8443 ")).toEqual({
      ok: true,
      url: "https://bots.example.com:8443",
    });
  });

  test("allows plain http only on the person's own network", () => {
    for (const address of [
      "http://192.168.1.20:3200",
      "http://10.1.2.3:3200",
      "http://172.31.255.1",
      "http://100.64.0.1:3200",
      "http://127.0.0.1:3010",
      "http://localhost:3200",
      "http://botos.lan",
      "http://[::1]:3200",
    ])
      expect({ address, ok: normalizeRemoteServer(address).ok }).toEqual({
        address,
        ok: true,
      });
    const refused = normalizeRemoteServer("http://bots.example.com");
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toContain("https://");
  });

  test("refuses other schemes, credentials, queries, fragments, paths, spaces and empty input", () => {
    for (const address of [
      "",
      "  ",
      "ftp://bots.example.com",
      "file:///etc/passwd",
      "javascript://bots.example.com",
      "https://me:secret@bots.example.com",
      "https://bots.example.com/?x=1",
      "https://bots.example.com/#top",
      "https://bots.example.com/app",
      "https://bots example.com",
      "https://",
    ])
      expect({ address, ok: normalizeRemoteServer(address).ok }).toEqual({
        address,
        ok: false,
      });
  });
});

test("isPrivateHost tells private and public hosts apart", () => {
  expect(isPrivateHost("192.168.0.1")).toBe(true);
  expect(isPrivateHost("172.15.0.1")).toBe(false);
  expect(isPrivateHost("100.128.0.1")).toBe(false);
  expect(isPrivateHost("8.8.8.8")).toBe(false);
  expect(isPrivateHost("fd00::1")).toBe(true);
  expect(isPrivateHost("bots.arisylafeta.com")).toBe(false);
});

describe("remoteServerFrom", () => {
  test("a server chosen on this computer wins over SUPABOTS_SERVER_URL", () => {
    expect(
      remoteServerFrom({
        saved: "http://192.168.1.20:3200",
        env: "https://bots.example.com",
      }),
    ).toBe("http://192.168.1.20:3200");
    expect(
      remoteServerFrom({ saved: null, env: "https://bots.example.com/" }),
    ).toBe("https://bots.example.com");
  });

  test("this computer, chosen, sets the build's server aside; nothing chosen and none built is local", () => {
    expect(
      remoteServerFrom({
        saved: THIS_COMPUTER,
        env: "https://bots.example.com",
      }),
    ).toBeNull();
    expect(remoteServerFrom({ saved: null, env: "" })).toBeNull();
    expect(remoteServerFrom({ saved: undefined, env: undefined })).toBeNull();
  });

  test("an address that is no longer usable counts as none", () => {
    expect(
      remoteServerFrom({
        saved: "http://public.example.com",
        env: "https://bots.example.com",
      }),
    ).toBe("https://bots.example.com");
    expect(
      remoteServerFrom({ saved: null, env: "ftp://x.example" }),
    ).toBeNull();
  });
});

test("the choice is kept under one key, and storage that fails is no choice", () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  expect(savedRemoteServer(storage)).toBeNull();
  keepRemoteServer(storage, "https://bots.example.com");
  expect(kept.get(REMOTE_SERVER_KEY)).toBe("https://bots.example.com");
  expect(savedRemoteServer(storage)).toBe("https://bots.example.com");

  const refusing = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  expect(savedRemoteServer(refusing)).toBeNull();
  expect(() => keepRemoteServer(refusing, THIS_COMPUTER)).not.toThrow();
  expect(savedRemoteServer(undefined)).toBeNull();
});

describe("reachRemoteServer", () => {
  test("asks /health without credentials, as a page that can't read the answer", async () => {
    const asked: Array<{ url: string; init?: RequestInit }> = [];
    const fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      asked.push({ url: String(url), init });
      return new Response(null, { status: 200 });
    }) as typeof globalThis.fetch;
    expect(
      await reachRemoteServer("https://bots.example.com", { fetch }),
    ).toEqual({ ok: true, url: "https://bots.example.com" });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toBe("https://bots.example.com/health");
    expect(asked[0]?.init).toMatchObject({
      mode: "no-cors",
      credentials: "omit",
      cache: "no-store",
    });
  });

  test("nothing answering, or no answer in time, is refused with the address", async () => {
    const down = (async () => {
      throw new TypeError("Load failed");
    }) as unknown as typeof globalThis.fetch;
    const unreachable = await reachRemoteServer("http://192.168.1.20:3200", {
      fetch: down,
    });
    expect(unreachable).toEqual({
      ok: false,
      reason:
        "Nothing answered at http://192.168.1.20:3200. Check the address and that the server is running.",
    });

    const hang = ((_: unknown, init?: RequestInit) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      })) as unknown as typeof globalThis.fetch;
    const slow = await reachRemoteServer("https://bots.example.com", {
      fetch: hang,
      timeoutMs: 20,
    });
    expect(slow.ok).toBe(false);
  });
});
