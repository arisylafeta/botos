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
