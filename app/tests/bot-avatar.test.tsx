import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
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

test("BotOSAvatar equips dark-mode glasses when html has class dark", () => {
  const lightView = render(
    <BotOSAvatar name="Knowledge" seed="knowledge" size={48} />,
  );
  const lightHtml = lightView.container.innerHTML;
  lightView.unmount();

  document.documentElement.classList.add("dark");
  const darkView = render(
    <BotOSAvatar name="Knowledge" seed="knowledge" size={48} />,
  );
  const darkHtml = darkView.container.innerHTML;

  // Dark mode adds the eyewear layer (`darkModeGlasses={true}`).
  expect(darkHtml).not.toBe(lightHtml);
});
