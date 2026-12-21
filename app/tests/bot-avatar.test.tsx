import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { botAvatarTypes } from "bot-avatars";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import {
  BOT_AVATAR_COLORS,
  defaultBotAvatarDesign,
  getBotAvatarStyle,
  normalizeBotAvatarDesign,
} from "@/lib/settings/bot-avatars";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  window.localStorage.clear();
  cleanup();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const canvasOf = (view: ReturnType<typeof render>) =>
  view.container.querySelector("canvas");

test("BotOSAvatar draws a bot-avatars canvas, labelled by name, in its seeded shape", () => {
  const view = render(
    <BotOSAvatar name="Knowledge" seed="knowledge" size={32} />,
  );
  const canvas = canvasOf(view);
  expect(canvas).not.toBeNull();
  expect(canvas?.getAttribute("aria-label")).toBe("Knowledge");
  expect(canvas?.getAttribute("data-bot-avatar")).toBe(
    defaultBotAvatarDesign("knowledge").shape,
  );
  expect(view.container.querySelector("svg")).toBeNull();
});

test("BotOSAvatar maps agent status onto the avatar's state", () => {
  const cases = [
    ["working", "working"],
    ["thinking", "working"],
    ["running", "working"],
    ["sleeping", "sleeping"],
    ["paused", "sleeping"],
    ["idle", "default"],
    ["speaking", "default"],
  ] as const;
  for (const [status, state] of cases) {
    const view = render(
      <BotOSAvatar agentStatus={status} name="Bot" seed="bot" size={28} />,
    );
    expect(canvasOf(view)?.getAttribute("data-state")).toBe(state);
    view.unmount();
  }
  const busy = render(<BotOSAvatar name="Bot" seed="bot" typing />);
  expect(canvasOf(busy)?.getAttribute("data-state")).toBe("working");
});

test("seeded designs are deterministic and drawn from the library's shapes", () => {
  const a = defaultBotAvatarDesign("research-bot");
  expect(defaultBotAvatarDesign("research-bot")).toEqual(a);
  expect(botAvatarTypes).toContain(a.shape);
  expect(BOT_AVATAR_COLORS.map((c) => c.hex as string)).toContain(a.color);
  expect(a.shading).toBe("plastic");
  const shapes = new Set(
    Array.from(
      { length: 200 },
      (_, i) => defaultBotAvatarDesign(`bot-${i}`).shape,
    ),
  );
  expect(shapes.size).toBe(botAvatarTypes.length);
});

test("designs saved by the SVG avatars still load, in the new vocabulary", () => {
  expect(
    normalizeBotAvatarDesign({
      shape: "squircle",
      color: "cream",
      finish: "liquid-glass",
      eyewear: "round-glasses",
      topper: "headphones",
    }),
  ).toEqual({
    shape: "square",
    color: "#f4f4f5",
    shading: "fabric",
    hat: "none",
    glasses: "round",
    headphones: true,
    bowTie: false,
  });
  expect(
    normalizeBotAvatarDesign({
      shape: "diamond",
      color: "ink",
      finish: "matte-3d",
      eyewear: "shades",
      topper: "antenna",
    }),
  ).toMatchObject({
    shape: "star",
    shading: "plastic",
    glasses: "shades",
    hat: "none",
    headphones: false,
  });
  expect(normalizeBotAvatarDesign({ shape: "dome" })?.shape).toBe("blob");
  expect(normalizeBotAvatarDesign({ shape: "nope" })).toBeUndefined();

  window.localStorage.setItem(
    "botos.bot.avatars.v1",
    JSON.stringify({
      legacy: {
        shape: "hexagon",
        color: "mint",
        finish: "matte-3d",
        eyewear: "none",
        topper: "tuft",
      },
      current: {
        shape: "ghost",
        color: "#8B5CF6",
        shading: "plastic",
        hat: "crown",
        glasses: "square",
        headphones: false,
        bowTie: true,
      },
    }),
  );
  expect(getBotAvatarStyle("legacy")).toMatchObject({
    shape: "hexagon",
    color: "#2dd4bf",
    hat: "none",
  });
  expect(getBotAvatarStyle("current")).toEqual({
    shape: "ghost",
    color: "#8b5cf6",
    shading: "plastic",
    hat: "crown",
    glasses: "square",
    headphones: false,
    bowTie: true,
  });
});
