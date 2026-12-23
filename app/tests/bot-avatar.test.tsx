import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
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
