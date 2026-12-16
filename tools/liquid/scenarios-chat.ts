// biome-ignore-all lint/suspicious/noExplicitAny: preview-only dev tooling around Playwright
/**
 * Area B's motion scenarios: the conversation screens.
 *
 *   bun tools/liquid/motion.ts --base http://127.0.0.1:4412 --scenarios-file tools/liquid/scenarios-chat.ts \
 *     --scenario chat-header-drawer --out /tmp/motion-B
 *
 * Every locator is a role or an aria label that the screens had before the redesign too, so the same
 * file measures a BEFORE build and an AFTER build. Conversations come from tools/liquid/seed.ts and
 * are found by the name the sidebar shows, never by id. `chat-send` writes a message into the
 * preview's database; run it last.
 */
import { firstVisible } from "./lib.ts";
import type { Scenario } from "./motion.ts";

type Page = any;
const settle = (page: Page, ms = 350) => page.waitForTimeout(ms);

async function need(page: Page, what: string, ...cands: ((p: Page) => Page)[]) {
  const found = await firstVisible(page, cands, 8000);
  if (found) return found;
  throw new Error(`skipped: no ${what} on ${new URL(page.url()).pathname}`);
}

/** Open a seeded conversation from the sidebar by the summary line it shows. */
async function openConversation(page: Page, summary: RegExp) {
  const link = await need(page, `conversation ${summary}`, (p) =>
    p.getByRole("link", { name: summary }),
  );
  await link.click();
  await page.waitForURL(/\/(channel|group)\//, { timeout: 15000 });
  await need(page, "composer", (p) =>
    p.getByRole("textbox", { name: /message/i }),
  );
  await settle(page, 1500);
}

const composer = (page: Page) =>
  need(
    page,
    "composer",
    (p) => p.getByRole("textbox", { name: /message/i }),
    (p) => p.locator("main [contenteditable=true]"),
    (p) => p.locator("main textarea"),
  );

/** The transcript's scroller: the element that actually scrolls in the conversation column. */
async function wheelTranscript(page: Page, steps: number, dy: number) {
  const vp = page.viewportSize();
  await page.mouse.move(vp.width * 0.62, vp.height * 0.45);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, dy);
    await page.waitForTimeout(50);
  }
}

const scenarios: Scenario[] = [
  {
    name: "chat-home-type",
    route: "/",
    description:
      "Home: focus the composer, type a sentence, hover the Explore cards, clear the box.",
    run: async (page) => {
      const box = await composer(page);
      await box.click();
      await page.keyboard.type("Summarise last week's support tickets", {
        delay: 22,
      });
      await settle(page, 250);
      const cards = page.locator("main a[href*='/channel/new']");
      const n = Math.min(await cards.count(), 4);
      for (let i = 0; i < n; i++) {
        await cards.nth(i).hover();
        await page.waitForTimeout(160);
      }
      await box.click();
      await page.keyboard.press("Control+A");
      await page.keyboard.press("Backspace");
      await settle(page, 300);
    },
  },
  {
    name: "chat-header-drawer",
    route: "/",
    viewport: "desktop",
    description:
      "Conversation: hover and press the header's Bot button, open the detail drawer, close it again.",
    setup: (page) => openConversation(page, /Competitor pricing scan/i),
    run: async (page) => {
      const button = await need(page, "Bot button", (p) =>
        p.getByRole("button", { name: /this conversation's bot/i }),
      );
      await button.hover();
      await settle(page, 200);
      await button.click();
      await settle(page, 900);
      const again = await need(page, "Bot button", (p) =>
        p.getByRole("button", { name: /this conversation's bot/i }),
      );
      await again.click();
      await settle(page, 800);
    },
  },
  {
    name: "chat-transcript-scroll",
    route: "/",
    description:
      "Conversation: wheel the transcript up to its start and back down to the newest message.",
    setup: (page) => openConversation(page, /November close/i),
    run: async (page) => {
      await wheelTranscript(page, 14, -160);
      await settle(page, 300);
      await wheelTranscript(page, 14, 160);
      await settle(page, 300);
    },
  },
  {
    name: "chat-decision-options",
    route: "/",
    description:
      "Conversation with an approval waiting: move the choice through every option of the card.",
    setup: (page) => openConversation(page, /November close/i),
    run: async (page) => {
      const radios = page.getByRole("radio");
      await need(page, "approval options", () => radios);
      const n = Math.min(await radios.count(), 4);
      for (let i = 1; i < n; i++) {
        await radios.nth(i).check({ force: true });
        await page.waitForTimeout(260);
      }
      await radios.nth(0).check({ force: true });
      await settle(page, 400);
    },
  },
  {
    name: "chat-tool-disclosure",
    route: "/",
    description:
      "Conversation: open the folded tool steps under an answer, open one step, fold it all again.",
    setup: (page) => openConversation(page, /Competitor pricing scan/i),
    run: async (page) => {
      const summary = await need(page, "tool steps", (p) =>
        p.locator("main details > summary"),
      );
      await summary.click();
      await settle(page, 500);
      const inner = page.locator("main details[open] details > summary");
      if ((await inner.count()) > 0) {
        await inner.first().click();
        await settle(page, 500);
        await inner.first().click();
        await settle(page, 300);
      }
      await summary.click();
      await settle(page, 500);
    },
  },
  {
    name: "chat-recipient-picker",
    route: "/channel/new",
    description:
      "New conversation: the Bot list under To, arrow through it, pick a Bot, remove it again.",
    run: async (page) => {
      const input = await need(page, "To field", (p) =>
        p.getByPlaceholder(/choose a bot/i),
      );
      await input.click();
      await settle(page, 400);
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(120);
      }
      await page.keyboard.press("Enter");
      await settle(page, 700);
      const remove = await firstVisible(
        page,
        [(p: Page) => p.getByRole("button", { name: /^remove /i })],
        3000,
      );
      if (remove) await remove.click();
      await settle(page, 600);
      await page.keyboard.press("Escape");
      await settle(page, 400);
    },
  },
  {
    name: "chat-route-switch",
    route: "/",
    viewport: "desktop",
    description:
      "Sidebar: go from one conversation to another, to a group, and back home.",
    run: async (page) => {
      for (const name of [
        /Competitor pricing scan/i,
        /November close/i,
        /January promo plan/i,
        /Launch post for v2/i,
      ]) {
        const link = await need(page, `conversation ${name}`, (p) =>
          p.getByRole("link", { name }),
        );
        await link.click();
        await settle(page, 900);
      }
      await page.goBack();
      await settle(page, 700);
    },
  },
  {
    name: "chat-group-type",
    route: "/",
    description: "Group conversation: scroll, focus the composer and type.",
    setup: (page) => openConversation(page, /January promo plan/i),
    run: async (page) => {
      await wheelTranscript(page, 6, -140);
      await wheelTranscript(page, 6, 140);
      const box = await composer(page);
      await box.click();
      await page.keyboard.type("@Nova draft the headline", { delay: 30 });
      await settle(page, 500);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+A");
      await page.keyboard.press("Backspace");
      await settle(page, 300);
    },
  },
  {
    name: "chat-bot-screen",
    route: "/bot",
    description:
      "The Bot's own chat: type in its composer and start a new chat.",
    run: async (page) => {
      const box = await need(
        page,
        "bot composer",
        (p) => p.getByTestId("copilot-chat-textarea"),
        (p) => p.locator("main textarea"),
      );
      await box.click();
      await page.keyboard.type("Open the pricing page", { delay: 30 });
      await settle(page, 400);
      const fresh = await need(page, "New chat", (p) =>
        p.getByRole("button", { name: /new chat/i }),
      );
      await fresh.hover();
      await settle(page, 200);
      await fresh.click();
      await settle(page, 900);
    },
  },
  {
    name: "chat-mobile-thread",
    route: "/channel/new",
    viewport: "mobile",
    description:
      "Phone: open the sidebar sheet, go to a conversation, scroll it, focus the composer.",
    run: async (page) => {
      const toggle = await need(
        page,
        "sidebar toggle",
        (p) =>
          p.getByRole("button", {
            name: /show sidebar|toggle sidebar|open sidebar|conversations and menu/i,
          }),
        (p) => p.locator("[data-sidebar=trigger], [data-slot=sidebar-trigger]"),
        (p) => p.locator("header button").first(),
      );
      await toggle.click();
      await settle(page, 700);
      const link = await need(page, "conversation", (p) =>
        p.getByRole("link", { name: /November close/i }),
      );
      await link.click();
      await settle(page, 1800);
      const vp = page.viewportSize();
      await page.mouse.move(vp.width / 2, vp.height / 2);
      for (let i = 0; i < 10; i++) {
        await page.mouse.wheel(0, -150);
        await page.waitForTimeout(50);
      }
      for (let i = 0; i < 10; i++) {
        await page.mouse.wheel(0, 150);
        await page.waitForTimeout(50);
      }
      const box = await composer(page);
      await box.click();
      await settle(page, 500);
    },
  },
  {
    name: "chat-glass-dialog",
    route: "/",
    viewport: "desktop",
    description:
      "Conversation: open the Bot drawer, press Delete…, the glass pane rises; Cancel, it leaves.",
    setup: async (page) => {
      await openConversation(page, /Competitor pricing scan/i);
      const button = await need(page, "Bot button", (p) =>
        p.getByRole("button", { name: /this conversation's bot/i }),
      );
      await button.click();
      await settle(page, 1200);
    },
    run: async (page) => {
      const del = await need(page, "Delete button", (p) =>
        p.getByRole("button", { name: /delete conversation/i }),
      );
      await del.hover();
      await settle(page, 150);
      await del.click();
      await settle(page, 900);
      const cancel = await need(page, "Cancel", (p) =>
        p.getByRole("dialog").getByRole("button", { name: /cancel/i }),
      );
      await cancel.click();
      await settle(page, 700);
    },
  },
  {
    name: "chat-computer-tabs",
    route: "/",
    viewport: "desktop",
    description:
      "Conversation: open the Computer, move the lens from Screen to Terminal and back.",
    setup: async (page) => {
      await openConversation(page, /Competitor pricing scan/i);
      const button = await need(page, "Computer button", (p) =>
        p.getByRole("button", { name: /open computer/i }),
      );
      await button.click();
      await settle(page, 1500);
    },
    run: async (page) => {
      const terminal = await need(page, "Terminal tab", (p) =>
        p.getByRole("radio", { name: /terminal/i }),
      );
      await terminal.click();
      await settle(page, 800);
      const screen = await need(page, "Screen tab", (p) =>
        p.getByRole("radio", { name: /screen/i }),
      );
      await screen.click();
      await settle(page, 800);
    },
  },
  {
    name: "chat-home-tiles",
    route: "/",
    viewport: "desktop",
    description:
      "Home: move across the glass Bot tiles (they swell), press one and hold, let go off it.",
    run: async (page) => {
      const tiles = page.locator("main a[href*='/channel/new']");
      const n = Math.min(await tiles.count(), 4);
      if (n === 0) throw new Error("skipped: no Bot tiles on Home");
      for (let i = 0; i < n; i++) {
        await tiles.nth(i).hover();
        await page.waitForTimeout(260);
      }
      const box = await tiles.first().boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(260);
      // Let go away from the tile, so the press shows and nothing navigates.
      await page.mouse.move(box.x + box.width / 2, box.y - 120, { steps: 6 });
      await page.mouse.up();
      await settle(page, 500);
    },
  },
  {
    name: "chat-send",
    route: "/",
    description:
      "Send a message from Home: the placeholder conversation opens, the message arrives, the Bot is shown thinking. Writes to the preview database; the preview has no model, so no answer streams.",
    run: async (page) => {
      const box = await composer(page);
      await box.click();
      await page.keyboard.type("What changed in the quarterly numbers?", {
        delay: 25,
      });
      await settle(page, 300);
      await page.keyboard.press("Enter");
      await settle(page, 3500);
    },
  },
];

export default scenarios;
