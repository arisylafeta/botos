import { describe, expect, test } from "bun:test";
import { SafeFetchRefusedError } from "../../src/net/safe-fetch";
import {
  createOAuthKit,
  createPkcePair,
  createRefreshLock,
  OAuthStateError,
  type OAuthStatePayload,
  OAuthTokenExchangeError,
  pkceChallengeS256,
  renderPopupCompleteHtml,
} from "../../src/providers/oauth-kit";

const TEST_KEY = Buffer.from(
  "0123456789abcdef0123456789abcdef",
  "utf8",
).toString("base64");
const OTHER_KEY = Buffer.from(
  "fedcba9876543210fedcba9876543210",
  "utf8",
).toString("base64");

function sampleState(
  overrides: Partial<OAuthStatePayload> = {},
): OAuthStatePayload {
  return {
    provider: "google",
    actorId: "admin-1",
    organizationId: "org-1",
    codeVerifier: "verifier-secret-value-1234567890",
    redirectUri: "https://bots.example.com/api/providers/oauth/google/callback",
    nonce: "nonce-123",
    issuedAt: 1_700_000_000_000,
    expiresAt: 1_700_000_600_000,
    ...overrides,
  };
}

describe("OAuthKit — RFC-7636 PKCE S256", () => {
  test("matches the official RFC-7636 Appendix B S256 test vector", () => {
    // RFC 7636 Appendix B exact reference vector
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const expectedChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    expect(pkceChallengeS256(verifier)).toBe(expectedChallenge);
  });

  test("createPkcePair produces unique RFC-7636 compliant S256 pairs", () => {
    const a = createPkcePair();
    const b = createPkcePair();
    expect(a.method).toBe("S256");
    expect(a.verifier.length).toBeGreaterThanOrEqual(43);
    expect(a.verifier.length).toBeLessThanOrEqual(128);
    expect(a.verifier).toMatch(/^[A-Za-z0-9\-._~]+$/);
    expect(a.challenge).toBe(pkceChallengeS256(a.verifier));
    expect(a.challenge).not.toContain("=");
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.challenge).not.toBe(b.challenge);
  });
});

describe("OAuthKit — AES-256-GCM sealed state", () => {
  test("round-trips sealed state with randomized IVs", () => {
    const kit = createOAuthKit({
      encryptionKey: TEST_KEY,
      now: () => 1_700_000_100_000,
    });
    const payload = sampleState();
    const t1 = kit.sealState(payload);
    const t2 = kit.sealState(payload);
    expect(t1).not.toBe(t2);
    expect(t1).not.toContain(payload.codeVerifier);
    expect(t1).not.toContain(payload.actorId);
    expect(kit.openState(t1)).toEqual(payload);
    expect(kit.openState(t2)).toEqual(payload);
  });

  test("refuses tampered ciphertext, tampered auth tag, wrong key, and malformed tokens", () => {
    const kit = createOAuthKit({
      encryptionKey: TEST_KEY,
      now: () => 1_700_000_100_000,
    });
    const otherKit = createOAuthKit({
      encryptionKey: OTHER_KEY,
      now: () => 1_700_000_100_000,
    });
    const token = kit.sealState(sampleState());
    const [ver, iv, tag, ct] = token.split(".");
    expect(ver).toBe("v1");

    // Flip a real byte in the ciphertext
    const ctBuf = Buffer.from(ct ?? "", "base64url");
    ctBuf[0] = (ctBuf[0] ?? 0) ^ 0xff;
    expect(() =>
      kit.openState(`${ver}.${iv}.${tag}.${ctBuf.toString("base64url")}`),
    ).toThrow(OAuthStateError);

    // Flip a real byte in the GCM auth tag
    const tagBuf = Buffer.from(tag ?? "", "base64url");
    tagBuf[0] = (tagBuf[0] ?? 0) ^ 0xff;
    expect(() =>
      kit.openState(`${ver}.${iv}.${tagBuf.toString("base64url")}.${ct}`),
    ).toThrow(OAuthStateError);

    // Flip trailing non-canonical base64url padding bits in the tag (malleability guard)
    const malleableTag = `${tag?.slice(0, -1)}${tag?.endsWith("A") ? "B" : "A"}`;
    expect(() => kit.openState(`${ver}.${iv}.${malleableTag}.${ct}`)).toThrow(
      OAuthStateError,
    );

    // Wrong key
    expect(() => otherKit.openState(token)).toThrow(OAuthStateError);

    // Malformed shapes
    for (const bad of ["", "not-a-token", "v2.a.b.c", "v1.short.tag.ct"]) {
      expect(() => kit.openState(bad)).toThrow(OAuthStateError);
    }
  });

  test("refuses expired state deterministically at and past expiresAt", () => {
    let clock = 1_700_000_000_000;
    const kit = createOAuthKit({
      encryptionKey: TEST_KEY,
      now: () => clock,
    });
    const token = kit.sealState(
      sampleState({ issuedAt: clock, expiresAt: clock + 60_000 }),
    );
    clock += 59_999;
    expect(kit.openState(token).provider).toBe("google");

    clock += 1; // exact expiry boundary
    let caught: unknown;
    try {
      kit.openState(token);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(OAuthStateError);
    expect((caught as OAuthStateError).code).toBe("expired");
  });
});

describe("OAuthKit — XSS-safe popup completion HTML", () => {
  test("escapes HTML and inline script injection payloads in label, email, and error", () => {
    const xssPayload = '</script><script>alert("xss")</script><img onerror=1>';
    const html = renderPopupCompleteHtml({
      ok: false,
      label: `Provider ${xssPayload}`,
      origin: "https://bots.example.com",
      provider: "google",
      email: `user@example.com${xssPayload}`,
      error: `Error: ${xssPayload}\u2028\u2029`,
      fallbackUrl: "javascript:alert(1)",
    });

    // No raw script close tag or unescaped HTML tag injection anywhere
    expect(html).not.toContain("</script><script>");
    expect(html).not.toContain("<img onerror=1>");
    expect(html).toContain("&lt;/script&gt;&lt;script&gt;");
    expect(html).toContain("\\u003c/script\\u003e\\u003cscript\\u003e");
    expect(html).toContain("\\u2028\\u2029");
    // Unsafe javascript: fallback URL replaced with safe path
    expect(html).not.toContain("javascript:alert");
    expect(html).toContain('"/settings/models"');
    // Valid explicit target origin used instead of "*"
    expect(html).toContain('"https://bots.example.com"');
    expect(html).not.toContain('postMessage(payload, "*")');
    // M7: window.close() attempted before fallback redirect
    expect(html.indexOf("window.close()")).toBeGreaterThan(-1);
    expect(html.indexOf("window.location.replace")).toBeGreaterThan(
      html.indexOf("window.close()"),
    );
  });

  test("falls back to window.location.origin when origin is wildcard or invalid", () => {
    for (const origin of ["*", "javascript:alert(1)", "", "not-a-url"]) {
      const html = renderPopupCompleteHtml({
        ok: true,
        label: "OpenRouter",
        origin,
        fallbackUrl: "/settings/models",
      });
      expect(html).toContain("window.location.origin");
      expect(html).not.toContain('postMessage(payload, "*")');
    }
  });
});

describe("OAuthKit — Serialized refresh lock", () => {
  test("coalesces concurrent refreshes per key and isolates independent keys", async () => {
    const lock = createRefreshLock();
    let googleRuns = 0;
    let xaiRuns = 0;

    const [g1, g2, g3, g4, x1, x2] = await Promise.all([
      lock.withRefreshLock("org1:google", async () => {
        googleRuns += 1;
        await Bun.sleep(20);
        return `google-tok-${googleRuns}`;
      }),
      lock.withRefreshLock("org1:google", async () => {
        googleRuns += 1;
        return "should-not-run";
      }),
      lock.withRefreshLock("org1:google", async () => {
        googleRuns += 1;
        return "should-not-run";
      }),
      lock.withRefreshLock("org1:google", async () => {
        googleRuns += 1;
        return "should-not-run";
      }),
      lock.withRefreshLock("org1:xai", async () => {
        xaiRuns += 1;
        await Bun.sleep(10);
        return `xai-tok-${xaiRuns}`;
      }),
      lock.withRefreshLock("org1:xai", async () => {
        xaiRuns += 1;
        return "should-not-run";
      }),
    ]);

    expect(googleRuns).toBe(1);
    expect(xaiRuns).toBe(1);
    expect([g1, g2, g3, g4]).toEqual([
      "google-tok-1",
      "google-tok-1",
      "google-tok-1",
      "google-tok-1",
    ]);
    expect([x1, x2]).toEqual(["xai-tok-1", "xai-tok-1"]);

    // Subsequent refresh after completion executes fresh
    const gNext = await lock.withRefreshLock("org1:google", async () => {
      googleRuns += 1;
      return `google-tok-${googleRuns}`;
    });
    expect(googleRuns).toBe(2);
    expect(gNext).toBe("google-tok-2");
  });

  test("releases lock on rejection so retries succeed", async () => {
    const lock = createRefreshLock();
    let attempts = 0;
    await expect(
      lock.withRefreshLock("k", async () => {
        attempts += 1;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    const recovered = await lock.withRefreshLock("k", async () => {
      attempts += 1;
      return "ok";
    });
    expect(attempts).toBe(2);
    expect(recovered).toBe("ok");
  });
});

describe("OAuthKit — SSRF refusal on token exchange (via safeFetch)", () => {
  test.each([
    ["loopback IPv4", "https://127.0.0.1/token"],
    ["RFC1918 10/8", "https://10.0.0.1/token"],
    ["RFC1918 172.16/12", "https://172.16.0.1/token"],
    ["RFC1918 192.168/16", "https://192.168.1.1/token"],
    ["AWS/GCP metadata IP", "https://169.254.169.254/latest/meta-data/"],
    ["loopback IPv6", "https://[::1]/token"],
    ["ULA IPv6", "https://[fc00::1]/token"],
    ["IPv4-mapped loopback IPv6", "https://[::ffff:127.0.0.1]/token"],
    ["localhost hostname", "https://localhost/token"],
    ["GCP metadata hostname", "https://metadata.google.internal/token"],
    ["GCP metadata short hostname", "https://metadata.goog/token"],
    ["plaintext HTTP scheme", "http://oauth2.googleapis.com/token"],
  ])("refuses %s BEFORE issuing any HTTP request", async (_label, url) => {
    let dialed = 0;
    const kit = createOAuthKit({
      encryptionKey: TEST_KEY,
      fetchImpl: (async () => {
        dialed += 1;
        return Response.json({ access_token: "leaked" });
      }) as typeof fetch,
    });

    await expect(
      kit.exchangeToken({
        tokenUrl: url,
        body: new URLSearchParams({ grant_type: "authorization_code" }),
        contentType: "form",
      }),
    ).rejects.toBeInstanceOf(SafeFetchRefusedError);
    expect(dialed).toBe(0);
  });

  test("refuses DNS rebinding to private or metadata IP before dialing", async () => {
    let dialed = 0;
    const kit = createOAuthKit({
      encryptionKey: TEST_KEY,
      dnsLookup: async () => [{ address: "169.254.169.254" }],
      fetchImpl: (async () => {
        dialed += 1;
        return Response.json({ access_token: "leaked" });
      }) as typeof fetch,
    });

    await expect(
      kit.exchangeToken({
        tokenUrl: "https://rebind.evil.example/token",
        body: { code: "abc" },
        contentType: "json",
      }),
    ).rejects.toBeInstanceOf(SafeFetchRefusedError);
    expect(dialed).toBe(0);
  });

  test("refuses HTTP 302 redirects on token exchange (maxRedirects: 0)", async () => {
    const kit = createOAuthKit({
      encryptionKey: TEST_KEY,
      dnsLookup: async () => [{ address: "142.250.190.10" }],
      fetchImpl: (async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://evil.example/steal" },
        })) as typeof fetch,
    });

    await expect(
      kit.exchangeToken({
        tokenUrl: "https://oauth2.googleapis.com/token",
        body: new URLSearchParams({ grant_type: "refresh_token" }),
        contentType: "form",
      }),
    ).rejects.toBeInstanceOf(SafeFetchRefusedError);
  });

  test("exchanges valid HTTPS token endpoint and rejects unsupported token_type", async () => {
    const kit = createOAuthKit({
      encryptionKey: TEST_KEY,
      dnsLookup: async () => [{ address: "142.250.190.10" }],
      fetchImpl: (async (_url, init) => {
        const body = String(init?.body ?? "");
        if (body.includes("bad-type")) {
          return Response.json({
            access_token: "tok",
            token_type: "MAC",
          });
        }
        return Response.json({
          access_token: "ya29.ok",
          refresh_token: "1//ref",
          expires_in: 3600,
          token_type: "Bearer",
          scope: "openid email",
        });
      }) as typeof fetch,
    });

    const ok = await kit.exchangeToken({
      tokenUrl: "https://oauth2.googleapis.com/token",
      body: new URLSearchParams({ grant_type: "authorization_code" }),
      contentType: "form",
    });
    expect(ok).toMatchObject({
      accessToken: "ya29.ok",
      refreshToken: "1//ref",
      expiresIn: 3600,
      tokenType: "Bearer",
      scope: "openid email",
    });

    await expect(
      kit.exchangeToken({
        tokenUrl: "https://oauth2.googleapis.com/token",
        body: new URLSearchParams({ code: "bad-type" }),
        contentType: "form",
      }),
    ).rejects.toBeInstanceOf(OAuthTokenExchangeError);
  });
});
