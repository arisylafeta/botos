import { describe, expect, test } from "bun:test";
import {
  assertSafeExternalUrl,
  canonicalHostname,
  type DnsLookup,
  isLocalhostHostname,
  isMetadataAddress,
  isNeverAllowedHostname,
  isPrivateIp,
  type SafeFetchRefusal,
  SafeFetchRefusedError,
  safeFetch,
} from "../../src/net/safe-fetch";

function dnsTable(entries: Record<string, readonly string[]>): DnsLookup {
  return async (hostname) => {
    const ips = entries[hostname.toLowerCase()];
    if (!ips) throw new Error(`ENOTFOUND ${hostname}`);
    return ips.map((address) => ({ address }));
  };
}

describe("net/safe-fetch: canonical IP & hostname SSRF classification", () => {
  test("blocks all non-public IPv4, IPv6, multicast, CGNAT, 0.0.0.0/8, and embedded ranges", () => {
    const blocked = [
      // IPv4 non-public ranges
      "0.0.0.0",
      "0.0.0.1",
      "0.255.255.255",
      "10.0.0.1",
      "10.255.255.254",
      "100.64.0.1",
      "100.100.100.200",
      "100.127.255.254",
      "127.0.0.1",
      "127.255.255.254",
      "169.254.169.254",
      "169.254.170.2",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.0.1",
      "192.168.255.254",
      "224.0.0.1",
      "239.255.255.250",
      "240.0.0.1",
      "255.255.255.255",
      // IPv6 non-public ranges
      "::",
      "::1",
      "0:0:0:0:0:0:0:0",
      "0:0:0:0:0:0:0:1",
      "::0.0.0.2",
      "fc00::1",
      "fd12:3456::1",
      "fd00:ec2::254",
      "fe80::1",
      "febf::1",
      "ff00::1",
      "ff02::1",
      "ff0e::1",
      // IPv4-mapped, NAT64, and IPv4-compatible embeddings
      "::ffff:0.0.0.0",
      "::ffff:0.0.0.1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.5",
      "::ffff:100.64.0.1",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "::ffff:224.0.0.1",
      "64:ff9b::127.0.0.1",
      "64:ff9b::169.254.169.254",
      "64:ff9b::100.64.0.1",
      "64:ff9b::224.0.0.1",
      "::127.0.0.1",
      "::169.254.169.254",
      "::10.0.0.1",
      "::224.0.0.1",
      // Bracketed and malformed fail-closed inputs
      "[::1]",
      "[ff02::1]",
      "[64:ff9b::169.254.169.254]",
      "",
      "   ",
      "not-an-ip",
      "fe80::1%eth0",
      "999.999.999.999",
    ];
    for (const ip of blocked) {
      expect(isPrivateIp(ip)).toBe(true);
    }
  });

  test("permits genuinely public IPv4 and IPv6 addresses (including boundary edges)", () => {
    const allowed = [
      "1.1.1.1",
      "8.8.8.8",
      "93.184.216.34",
      "100.63.255.255",
      "100.128.0.1",
      "172.15.255.255",
      "172.32.0.1",
      "223.255.255.254",
      "2606:4700:4700::1111",
      "2001:4860:4860::8888",
      "[2606:4700::1111]",
      "::ffff:8.8.8.8",
      "64:ff9b::8.8.8.8",
    ];
    for (const ip of allowed) {
      expect(isPrivateIp(ip)).toBe(false);
    }
  });

  test("canonicalHostname strips trailing DNS dots and unwraps metadata/localhost spellings", () => {
    expect(canonicalHostname("localhost.")).toBe("localhost");
    expect(canonicalHostname("METADATA.GOOGLE.INTERNAL.")).toBe(
      "metadata.google.internal",
    );
    expect(canonicalHostname("[64:ff9b::169.254.169.254]")).toBe(
      "169.254.169.254",
    );
    expect(canonicalHostname("[::169.254.169.254]")).toBe("169.254.169.254");
    expect(canonicalHostname("[::ffff:a9fe:a9fe]")).toBe("169.254.169.254");

    for (const meta of [
      "169.254.169.254",
      "169.254.170.2",
      "100.100.100.200",
      "metadata.google.internal.",
      "metadata.goog",
      "metadata.goog.",
      "[fd00:ec2::254]",
      "[64:ff9b::169.254.169.254]",
      "[::169.254.169.254]",
    ]) {
      expect(isNeverAllowedHostname(meta)).toBe(true);
      expect(isMetadataAddress(meta)).toBe(true);
    }
    expect(isLocalhostHostname("localhost.")).toBe(true);
    expect(isLocalhostHostname("api.localhost.")).toBe(true);
    expect(isLocalhostHostname("example.com.")).toBe(false);
  });
});

describe("net/safe-fetch: assertSafeExternalUrl and DNS rebinding defenses", () => {
  test("validates public hosts via async DNS and refuses private, multicast, metadata, and DNS failures", async () => {
    const dns = dnsTable({
      "public.example": ["93.184.216.34"],
      "dual-evil.example": ["93.184.216.34", "10.0.0.5"],
      "multicast.example": ["224.0.0.1"],
      "v6-multicast.example": ["ff02::1"],
      "cgnat.example": ["100.64.0.12"],
      "meta.nip.io": ["169.254.169.254"],
      "nat64-meta.nip.io": ["64:ff9b::169.254.169.254"],
      "empty.example": [],
    });

    const ok = await assertSafeExternalUrl("https://public.example/api", {
      dnsLookup: dns,
    });
    expect(ok).toBeInstanceOf(URL);
    expect(ok.href).toBe("https://public.example/api");

    const refusals: SafeFetchRefusal[] = [];
    const checkBlocked = async (
      url: string,
      expectedCode: string,
      extraOpts?: { allowPrivateHosts?: boolean; allowedHosts?: string[] },
    ) => {
      await expect(
        assertSafeExternalUrl(url, {
          dnsLookup: dns,
          onRefused: (r) => refusals.push(r),
          ...extraOpts,
        }),
      ).rejects.toThrow(SafeFetchRefusedError);
      expect(refusals.at(-1)?.code).toBe(expectedCode);
    };

    await checkBlocked("not-a-url", "invalid_url");
    await checkBlocked("file:///etc/passwd", "disallowed_protocol");
    await checkBlocked("https://localhost./x", "private_host");
    await checkBlocked("https://metadata.goog/v1", "metadata_host", {
      allowPrivateHosts: true,
      allowedHosts: ["metadata.goog"],
    });
    await checkBlocked("https://meta.nip.io/latest", "metadata_host", {
      allowPrivateHosts: true,
      allowedHosts: ["meta.nip.io"],
    });
    await checkBlocked("https://nat64-meta.nip.io/latest", "metadata_host", {
      allowPrivateHosts: true,
    });
    await checkBlocked("https://dual-evil.example/x", "private_ip");
    await checkBlocked("https://multicast.example/x", "private_ip");
    await checkBlocked("https://v6-multicast.example/x", "private_ip");
    await checkBlocked("https://cgnat.example/x", "private_ip");
    await checkBlocked("https://missing.example/x", "dns_failed");
    await checkBlocked("https://empty.example/x", "dns_empty");

    // A throwing onRefused callback must never turn a refusal into an allowed call.
    await expect(
      assertSafeExternalUrl("http://169.254.169.254/", {
        onRefused: () => {
          throw new Error("reporter exploded");
        },
      }),
    ).rejects.toThrow(SafeFetchRefusedError);
  });
});

describe("net/safe-fetch: safeFetch redirect re-validation and credential stripping", () => {
  test("re-validates every 302 redirect hop via async DNS and blocks SSRF/rebinding redirects", async () => {
    const dns = dnsTable({
      "public.example": ["93.184.216.34"],
      "next.example": ["93.184.216.35"],
      "rebind.example": ["127.0.0.1"],
      "meta-hop.example": ["64:ff9b::169.254.169.254"],
    });

    const refusals: SafeFetchRefusal[] = [];
    const dialed: string[] = [];
    const mockFetch = (async (input: string | URL | Request) => {
      const target = String(input);
      dialed.push(target);
      if (target.includes("/to-rebind")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://rebind.example/secret" },
        });
      }
      if (target.includes("/to-meta")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://meta-hop.example/latest" },
        });
      }
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    await expect(
      safeFetch("https://public.example/to-rebind", undefined, {
        dnsLookup: dns,
        fetchImpl: mockFetch,
        onRefused: (r) => refusals.push(r),
      }),
    ).rejects.toThrow(SafeFetchRefusedError);
    expect(dialed).toEqual(["https://public.example/to-rebind"]);
    expect(refusals.at(-1)).toMatchObject({
      host: "rebind.example",
      resolvedIp: "127.0.0.1",
      code: "private_ip",
    });

    await expect(
      safeFetch("https://public.example/to-meta", undefined, {
        allowPrivateHosts: true,
        dnsLookup: dns,
        fetchImpl: mockFetch,
        onRefused: (r) => refusals.push(r),
      }),
    ).rejects.toThrow(SafeFetchRefusedError);
    expect(refusals.at(-1)?.code).toBe("metadata_host");
  });

  test("follows safe public redirects, strips auth headers cross-origin, and enforces maxRedirects", async () => {
    const dns = dnsTable({
      "origin.example": ["93.184.216.34"],
      "cdn.example": ["93.184.216.35"],
    });
    const seen: Array<{ url: string; auth: string | null; method?: string }> =
      [];
    const mockFetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = String(input);
      seen.push({
        url,
        auth: new Headers(init?.headers).get("authorization"),
        method: init?.method,
      });
      if (url.endsWith("/start")) {
        return new Response(null, {
          status: 303,
          headers: { location: "https://cdn.example/final" },
        });
      }
      if (url.endsWith("/loop")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://origin.example/loop" },
        });
      }
      return new Response("arrived", { status: 200 });
    }) as typeof fetch;

    const res = await safeFetch(
      "https://origin.example/start",
      {
        method: "POST",
        headers: { Authorization: "Bearer secret", Accept: "application/json" },
        body: "{}",
      },
      { dnsLookup: dns, fetchImpl: mockFetch },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("arrived");
    expect(seen).toEqual([
      {
        url: "https://origin.example/start",
        auth: "Bearer secret",
        method: "POST",
      },
      { url: "https://cdn.example/final", auth: null, method: "GET" },
    ]);

    // maxRedirects: 0 refuses redirects immediately
    await expect(
      safeFetch("https://origin.example/start", undefined, {
        dnsLookup: dns,
        fetchImpl: mockFetch,
        maxRedirects: 0,
      }),
    ).rejects.toMatchObject({ code: "redirect_refused" });

    // Redirect loops stop at maxRedirects
    await expect(
      safeFetch("https://origin.example/loop", undefined, {
        dnsLookup: dns,
        fetchImpl: mockFetch,
        maxRedirects: 2,
      }),
    ).rejects.toMatchObject({ code: "too_many_redirects" });
  });
});
