import { describe, expect, test } from "bun:test";
import {
  BOT_AVATAR_COLORS,
  BOT_AVATAR_EYEWEAR,
  BOT_AVATAR_SHAPES,
  BOT_AVATAR_TOPPERS,
  type BotAvatarDesign,
} from "@openbot/shared/bot-avatar-design";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import {
  avatarConfigHash,
  clearBotAvatarCache,
  createBotAvatarRoutes,
  renderBotAvatarPng,
  renderFlatBloubSvg,
  signBotAvatarUrl,
} from "../src/agents/avatar-png";
import {
  AgentNotManageableError,
  type AgentProfileStore,
} from "../src/agents/profile-store";
import type {
  AgentProfile,
  CreateAgentInput,
} from "../src/agents/profile-types";
import { createAgentRoutes, parseAgentInput } from "../src/agents/routes";
import type { AppVariables } from "../src/auth/guards";
import { loadConfig } from "../src/config";
import { createV2Routes } from "../src/v2";
import { testEnvironment } from "./support/environment";

const CUSTOM_DESIGN: BotAvatarDesign = {
  shape: "star",
  color: "bull",
  finish: "matte-3d",
  eyewear: "dollar-glasses",
  topper: "crown",
};

const UPDATED_DESIGN: BotAvatarDesign = {
  shape: "candle",
  color: "ink",
  finish: "flat",
  eyewear: "visor",
  topper: "halo",
};

const actor = {
  id: "user-1",
  email: "ari@supabots.test",
  role: "user",
} as const;

const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", actor);
  await next();
};

function makeProfile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id: "bot-1",
    name: "Market Analyst",
    title: "Equities",
    roleDescription: "Track market catalysts and summarize filings.",
    avatarSeed: "bot-1",
    avatarDesign: null,
    visibility: "private",
    ownerUserId: actor.id,
    systemOwned: false,
    hidden: false,
    pinned: false,
    deletedAt: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    ...overrides,
  };
}

describe("Bot avatarDesign API parsing, persistence, and RBAC", () => {
  const baseBody = {
    name: "Market Analyst",
    title: "Equities",
    roleDescription: "Track market catalysts and summarize filings.",
    visibility: "private",
  };

  test("parseAgentInput accepts valid avatarDesign, null clear, and rejects invalid shapes/colors/extra fields", () => {
    const withDesign = parseAgentInput({
      ...baseBody,
      avatarDesign: CUSTOM_DESIGN,
    });
    expect(withDesign.ok).toBe(true);
    if (withDesign.ok) {
      expect(withDesign.value.avatarDesign).toEqual(CUSTOM_DESIGN);
    }

    const withNull = parseAgentInput({ ...baseBody, avatarDesign: null });
    expect(withNull.ok).toBe(true);
    if (withNull.ok) {
      expect(withNull.value.avatarDesign).toBeNull();
    }

    const omitted = parseAgentInput(baseBody);
    expect(omitted.ok).toBe(true);
    if (omitted.ok) {
      expect("avatarDesign" in omitted.value).toBe(false);
    }

    for (const bad of [
      { ...CUSTOM_DESIGN, shape: "triangle-invalid" },
      { ...CUSTOM_DESIGN, color: "chartreuse" },
      { ...CUSTOM_DESIGN, finish: "liquid-glass" },
      { ...CUSTOM_DESIGN, extraKey: true },
      "star",
    ]) {
      const parsed = parseAgentInput({ ...baseBody, avatarDesign: bad });
      expect(parsed.ok).toBe(false);
    }
  });

  test("create, get, list, and patch persist and return avatarDesign through v2 routes and enforce RBAC", async () => {
    const rows = new Map<string, AgentProfile>();
    const forbiddenId = "bot-other-owner";
    rows.set(
      forbiddenId,
      makeProfile({
        id: forbiddenId,
        avatarSeed: forbiddenId,
        ownerUserId: "user-other",
        visibility: "public",
      }),
    );

    const store: AgentProfileStore = {
      async list() {
        return [...rows.values()];
      },
      async get(_actor, id) {
        return rows.get(id) ?? null;
      },
      async getWithin() {
        return null;
      },
      async create(_actor, input: CreateAgentInput) {
        const created = makeProfile({
          id: "bot-created",
          avatarSeed: "bot-created",
          name: input.name,
          title: input.title,
          roleDescription: input.roleDescription,
          visibility: input.visibility,
          avatarDesign: input.avatarDesign ?? null,
        });
        rows.set(created.id, created);
        return created;
      },
      async update(receivedActor, id, input) {
        const current = rows.get(id);
        if (!current) throw new Error("missing");
        if (current.ownerUserId !== receivedActor.id) {
          throw new AgentNotManageableError(id);
        }
        const next: AgentProfile = {
          ...current,
          name: input.name,
          title: input.title,
          roleDescription: input.roleDescription,
          visibility: input.visibility,
          avatarDesign:
            input.avatarDesign === undefined
              ? current.avatarDesign
              : input.avatarDesign,
        };
        rows.set(id, next);
        return next;
      },
      async duplicate() {
        throw new Error("unused");
      },
      async setHidden() {},
      async setPinned() {},
      async softDelete() {},
    };

    const v1 = new Hono<{ Variables: AppVariables }>();
    v1.route("/api/agents", createAgentRoutes(store, requireUser));

    const v2 = createV2Routes({
      config: loadConfig(testEnvironment()),
      requireUser,
      v1Fetch: (request) => v1.request(request),
    });

    // POST /bots persists avatarDesign
    const createRes = await v2.request("/organizations/default/bots", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...baseBody, avatarDesign: CUSTOM_DESIGN }),
    });
    expect(createRes.status).toBe(201);
    const createdJson = (await createRes.json()) as { bot: AgentProfile };
    expect(createdJson.bot.avatarDesign).toEqual(CUSTOM_DESIGN);

    // GET /bots/:botId returns persisted avatarDesign
    const getRes = await v2.request("/organizations/default/bots/bot-created");
    expect(getRes.status).toBe(200);
    const gotJson = (await getRes.json()) as { bot: AgentProfile };
    expect(gotJson.bot.avatarDesign).toEqual(CUSTOM_DESIGN);

    // PATCH without avatarDesign preserves existing avatarDesign
    const patchKeepRes = await v2.request(
      "/organizations/default/bots/bot-created",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...baseBody, name: "Market Analyst v2" }),
      },
    );
    expect(patchKeepRes.status).toBe(200);
    const keptJson = (await patchKeepRes.json()) as { bot: AgentProfile };
    expect(keptJson.bot.name).toBe("Market Analyst v2");
    expect(keptJson.bot.avatarDesign).toEqual(CUSTOM_DESIGN);

    // PATCH with new avatarDesign updates it
    const patchUpdateRes = await v2.request(
      "/organizations/default/bots/bot-created",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...baseBody, avatarDesign: UPDATED_DESIGN }),
      },
    );
    expect(patchUpdateRes.status).toBe(200);
    const updatedJson = (await patchUpdateRes.json()) as { bot: AgentProfile };
    expect(updatedJson.bot.avatarDesign).toEqual(UPDATED_DESIGN);

    // PATCH with invalid avatarDesign rejects 400
    const badRes = await v2.request("/organizations/default/bots/bot-created", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...baseBody,
        avatarDesign: { ...UPDATED_DESIGN, color: "invalid-color" },
      }),
    });
    expect(badRes.status).toBe(400);

    // PATCH on another owner's Bot enforces RBAC (403)
    const forbiddenRes = await v2.request(
      `/organizations/default/bots/${forbiddenId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...baseBody, avatarDesign: UPDATED_DESIGN }),
      },
    );
    expect(forbiddenRes.status).toBe(403);
  });
});

describe("Server-side push PNG renderer with persisted BotAvatarDesign", () => {
  const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];
  const TEST_SECRET = "test-avatar-design-secret-key-32b";

  test("renderFlatBloubSvg applies persisted shape, color, eyewear, and topper across every option", () => {
    const svg = renderFlatBloubSvg("seed-x", 192, CUSTOM_DESIGN);
    expect(svg).toContain('fill="#22C55E"'); // bull
    expect(svg).toContain('data-eyewear="dollar-glasses"');
    expect(svg).toContain('data-topper="crown"');
    expect(svg).not.toContain("NaN");

    const inkSvg = renderFlatBloubSvg("seed-x", 192, UPDATED_DESIGN);
    expect(inkSvg).toContain('fill="#181A24"'); // ink body
    expect(inkSvg).toContain('fill="#fafafa"'); // light contrast ink on dark body
    expect(inkSvg).toContain('data-eyewear="visor"');
    expect(inkSvg).toContain('data-topper="halo"');
    expect(inkSvg).not.toContain("NaN");

    // Exhaustive smoke check: all 14 shapes, 16 colors, 6 eyewear, 8 toppers produce valid SVGs
    for (const shape of BOT_AVATAR_SHAPES) {
      const s = renderFlatBloubSvg("exhaustive", 192, {
        ...CUSTOM_DESIGN,
        shape,
      });
      expect(s).toContain("<svg");
      expect(s).not.toContain("NaN");
    }
    for (const color of BOT_AVATAR_COLORS) {
      const s = renderFlatBloubSvg("exhaustive", 192, {
        ...CUSTOM_DESIGN,
        color,
      });
      expect(s).toContain("<svg");
      expect(s).not.toContain("NaN");
    }
    for (const eyewear of BOT_AVATAR_EYEWEAR) {
      const s = renderFlatBloubSvg("exhaustive", 192, {
        ...CUSTOM_DESIGN,
        eyewear,
      });
      expect(s).not.toContain("NaN");
      if (eyewear !== "none") {
        expect(s).toContain(`data-eyewear="${eyewear}"`);
      }
    }
    for (const topper of BOT_AVATAR_TOPPERS) {
      const s = renderFlatBloubSvg("exhaustive", 192, {
        ...CUSTOM_DESIGN,
        topper,
      });
      expect(s).not.toContain("NaN");
      if (topper !== "none") {
        expect(s).toContain(`data-topper="${topper}"`);
      }
    }
  });

  test("updating avatarDesign immediately invalidates LRU cache and serves fresh PNG bytes + ETag", async () => {
    clearBotAvatarCache();
    let currentDesign: BotAvatarDesign | null = null;

    const hashDefault = avatarConfigHash("seed-1", null);
    const hashCustom = avatarConfigHash("seed-1", CUSTOM_DESIGN);
    const hashUpdated = avatarConfigHash("seed-1", UPDATED_DESIGN);
    expect(hashCustom).not.toBe(hashDefault);
    expect(hashUpdated).not.toBe(hashCustom);

    const pngDefault = renderBotAvatarPng("bot-1", "seed-1", null);
    const pngCustom = renderBotAvatarPng("bot-1", "seed-1", CUSTOM_DESIGN);
    expect([...pngCustom.slice(0, 4)]).toEqual(PNG_MAGIC);
    expect(Buffer.compare(pngDefault, pngCustom)).not.toBe(0);

    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/bots",
      createBotAvatarRoutes({
        secret: TEST_SECRET,
        requireUser,
        resolveAvatar: async (botId) =>
          botId === "bot-1"
            ? { avatarSeed: "seed-1", avatarDesign: currentDesign }
            : null,
      }),
    );

    const url = signBotAvatarUrl("bot-1", TEST_SECRET);
    const res1 = await app.request(url);
    expect(res1.status).toBe(200);
    const etag1 = res1.headers.get("etag");
    const bytes1 = Buffer.from(await res1.arrayBuffer());

    currentDesign = CUSTOM_DESIGN;
    const res2 = await app.request(url);
    expect(res2.status).toBe(200);
    const etag2 = res2.headers.get("etag");
    const bytes2 = Buffer.from(await res2.arrayBuffer());

    expect(etag2).not.toBe(etag1);
    expect(Buffer.compare(bytes1, bytes2)).not.toBe(0);
  });
});
