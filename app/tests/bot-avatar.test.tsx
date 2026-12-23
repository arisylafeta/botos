import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render } from "@testing-library/react";
import { BotAvatar } from "supabots-avatars";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { BotWorkingStrip } from "@/components/channels/bot-working-strip";
import { saveBackdrop } from "@/lib/settings/backdrop";
import {
  getBotAvatarStyle,
  normalizeBotAvatarFinish,
} from "@/lib/settings/bot-avatars";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  document.documentElement.classList.remove("dark");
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
