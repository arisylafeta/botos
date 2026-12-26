import { describe, expect, test } from "bun:test";
import { validateToolArguments } from "@mariozechner/pi-ai";
import {
  BOT_AVATAR_COLORS,
  BOT_AVATAR_EYEWEAR,
  BOT_AVATAR_SHAPES,
  BOT_AVATAR_TOPPERS,
  type BotAvatarDesign,
  botAvatarDesignSchema,
  deriveSeededBotAvatarDesign,
} from "@openbot/shared/avatars";
import { brandOrgScope } from "@openbot/toolkit/tool";
import {
  type AgentProfileStore,
  createAgentProfileStore,
} from "../../src/agents/profile-store";
import type { AgentActor } from "../../src/agents/profile-types";
import type { Database } from "../../src/db/client";
import { agentProfiles, agents } from "../../src/db/schema";
import {
  compileToPiTool,
  toTypeBoxSchema,
} from "../../src/runtime/tool-adapter";
import createBotTool, {
  createBotInputSchema,
} from "../../src/tools/bots/create_bot.tool";
import delegateSubagentTool from "../../src/tools/core/delegate_subagent.tool";
import startBotGoalTool from "../../src/tools/core/start_bot_goal.tool";
import { REGISTERED_TOOLS } from "../../src/tools/registry.generated";

type StoredAgentRow = {
  id: string;
  name: string;
  type: "built_in" | "remote_ag_ui" | "remote_mastra";
  configuration: Record<string, unknown>;
};

type StoredProfileRow = {
  agentId: string;
  ownerUserId: string | null;
  title: string;
  roleDescription: string;
  avatarSeed: string;
  avatarDesign: BotAvatarDesign | null;
  visibility: "private" | "public";
  isolated: boolean;
  deletedAt: Date | null;
};

/**
 * Minimal in-memory Drizzle double supporting the exact select/insert/transaction
 * paths used by `createAgentProfileStore(db).create()` and `.list()` so tests
 * exercise the real production store code without requiring live Postgres.
 */
function createInMemoryProfileDb() {
  const agentRows = new Map<string, StoredAgentRow>();
  const profileRows = new Map<string, StoredProfileRow>();
  let lastCreatedId: string | null = null;

  const makeJoinedRows = () =>
    [...profileRows.values()]
      .filter((p) => p.deletedAt === null)
      .map((p) => {
        const a = agentRows.get(p.agentId);
        return {
          id: p.agentId,
          name: a?.name ?? p.title,
          title: p.title,
          roleDescription: p.roleDescription,
          avatarSeed: p.avatarSeed,
          avatarDesign: p.avatarDesign,
          visibility: p.visibility,
          ownerUserId: p.ownerUserId,
          packageId: null,
          hiddenAt: null,
          pinnedAt: null,
          deletedAt: p.deletedAt,
          isolated: p.isolated,
          configuration: a?.configuration ?? {},
          type: a?.type ?? ("built_in" as const),
          assignedToMe: false,
        };
      });

  const makeExecutor = () => ({
    select(shape?: Record<string, unknown>) {
      return {
        from(table: unknown) {
          let isJoined = false;
          const builder = {
            innerJoin() {
              isJoined = true;
              return builder;
            },
            leftJoin() {
              return builder;
            },
            where() {
              if (table === agentProfiles && !isJoined) {
                const rows = [...profileRows.values()]
                  .filter((p) => p.deletedAt === null)
                  .map((p) => ({
                    s: p.avatarSeed,
                    d: p.avatarDesign,
                    avatarSeed: p.avatarSeed,
                    avatarDesign: p.avatarDesign,
                  }));
                return Promise.resolve(rows);
              }
              const allJoined = makeJoinedRows();
              // Inside create() -> mustFind(tx, actor, id), return the newly created row first;
              // for list() (not after a fresh insert in same call), return all rows.
              if (shape && "assignedToMe" in shape && lastCreatedId) {
                const match = allJoined.filter((r) => r.id === lastCreatedId);
                lastCreatedId = null;
                return Promise.resolve(match);
              }
              return Promise.resolve(allJoined);
            },
          };
          return builder;
        },
      };
    },
    insert(table: unknown) {
      return {
        values(row: Record<string, unknown>) {
          if (table === agents) {
            agentRows.set(String(row.id), {
              id: String(row.id),
              name: String(row.name),
              type: (row.type as StoredAgentRow["type"]) ?? "built_in",
              configuration:
                (row.configuration as Record<string, unknown>) ?? {},
            });
          } else if (table === agentProfiles) {
            const agentId = String(row.agentId);
            profileRows.set(agentId, {
              agentId,
              ownerUserId: (row.ownerUserId as string | null) ?? null,
              title: String(row.title),
              roleDescription: String(row.roleDescription),
              avatarSeed: String(row.avatarSeed),
              avatarDesign:
                (row.avatarDesign as BotAvatarDesign | null) ?? null,
              visibility: (row.visibility as "private" | "public") ?? "private",
              isolated: Boolean(row.isolated),
              deletedAt: null,
            });
            lastCreatedId = agentId;
          }
          return Promise.resolve([]);
        },
      };
    },
  });

  const base = makeExecutor();
  const db = {
    ...base,
    async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      return fn(makeExecutor());
    },
  } as unknown as Database;

  return {
    db,
    agentRows,
    profileRows,
    seedExisting(row: {
      id: string;
      name: string;
      avatarSeed?: string;
      avatarDesign: BotAvatarDesign | null;
    }) {
      agentRows.set(row.id, {
        id: row.id,
        name: row.name,
        type: "built_in",
        configuration: { systemPrompt: `Role for ${row.name}` },
      });
      profileRows.set(row.id, {
        agentId: row.id,
        ownerUserId: "user-1",
        title: row.name,
        roleDescription: `Role for ${row.name}`,
        avatarSeed: row.avatarSeed ?? row.id,
        avatarDesign: row.avatarDesign,
        visibility: "private",
        isolated: false,
        deletedAt: null,
      });
    },
  };
}

const ACTOR: AgentActor = { id: "user-1", role: "user" };
const SCOPE = brandOrgScope({
  orgId: "org-1",
  actorId: ACTOR.id,
  role: ACTOR.role,
});

function assertValidBloub(design: BotAvatarDesign | null) {
  expect(design).not.toBeNull();
  const parsed = botAvatarDesignSchema.safeParse(design);
  expect(parsed.success).toBe(true);
  if (!parsed.success) return;
  expect(parsed.data.finish).toBe("matte-3d");
  expect(BOT_AVATAR_SHAPES).toContain(parsed.data.shape);
  expect(BOT_AVATAR_COLORS).toContain(parsed.data.color);
  expect(BOT_AVATAR_EYEWEAR).toContain(parsed.data.eyewear);
  expect(BOT_AVATAR_TOPPERS).toContain(parsed.data.topper);
}

describe("create_bot declarative manifest & AgentProfileStore avatar generation", () => {
  test("manifest is registered as an always-on core tool with strict Zod validation", () => {
    expect(createBotTool.name).toBe("create_bot");
    expect(createBotTool.toolset).toBe("bots");
    expect(createBotTool.deferred).not.toBe(true);
    expect(createBotTool.access).toBe("write");
    expect(createBotTool.actionKind).toBe("publishing");
    expect(REGISTERED_TOOLS.some((t) => t.name === "create_bot")).toBe(true);

    // Reject unknown top-level keys
    expect(
      createBotInputSchema.safeParse({
        name: "Triage Bot",
        roleDescription: "Triage incoming bugs",
        extraKey: "not-allowed",
      }).success,
    ).toBe(false);

    // Reject unknown nested avatarDesign keys
    expect(
      createBotInputSchema.safeParse({
        name: "Triage Bot",
        roleDescription: "Triage incoming bugs",
        avatarDesign: { color: "coral", bogusField: true },
      }).success,
    ).toBe(false);

    // Reject invalid enum values and empty required fields
    expect(
      createBotInputSchema.safeParse({
        name: "Triage Bot",
        roleDescription: "Triage incoming bugs",
        avatarDesign: { shape: "octagon-invalid" },
      }).success,
    ).toBe(false);
    expect(
      createBotInputSchema.safeParse({
        name: "   ",
        roleDescription: "Valid role",
      }).success,
    ).toBe(false);

    // Valid minimal payload applies defaults cleanly
    const ok = createBotInputSchema.safeParse({
      name: "Release Captain",
      roleDescription: "Coordinate weekly releases",
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.visibility).toBe("private");
    }
  });

  test("toTypeBoxSchema uses io: 'input' so Pi AJV accepts omitted defaulted fields on create_bot, delegate_subagent, and start_bot_goal", async () => {
    const { db } = createInMemoryProfileDb();
    const store = createAgentProfileStore(db);
    const piTool = compileToPiTool(createBotTool, {
      scope: SCOPE,
      deps: { profileStore: store },
      safeFetch: fetch,
    });
    const createSchema = toTypeBoxSchema(createBotTool.input) as {
      required?: string[];
    };
    expect(createSchema.required ?? []).not.toContain("visibility");
    expect(
      (toTypeBoxSchema(delegateSubagentTool.input) as { required?: string[] })
        .required ?? [],
    ).not.toContain("mode");
    expect(
      (toTypeBoxSchema(startBotGoalTool.input) as { required?: string[] })
        .required ?? [],
    ).not.toContain("maxTurns");

    const validated = validateToolArguments(piTool, {
      type: "toolCall",
      id: "tc-ajv-1",
      name: "create_bot",
      arguments: {
        name: "AJV Verified Bot",
        roleDescription: "Verify Pi AJV input schema defaults",
      },
    });
    const out = await piTool.execute(
      "tc-ajv-1",
      validated,
      new AbortController().signal,
    );
    expect(out.content[0]?.type).toBe("text");
    expect((out.details as { kind?: string }).kind).toBe("bot_created");
  });

  test("compileToPiTool rejects unknown keys at runtime before execute runs", async () => {
    let called = false;
    const fakeStore: Pick<AgentProfileStore, "create" | "list"> = {
      async list() {
        return [];
      },
      async create() {
        called = true;
        throw new Error("should not be called");
      },
    };
    const piTool = compileToPiTool(createBotTool, {
      scope: SCOPE,
      deps: { profileStore: fakeStore },
      safeFetch: fetch,
    });
    await expect(
      piTool.execute(
        "tc-bad",
        {
          name: "Bad",
          roleDescription: "Desc",
          unexpectedTopLevel: 123,
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(called).toBe(false);
  });

  test("create_bot creates bots with non-pill collision-avoiding Bloub avatars and rich payload", async () => {
    const { db, seedExisting } = createInMemoryProfileDb();
    const store = createAgentProfileStore(db);

    // Seed both explicit-design and legacy seed-only bots to ensure both are avoided
    const existingExplicit: BotAvatarDesign = {
      shape: "squircle",
      color: "coral",
      eyewear: "shades",
      topper: "crown",
      finish: "matte-3d",
    };
    seedExisting({
      id: "agent_existing_1",
      name: "Existing Explicit",
      avatarDesign: existingExplicit,
    });
    seedExisting({
      id: "agent_existing_legacy",
      name: "Existing Legacy",
      avatarSeed: "legacy-seed-xyz",
      avatarDesign: null,
    });
    const legacyDerived = deriveSeededBotAvatarDesign("legacy-seed-xyz");

    const seenPairs = new Set<string>([
      `${existingExplicit.shape}:${existingExplicit.color}`,
      `${legacyDerived.shape}:${legacyDerived.color}`,
    ]);

    const ctx = {
      scope: SCOPE,
      deps: { profileStore: store },
      safeFetch: fetch,
      signal: new AbortController().signal,
    };

    for (let i = 0; i < 20; i++) {
      const res = await createBotTool.execute(
        createBotInputSchema.parse({
          name: `Analyst ${i}`,
          roleDescription: `Analyze portfolio metrics batch ${i}`,
        }),
        ctx,
      );
      expect(res.content).toContain(`Created Bot "Analyst ${i}"`);
      const details = res.details as {
        kind: string;
        botId: string;
        name: string;
        title: string;
        avatarSeed: string;
        avatarDesign: BotAvatarDesign;
      };
      expect(details.kind).toBe("bot_created");
      expect(details.botId).toMatch(/^agent_/);
      expect(details.name).toBe(`Analyst ${i}`);
      expect(details.title).toBe(`Analyst ${i}`);
      expect(details.avatarSeed).toBe(details.botId);
      assertValidBloub(details.avatarDesign);
      expect(details.avatarDesign.shape).not.toBe("capsule");
      const pair = `${details.avatarDesign.shape}:${details.avatarDesign.color}`;
      expect(seenPairs.has(pair)).toBe(false);
      seenPairs.add(pair);
    }
  });

  test("create_bot preserves partial avatarDesign overrides while randomizing omitted fields", async () => {
    const { db } = createInMemoryProfileDb();
    const store = createAgentProfileStore(db);
    const res = await createBotTool.execute(
      createBotInputSchema.parse({
        name: "Crown Bot",
        title: "Design Lead",
        roleDescription: "Review visual polish",
        visibility: "public",
        avatarDesign: { color: "cobalt", topper: "crown" },
      }),
      {
        scope: SCOPE,
        deps: { profileStore: store },
        safeFetch: fetch,
        signal: new AbortController().signal,
      },
    );
    const details = res.details as {
      title: string;
      avatarDesign: BotAvatarDesign;
    };
    expect(details.title).toBe("Design Lead");
    assertValidBloub(details.avatarDesign);
    expect(details.avatarDesign.color).toBe("cobalt");
    expect(details.avatarDesign.topper).toBe("crown");
    expect(details.avatarDesign.shape).not.toBe("capsule");
  });

  test("AgentProfileStore.create() auto-generates collision-free Bloub when avatarDesign is undefined, preserves explicit null", async () => {
    const { db } = createInMemoryProfileDb();
    const store = createAgentProfileStore(db);

    // Explicit null must be preserved (never overwritten)
    const nullBot = await store.create(ACTOR, {
      name: "Legacy Null Bot",
      title: "Legacy",
      roleDescription: "Explicit null avatar design",
      visibility: "private",
      avatarDesign: null,
    });
    expect(nullBot.avatarDesign).toBeNull();

    // Omitted (undefined) auto-generates distinct non-pill Bloub designs
    const pairs = new Set<string>([
      `${deriveSeededBotAvatarDesign(nullBot.avatarSeed).shape}:${deriveSeededBotAvatarDesign(nullBot.avatarSeed).color}`,
    ]);
    for (let i = 0; i < 15; i++) {
      const bot = await store.create(ACTOR, {
        name: `Store Bot ${i}`,
        title: `Store Bot ${i}`,
        roleDescription: `Created directly via profile store #${i}`,
        visibility: "private",
      });
      assertValidBloub(bot.avatarDesign);
      expect(bot.avatarDesign?.shape).not.toBe("capsule");
      const pair = `${bot.avatarDesign?.shape}:${bot.avatarDesign?.color}`;
      expect(pairs.has(pair)).toBe(false);
      pairs.add(pair);
    }
  });

  test("collision exhaustion falls back gracefully with a valid Bloub avatar instead of failing", async () => {
    const { db, seedExisting } = createInMemoryProfileDb();
    const store = createAgentProfileStore(db);

    const nonPillShapes = BOT_AVATAR_SHAPES.filter((s) => s !== "capsule");
    let idx = 0;
    for (const shape of nonPillShapes) {
      for (const color of BOT_AVATAR_COLORS) {
        seedExisting({
          id: `agent_exhaust_${idx++}`,
          name: `Exhaust ${idx}`,
          avatarDesign: {
            shape,
            color,
            eyewear: "none",
            topper: "none",
            finish: "matte-3d",
          },
        });
      }
    }

    const fromTool = await createBotTool.execute(
      createBotInputSchema.parse({
        name: "Overflow Tool Bot",
        roleDescription: "Created when all 208 non-pill pairs are taken",
      }),
      {
        scope: SCOPE,
        deps: { profileStore: store },
        safeFetch: fetch,
        signal: new AbortController().signal,
      },
    );
    const details = fromTool.details as { avatarDesign: BotAvatarDesign };
    assertValidBloub(details.avatarDesign);

    const fromStore = await store.create(ACTOR, {
      name: "Overflow Store Bot",
      title: "Overflow",
      roleDescription: "Created via store under collision exhaustion",
      visibility: "private",
    });
    assertValidBloub(fromStore.avatarDesign);
  });
});
