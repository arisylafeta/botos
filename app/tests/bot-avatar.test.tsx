import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { BotAvatar } from "supabots-avatars";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { BotWorkingStrip } from "@/components/channels/bot-working-strip";
import { profileUpdateInput } from "@/lib/agents/form";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { saveBackdrop } from "@/lib/settings/backdrop";
import {
  type BotAvatarDesign,
  beginBotAvatarSave,
  getBotAvatarStyle,
  normalizeBotAvatarFinish,
  resetBotAvatarStoreForTests,
  syncBotAvatarsFromServer,
} from "@/lib/settings/bot-avatars";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  document.documentElement.classList.remove("dark");
  window.localStorage.removeItem("botos.bot.avatars.v1");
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

    // Legacy bot with null server design auto-syncs via PATCH once
    await waitFor(() => expect(patchBodies).toHaveLength(1));
    expect(patchBodies[0]?.url).toContain("/bots/bot-legacy");
    expect(patchBodies[0]?.body.avatarDesign).toEqual(legacyDesign);
    expect(getBotAvatarStyle("bot-legacy")).toEqual(legacyDesign);

    // Explicit save via updateAgentMutationOptions sends PATCH with updated avatarDesign
    const savedDesign: BotAvatarDesign = {
      shape: "candle",
      color: "bull",
      finish: "flat",
      eyewear: "dollar-glasses",
      topper: "crown",
    };
    const mutationOpts = updateAgentMutationOptions(qc);
    const updatedBot = await mutationOpts.mutationFn?.(
      {
        agentId: "bot-legacy",
        input: profileUpdateInput(
          {
            id: "bot-legacy",
            name: "Legacy Bot",
            title: "",
            roleDescription: "Helps out.",
            avatarSeed: "bot-legacy",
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
          { avatarDesign: savedDesign },
        ),
      },
      {} as never,
    );
    expect(patchBodies).toHaveLength(2);
    expect(patchBodies[1]?.body.avatarDesign).toEqual(savedDesign);
    expect(updatedBot?.avatarDesign).toEqual(savedDesign);
    expect(getBotAvatarStyle("bot-legacy")).toEqual(savedDesign);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
