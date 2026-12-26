import { describe, expect, test } from "bun:test";
import {
  ACTION_CARD_ARCHETYPES,
  ACTION_CARD_ICONS,
  ACTION_CARD_KINDS,
  ACTION_CARD_LIMITS,
  ACTION_CARD_READ_LIMITS,
  ActionCardPreviewBrowserControlSchema,
  ActionCardPreviewDiffSchema,
  ActionCardPreviewMediaSchema,
  ActionCardPreviewSchema,
  ActionCardSchema,
  ActionCardStageSchema,
  AwaySummaryCountsSchema,
  DeleteActionCardInputSchema,
  ListActionCardsInputSchema,
  ProposeActionCardInputSchema,
  ResolveActionCardInputSchema,
  resolveCardArchetype,
  SafeHttpUrlSchema,
  SafeMediaUrlSchema,
  SteerActionCardInputSchema,
  UpdateActionCardInputSchema,
} from "./action-card";

const validBaseCard = {
  id: "card_01",
  botId: "bot_01",
  channelId: "chan_01",
  sourceKind: "tool" as const,
  ref: "PR-412",
  topic: "OAuth Fix",
  stage: { step: 3, total: 5, label: "Review" },
  status: "needs_you" as const,
  stopReason: "decision" as const,
  kind: "draft" as const,
  headline: "Ship OAuth callback fix to staging",
  summary:
    "All 14 integration tests pass after adding state nonce verification.",
  recommendation: "Approve staging deploy before production cutover.",
  verification: { passed: true, summary: "14/14 auth tests passing" },
  rows: [
    {
      key: "Diff",
      lead: "+42 / -9 across 2 files",
      tone: "good" as const,
      details: [
        { k: "File", v: "server/src/auth/oauth.ts" },
        { k: "Coverage", v: "100% branch coverage", full: true },
      ],
    },
  ],
  preview: {
    type: "draft" as const,
    channel: "message" as const,
    to: "#deploys",
    body: "Deploying OAuth callback fix (PR-412) to staging.",
  },
  ctaLabel: "Slide to ship",
  safetyFloor: "Touches authentication callback handler",
  recipientLabel: "Staging cluster",
  createdAt: "2026-12-24T12:00:00.000Z",
  updatedAt: "2026-12-24T12:05:00.000Z",
  resolvedAt: null,
  resolution: null,
};

describe("shared/action-card Zod schemas", () => {
  test("accepts a complete valid ActionCard", () => {
    const parsed = ActionCardSchema.parse(validBaseCard);
    expect(parsed.id).toBe("card_01");
    expect(parsed.stage?.step).toBe(3);
    expect(parsed.preview?.type).toBe("draft");
  });

  test("enforces headline <= 120 chars and summary <= 500 chars", () => {
    expect(
      ActionCardSchema.safeParse({
        ...validBaseCard,
        headline: "a".repeat(ACTION_CARD_READ_LIMITS.headlineMax),
      }).success,
    ).toBe(true);

    expect(
      ActionCardSchema.safeParse({
        ...validBaseCard,
        headline: "a".repeat(ACTION_CARD_READ_LIMITS.headlineMax + 1),
      }).success,
    ).toBe(false);

    expect(
      ActionCardSchema.safeParse({
        ...validBaseCard,
        summary: "b".repeat(ACTION_CARD_READ_LIMITS.summaryMax),
      }).success,
    ).toBe(true);

    expect(
      ActionCardSchema.safeParse({
        ...validBaseCard,
        summary: "b".repeat(ACTION_CARD_READ_LIMITS.summaryMax + 1),
      }).success,
    ).toBe(false);

    // Input schema enforces stricter authoring limits (72 / 220)
    expect(
      ProposeActionCardInputSchema.safeParse({
        kind: "briefing",
        headline: "a".repeat(ACTION_CARD_LIMITS.headlineMax + 1),
        summary: "Short summary.",
      }).success,
    ).toBe(false);
  });

  test("enforces rows <= 8, details <= 12 per row, and icons <= 3", () => {
    const eightRows = Array.from({ length: 8 }, (_, i) => ({
      key: `K${i}`,
      lead: `Lead ${i}`,
      details: Array.from({ length: 12 }, (_, j) => ({
        k: `d${j}`,
        v: `v${j}`,
      })),
    }));
    expect(
      ActionCardSchema.safeParse({
        ...validBaseCard,
        icons: ["code", "pr", "terminal"],
        rows: eightRows,
      }).success,
    ).toBe(true);

    const nineRows = [...eightRows, { key: "K8", lead: "Overflow" }];
    expect(
      ActionCardSchema.safeParse({ ...validBaseCard, rows: nineRows }).success,
    ).toBe(false);

    const thirteenDetails = [
      {
        key: "TooMany",
        lead: "Thirteen details",
        details: Array.from({ length: 13 }, (_, j) => ({
          k: `d${j}`,
          v: `v${j}`,
        })),
      },
    ];
    expect(
      ActionCardSchema.safeParse({ ...validBaseCard, rows: thirteenDetails })
        .success,
    ).toBe(false);

    expect(
      ActionCardSchema.safeParse({
        ...validBaseCard,
        icons: ["code", "pr", "terminal", "bot"],
      }).success,
    ).toBe(false);

    expect(
      ActionCardSchema.safeParse({
        ...validBaseCard,
        icons: ["invalid_icon"],
      }).success,
    ).toBe(false);
  });

  test("accepts row body prose (<= 1200 chars) and compact table (<= 6 cols x 10 rows)", () => {
    expect(
      ActionCardSchema.safeParse({
        ...validBaseCard,
        rows: [
          {
            key: "Analysis",
            lead: "Key tradeoffs summarized",
            body: "- Lower latency by 40ms\n- Zero schema breaking changes",
          },
          {
            key: "Quotes",
            lead: "3 vendor offers compared",
            table: {
              columns: ["Vendor", "Price", "Lead time"],
              rows: [
                ["Alpha", "$1,200", "2d"],
                ["Beta", "$1,050", "5d"],
              ],
            },
          },
        ],
      }).success,
    ).toBe(true);

    // Body > 1200 chars rejected
    expect(
      ActionCardSchema.safeParse({
        ...validBaseCard,
        rows: [
          {
            key: "TooLong",
            lead: "Overflow",
            body: "x".repeat(ACTION_CARD_LIMITS.rowBodyMax + 1),
          },
        ],
      }).success,
    ).toBe(false);

    // Table with mismatched column count rejected
    expect(
      ActionCardSchema.safeParse({
        ...validBaseCard,
        rows: [
          {
            key: "BadTable",
            lead: "Mismatch",
            table: {
              columns: ["A", "B"],
              rows: [["only-one"]],
            },
          },
        ],
      }).success,
    ).toBe(false);

    // Table > 6 columns or > 10 rows rejected
    expect(
      ActionCardSchema.safeParse({
        ...validBaseCard,
        rows: [
          {
            key: "TooWide",
            lead: "7 cols",
            table: {
              columns: ["1", "2", "3", "4", "5", "6", "7"],
              rows: [],
            },
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      ActionCardSchema.safeParse({
        ...validBaseCard,
        rows: [
          {
            key: "TooTall",
            lead: "11 rows",
            table: {
              columns: ["A"],
              rows: Array.from({ length: 11 }, (_, i) => [`r${i}`]),
            },
          },
        ],
      }).success,
    ).toBe(false);
  });

  test("enforces kind === choice requires preview.type === choices", () => {
    expect(
      ProposeActionCardInputSchema.safeParse({
        kind: "choice",
        headline: "Pick rollout window",
        summary: "Choose when to deploy.",
      }).success,
    ).toBe(false);

    expect(
      ProposeActionCardInputSchema.safeParse({
        kind: "choice",
        headline: "Pick rollout window",
        summary: "Choose when to deploy.",
        preview: {
          type: "choices",
          options: [
            { id: "now", title: "Now", meta: "Immediate" },
            { id: "tonight", title: "Tonight", meta: "02:00 UTC" },
          ],
        },
      }).success,
    ).toBe(true);
  });

  test("enforces stage.step <= stage.total <= 5", () => {
    expect(
      ActionCardStageSchema.safeParse({ step: 5, total: 5, label: "Done" })
        .success,
    ).toBe(true);
    expect(
      ActionCardStageSchema.safeParse({ step: 4, total: 3, label: "Invalid" })
        .success,
    ).toBe(false);
    expect(
      ActionCardStageSchema.safeParse({ step: 1, total: 6, label: "Too many" })
        .success,
    ).toBe(false);
    expect(
      ActionCardStageSchema.safeParse({ step: 0, total: 3, label: "Zero" })
        .success,
    ).toBe(false);
  });

  test("validates every ActionCardPreview discriminated union variant", () => {
    const variants = [
      {
        type: "draft",
        channel: "email",
        to: "buyer@example.com",
        subject: "Quote",
        body: "Attached.",
      },
      {
        type: "steps",
        note: "Two-step rollout",
        steps: [{ title: "Migrate DB", meta: "0096" }],
      },
      {
        type: "choices",
        options: [
          { id: "opt_a", title: "Option A", meta: "Fastest" },
          { id: "opt_b", title: "Option B", meta: "Safest" },
        ],
      },
      {
        type: "artifact",
        artifactId: "art_123",
        title: "Q4 Forecast",
        summary: "Interactive scenario model",
      },
      {
        type: "error",
        summary: "Rate limited by provider",
        trace: "429 Too Many Requests",
        retryable: true,
      },
    ];

    for (const variant of variants) {
      expect(ActionCardPreviewSchema.safeParse(variant).success).toBe(true);
    }

    expect(
      ActionCardPreviewSchema.safeParse({ type: "unknown", foo: "bar" })
        .success,
    ).toBe(false);
  });

  test("validates propose (with optional ref/topic/stage), update, resolve, steer, and away summary schemas", () => {
    const proposed = ProposeActionCardInputSchema.parse({
      kind: "steps",
      icons: ["search", "bot"],
      headline: "Morning X research brief ready",
      summary: "3 high-signal threads summarized.",
    });
    expect(proposed.ref).toBeUndefined();
    expect(proposed.topic).toBeUndefined();
    expect(proposed.stage).toBeUndefined();
    expect(proposed.icons).toEqual(["search", "bot"]);
    expect(proposed.status).toBe("needs_you");
    expect(proposed.stopReason).toBe("decision");
    expect(proposed.rows).toEqual([]);
    expect(proposed.ctaLabel).toBe("Slide to confirm");

    const omittedSummary = ProposeActionCardInputSchema.parse({
      kind: "questions",
      headline: "Quick plan check-in",
      preview: {
        type: "questions",
        items: [{ id: "q1", prompt: "Target weekly budget?" }],
      },
    });
    expect(omittedSummary.summary).toBe("");
    expect(
      UpdateActionCardInputSchema.safeParse({ cardId: "card_01", summary: "" })
        .success,
    ).toBe(true);

    expect(
      UpdateActionCardInputSchema.safeParse({ cardId: "card_01" }).success,
    ).toBe(false);
    expect(
      UpdateActionCardInputSchema.safeParse({
        cardId: "card_01",
        status: "ready",
        stopReason: "review",
      }).success,
    ).toBe(true);

    expect(
      ResolveActionCardInputSchema.safeParse({
        outcome: "approved",
        choiceId: "opt_a",
      }).success,
    ).toBe(true);
    expect(
      ResolveActionCardInputSchema.safeParse({ outcome: "undo" }).success,
    ).toBe(true);
    expect(
      ResolveActionCardInputSchema.safeParse({ outcome: "maybe" }).success,
    ).toBe(false);

    expect(
      SteerActionCardInputSchema.safeParse({ prompt: "Make it shorter" })
        .success,
    ).toBe(true);
    expect(
      SteerActionCardInputSchema.safeParse({ prompt: "   " }).success,
    ).toBe(false);

    expect(
      AwaySummaryCountsSchema.safeParse({
        needsYou: 2,
        ready: 3,
        failed: 1,
        working: 1,
        doneToday: 4,
      }).success,
    ).toBe(true);
  });

  test("validates ListActionCardsInputSchema and DeleteActionCardInputSchema", () => {
    const defaults = ListActionCardsInputSchema.parse({});
    expect(defaults).toEqual({
      includeResolved: false,
      limit: 20,
    });

    const filtered = ListActionCardsInputSchema.parse({
      status: "needs_you",
      includeResolved: true,
      limit: 50,
    });
    expect(filtered).toEqual({
      status: "needs_you",
      includeResolved: true,
      limit: 50,
    });

    expect(ListActionCardsInputSchema.safeParse({ limit: 0 }).success).toBe(
      false,
    );
    expect(ListActionCardsInputSchema.safeParse({ limit: 51 }).success).toBe(
      false,
    );
    expect(ListActionCardsInputSchema.safeParse({ limit: 2.5 }).success).toBe(
      false,
    );
    expect(
      ListActionCardsInputSchema.safeParse({ status: "bogus" }).success,
    ).toBe(false);

    expect(DeleteActionCardInputSchema.parse({ cardId: "  card_1  " })).toEqual(
      { cardId: "card_1" },
    );
    expect(
      DeleteActionCardInputSchema.safeParse({ cardId: "   " }).success,
    ).toBe(false);
  });

  test("SafeHttpUrlSchema accepts http/https without credentials and rejects unsafe schemes", () => {
    for (const good of [
      "https://github.com/org/repo/pull/42",
      "http://localhost:3000/dashboard?tab=1",
      "https://app.example.com/login#step2",
    ]) {
      expect(SafeHttpUrlSchema.safeParse(good).success).toBe(true);
    }

    for (const bad of [
      "",
      "   ",
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "ftp://example.com/file",
      "blob:https://example.com/abc",
      "//example.com/path",
      "/api/artifacts/1",
      "https://user:pass@example.com/repo",
      "https://user@example.com/repo",
      "https://example.com/a\nb",
      "not a url",
    ]) {
      expect(SafeHttpUrlSchema.safeParse(bad).success).toBe(false);
    }
  });

  test("SafeMediaUrlSchema accepts relative /api/ paths and https:// URLs only, rejecting traversal and unsafe schemes", () => {
    for (const good of [
      "/api/artifacts/art_123/raw",
      "/api/attachments/att_1?download=1",
      "https://cdn.example.com/renders/hero.png",
      "https://media.example.com/video.mp4?token=abc",
    ]) {
      expect(SafeMediaUrlSchema.safeParse(good).success).toBe(true);
    }

    for (const bad of [
      "",
      "   ",
      "/api/",
      "//evil.com/api/x.png",
      "/other/image.png",
      "/api/../etc/passwd",
      "/api/artifacts/../../secret",
      "/api/%2e%2e/secret",
      "/api/foo%2f..%2fbar",
      "/api/foo\\bar.png",
      "/api/foo\nbar.png",
      "http://cdn.example.com/img.png",
      "javascript:alert(1)",
      "data:image/png;base64,iVBORw0KGgo=",
      "blob:https://example.com/123",
      "file:///tmp/a.png",
      "https://user:pass@cdn.example.com/img.png",
      "https://cdn.example.com/a\r\nb.png",
    ]) {
      expect(SafeMediaUrlSchema.safeParse(bad).success).toBe(false);
    }
  });

  test("validates diff, media, and browser_control previews, new icons, resolveCardArchetype, and kind/preview invariants", () => {
    expect(ACTION_CARD_ARCHETYPES).toContain("merge");
    expect(ACTION_CARD_ARCHETYPES).toContain("media");
    expect(ACTION_CARD_ARCHETYPES).toContain("browser_control");
    expect(ACTION_CARD_KINDS).toContain("merge");
    expect(ACTION_CARD_KINDS).toContain("media");
    expect(ACTION_CARD_KINDS).toContain("browser_control");
    expect(ACTION_CARD_ICONS).toContain("browser");
    expect(ACTION_CARD_ICONS).toContain("media");

    const diffPreview = ActionCardPreviewDiffSchema.parse({
      type: "diff",
      branch: "feat/new-card-types",
      baseBranch: "main",
      prUrl: "https://github.com/org/repo/pull/108",
      prNumber: 108,
      commitCount: 3,
      filesChanged: 4,
      insertions: 120,
      deletions: 14,
      files: [
        {
          path: "shared/action-card.ts",
          status: "modified",
          additions: 90,
          deletions: 10,
        },
        {
          path: "server/drizzle/0101_action_card_extended_kinds.sql",
          status: "added",
          additions: 3,
          deletions: 0,
        },
      ],
      patchPreview:
        "diff --git a/shared/action-card.ts b/shared/action-card.ts",
    });
    expect(diffPreview.files).toHaveLength(2);
    expect(ActionCardPreviewSchema.safeParse(diffPreview).success).toBe(true);

    // Diff defaults `files` to [] and enforces max 12 files and safe prUrl
    const minimalDiff = ActionCardPreviewDiffSchema.parse({
      type: "diff",
      branch: "fix/auth",
      filesChanged: 1,
      insertions: 2,
      deletions: 1,
    });
    expect(minimalDiff.files).toEqual([]);
    expect(
      ActionCardPreviewDiffSchema.safeParse({
        ...minimalDiff,
        prUrl: "javascript:alert(1)",
      }).success,
    ).toBe(false);
    expect(
      ActionCardPreviewDiffSchema.safeParse({
        ...minimalDiff,
        files: Array.from({ length: 13 }, (_, i) => ({
          path: `file_${i}.ts`,
        })),
      }).success,
    ).toBe(false);

    const mediaPreview = ActionCardPreviewMediaSchema.parse({
      type: "media",
      items: [
        {
          url: "/api/artifacts/art_1/raw",
          mimeType: "image/png",
          alt: "Generated hero banner",
          caption: "Variant A",
          width: 1280,
          height: 720,
          artifactId: "art_1",
        },
        {
          url: "https://cdn.example.com/demo.mp4",
          mimeType: "video/mp4",
          alt: "Product walkthrough clip",
        },
      ],
    });
    expect(mediaPreview.items).toHaveLength(2);
    expect(ActionCardPreviewSchema.safeParse(mediaPreview).success).toBe(true);
    expect(
      ActionCardPreviewMediaSchema.safeParse({ type: "media", items: [] })
        .success,
    ).toBe(false);
    expect(
      ActionCardPreviewMediaSchema.safeParse({
        type: "media",
        items: Array.from({ length: 5 }, (_, i) => ({
          url: `/api/artifacts/a_${i}/raw`,
          alt: `Img ${i}`,
        })),
      }).success,
    ).toBe(false);
    expect(
      ActionCardPreviewMediaSchema.safeParse({
        type: "media",
        items: [{ url: "http://insecure.example.com/a.png", alt: "Bad" }],
      }).success,
    ).toBe(false);

    const browserPreview = ActionCardPreviewBrowserControlSchema.parse({
      type: "browser_control",
      requestId: "req_42",
      url: "https://portal.example.com/login",
      site: "portal.example.com",
      reason: "Complete 2FA challenge to continue.",
      screenshotUrl: "/api/computers/bot_1/frame",
    });
    expect(browserPreview.mode).toBe("takeover");
    expect(ActionCardPreviewSchema.safeParse(browserPreview).success).toBe(
      true,
    );
    expect(
      ActionCardPreviewBrowserControlSchema.safeParse({
        type: "browser_control",
        mode: "secret",
        reason: "Enter OTP code",
        fieldLabel: "One-time code",
        url: "javascript:void(0)",
      }).success,
    ).toBe(false);

    // resolveCardArchetype maps new kinds directly regardless of sourceKind
    expect(
      resolveCardArchetype({
        kind: "merge",
        sourceKind: "background_agent",
        status: "ready",
      }),
    ).toBe("merge");
    expect(resolveCardArchetype({ kind: "media", sourceKind: "tool" })).toBe(
      "media",
    );
    expect(
      resolveCardArchetype({
        kind: "browser_control",
        sourceKind: "trigger",
        status: "needs_you",
      }),
    ).toBe("browser_control");

    // Kind/preview invariants enforced in ProposeActionCardInputSchema
    expect(
      ProposeActionCardInputSchema.safeParse({
        kind: "merge",
        headline: "Merge OAuth fix",
        summary: "Ready for merge.",
      }).success,
    ).toBe(false);
    expect(
      ProposeActionCardInputSchema.safeParse({
        kind: "merge",
        icons: ["pr"],
        headline: "Merge OAuth fix",
        summary: "Ready for merge.",
        preview: diffPreview,
      }).success,
    ).toBe(true);

    expect(
      ProposeActionCardInputSchema.safeParse({
        kind: "media",
        headline: "Brand mockups ready",
        summary: "2 concepts attached.",
      }).success,
    ).toBe(false);
    expect(
      ProposeActionCardInputSchema.safeParse({
        kind: "media",
        icons: ["media"],
        headline: "Brand mockups ready",
        summary: "2 concepts attached.",
        preview: mediaPreview,
      }).success,
    ).toBe(true);

    expect(
      ProposeActionCardInputSchema.safeParse({
        kind: "browser_control",
        headline: "Take browser control",
        summary: "Blocked on CAPTCHA.",
      }).success,
    ).toBe(false);
    expect(
      ProposeActionCardInputSchema.safeParse({
        kind: "browser_control",
        icons: ["browser"],
        headline: "Take browser control",
        summary: "Blocked on CAPTCHA.",
        preview: browserPreview,
      }).success,
    ).toBe(true);
  });
});
