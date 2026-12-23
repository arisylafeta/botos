import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { BotAvatar } from "supabots-avatars";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { BotLookProvider } from "@/components/agents/bot-look";
import { ChannelAvatar } from "@/components/channels/avatar";
import { BotWorkingStrip } from "@/components/channels/bot-working-strip";
import { updateBotAvatarMutationOptions } from "@/lib/agents/mutations";
import { agentListQueryOptions, agentQueryOptions } from "@/lib/agents/queries";
import { saveBackdrop } from "@/lib/settings/backdrop";
import {
  BOT_AVATAR_CACHE_STORAGE_KEY,
  type BotAvatarDesign,
  beginBotAvatarSave,
  getBotAvatarStyle,
  getPendingBotAvatarSaveCount,
  LEGACY_BOT_AVATAR_STORAGE_KEY,
  normalizeBotAvatarFinish,
  resetBotAvatarStoreForTests,
  syncBotAvatarsFromServer,
} from "@/lib/settings/bot-avatars";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  document.documentElement.classList.remove("dark");
  window.localStorage.removeItem(LEGACY_BOT_AVATAR_STORAGE_KEY);
  window.localStorage.removeItem(BOT_AVATAR_CACHE_STORAGE_KEY);
  resetBotAvatarStoreForTests();
  cleanup();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("BotOSAvatar renders outside ThemeProvider with zero SVG filters", () => {
  const view = render(
    <BotOSAvatar name="Knowledge" seed="knowledge" size={32} />,
  );
  const svg = view.container.querySelector("svg");
  expect(svg).not.toBeNull();
  expect(svg?.getAttribute("aria-label")).toBe("Knowledge");
  expect(view.container.querySelector("filter")).toBeNull();
});

test("BotOSAvatar enters live working mode with overflow-visible for sidebar and working strip sizes", () => {
  const view = render(
    <BotOSAvatar
      agentStatus="working"
      name="Knowledge"
      seed="knowledge"
      size={32}
    />,
  );
  const wrapper = view.container.querySelector('[data-agent-status="working"]');
  expect(wrapper).not.toBeNull();
  expect(wrapper?.className).toContain("overflow-visible");
  const svg = wrapper?.querySelector("svg");
  expect(svg).not.toBeNull();
  expect(svg?.getAttribute("class")).toContain("overflow-visible");
});

test("BotOSAvatar danceOnly maps working to pure dancing status for the sidebar", () => {
  const view = render(
    <BotOSAvatar
      danceOnly
      name="Knowledge"
      seed="knowledge"
      size={32}
      working
    />,
  );
  expect(
    view.container.querySelector('[data-agent-status="dancing"]'),
  ).not.toBeNull();
});

test("uncontrolled BotAvatar working mode advances busy -> thinking -> busy across a full cycle and never gets stuck on 3 dots", () => {
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  const queue = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => {
    queue.delete(id);
  }) as typeof cancelAnimationFrame;

  const statesSeen: string[] = [];
  const stepFrames = (fromMs: number, toMs: number, stepMs = 50) => {
    for (let ms = fromMs; ms <= toMs; ms += stepMs) {
      const pending = [...queue.entries()];
      queue.clear();
      for (const [, cb] of pending) {
        cb(ms);
      }
    }
  };

  try {
    const view = render(
      <BotAvatar
        agentStatus="working"
        onStateChange={(state) => statesSeen.push(state)}
        reducedMotion={false}
        size={28}
      />,
    );

    // Advance 0 -> 12s in 50ms steps (each frame <= 64ms clamp in BotAvatar)
    act(() => {
      stepFrames(0, 12000, 50);
    });

    // Deduplicate initial mount apply calls; verify actual state transitions across cycles:
    // busy (0..4.4s) -> thinking (4.4..6.2s) -> busy (6.2..10.6s) -> thinking (10.6s+)
    const transitions = statesSeen.filter(
      (state, idx) => idx === 0 || state !== statesSeen[idx - 1],
    );
    expect(transitions.slice(0, 4)).toEqual([
      "busy",
      "thinking",
      "busy",
      "thinking",
    ]);

    // And during a BotWorkingStrip label change, the avatar stays mounted without resetting!
    view.unmount();
    const stripView = render(
      <BotWorkingStrip
        avatarSeed="knowledge"
        label="Thinking"
        name="Knowledge"
        status="working"
      />,
    );
    const svgBefore = stripView.container.querySelector("svg");
    stripView.rerender(
      <BotWorkingStrip
        avatarSeed="knowledge"
        label="Searching the web · Bitcoin"
        name="Knowledge"
        status="working"
      />,
    );
    const svgAfter = stripView.container.querySelector("svg");
    expect(svgAfter).toBe(svgBefore);
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancel;
  }
});

test("BotOSAvatar never forces shades in dark mode, so the bot's own eyes stay visible", () => {
  document.documentElement.classList.add("dark");
  const view = render(
    <BotOSAvatar name="Knowledge" seed="knowledge" size={48} />,
  );
  expect(view.container.querySelector('[data-layer="face"]')).not.toBeNull();
  expect(view.container.querySelector('[data-layer="eyewear"]')).toBeNull();
});

test("Christmas puts a native santa-hat topper inside the avatar SVG, not a detached overlay", () => {
  saveBackdrop("christmas");
  try {
    for (const seed of ["knowledge", "researcher", "builder"]) {
      const view = render(<BotOSAvatar name={seed} seed={seed} size={48} />);
      const svgs = view.container.querySelectorAll("svg");
      expect(svgs.length).toBe(1);
      expect(
        svgs[0]?.querySelector(
          '[data-layer="topper"][data-topper="santa-hat"]',
        ),
      ).not.toBeNull();
      expect(view.container.querySelector(".bot-hat")).toBeNull();
      expect(view.container.querySelector("filter")).toBeNull();
      view.unmount();
    }
  } finally {
    saveBackdrop("none");
  }
});

test("a saved liquid-glass finish normalizes to 3D (matte-3d); flat and matte-3d persist", () => {
  window.localStorage.setItem(
    "botos.bot.avatars.v1",
    JSON.stringify({
      glassy: {
        shape: "cloud",
        color: "mint",
        finish: "liquid-glass",
        eyewear: "none",
        topper: "tuft",
      },
      flatty: {
        shape: "dome",
        color: "sky",
        finish: "flat",
        eyewear: "shades",
        topper: "none",
      },
      clay: {
        shape: "hexagon",
        color: "coral",
        finish: "matte-3d",
        eyewear: "none",
        topper: "antenna",
      },
    }),
  );
  try {
    expect(getBotAvatarStyle("glassy")?.finish).toBe("matte-3d");
    expect(getBotAvatarStyle("glassy")?.shape).toBe("cloud");
    expect(getBotAvatarStyle("flatty")?.finish).toBe("flat");
    expect(getBotAvatarStyle("clay")?.finish).toBe("matte-3d");
    expect(normalizeBotAvatarFinish("liquid-glass")).toBe("matte-3d");
  } finally {
    window.localStorage.removeItem("botos.bot.avatars.v1");
  }
});

test("all 12 shapes and the new eyewear/toppers persist; unknown apparel is dropped", () => {
  const shapes = [
    "squircle",
    "dome",
    "hexagon",
    "diamond",
    "cloud",
    "circle",
    "galet",
    "triangle",
    "goutte",
    "capsule",
    "star",
    "clover",
  ] as const;
  const eyewear = ["square-glasses", "visor"] as const;
  const toppers = ["beanie", "crown", "halo", "sprout"] as const;
  const saved: Record<string, unknown> = {};
  shapes.forEach((shape, i) => {
    saved[`bot-${shape}`] = {
      shape,
      color: "sky",
      finish: "flat",
      eyewear: eyewear[i % eyewear.length],
      topper: toppers[i % toppers.length],
    };
  });
  saved.bogus = {
    shape: "star",
    color: "sky",
    finish: "flat",
    eyewear: "monocle",
    topper: "none",
  };
  window.localStorage.setItem("botos.bot.avatars.v1", JSON.stringify(saved));
  try {
    shapes.forEach((shape, i) => {
      const style = getBotAvatarStyle(`bot-${shape}`);
      expect(style?.shape).toBe(shape);
      expect(style?.eyewear).toBe(eyewear[i % eyewear.length]);
      expect(style?.topper).toBe(toppers[i % toppers.length]);
    });
    expect(getBotAvatarStyle("bogus")).toBeUndefined();
  } finally {
    window.localStorage.removeItem("botos.bot.avatars.v1");
  }
});

test("server avatarDesign wins over stale localStorage and updates rendered BotOSAvatar", () => {
  const staleLocal: BotAvatarDesign = {
    shape: "dome",
    color: "cream",
    finish: "flat",
    eyewear: "none",
    topper: "none",
  };
  const authoritativeServer: BotAvatarDesign = {
    shape: "star",
    color: "bull",
    finish: "matte-3d",
    eyewear: "visor",
    topper: "crown",
  };

  window.localStorage.setItem(
    "botos.bot.avatars.v1",
    JSON.stringify({ "bot-alpha": staleLocal }),
  );
  resetBotAvatarStoreForTests();
  expect(getBotAvatarStyle("bot-alpha")).toEqual(staleLocal);

  const view = render(<BotOSAvatar name="Alpha" seed="bot-alpha" size={48} />);
  expect(view.container.querySelector('[data-layer="eyewear"]')).toBeNull();

  act(() => {
    syncBotAvatarsFromServer([
      {
        id: "bot-alpha",
        avatarSeed: "bot-alpha",
        avatarDesign: authoritativeServer,
        canManage: true,
      },
    ]);
  });

  expect(getBotAvatarStyle("bot-alpha")).toEqual(authoritativeServer);
  expect(
    view.container.querySelector(
      '[data-layer="eyewear"][data-eyewear="visor"]',
    ),
  ).not.toBeNull();
  expect(
    view.container.querySelector('[data-layer="topper"][data-topper="crown"]'),
  ).not.toBeNull();
});

test("legacy localStorage customization migrates up to the server once for editable Bots with null server avatarDesign", () => {
  const legacyDesign: BotAvatarDesign = {
    shape: "candle",
    color: "amber",
    finish: "matte-3d",
    eyewear: "shades",
    topper: "beanie",
  };
  window.localStorage.setItem(
    "botos.bot.avatars.v1",
    JSON.stringify({
      "editable-seed": legacyDesign,
      "readonly-seed": legacyDesign,
    }),
  );
  resetBotAvatarStoreForTests();

  const migrated: Array<{ id: string; design: BotAvatarDesign }> = [];
  const bots = [
    {
      id: "bot-editable",
      avatarSeed: "editable-seed",
      avatarDesign: null,
      canManage: true,
    },
    {
      id: "bot-readonly",
      avatarSeed: "readonly-seed",
      avatarDesign: null,
      canManage: false,
    },
  ];

  syncBotAvatarsFromServer(bots, (bot, design) => {
    migrated.push({ id: bot.id, design });
  });
  // Calling again does not re-trigger migration for the same Bot.
  syncBotAvatarsFromServer(bots, (bot, design) => {
    migrated.push({ id: bot.id, design });
  });

  expect(migrated).toEqual([{ id: "bot-editable", design: legacyDesign }]);
});

test("beginBotAvatarSave protects optimistic edits from stale refetches until settled", () => {
  const initial: BotAvatarDesign = {
    shape: "squircle",
    color: "sky",
    finish: "flat",
    eyewear: "none",
    topper: "none",
  };
  const optimistic: BotAvatarDesign = {
    shape: "clover",
    color: "coral",
    finish: "matte-3d",
    eyewear: "round-glasses",
    topper: "sprout",
  };

  syncBotAvatarsFromServer([
    {
      id: "bot-1",
      avatarSeed: "bot-1",
      avatarDesign: initial,
      canManage: true,
    },
  ]);
  expect(getBotAvatarStyle("bot-1")).toEqual(initial);

  const finish = beginBotAvatarSave("bot-1", optimistic);
  expect(getBotAvatarStyle("bot-1")).toEqual(optimistic);

  // Stale server refetch arriving while PATCH is in flight must not revert optimistic state
  syncBotAvatarsFromServer([
    {
      id: "bot-1",
      avatarSeed: "bot-1",
      avatarDesign: initial,
      canManage: true,
    },
  ]);
  expect(getBotAvatarStyle("bot-1")).toEqual(optimistic);

  finish(optimistic);
  expect(getBotAvatarStyle("bot-1")).toEqual(optimistic);
});

test("agentListQueryOptions hydrates server avatarDesign and triggers 1-time PATCH migration for legacy localStorage bots", async () => {
  const originalFetch = globalThis.fetch;
  const legacyDesign: BotAvatarDesign = {
    shape: "hexagon",
    color: "teal",
    finish: "flat",
    eyewear: "square-glasses",
    topper: "antenna",
  };
  const serverDesign: BotAvatarDesign = {
    shape: "star",
    color: "violet",
    finish: "matte-3d",
    eyewear: "visor",
    topper: "halo",
  };

  window.localStorage.setItem(
    "botos.bot.avatars.v1",
    JSON.stringify({
      "bot-server": legacyDesign,
      "bot-legacy": legacyDesign,
    }),
  );
  resetBotAvatarStoreForTests();

  const patchBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body ?? "{}")) as Record<
          string,
          unknown
        >;
        patchBodies.push({ url, body });
        return new Response(
          JSON.stringify({
            bot: {
              id: "bot-legacy",
              name: "Legacy Bot",
              title: "",
              roleDescription: "Helps out.",
              avatarSeed: "bot-legacy",
              avatarDesign: body.avatarDesign ?? null,
              visibility: "private",
              hidden: false,
              pinned: false,
              systemOwned: false,
              endpoint: null,
              hasAuth: false,
              hasCallbackToken: false,
              isolated: false,
              canManage: true,
              mine: true,
              assignedToMe: false,
              builtIn: true,
              runsOnOpenBotModel: true,
              keyFromOpenBot: true,
              isolationActive: false,
              isolationOffReason: null,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          bots: [
            {
              id: "bot-server",
              name: "Server Bot",
              title: "",
              roleDescription: "Synced from Postgres.",
              avatarSeed: "bot-server",
              avatarDesign: serverDesign,
              visibility: "private",
              hidden: false,
              pinned: false,
              systemOwned: false,
              endpoint: null,
              hasAuth: false,
              hasCallbackToken: false,
              isolated: false,
              canManage: true,
              mine: true,
              assignedToMe: false,
              builtIn: true,
              runsOnOpenBotModel: true,
              keyFromOpenBot: true,
              isolationActive: false,
              isolationOffReason: null,
            },
            {
              id: "bot-legacy",
              name: "Legacy Bot",
              title: "",
              roleDescription: "Helps out.",
              avatarSeed: "bot-legacy",
              avatarDesign: null,
              visibility: "private",
              hidden: false,
              pinned: false,
              systemOwned: false,
              endpoint: null,
              hasAuth: false,
              hasCallbackToken: false,
              isolated: false,
              canManage: true,
              mine: true,
              assignedToMe: false,
              builtIn: true,
              runsOnOpenBotModel: true,
              keyFromOpenBot: true,
              isolationActive: false,
              isolationOffReason: null,
            },
          ],
          nextCursor: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
    { preconnect: originalFetch.preconnect },
  );

  try {
    const qc = new QueryClient();
    await qc.fetchQuery(agentListQueryOptions());

    // Server design immediately wins over stale localStorage
    expect(getBotAvatarStyle("bot-server")).toEqual(serverDesign);

    // Legacy bot with null server design auto-syncs via design-only PATCH /avatar with onlyIfUnset: true
    await waitFor(() => expect(patchBodies).toHaveLength(1));
    expect(patchBodies[0]?.url).toContain("/bots/bot-legacy/avatar");
    expect(patchBodies[0]?.body).toEqual({
      avatarDesign: legacyDesign,
      onlyIfUnset: true,
    });
    expect(getBotAvatarStyle("bot-legacy")).toEqual(legacyDesign);

    // M2: Once synced, legacy v1 entry is deleted and v2 holds the server cache;
    // a subsequent server reset to null clears v2 and is NEVER resurrected from v1.
    await waitFor(() =>
      expect(
        window.localStorage.getItem(LEGACY_BOT_AVATAR_STORAGE_KEY),
      ).toBeNull(),
    );
    expect(
      JSON.parse(
        window.localStorage.getItem(BOT_AVATAR_CACHE_STORAGE_KEY) ?? "{}",
      ),
    ).toMatchObject({
      "bot-server": serverDesign,
      "bot-legacy": legacyDesign,
    });

    syncBotAvatarsFromServer([
      {
        id: "bot-legacy",
        avatarSeed: "bot-legacy",
        avatarDesign: null,
        canManage: true,
      },
    ]);
    expect(getBotAvatarStyle("bot-legacy")).toBeUndefined();
    expect(
      JSON.parse(
        window.localStorage.getItem(BOT_AVATAR_CACHE_STORAGE_KEY) ?? "{}",
      )["bot-legacy"],
    ).toBeUndefined();

    // Explicit save via updateBotAvatarMutationOptions sends design-only PATCH
    const savedDesign: BotAvatarDesign = {
      shape: "candle",
      color: "bull",
      finish: "flat",
      eyewear: "dollar-glasses",
      topper: "crown",
    };
    const mutationOpts = updateBotAvatarMutationOptions(qc, "bot-legacy");
    expect(mutationOpts.scope).toEqual({ id: "bot-avatar:bot-legacy" });
    const updatedBot = await mutationOpts.mutationFn?.(
      { avatarDesign: savedDesign },
      {} as never,
    );
    expect(patchBodies).toHaveLength(2);
    expect(patchBodies[1]?.url).toContain("/bots/bot-legacy/avatar");
    expect(patchBodies[1]?.body).toEqual({ avatarDesign: savedDesign });
    expect(updatedBot?.avatarDesign).toEqual(savedDesign);
    expect(getBotAvatarStyle("bot-legacy")).toEqual(savedDesign);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("B1: duplicated Bots sharing a legacy avatarSeed never overwrite each other when synced or restyled", () => {
  const originalDesign: BotAvatarDesign = {
    shape: "squircle",
    color: "sky",
    finish: "flat",
    eyewear: "none",
    topper: "halo",
  };
  const copyDesign: BotAvatarDesign = {
    shape: "star",
    color: "coral",
    finish: "matte-3d",
    eyewear: "shades",
    topper: "crown",
  };
  const restyledCopy: BotAvatarDesign = {
    shape: "candle",
    color: "bull",
    finish: "flat",
    eyewear: "visor",
    topper: "beanie",
  };

  syncBotAvatarsFromServer([
    {
      id: "bot-orig",
      avatarSeed: "shared-seed",
      avatarDesign: originalDesign,
      canManage: true,
    },
    {
      id: "bot-copy",
      avatarSeed: "shared-seed",
      avatarDesign: copyDesign,
      canManage: true,
    },
  ]);

  expect(getBotAvatarStyle("bot-orig")).toEqual(originalDesign);
  expect(getBotAvatarStyle("bot-copy")).toEqual(copyDesign);
  // Shared seed itself is not aliased to either Bot
  expect(getBotAvatarStyle("shared-seed")).toBeUndefined();

  const view = render(
    <div>
      <BotOSAvatar
        botId="bot-orig"
        name="Original"
        seed="shared-seed"
        size={48}
      />
      <BotOSAvatar botId="bot-copy" name="Copy" seed="shared-seed" size={48} />
    </div>,
  );
  expect(
    view.container.querySelector('[data-layer="topper"][data-topper="halo"]'),
  ).not.toBeNull();
  expect(
    view.container.querySelector('[data-layer="topper"][data-topper="crown"]'),
  ).not.toBeNull();

  // Restyling the copy leaves the original untouched
  act(() => {
    const finish = beginBotAvatarSave("bot-copy", restyledCopy);
    finish(restyledCopy);
  });

  expect(getBotAvatarStyle("bot-orig")).toEqual(originalDesign);
  expect(getBotAvatarStyle("bot-copy")).toEqual(restyledCopy);
  expect(
    view.container.querySelector('[data-layer="topper"][data-topper="halo"]'),
  ).not.toBeNull();
  expect(
    view.container.querySelector('[data-layer="topper"][data-topper="beanie"]'),
  ).not.toBeNull();
});

test("M1: rapid overlapping avatar saves via beginBotAvatarSave + finally never leak pendingSaveCounts", async () => {
  const first: BotAvatarDesign = {
    shape: "dome",
    color: "mint",
    finish: "flat",
    eyewear: "none",
    topper: "none",
  };
  const second: BotAvatarDesign = {
    shape: "star",
    color: "bull",
    finish: "matte-3d",
    eyewear: "visor",
    topper: "crown",
  };

  let resolveFirst!: () => void;
  let rejectSecond!: (err: Error) => void;
  const p1 = new Promise<void>((resolve) => {
    resolveFirst = resolve;
  });
  const p2 = new Promise<void>((_resolve, reject) => {
    rejectSecond = reject;
  });

  const finish1 = beginBotAvatarSave("bot-rapid", first);
  const finish2 = beginBotAvatarSave("bot-rapid", second);
  expect(getPendingBotAvatarSaveCount("bot-rapid")).toBe(2);
  expect(getBotAvatarStyle("bot-rapid")).toEqual(second);

  const run1 = p1.finally(() => finish1(first));
  const run2 = p2.catch(() => {}).finally(() => finish2(undefined));

  resolveFirst();
  await run1;
  // First save finished, second still pending -> optimistic state stays at `second`
  expect(getPendingBotAvatarSaveCount("bot-rapid")).toBe(1);
  expect(getBotAvatarStyle("bot-rapid")).toEqual(second);

  rejectSecond(new Error("network drop"));
  await run2;
  // Even after rejection, pending count returns cleanly to 0 (no leak!)
  expect(getPendingBotAvatarSaveCount("bot-rapid")).toBe(0);
});

test("cross-browser sync: non-manageable Bot with server avatarDesign: null ignores and clears stale v1/v2 so Browser A and Browser B render identically", () => {
  const staleDesktopDesign: BotAvatarDesign = {
    shape: "star",
    color: "bull",
    finish: "matte-3d",
    eyewear: "dollar-glasses",
    topper: "crown",
  };

  // Browser A: stale pre-sync v1 and v2 entries for a system-owned/readonly Bot
  window.localStorage.setItem(
    LEGACY_BOT_AVATAR_STORAGE_KEY,
    JSON.stringify({ "bot-starter": staleDesktopDesign }),
  );
  window.localStorage.setItem(
    BOT_AVATAR_CACHE_STORAGE_KEY,
    JSON.stringify({ "bot-starter": staleDesktopDesign }),
  );
  resetBotAvatarStoreForTests();

  const migrated: string[] = [];
  syncBotAvatarsFromServer(
    [
      {
        id: "bot-starter",
        avatarSeed: "bot-starter",
        avatarDesign: null,
        canManage: false,
      },
    ],
    (bot) => migrated.push(bot.id),
  );

  // Zero PATCH migrations attempted, stale localStorage pruned, and resolved style is undefined (seeded default)
  expect(migrated).toEqual([]);
  expect(getBotAvatarStyle("bot-starter", "bot-starter")).toBeUndefined();
  expect(window.localStorage.getItem(LEGACY_BOT_AVATAR_STORAGE_KEY)).toBeNull();
  expect(window.localStorage.getItem(BOT_AVATAR_CACHE_STORAGE_KEY)).toBeNull();

  const qcA = new QueryClient();
  qcA.setQueryData(agentListQueryOptions().queryKey, [
    {
      id: "bot-starter",
      name: "Starter",
      avatarSeed: "bot-starter",
      avatarDesign: null,
      canManage: false,
    },
  ] as never);

  const viewA = render(
    <QueryClientProvider client={qcA}>
      <BotLookProvider value="orb">
        <ChannelAvatar participantIds={["bot-starter"]} size={32} />
      </BotLookProvider>
    </QueryClientProvider>,
  );
  const eyewearA = viewA.container.querySelector('[data-layer="eyewear"]');
  const topperA = viewA.container.querySelector('[data-layer="topper"]');
  const colorA = viewA.container
    .querySelector<HTMLElement>("[data-variant]")
    ?.style.getPropertyValue("--c1");
  expect(eyewearA).toBeNull();
  viewA.unmount();

  // Browser B: fresh browser with empty localStorage
  window.localStorage.removeItem(LEGACY_BOT_AVATAR_STORAGE_KEY);
  window.localStorage.removeItem(BOT_AVATAR_CACHE_STORAGE_KEY);
  resetBotAvatarStoreForTests();
  syncBotAvatarsFromServer([
    {
      id: "bot-starter",
      avatarSeed: "bot-starter",
      avatarDesign: null,
      canManage: false,
    },
  ]);

  const qcB = new QueryClient();
  qcB.setQueryData(agentListQueryOptions().queryKey, [
    {
      id: "bot-starter",
      name: "Starter",
      avatarSeed: "bot-starter",
      avatarDesign: null,
      canManage: false,
    },
  ] as never);
  const viewB = render(
    <QueryClientProvider client={qcB}>
      <BotLookProvider value="orb">
        <ChannelAvatar participantIds={["bot-starter"]} size={32} />
      </BotLookProvider>
    </QueryClientProvider>,
  );
  expect(viewB.container.querySelector('[data-layer="eyewear"]')).toBeNull();
  expect(
    viewB.container
      .querySelector('[data-layer="topper"]')
      ?.getAttribute("data-topper"),
  ).toBe(topperA?.getAttribute("data-topper"));
  expect(
    viewB.container
      .querySelector<HTMLElement>("[data-variant]")
      ?.style.getPropertyValue("--c1"),
  ).toBe(colorA);
});

test("orb look (production BotLookProvider) preserves botId through ChannelAvatar, AbstractAvatar, and BotOrb for shared seeds", () => {
  const designA: BotAvatarDesign = {
    shape: "star",
    color: "bull",
    finish: "matte-3d",
    eyewear: "visor",
    topper: "crown",
  };
  const designB: BotAvatarDesign = {
    shape: "candle",
    color: "cobalt",
    finish: "flat",
    eyewear: "shades",
    topper: "halo",
  };

  syncBotAvatarsFromServer([
    {
      id: "bot-dup-a",
      avatarSeed: "shared-seed",
      avatarDesign: designA,
      canManage: true,
    },
    {
      id: "bot-dup-b",
      avatarSeed: "shared-seed",
      avatarDesign: designB,
      canManage: true,
    },
  ]);

  const qc = new QueryClient();
  qc.setQueryData(agentListQueryOptions().queryKey, [
    {
      id: "bot-dup-a",
      name: "Dup A",
      avatarSeed: "shared-seed",
      avatarDesign: designA,
    },
    {
      id: "bot-dup-b",
      name: "Dup B",
      avatarSeed: "shared-seed",
      avatarDesign: designB,
    },
  ] as never);

  const view = render(
    <QueryClientProvider client={qc}>
      <BotLookProvider value="orb">
        <div data-testid="sidebar-a">
          <ChannelAvatar participantIds={["bot-dup-a"]} size={32} />
        </div>
        <div data-testid="sidebar-b">
          <ChannelAvatar participantIds={["bot-dup-b"]} size={32} />
        </div>
        <div data-testid="profile-a">
          <AbstractAvatar
            avatarDesign={designA}
            botId="bot-dup-a"
            name="Dup A"
            seed="shared-seed"
            size={48}
          />
        </div>
        <div data-testid="profile-b">
          <AbstractAvatar
            avatarDesign={designB}
            botId="bot-dup-b"
            name="Dup B"
            seed="shared-seed"
            size={48}
          />
        </div>
      </BotLookProvider>
    </QueryClientProvider>,
  );

  for (const testId of ["sidebar-a", "profile-a"]) {
    const root = view.getByTestId(testId);
    expect(
      root.querySelector('[data-layer="eyewear"][data-eyewear="visor"]'),
    ).not.toBeNull();
    expect(
      root.querySelector('[data-layer="topper"][data-topper="crown"]'),
    ).not.toBeNull();
    expect(
      root
        .querySelector<HTMLElement>("[data-variant]")
        ?.style.getPropertyValue("--c1"),
    ).toBe("#22C55E");
  }

  for (const testId of ["sidebar-b", "profile-b"]) {
    const root = view.getByTestId(testId);
    expect(
      root.querySelector('[data-layer="eyewear"][data-eyewear="shades"]'),
    ).not.toBeNull();
    expect(
      root.querySelector('[data-layer="topper"][data-topper="halo"]'),
    ).not.toBeNull();
    expect(
      root
        .querySelector<HTMLElement>("[data-variant]")
        ?.style.getPropertyValue("--c1"),
    ).toBe("#3B82F6");
  }
});

test("failed PATCH save never pollutes v2 localStorage and reverts to server state", () => {
  const initial: BotAvatarDesign = {
    shape: "squircle",
    color: "sky",
    finish: "flat",
    eyewear: "none",
    topper: "none",
  };
  const failedDraft: BotAvatarDesign = {
    shape: "star",
    color: "bear",
    finish: "matte-3d",
    eyewear: "dollar-glasses",
    topper: "crown",
  };

  syncBotAvatarsFromServer([
    {
      id: "bot-fail",
      avatarSeed: "bot-fail",
      avatarDesign: initial,
      canManage: true,
    },
  ]);

  const finish = beginBotAvatarSave("bot-fail", failedDraft);
  expect(getBotAvatarStyle("bot-fail")).toEqual(failedDraft);
  // Unconfirmed optimistic edit must NOT be persisted to v2 localStorage
  expect(
    JSON.parse(
      window.localStorage.getItem(BOT_AVATAR_CACHE_STORAGE_KEY) ?? "{}",
    )["bot-fail"],
  ).toEqual(initial);

  // PATCH fails -> finish(undefined) reverts cleanly to initial
  finish(undefined);
  expect(getBotAvatarStyle("bot-fail")).toEqual(initial);
  expect(
    JSON.parse(
      window.localStorage.getItem(BOT_AVATAR_CACHE_STORAGE_KEY) ?? "{}",
    )["bot-fail"],
  ).toEqual(initial);
});

test("legacy v1 backfill retries after transient 500 error and clears stale v1 after permanent 403 error", async () => {
  const originalFetch = globalThis.fetch;
  const legacyDesign: BotAvatarDesign = {
    shape: "clover",
    color: "mint",
    finish: "flat",
    eyewear: "round-glasses",
    topper: "sprout",
  };

  window.localStorage.setItem(
    LEGACY_BOT_AVATAR_STORAGE_KEY,
    JSON.stringify({
      "bot-retry": legacyDesign,
      "bot-forbidden": legacyDesign,
    }),
  );
  resetBotAvatarStoreForTests();

  let retryAttempts = 0;
  let forbiddenAttempts = 0;

  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PATCH") {
        if (url.includes("/bots/bot-retry/avatar")) {
          retryAttempts += 1;
          if (retryAttempts === 1) {
            return new Response(JSON.stringify({ detail: "Temporary error" }), {
              status: 500,
              headers: { "Content-Type": "application/problem+json" },
            });
          }
          return new Response(
            JSON.stringify({
              bot: {
                id: "bot-retry",
                name: "Retry Bot",
                title: "",
                roleDescription: "Helps out.",
                avatarSeed: "bot-retry",
                avatarDesign: legacyDesign,
                visibility: "private",
                hidden: false,
                pinned: false,
                systemOwned: false,
                endpoint: null,
                hasAuth: false,
                hasCallbackToken: false,
                isolated: false,
                canManage: true,
                mine: true,
                assignedToMe: false,
                builtIn: true,
                runsOnOpenBotModel: true,
                keyFromOpenBot: true,
                isolationActive: false,
                isolationOffReason: null,
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/bots/bot-forbidden/avatar")) {
          forbiddenAttempts += 1;
          return new Response(JSON.stringify({ detail: "Forbidden" }), {
            status: 403,
            headers: { "Content-Type": "application/problem+json" },
          });
        }
      }
      return new Response(
        JSON.stringify({
          bots: [
            {
              id: "bot-retry",
              name: "Retry Bot",
              title: "",
              roleDescription: "Helps out.",
              avatarSeed: "bot-retry",
              avatarDesign: null,
              visibility: "private",
              hidden: false,
              pinned: false,
              systemOwned: false,
              endpoint: null,
              hasAuth: false,
              hasCallbackToken: false,
              isolated: false,
              canManage: true,
              mine: true,
              assignedToMe: false,
              builtIn: true,
              runsOnOpenBotModel: true,
              keyFromOpenBot: true,
              isolationActive: false,
              isolationOffReason: null,
            },
            {
              id: "bot-forbidden",
              name: "Forbidden Bot",
              title: "",
              roleDescription: "Helps out.",
              avatarSeed: "bot-forbidden",
              avatarDesign: null,
              visibility: "private",
              hidden: false,
              pinned: false,
              systemOwned: false,
              endpoint: null,
              hasAuth: false,
              hasCallbackToken: false,
              isolated: false,
              canManage: true,
              mine: true,
              assignedToMe: false,
              builtIn: true,
              runsOnOpenBotModel: true,
              keyFromOpenBot: true,
              isolationActive: false,
              isolationOffReason: null,
            },
          ],
          nextCursor: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
    { preconnect: originalFetch.preconnect },
  );

  try {
    const qc = new QueryClient();
    await qc.fetchQuery(agentListQueryOptions());
    await waitFor(() => {
      expect(retryAttempts).toBe(1);
      expect(forbiddenAttempts).toBe(1);
    });
    // Wait for both rejected promises to settle
    await waitFor(() => {
      expect(getBotAvatarStyle("bot-forbidden")).toBeUndefined();
      expect(getBotAvatarStyle("bot-retry")).toBeUndefined();
    });
    // Permanent 403 pruned its legacy v1 key; transient 500 kept v1 so next refetch retries
    const v1AfterFirst = JSON.parse(
      window.localStorage.getItem(LEGACY_BOT_AVATAR_STORAGE_KEY) ?? "{}",
    );
    expect(v1AfterFirst["bot-forbidden"]).toBeUndefined();
    expect(v1AfterFirst["bot-retry"]).toEqual(legacyDesign);

    // Second fetch retries bot-retry and succeeds, and does NOT retry bot-forbidden
    await qc.fetchQuery({ ...agentListQueryOptions(), staleTime: 0 });
    await waitFor(() => expect(retryAttempts).toBe(2));
    expect(forbiddenAttempts).toBe(1);
    await waitFor(() => {
      expect(getBotAvatarStyle("bot-retry")).toEqual(legacyDesign);
    });
    expect(
      window.localStorage.getItem(LEGACY_BOT_AVATAR_STORAGE_KEY),
    ).toBeNull();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("agentListQueryOptions and agentQueryOptions refetch on window focus so open tabs/devices stay synced", () => {
  expect(agentListQueryOptions().refetchOnWindowFocus).toBe(true);
  expect(agentQueryOptions("bot-1").refetchOnWindowFocus).toBe(true);
});

test("explicit null avatarDesign prop honors Postgres default even before syncBotAvatarsFromServer runs", () => {
  const staleV1: BotAvatarDesign = {
    shape: "star",
    color: "bull",
    finish: "matte-3d",
    eyewear: "visor",
    topper: "crown",
  };
  window.localStorage.setItem(
    LEGACY_BOT_AVATAR_STORAGE_KEY,
    JSON.stringify({ "bot-cold": staleV1 }),
  );
  resetBotAvatarStoreForTests();

  // Explicit `avatarDesign: null` from Bot record must never leak stale v1
  expect(getBotAvatarStyle("bot-cold", "bot-cold", null)).toBeUndefined();
  const view = render(
    <BotOSAvatar
      avatarDesign={null}
      botId="bot-cold"
      name="Cold Bot"
      seed="bot-cold"
      size={48}
    />,
  );
  expect(view.container.querySelector('[data-layer="eyewear"]')).toBeNull();
});
