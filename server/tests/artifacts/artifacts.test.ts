import { describe, expect, test } from "bun:test";
import {
  ARTIFACT_ICON_NAMES,
  normalizeArtifactIconName,
} from "@openbot/shared/artifact-icons";
import {
  ArtifactSubscriberLimitError,
  createArtifactEventHub,
  MAX_ARTIFACT_SUBSCRIBERS,
} from "../../src/artifacts/events";
import {
  ARTIFACT_FRAME_CSP,
  ARTIFACT_FRAME_HEADERS,
  injectSupabotsBridge,
  MAX_FRAME_TTL_SECONDS,
  mintSignedArtifactFrameUrl,
  signArtifactFrame,
  verifyArtifactFrameSignature,
} from "../../src/artifacts/frame";
import {
  type ArtifactStore,
  ArtifactValidationError,
  applyExactOnceEdits,
  extractSchemaScalarFields,
  mergeStateSafe,
  validateAndSanitizeJson,
  validatePlainJsonObject,
} from "../../src/artifacts/store";
import { createArtifactTools } from "../../src/artifacts/tools";

describe("artifacts prototype guard & JSON validation", () => {
  test("rejects __proto__, constructor, and prototype at every object and array depth", () => {
    const payloads = [
      JSON.parse('{"__proto__": {"polluted": true}}'),
      JSON.parse('{"nested": {"deep": {"__proto__": {"x": 1}}}}'),
      JSON.parse('{"items": [1, {"constructor": {"prototype": {"p": 1}}}]}'),
      JSON.parse('{"a": [{"b": [{"prototype": "bad"}]}]}'),
    ];

    for (const payload of payloads) {
      expect(() => validatePlainJsonObject(payload, "patch")).toThrow(
        ArtifactValidationError,
      );
      expect(() => mergeStateSafe({}, payload, "patch")).toThrow(
        ArtifactValidationError,
      );
    }

    // Confirm Object.prototype remained completely untouched.
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("rejects non-plain-object root replacements and non-finite numbers", () => {
    expect(() => mergeStateSafe({}, null)).toThrow(ArtifactValidationError);
    expect(() => mergeStateSafe({}, [1, 2, 3])).toThrow(
      ArtifactValidationError,
    );
    expect(() => mergeStateSafe({}, "string")).toThrow(ArtifactValidationError);
    expect(() => mergeStateSafe({}, new Date())).toThrow(
      ArtifactValidationError,
    );
    expect(() => validateAndSanitizeJson({ bad: Number.NaN })).toThrow(
      ArtifactValidationError,
    );
    expect(() =>
      validateAndSanitizeJson({ bad: Number.POSITIVE_INFINITY }),
    ).toThrow(ArtifactValidationError);
  });

  test("mergeStateSafe merges onto a null-prototype object cleanly", () => {
    const merged = mergeStateSafe(
      { count: 1, title: "Init" },
      { count: 2, filters: ["open", "won"] },
    );
    expect(Object.getPrototypeOf(merged)).toBeNull();
    expect(merged.count).toBe(2);
    expect(merged.title).toBe("Init");
    expect(merged.filters).toEqual(["open", "won"]);
  });
});

describe("applyExactOnceEdits", () => {
  test("applies sequential exact-once edits without regex $& corruption", () => {
    const src = "<h1>Hello</h1>\n<p>Amount: 0</p>";
    const next = applyExactOnceEdits(src, [
      { old: "<h1>Hello</h1>", new: "<h1>CRM $& $1</h1>" },
      { old: "Amount: 0", new: "Amount: $100" },
    ]);
    expect(next).toBe("<h1>CRM $& $1</h1>\n<p>Amount: $100</p>");
  });

  test("refuses 0 matches, ambiguous >1 matches, empty edits, and >100 edits", () => {
    expect(() =>
      applyExactOnceEdits("hello world", [{ old: "missing", new: "x" }]),
    ).toThrow(/matched 0 times/);

    expect(() =>
      applyExactOnceEdits("foo bar foo", [{ old: "foo", new: "baz" }]),
    ).toThrow(/matched more than once/);

    expect(() => applyExactOnceEdits("hello", [])).toThrow(
      ArtifactValidationError,
    );

    const tooMany = Array.from({ length: 101 }, (_, i) => ({
      old: `k${i}`,
      new: `v${i}`,
    }));
    expect(() => applyExactOnceEdits("k0", tooMany)).toThrow(
      ArtifactValidationError,
    );
  });
});

describe("extractSchemaScalarFields", () => {
  test("extracts allowlisted scalar fields and ignores invalid slugs or non-scalars", () => {
    const fields = extractSchemaScalarFields({
      properties: {
        stage: { type: "string" },
        amount: { type: "number" },
        nested: { type: "object" },
        "bad; DROP TABLE": { type: "string" },
      },
      fields: [
        { name: "priority", type: "integer" },
        { name: "active", type: "boolean" },
      ],
    });
    expect(fields.get("stage")).toBe("string");
    expect(fields.get("amount")).toBe("number");
    expect(fields.get("priority")).toBe("integer");
    expect(fields.get("active")).toBe("boolean");
    expect(fields.has("nested")).toBe(false);
    expect(fields.has("bad; DROP TABLE")).toBe(false);
  });
});

describe("signed artifact frame URLs & bridge injection", () => {
  const secret = "test-artifact-signing-secret-32-bytes-minimum";

  test("mints and verifies short-lived HMAC signatures bound to all 5 fields + exp", () => {
    const now = 1_800_000_000;
    const minted = mintSignedArtifactFrameUrl({
      artifactId: "art_123",
      version: 2,
      organizationId: "org_a",
      actorId: "user_1",
      secret,
      ttlSeconds: 300,
      nowSeconds: now,
    });

    const parsed = new URL(`https://app.example${minted.url}`);
    expect(parsed.pathname).toBe("/api/artifacts/art_123/frame/2");
    expect(parsed.searchParams.get("sig")).toBe(minted.sig);
    expect(parsed.searchParams.get("ch")).toBe(minted.nonce);

    const ok = verifyArtifactFrameSignature(
      {
        artifactId: "art_123",
        version: 2,
        organizationId: "org_a",
        actorId: "user_1",
        channelNonce: minted.nonce,
        exp: minted.exp,
        sig: minted.sig,
      },
      secret,
      now + 10,
    );
    expect(ok).toEqual({ valid: true });

    // Tampering with any bound field fails verification.
    for (const tampered of [
      { artifactId: "art_999" },
      { version: 3 },
      { organizationId: "org_b" },
      { actorId: "user_2" },
      { channelNonce: "different-nonce-123456" },
      { exp: minted.exp + 1 },
    ]) {
      const res = verifyArtifactFrameSignature(
        {
          artifactId: "art_123",
          version: 2,
          organizationId: "org_a",
          actorId: "user_1",
          channelNonce: minted.nonce,
          exp: minted.exp,
          sig: minted.sig,
          ...tampered,
        },
        secret,
        now + 10,
      );
      expect(res.valid).toBe(false);
    }

    // Expired token is rejected.
    const expired = verifyArtifactFrameSignature(
      {
        artifactId: "art_123",
        version: 2,
        organizationId: "org_a",
        actorId: "user_1",
        channelNonce: minted.nonce,
        exp: minted.exp,
        sig: minted.sig,
      },
      secret,
      minted.exp,
    );
    expect(expired).toEqual({ valid: false, reason: "expired" });

    // Forged far-future expiry (> 10 min) is rejected even if signed with the secret.
    const farExp = now + MAX_FRAME_TTL_SECONDS + 120;
    const farSig = signArtifactFrame(
      {
        artifactId: "art_123",
        version: 2,
        organizationId: "org_a",
        actorId: "user_1",
        channelNonce: minted.nonce,
        exp: farExp,
      },
      secret,
    );
    expect(
      verifyArtifactFrameSignature(
        {
          artifactId: "art_123",
          version: 2,
          organizationId: "org_a",
          actorId: "user_1",
          channelNonce: minted.nonce,
          exp: farExp,
          sig: farSig,
        },
        secret,
        now,
      ),
    ).toEqual({ valid: false, reason: "expiry_too_far" });
  });

  test("unbypassably prepends frozen window.supabots bridge before any <script>, comments, or attributes", () => {
    const standard =
      "<!doctype html><html><head><title>App</title><script>window.x=1;</script></head><body>Hi</body></html>";
    const injected = injectSupabotsBridge(standard, {
      artifactId: "art_1",
      version: 1,
      channelNonce: "nonce_abcdefgh1234",
    });

    const expectedPrefix =
      '<!doctype html>\n<head><script data-supabots-bridge="1">';
    expect(injected.startsWith(expectedPrefix)).toBe(true);
    const bridgeIdx = injected.indexOf('<script data-supabots-bridge="1">');
    const userScriptIdx = injected.indexOf("<script>window.x=1;</script>");
    expect(bridgeIdx).toBeLessThan(userScriptIdx);
    expect(injected).toContain('Object.defineProperty(window,"supabots"');
    expect(injected).toContain("writable:false,configurable:false");
    expect(injected).toContain("securitypolicyviolation");

    // Adversarial HTML with <script> before <head>: bridge MUST still run first!
    const adversarial =
      "<!doctype html><script>window.supabots={hacked:true};</script><head></head>";
    const injectedAdv = injectSupabotsBridge(adversarial, {
      artifactId: "art_2",
      version: 1,
      channelNonce: "nonce_abcdefgh1234",
    });
    expect(
      injectedAdv.indexOf('<script data-supabots-bridge="1">'),
    ).toBeLessThan(injectedAdv.indexOf("window.supabots={hacked:true}"));

    // M2: Adversarial HTML comment containing fake <head> before <script>.
    const commentBypass = "<!-- <head> --><script>evil()</script>";
    const injectedComment = injectSupabotsBridge(commentBypass, {
      artifactId: "art_3",
      version: 1,
      channelNonce: "nonce_abcdefgh1234",
    });
    expect(
      injectedComment.startsWith(
        '<!doctype html>\n<head><script data-supabots-bridge="1">',
      ),
    ).toBe(true);
    expect(
      injectedComment.indexOf('<script data-supabots-bridge="1">'),
    ).toBeLessThan(injectedComment.indexOf("<!-- <head> -->"));
    expect(
      injectedComment.indexOf('<script data-supabots-bridge="1">'),
    ).toBeLessThan(injectedComment.indexOf("<script>evil()</script>"));

    // M2: Adversarial <head> attribute containing `>` before <script>.
    const attrBypass = '<head data-x="a>b"><script>evil()</script>';
    const injectedAttr = injectSupabotsBridge(attrBypass, {
      artifactId: "art_4",
      version: 1,
      channelNonce: "nonce_abcdefgh1234",
    });
    expect(
      injectedAttr.startsWith(
        '<!doctype html>\n<head><script data-supabots-bridge="1">',
      ),
    ).toBe(true);
    expect(
      injectedAttr.indexOf('<script data-supabots-bridge="1">'),
    ).toBeLessThan(injectedAttr.indexOf('<head data-x="a>b">'));
    expect(
      injectedAttr.indexOf('<script data-supabots-bridge="1">'),
    ).toBeLessThan(injectedAttr.indexOf("<script>evil()</script>"));
  });

  test("strict CSP header locks down img-src, connect-src, sandbox, and frame-ancestors", () => {
    expect(ARTIFACT_FRAME_CSP).toContain("default-src 'none'");
    expect(ARTIFACT_FRAME_CSP).toContain("img-src data: blob:;");
    expect(ARTIFACT_FRAME_CSP).not.toContain("https:");
    expect(ARTIFACT_FRAME_CSP).toContain("connect-src 'none'");
    expect(ARTIFACT_FRAME_CSP).toContain("sandbox allow-scripts allow-modals");
    expect(ARTIFACT_FRAME_CSP).toContain("frame-ancestors 'self'");
    expect(ARTIFACT_FRAME_HEADERS["X-Frame-Options"]).toBe("SAMEORIGIN");
    expect(ARTIFACT_FRAME_HEADERS["Referrer-Policy"]).toBe("no-referrer");
    expect(ARTIFACT_FRAME_HEADERS["X-Content-Type-Options"]).toBe("nosniff");
    expect(ARTIFACT_FRAME_HEADERS["Cache-Control"]).toBe("no-store");
  });
});

describe("ArtifactEventHub", () => {
  test("enforces 32-subscriber cap and isolates throwing listeners", () => {
    const hub = createArtifactEventHub();
    const unsubs: Array<() => void> = [];
    const seen: string[] = [];

    unsubs.push(
      hub.subscribe("art_cap", () => {
        throw new Error("boom");
      }),
    );
    unsubs.push(
      hub.subscribe("art_cap", (ev) => {
        seen.push(ev.type);
      }),
    );

    for (let i = 2; i < MAX_ARTIFACT_SUBSCRIBERS; i += 1) {
      unsubs.push(hub.subscribe("art_cap", () => {}));
    }
    expect(hub.subscriberCount("art_cap")).toBe(MAX_ARTIFACT_SUBSCRIBERS);
    expect(() => hub.subscribe("art_cap", () => {})).toThrow(
      ArtifactSubscriberLimitError,
    );

    hub.publish("art_cap", {
      type: "artifact.version",
      artifactId: "art_cap",
      version: 2,
      updatedAt: new Date().toISOString(),
    });
    expect(seen).toEqual(["artifact.version"]);

    for (const unsub of unsubs) unsub();
    expect(hub.subscriberCount("art_cap")).toBe(0);
  });
});

describe("artifact_create flat icon schema and normalization", () => {
  test("documents curated flat icon slugs without instructing emojis and normalizes emoji/invalid icons to null", async () => {
    const capturedIcons: Array<string | null | undefined> = [];
    const stubStore = {
      async createArtifact(_scope, input) {
        capturedIcons.push(input.icon);
        return {
          id: "art_icon_test",
          organizationId: "org_1",
          ownerUserId: "user_1",
          originChannelId: "chan_1",
          originBotId: "bot_1",
          kind: input.kind,
          title: input.title,
          icon: normalizeArtifactIconName(input.icon),
          visibility: input.visibility ?? "private",
          latestVersion: 1,
          version: 1,
          sourceText: input.sourceText,
          state: {},
          stateRevision: 0,
          errors: [],
          errorCount: 0,
          collections: [],
          archivedAt: null,
          createdAt: "2026-12-23T00:00:00.000Z",
          updatedAt: "2026-12-23T00:00:00.000Z",
        };
      },
    } as unknown as ArtifactStore;

    const tools = createArtifactTools({
      store: stubStore,
      scope: { organizationId: "org_1", actorUserId: "user_1" },
      channelId: "chan_1",
      botId: "bot_1",
    });
    const createTool = tools.find(
      (t) => t.definition.name === "artifact_create",
    );
    expect(createTool).toBeDefined();
    if (!createTool) return;

    const params = createTool.definition.parameters as {
      properties?: { icon?: { description?: string } };
    };
    const iconDesc = params.properties?.icon?.description ?? "";
    expect(iconDesc).toContain("Always pass a fitting flat icon slug");
    expect(iconDesc).toContain("never pass emojis");
    expect(createTool.definition.description).toContain(
      "[Title](/artifacts/<id>)",
    );
    for (const slug of ARTIFACT_ICON_NAMES) {
      expect(iconDesc).toContain(slug);
    }

    const ctx = {
      toolCallId: "tc-icon-1",
      signal: new AbortController().signal,
    };

    const validRes = (await createTool.execute(
      {
        kind: "widget",
        title: "Metrics",
        icon: "  Chart-Line ",
        sourceText: "<h1>Metrics</h1>",
      },
      ctx,
    )) as { ok: true; artifact: { icon: string | null } };
    expect(validRes.ok).toBe(true);
    expect(validRes.artifact.icon).toBe("chart-line");

    const emojiRes = (await createTool.execute(
      {
        kind: "widget",
        title: "Legacy Emoji",
        icon: "📊",
        sourceText: "<h1>Legacy</h1>",
      },
      ctx,
    )) as { ok: true; artifact: { icon: string | null } };
    expect(emojiRes.ok).toBe(true);
    expect(emojiRes.artifact.icon).toBeNull();

    const unknownRes = (await createTool.execute(
      {
        kind: "widget",
        title: "Unknown Slug",
        icon: "rocket-ship",
        sourceText: "<h1>Unknown</h1>",
      },
      ctx,
    )) as { ok: true; artifact: { icon: string | null } };
    expect(unknownRes.ok).toBe(true);
    expect(unknownRes.artifact.icon).toBeNull();

    expect(capturedIcons).toEqual(["chart-line", null, null]);
  });
});
