#!/usr/bin/env bun
// biome-ignore-all lint/suspicious/noExplicitAny: preview-only dev tooling around Playwright and untyped API JSON
// biome-ignore-all lint/style/noNonNullAssertion: preview-only dev tooling
/**
 * Record and measure UI motion in OpenBot: video + extracted frames + FPS / long tasks / CLS.
 *
 *   bun tools/liquid/motion.ts --base http://127.0.0.1:4411 --scenario <name|all> --out /tmp/motion \
 *     [--route /path] [--viewport desktop|mobile] [--theme light|dark] [--reduced-motion] \
 *     [--frames] [--trace] [--fps-frames 12] [--list] [--scenarios-file path.ts]
 *   bun tools/liquid/motion.ts --compare a/metrics.json b/metrics.json   (or two --out dirs)
 *
 * Per scenario, in <out>/<scenario>/:
 *   video.webm        whole context recording (viewport size)
 *   frames/*.png      N evenly spaced frames from the interaction window (ffmpeg), or with --frames
 *                     a screenshot every ~33ms during run() instead (true frame sequence, slower).
 *   metrics.json      {scenario, route, viewport, theme, reducedMotion, status, fps:{median,p5,min,frames},
 *                      longTasks:{count,maxMs}, cls, durationMs, consoleErrors}
 *   trace.zip         with --trace (open with `bunx playwright show-trace trace.zip`)
 *
 * Measurement covers only run(): window.__liquidMotion.start() before, stop() after.
 * Headless chromium renders with software GL, so absolute FPS is lower than on a real GPU;
 * compare runs against each other (before/after), not against 60.
 *
 * ── Adding a scenario ──────────────────────────────────────────────────────────────────────────
 * Append to SCENARIOS: { name, route, description, viewport?: "mobile", setup?(page), run(page) }.
 * setup() runs before measurement (navigate, open things); run() is the measured interaction.
 * Throw skip("reason") when a locator is missing — the scenario is reported "skipped", not failed.
 * Use role/aria locators; `first(page, what, ...candidates)` returns the first visible candidate.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  CHROME,
  chromium,
  ensureSignedIn,
  firstVisible,
  parseArgs,
  VIEWPORTS,
  waitForApp,
} from "./lib.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Page = any;
class Skip extends Error {}
const skip = (reason: string) => new Skip(reason);

async function first(
  page: Page,
  what: string,
  ...cands: ((p: Page) => Page)[]
) {
  const loc = await firstVisible(page, cands);
  if (loc) return loc;
  throw skip(`no ${what} on ${new URL(page.url()).pathname}`);
}
const settle = (page: Page, ms = 350) => page.waitForTimeout(ms);
const mod = process.platform === "darwin" ? "Meta" : "Control";

export type Scenario = {
  name: string;
  route: string;
  description: string;
  viewport?: "desktop" | "mobile";
  setup?: (page: Page) => Promise<void>;
  run: (page: Page) => Promise<void>;
};

/** The liquid lab (/liquid-lab.html): every shared primitive, on one page. */
const LAB_SCENARIOS: Scenario[] = [
  {
    name: "lab-button-press",
    route: "/liquid-lab.html",
    description:
      "Lab: hover and press the tinted-glass, clear-glass and kit primary buttons.",
    run: async (page) => {
      for (const id of ["lab-default", "lab-primary", "lab-dialog"]) {
        const b = page.locator(`[data-testid="${id}"]`);
        // The kit's button is not on the `?kit=none` page.
        if ((await b.count()) === 0) continue;
        await b.scrollIntoViewIfNeeded();
        await b.hover();
        await settle(page, 250);
        if (id !== "lab-dialog") {
          await page.mouse.down();
          await settle(page, 160);
          await page.mouse.up();
          await settle(page, 250);
        }
      }
    },
  },
  {
    name: "lab-card-sheen",
    route: "/liquid-lab.html",
    description:
      "Lab: sweep the pointer across an interactive glass card (sheen follows), press it.",
    run: async (page) => {
      const card = page.locator('[data-testid="lab-card"]');
      const box = await card.boundingBox();
      if (!box) throw skip("no card");
      for (let i = 0; i <= 20; i++) {
        await page.mouse.move(
          box.x + (box.width * i) / 20,
          box.y + box.height * (0.3 + 0.02 * i),
        );
        await page.waitForTimeout(24);
      }
      await page.mouse.down();
      await settle(page, 160);
      await page.mouse.up();
      await page.mouse.move(box.x - 40, box.y - 40);
      await settle(page, 300);
    },
  },
  {
    name: "lab-dialog",
    route: "/liquid-lab.html",
    description:
      "Lab: ui/dialog grows out of its button over the blurred scrim, then closes with Escape.",
    run: async (page) => {
      const b = page.locator('[data-testid="lab-dialog"]');
      await b.scrollIntoViewIfNeeded();
      await b.click();
      await settle(page, 800);
      await page.keyboard.press("Escape");
      await settle(page, 500);
    },
  },
  {
    name: "lab-confirm",
    route: "/liquid-lab.html",
    description:
      "Lab: useConfirm() (kit GlassDialog) opens from its button and is cancelled.",
    run: async (page) => {
      const b = page.locator('[data-testid="lab-confirm"]');
      await b.scrollIntoViewIfNeeded();
      await b.click();
      await settle(page, 1000);
      await page.keyboard.press("Escape");
      await settle(page, 600);
    },
  },
  {
    name: "lab-menu-popover",
    route: "/liquid-lab.html",
    description:
      "Lab: dropdown menu opens, pointer runs down its items, closes; popover opens and closes.",
    run: async (page) => {
      const m = page.locator('[data-testid="lab-menu"]');
      await m.scrollIntoViewIfNeeded();
      await m.click();
      await settle(page, 350);
      const items = page.getByRole("menuitem");
      for (let i = 0; i < 3; i++) {
        await items.nth(i).hover();
        await settle(page, 120);
      }
      await page.keyboard.press("Escape");
      await settle(page, 300);
      await page.locator('[data-testid="lab-popover"]').click();
      await settle(page, 450);
      await page.keyboard.press("Escape");
      await settle(page, 300);
    },
  },
  {
    name: "lab-tabs",
    route: "/liquid-lab.html",
    description:
      "Lab: ui/tabs lens travels across four tabs and back; the kit's SegmentedTabs lens too.",
    run: async (page) => {
      const list = page.locator('[data-testid="lab-tabs"]');
      await list.scrollIntoViewIfNeeded();
      for (const name of ["Skills", "Activity log", "Setup", "Memory"]) {
        await list.getByRole("tab", { name }).click();
        await settle(page, 480);
      }
      // The kit's segmented tabs, when they are on the page.
      if (
        (await page.getByText("Shared with me", { exact: true }).count()) > 0
      ) {
        for (const name of ["Shared with me", "Mine", "All"]) {
          await page
            .getByText(name, { exact: true })
            .first()
            .click({ timeout: 2000 })
            .catch(() => {});
          await settle(page, 520);
        }
      }
    },
  },
  {
    name: "lab-switch-checkbox",
    route: "/liquid-lab.html",
    description:
      "Lab: ui/switch toggled four times (knob swell and travel), ui/checkbox twice.",
    run: async (page) => {
      const sw = page.locator('[data-testid="lab-switch"]');
      await sw.scrollIntoViewIfNeeded();
      for (let i = 0; i < 4; i++) {
        await sw.click();
        await settle(page, 380);
      }
      const cb = page.getByRole("checkbox", { name: "Agree" });
      for (let i = 0; i < 2; i++) {
        await cb.click();
        await settle(page, 260);
      }
    },
  },
  {
    name: "lab-glass-controls",
    route: "/liquid-lab.html",
    description:
      "Lab: the kit's canvas switch toggled and its slider dragged (lens while held).",
    run: async (page) => {
      const sw = page.locator('[data-slot="glass-switch"] [role="switch"]');
      await sw.scrollIntoViewIfNeeded();
      for (let i = 0; i < 3; i++) {
        await sw.click();
        await settle(page, 500);
      }
      const slider = page.locator('[data-slot="glass-slider"]');
      const box = await slider.boundingBox();
      if (!box) throw skip("no slider");
      const y = box.y + box.height - 12;
      await page.mouse.move(box.x + box.width * 0.4, y);
      await page.mouse.down();
      for (let i = 0; i <= 16; i++) {
        await page.mouse.move(box.x + box.width * (0.4 + 0.03 * i), y);
        await page.waitForTimeout(24);
      }
      await page.mouse.up();
      await settle(page, 500);
    },
  },
  {
    name: "lab-toast",
    route: "/liquid-lab.html",
    description: "Lab: a toast rises, a second stacks on it.",
    run: async (page) => {
      const b = page.locator('[data-testid="lab-toast"]');
      await b.scrollIntoViewIfNeeded();
      await b.click();
      await settle(page, 700);
      await b.click();
      await settle(page, 1200);
    },
  },
  {
    name: "lab-scroll",
    route: "/liquid-lab.html",
    description: "Lab: wheel down the whole page of glass surfaces and back.",
    run: async (page) => {
      await page.mouse.move(800, 450);
      for (let i = 0; i < 24; i++) {
        await page.mouse.wheel(0, 90);
        await page.waitForTimeout(24);
      }
      await settle(page, 300);
      for (let i = 0; i < 24; i++) {
        await page.mouse.wheel(0, -90);
        await page.waitForTimeout(24);
      }
      await settle(page, 300);
    },
  },
  {
    name: "lab-row-menu-mobile",
    route: "/liquid-lab.html",
    description:
      "Lab, phone: a row's actions folded into one menu; open it, close it, toggle the labelled switch.",
    viewport: "mobile",
    run: async (page) => {
      const menu = page.locator('[data-slot="row-actions"]').first();
      await menu.scrollIntoViewIfNeeded();
      await menu.click();
      await settle(page, 500);
      await page.keyboard.press("Escape");
      await settle(page, 300);
      const sw = page
        .locator('[data-slot="switch-field"] [role="switch"]')
        .first();
      await sw.click();
      await settle(page, 400);
      await sw.click();
      await settle(page, 400);
    },
  },
];

export const SCENARIOS: Scenario[] = [
  {
    name: "button-hover-press",
    route: "/settings",
    description: "Hover, press and release the first button in main.",
    run: async (page) => {
      const b = await first(page, "button", (p) =>
        p.locator("main button:visible"),
      );
      const box = await b.boundingBox();
      if (!box) throw skip("button has no box");
      await page.mouse.move(box.x - 40, box.y + box.height / 2);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
        steps: 8,
      });
      await settle(page, 300);
      await page.mouse.down();
      await settle(page, 200);
      await page.mouse.move(box.x + box.width + 60, box.y + box.height / 2, {
        steps: 4,
      }); // release off-target: no click
      await page.mouse.up();
      await settle(page, 300);
    },
  },
  {
    name: "tab-switch",
    route: "/admin/audit",
    description: "Click through the first tablist / radio group tabs.",
    run: async (page) => {
      const tabs = page.getByRole("tab");
      let n = await tabs.count();
      let list = tabs;
      for (const alt of [
        'main [role="radio"]',
        "main [aria-pressed]",
        "main [aria-selected]",
      ]) {
        if (n >= 2) break;
        list = page.locator(alt);
        n = await list.count();
      }
      if (n < 2) throw skip("no tabs or segmented control");
      for (let i = 1; i < Math.min(n, 4); i++) {
        await list.nth(i).click();
        await settle(page, 400);
      }
      await list.nth(0).click();
      await settle(page, 400);
    },
  },
  {
    name: "menu-open-close",
    route: "/",
    description:
      "Open and close a dropdown menu (sidebar account menu, else any menu trigger).",
    viewport: "desktop",
    run: async (page) => {
      const t = await first(
        page,
        "menu trigger",
        (p) => p.locator('[data-sidebar="footer"] [aria-haspopup="menu"]'),
        (p) => p.locator('[aria-haspopup="menu"]:visible'),
      );
      await t.click();
      await page.getByRole("menu").first().waitFor({ timeout: 1500 });
      await settle(page, 500);
      await page.keyboard.press("Escape");
      await settle(page, 500);
    },
  },
  {
    name: "popover-open-close",
    route: "/admin/audit",
    description:
      "Open and close a popover (aria-haspopup=dialog trigger that is not a modal).",
    run: async (page) => {
      const t = await first(
        page,
        "popover trigger",
        (p) => p.locator('main [aria-haspopup="dialog"]:visible'),
        (p) => p.locator("main [aria-expanded]:visible"),
      );
      await t.click();
      await settle(page, 500);
      await page.keyboard.press("Escape");
      await settle(page, 500);
    },
  },
  {
    name: "dialog-open-close",
    route: "/settings",
    description: "Open a settings row dialog and close it with Escape.",
    run: async (page) => {
      const t = await first(
        page,
        "dialog trigger",
        (p) => p.locator('main [aria-haspopup="dialog"]:visible'),
        (p) =>
          p
            .locator("main")
            .getByRole("button", { name: /change|edit|add|set|choose/i }),
      );
      await t.click();
      await page
        .getByRole("dialog")
        .first()
        .waitFor({ timeout: 2000 })
        .catch(() => {
          throw skip("no dialog opened");
        });
      await settle(page, 600);
      await page.keyboard.press("Escape");
      await settle(page, 600);
    },
  },
  {
    name: "select-open",
    route: "/admin/proactive",
    description: "Open a select/combobox, move through options, close.",
    run: async (page) => {
      const t = await first(
        page,
        "select",
        (p) => p.locator("main").getByRole("combobox"),
        (p) => p.locator('main [aria-haspopup="listbox"]:visible'),
      );
      await t.click();
      await settle(page, 500);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await settle(page, 200);
      await page.keyboard.press("Escape");
      await settle(page, 500);
    },
  },
  {
    name: "toast",
    route: "/settings",
    description:
      "Click something that toasts (a Copy button); skipped when nothing safe toasts.",
    run: async (page) => {
      const t = await first(page, "safe toast trigger (Copy button)", (p) =>
        p.locator("main").getByRole("button", { name: /^copy/i }),
      );
      await t.click();
      await page
        .locator(
          "[data-sonner-toast], [data-sonner-toaster] li, [role=status]:visible",
        )
        .first()
        .waitFor({ timeout: 1500 })
        .catch(() => {
          throw skip("click did not toast");
        });
      await settle(page, 1500);
    },
  },
  {
    name: "route-transition",
    route: "/settings",
    description:
      "Navigate between two pages with in-app links (sidebar / settings nav).",
    viewport: "desktop",
    run: async (page) => {
      const nav = (re: RegExp) =>
        first(
          page,
          `link ${re}`,
          (p) =>
            p
              .locator('[data-sidebar="sidebar"]')
              .getByRole("link", { name: re }),
          (p) => p.getByRole("navigation").getByRole("link", { name: re }),
          (p) => p.getByRole("link", { name: re }),
        );
      await (await nav(/notifications|memory|bots/i)).click();
      await settle(page, 900);
      await page.goBack();
      await settle(page, 900);
    },
  },
  {
    name: "switch-toggle",
    route: "/settings",
    description:
      "Toggle a switch on and back off (Dark theme switch on /settings).",
    run: async (page) => {
      const s = await first(page, "switch", (p) =>
        p.locator("main").getByRole("switch"),
      );
      await s.click();
      await settle(page, 600);
      await s.click();
      await settle(page, 600);
    },
  },
  {
    name: "slider-drag",
    route: "/settings",
    description: "Drag the first slider thumb across and back.",
    run: async (page) => {
      const s = await first(page, "slider", (p) =>
        p.locator("main").getByRole("slider"),
      );
      const box = await s.boundingBox();
      if (!box) throw skip("slider has no box");
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(box.x + 160, y, { steps: 20 });
      await page.mouse.move(box.x - 160, y, { steps: 20 });
      await page.mouse.up();
      await settle(page, 400);
    },
  },
  {
    name: "command-menu",
    route: "/",
    description: "Open the command menu with Mod+K, type, close.",
    run: async (page) => {
      await page.keyboard.press(`${mod}+K`);
      await page
        .getByRole("dialog")
        .first()
        .waitFor({ timeout: 1500 })
        .catch(() => {
          throw skip("Mod+K opened nothing");
        });
      await settle(page, 400);
      await page.keyboard.type("set", { delay: 60 });
      await settle(page, 400);
      await page.keyboard.press("Escape");
      await settle(page, 500);
    },
  },
  {
    name: "sidebar-collapse",
    route: "/",
    description: "Collapse and re-expand the desktop sidebar.",
    viewport: "desktop",
    run: async (page) => {
      const t = await first(
        page,
        "sidebar toggle",
        (p) =>
          p.getByRole("button", {
            name: /hide sidebar|show sidebar|toggle sidebar|collapse/i,
          }),
        (p) => p.locator('[data-sidebar="trigger"], [data-sidebar="rail"]'),
      );
      await t.click();
      await settle(page, 700);
      await t.click().catch(async () => page.keyboard.press(`${mod}+B`));
      await settle(page, 700);
    },
  },
  {
    name: "mobile-nav",
    route: "/",
    description: "Open and close the mobile sidebar sheet.",
    viewport: "mobile",
    run: async (page) => {
      const t = await first(
        page,
        "mobile nav trigger",
        (p) =>
          p.getByRole("button", {
            name: /show sidebar|toggle sidebar|open menu|menu/i,
          }),
        (p) => p.locator('[data-sidebar="trigger"]'),
      );
      await t.click();
      await settle(page, 700);
      await page.keyboard.press("Escape");
      await settle(page, 700);
    },
  },
  {
    name: "chat-streaming",
    route: "/",
    description:
      "Type in the composer and send. Preview has no model, so this captures typing, send and the " +
      "pending state only (no real streaming). Creates a channel in the preview database.",
    run: async (page) => {
      const box = await first(
        page,
        "composer",
        (p) => p.getByRole("textbox", { name: /message|ask|write|type/i }),
        (p) => p.locator("main textarea"),
        (p) => p.locator("main [contenteditable=true]"),
      );
      await box.click();
      await page.keyboard.type("What changed in the quarterly numbers?", {
        delay: 25,
      });
      await settle(page, 300);
      await page.keyboard.press("Enter");
      await settle(page, 2500);
    },
  },
  {
    name: "scroll",
    route: "/settings",
    description: "Scroll a long page down and up with mouse wheel steps.",
    run: async (page) => {
      const vp = page.viewportSize();
      await page.mouse.move(vp.width / 2, vp.height / 2);
      for (let i = 0; i < 12; i++) {
        await page.mouse.wheel(0, 180);
        await page.waitForTimeout(50);
      }
      await settle(page, 300);
      for (let i = 0; i < 12; i++) {
        await page.mouse.wheel(0, -180);
        await page.waitForTimeout(50);
      }
      await settle(page, 300);
    },
  },
  // ── Area C (Bots) ─────────────────────────────────────────────────────────────────────────────
  // Run with --route /bots/<agentId> where a scenario's default route names no Bot of your own.
  // Each waits in setup() for the page's rows, so a slow machine measures the interaction only.
  {
    name: "c-roster-hover-press",
    route: "/bots",
    description:
      "Bots list: move across the roster's glass tiles (pointer light), then press one (press feedback, route change).",
    setup: async (page) => {
      await page
        .locator('main [data-slot="item"]')
        .first()
        .waitFor({ timeout: 30000 })
        .catch(() => {});
      await settle(page, 800);
    },
    run: async (page) => {
      const rows = page.locator('main ul a[href^="/bots/"]');
      const n = Math.min(await rows.count(), 6);
      if (!n) throw skip("no roster tiles on /bots");
      for (let i = 0; i < n; i++) {
        await rows.nth(i).hover();
        await settle(page, 120);
      }
      const box = await rows.first().boundingBox();
      if (!box) throw skip("row has no box");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await settle(page, 160);
      await page.mouse.up();
      await settle(page, 900);
    },
  },
  {
    name: "c-new-bot-sheet",
    route: "/bots",
    description:
      "Bots list: open the New Bot sheet from the header action, then close it.",
    setup: async (page) => {
      await page
        .locator('main [data-slot="item"]')
        .first()
        .waitFor({ timeout: 30000 })
        .catch(() => {});
      await settle(page, 800);
    },
    run: async (page) => {
      const open = await first(page, "New Bot action", (p) =>
        p.locator("main").getByRole("link", { name: /new bot/i }),
      );
      await open.click();
      await page
        .getByRole("dialog")
        .first()
        .waitFor({ timeout: 2500 })
        .catch(() => {
          throw skip("New Bot opened nothing");
        });
      await settle(page, 700);
      await page.keyboard.press("Escape");
      await settle(page, 700);
    },
  },
  {
    name: "c-profile-switch",
    route: "/bots/general-assistant",
    description:
      "Bot profile: flip the Active switch off and back on (also shows the paused notice).",
    setup: async (page) => {
      await page
        .locator('main [data-slot="item"]')
        .first()
        .waitFor({ timeout: 30000 })
        .catch(() => {});
      await settle(page, 800);
    },
    run: async (page) => {
      const s = await first(page, "Active switch", (p) =>
        p.locator("main").getByRole("switch", { name: /active/i }),
      );
      await s.click();
      await settle(page, 700);
      await s.click();
      await settle(page, 700);
    },
  },
  {
    name: "c-profile-notify-select",
    route: "/bots/general-assistant",
    description:
      "Bot profile: open the Notifications glass menu (grows out of its button), move through it, close.",
    setup: async (page) => {
      await page
        .locator('main [data-slot="item"]')
        .first()
        .waitFor({ timeout: 30000 })
        .catch(() => {});
      await settle(page, 800);
    },
    run: async (page) => {
      const t = await first(page, "Notifications menu", (p) =>
        p.locator("main").getByRole("button", { name: /^notifications/i }),
      );
      await t.click();
      await settle(page, 700);
      await page.keyboard.press("ArrowDown");
      await settle(page, 150);
      await page.keyboard.press("ArrowDown");
      await settle(page, 150);
      await page.keyboard.press("Escape");
      await settle(page, 500);
    },
  },
  {
    name: "c-reset-dialog",
    route: "/bots/general-assistant",
    description:
      "Bot profile: open the Reset alert (kit glass dialog) and cancel it.",
    setup: async (page) => {
      await page
        .locator('main [data-slot="item"]')
        .first()
        .waitFor({ timeout: 30000 })
        .catch(() => {});
      await settle(page, 800);
    },
    run: async (page) => {
      const row = await first(page, "Reset row", (p) =>
        p
          .locator('main button[data-slot="item"]')
          .filter({ hasText: /^Reset/ }),
      );
      await row.scrollIntoViewIfNeeded();
      await row.click();
      await page
        .getByRole("alertdialog")
        .first()
        .waitFor({ timeout: 2500 })
        .catch(() => {
          throw skip("Reset opened nothing");
        });
      await settle(page, 900);
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: /cancel/i })
        .click();
      await settle(page, 700);
    },
  },
  {
    name: "c-activity-tabs",
    route: "/bots/general-assistant/activity",
    description:
      "Bot activity: travel the glass tabs' lens across In progress, Scheduled and Completed, and back.",
    setup: async (page) => {
      await page
        .locator('main [role="radiogroup"], main [role="tablist"]')
        .first()
        .waitFor({ timeout: 30000 })
        .catch(() => {});
      await settle(page, 800);
    },
    run: async (page) => {
      const tabs = page.locator('main [role="radio"], main [role="tab"]');
      const n = await tabs.count();
      if (n < 2) throw skip("no tabs on the activity page");
      for (let i = 1; i < n; i++) {
        await tabs.nth(i).click();
        await settle(page, 550);
      }
      await tabs.first().click();
      await settle(page, 700);
    },
  },
  {
    name: "c-publish-dialog",
    route: "/bots/general-assistant/sharing",
    description:
      "Bot sharing: open the Publish glass dialog from its button, switch its audience tabs, cancel.",
    setup: async (page) => {
      await page
        .locator('main [data-slot="item"]')
        .first()
        .waitFor({ timeout: 30000 })
        .catch(() => {});
      await settle(page, 800);
    },
    run: async (page) => {
      const open = await first(page, "Publish button", (p) =>
        p.locator("main").getByRole("button", { name: /^(publish|change)/i }),
      );
      await open.click();
      const dialog = page.getByRole("dialog").first();
      await dialog.waitFor({ timeout: 2500 }).catch(() => {
        throw skip("Publish opened nothing");
      });
      await settle(page, 900);
      const tabs = dialog.locator('[role="radio"], [role="tab"]');
      if ((await tabs.count()) > 1) {
        await tabs.nth(1).click();
        await settle(page, 600);
        await tabs.first().click();
        await settle(page, 500);
      }
      await dialog.getByRole("button", { name: /cancel/i }).click();
      await settle(page, 700);
    },
  },
  {
    name: "c-rename-dialog",
    route: "/bots/general-assistant/setup",
    description:
      "Bot setup: open the Name row's glass form dialog (grows from the row), type, cancel.",
    setup: async (page) => {
      await page
        .locator('main [data-slot="item"]')
        .first()
        .waitFor({ timeout: 30000 })
        .catch(() => {});
      await settle(page, 800);
    },
    run: async (page) => {
      const row = await first(page, "Name row", (p) =>
        p.locator('main button[data-slot="item"]').filter({ hasText: /^Name/ }),
      );
      await row.click();
      const dialog = page.getByRole("dialog").first();
      await dialog.waitFor({ timeout: 2500 }).catch(() => {
        throw skip("Name opened nothing");
      });
      await settle(page, 800);
      await page.keyboard.type(" II", { delay: 60 });
      await settle(page, 300);
      await dialog.getByRole("button", { name: /cancel/i }).click();
      await settle(page, 700);
    },
  },
  {
    name: "c-row-hover",
    route: "/bots/general-assistant",
    description:
      "Bot profile: move down the settings rows (each lights up as a lens), then press one.",
    setup: async (page) => {
      await page
        .locator('main [data-slot="item"]')
        .first()
        .waitFor({ timeout: 30000 })
        .catch(() => {});
      await settle(page, 800);
    },
    run: async (page) => {
      const rows = page.locator('main a[data-slot="item"][href*="/bots/"]');
      const n = Math.min(await rows.count(), 7);
      if (!n) throw skip("no linked rows");
      await rows.first().scrollIntoViewIfNeeded();
      await settle(page, 300);
      for (let i = 0; i < n; i++) {
        await rows.nth(i).hover();
        await settle(page, 110);
      }
      const box = await rows.nth(1).boundingBox();
      if (!box) throw skip("row has no box");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await settle(page, 160);
      await page.mouse.move(box.x - 40, box.y - 40);
      await page.mouse.up();
      await settle(page, 400);
    },
  },
  {
    name: "c-profile-to-tab",
    route: "/bots/general-assistant",
    description:
      "Bot profile: open the Setup tab from its settings row and come back.",
    setup: async (page) => {
      await page
        .locator('main [data-slot="item"]')
        .first()
        .waitFor({ timeout: 30000 })
        .catch(() => {});
      await settle(page, 800);
    },
    run: async (page) => {
      const row = await first(page, "Setup row", (p) =>
        p.locator('main a[data-slot="item"][href$="/setup"]'),
      );
      await row.scrollIntoViewIfNeeded();
      await row.click();
      await settle(page, 900);
      await page.goBack();
      await settle(page, 900);
    },
  },
  {
    name: "c-profile-scroll",
    route: "/bots/general-assistant",
    description:
      "Bot profile: scroll the page down and up with mouse wheel steps.",
    setup: async (page) => {
      await page
        .locator('main [data-slot="item"]')
        .first()
        .waitFor({ timeout: 30000 })
        .catch(() => {});
      await settle(page, 800);
    },
    run: async (page) => {
      const vp = page.viewportSize();
      await page.mouse.move(vp.width * 0.6, vp.height / 2);
      for (let i = 0; i < 14; i++) {
        await page.mouse.wheel(0, 140);
        await page.waitForTimeout(50);
      }
      for (let i = 0; i < 14; i++) {
        await page.mouse.wheel(0, -140);
        await page.waitForTimeout(50);
      }
      await settle(page, 300);
    },
  },
  // ── Area D (Admin) ────────────────────────────────────────────────────────────────────────────
  {
    name: "admin-route-transition",
    route: "/admin",
    description: "Admin sidebar: Overview → People → Permissions → Activity.",
    viewport: "desktop",
    run: async (page) => {
      for (const name of ["People", "Permissions", "Activity"]) {
        const link = await first(page, `sidebar link ${name}`, (p) =>
          p
            .locator('[data-sidebar="sidebar"]')
            .getByRole("link", { name, exact: true }),
        );
        await link.click();
        await settle(page, 800);
      }
    },
  },
  {
    name: "admin-row-menu",
    route: "/admin/people",
    description: "People: open a row's More menu, move over its items, close.",
    run: async (page) => {
      const t = await first(page, "row menu", (p) =>
        p.getByRole("button", { name: /^More for / }),
      );
      await t.click();
      const menu = page.getByRole("menu").first();
      await menu.waitFor({ timeout: 2000 });
      await settle(page, 400);
      // Some items are for a phone only: move over the ones that are drawn.
      const items = menu.locator(
        '[role="menuitem"]:visible:not([aria-disabled="true"])',
      );
      for (let i = 0; i < (await items.count()); i++) {
        await items.nth(i).hover();
        await settle(page, 150);
      }
      await page.keyboard.press("Escape");
      await settle(page, 500);
    },
  },
  {
    name: "admin-chip-popover",
    route: "/admin/what-if",
    description: "What would happen: open the Bot chip's list and close it.",
    run: async (page) => {
      const t = await first(page, "Bot chip", (p) =>
        p.getByRole("button", { name: /^Bot:/ }),
      );
      await t.click();
      await settle(page, 600);
      await page.keyboard.press("Escape");
      await settle(page, 500);
    },
  },
  {
    name: "admin-dialog",
    route: "/admin/proactive",
    description: "Routines: open the Daily limit dialog and close it.",
    run: async (page) => {
      const t = await first(page, "Daily limit row", (p) =>
        p.getByText("Daily limit", { exact: true }),
      );
      await t.click();
      await page.getByRole("dialog").first().waitFor({ timeout: 2000 });
      await settle(page, 600);
      await page.keyboard.press("Escape");
      await settle(page, 600);
    },
  },
  {
    name: "admin-tabs",
    route: "/admin/learning",
    description:
      "Automatic learning: the glass tabs' lens travels Review → Published → Recordings → back.",
    run: async (page) => {
      const tabs = page.locator('main [role="radio"]:visible');
      const n = await tabs.count();
      if (n < 2) throw skip("no visible segmented tabs");
      for (let i = 1; i < Math.min(n, 4); i++) {
        await tabs.nth(i).click();
        await settle(page, 450);
      }
      await tabs.nth(0).click();
      await settle(page, 450);
    },
  },
  {
    name: "admin-select",
    route: "/admin/people",
    description: "People: open a member's role select and close it.",
    viewport: "desktop",
    run: async (page) => {
      const t = await first(page, "role select", (p) =>
        p.locator(
          'main [role="combobox"]:not([disabled]):not([data-disabled])',
        ),
      );
      await t.click();
      await settle(page, 600);
      await page.keyboard.press("Escape");
      await settle(page, 500);
    },
  },
  {
    name: "admin-overview-hover",
    route: "/admin",
    description: "Overview: move down the cards' rows, then press one.",
    viewport: "desktop",
    run: async (page) => {
      const rows = page.locator("main li a");
      const n = Math.min(await rows.count(), 8);
      if (n < 2) throw skip("no overview rows");
      for (let i = 0; i < n; i++) {
        await rows.nth(i).hover();
        await settle(page, 120);
      }
      const box = await rows.nth(1).boundingBox();
      if (!box) throw skip("row has no box");
      await page.mouse.move(box.x + 40, box.y + box.height / 2);
      await page.mouse.down();
      await settle(page, 200);
      await page.mouse.move(box.x - 60, box.y - 60, { steps: 3 });
      await page.mouse.up();
      await settle(page, 300);
    },
  },
  {
    name: "admin-form-typing",
    route: "/admin/skills/new",
    description: "New skill: focus each field in turn and type.",
    run: async (page) => {
      const title = await first(page, "Title field", (p) =>
        p.getByLabel("Title"),
      );
      await title.click();
      await page.keyboard.type("Standup notes", { delay: 25 });
      await page.keyboard.press("Tab");
      await page.keyboard.type("standup", { delay: 25 });
      await page.keyboard.press("Tab");
      await page.keyboard.type("Turns yesterday into an update", { delay: 15 });
      await settle(page, 400);
    },
  },
  // ── Area E (settings, auth, onboarding, system states) scenarios, appended ──────────────────
  {
    name: "e-theme-tabs",
    route: "/settings",
    description:
      "E: the Conversation list segmented control (kit GlassTabs lens) there and back.",
    run: async (page) => {
      const group = page
        .locator("main")
        .getByRole("tablist", { name: /conversation list/i })
        .or(page.locator('main [aria-label="Conversation list emphasis"]'));
      const tabs = group
        .first()
        .locator('[role="tab"], [role="radio"], button');
      if ((await tabs.count()) < 2) throw skip("no segmented control");
      await tabs.nth(1).click();
      await settle(page, 600);
      await tabs.nth(0).click();
      await settle(page, 600);
    },
  },
  {
    name: "e-glass-switch",
    route: "/settings/approvals",
    description: "E: a glass switch on a settings page, on and back off.",
    run: async (page) => {
      const s = await first(page, "switch", (p) =>
        p.locator("main").getByRole("switch"),
      );
      await s.click();
      await settle(page, 700);
      await s.click();
      await settle(page, 700);
    },
  },
  {
    name: "e-instructions-dialog",
    route: "/settings",
    description:
      "E: open Standing instructions (ui/dialog float), type, close with Escape.",
    run: async (page) => {
      const t = await first(page, "Standing instructions row", (p) =>
        p
          .locator("main")
          .getByRole("button", { name: /standing instructions/i }),
      );
      await t.click();
      await page
        .getByRole("dialog")
        .first()
        .waitFor({ timeout: 8000 })
        .catch(() => {
          throw skip("no dialog opened");
        });
      await settle(page, 700);
      await page.keyboard.type("Short and plain.", { delay: 20 });
      await settle(page, 200);
      await page.keyboard.press("Escape");
      await settle(page, 600);
    },
  },
  {
    name: "e-name-dialog",
    route: "/settings",
    description:
      "E: open Name (ui/dialog float), type into its field, close with Escape.",
    run: async (page) => {
      const t = await first(page, "Name row", (p) =>
        p.locator("main").getByRole("button", { name: /^name/i }),
      );
      await t.click();
      await page
        .getByRole("dialog")
        .first()
        .waitFor({ timeout: 8000 })
        .catch(() => {
          throw skip("no dialog opened");
        });
      await settle(page, 700);
      await page.keyboard.type(" Jordan Lee", { delay: 20 });
      await settle(page, 300);
      await page.keyboard.press("Escape");
      await settle(page, 600);
    },
  },
  {
    name: "e-glass-button",
    route: "/desktop-return",
    description:
      "E: hover, press and release (off target) the one kit glass button on Desktop return.",
    run: async (page) => {
      const b = await first(
        page,
        "glass button",
        (p) => p.getByRole("button", { name: /open openbot/i }),
        (p) => p.getByRole("link", { name: /open openbot/i }),
      );
      const box = await b.boundingBox();
      if (!box) throw skip("button has no box");
      await page.mouse.move(box.x - 40, box.y + box.height / 2);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
        steps: 8,
      });
      await settle(page, 300);
      await page.mouse.down();
      await settle(page, 200);
      await page.mouse.move(box.x + box.width + 60, box.y - 80, { steps: 4 });
      await page.mouse.up();
      await settle(page, 300);
    },
  },
  {
    name: "e-settings-nav",
    route: "/settings",
    description:
      "E: walk the settings sidebar: Notifications, Vault, Computer, back to General.",
    viewport: "desktop",
    run: async (page) => {
      for (const name of [
        /notifications/i,
        /vault/i,
        /computer/i,
        /general/i,
      ]) {
        const link = await first(page, `link ${name}`, (p) =>
          p.locator('[data-slot="sidebar"]').getByRole("link", { name }),
        );
        await link.click();
        await settle(page, 600);
      }
    },
  },
  {
    name: "e-recorder-accordion",
    route: "/settings/computer",
    description: "E: open and close two of the Recorder disclosure rows.",
    run: async (page) => {
      const rows = page.locator("main button[aria-expanded]");
      if ((await rows.count()) < 2) throw skip("no disclosure rows");
      await rows.nth(0).click();
      await settle(page, 500);
      await rows.nth(1).click();
      await settle(page, 500);
      await rows.nth(1).click();
      await settle(page, 500);
    },
  },
  {
    name: "e-sign-in",
    route: "/sign",
    description:
      "E: sign-in pane entrance, hover and press a provider button, an invalid email's message.",
    setup: async (page) => {
      await page.route("**/api/me", (r) =>
        r.fulfill({
          status: 401,
          contentType: "application/json",
          body: '{"error":"signed out"}',
        }),
      );
      await page.route("**/api/capabilities", async (r) => {
        const res = await r.fetch();
        const body = await res.json().catch(() => ({}));
        await r.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ...body,
            authProviders: ["google", "microsoft"],
            ssoConfigured: true,
            ssoRequired: false,
          }),
        });
      });
      // `setup` runs after the first load, so load again now that the session reads as signed out.
      await page.goto(`${new URL(page.url()).origin}/sign`, {
        waitUntil: "load",
      });
      await settle(page, 1500);
    },
    run: async (page) => {
      const b = await first(page, "provider button", (p) =>
        p.getByRole("button", { name: /continue with google/i }),
      );
      const box = await b.boundingBox();
      if (!box) throw skip("button has no box");
      await page.mouse.move(box.x - 30, box.y + box.height / 2);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
        steps: 8,
      });
      await settle(page, 300);
      await page.mouse.down();
      await settle(page, 180);
      await page.mouse.move(box.x + box.width + 80, box.y - 60, { steps: 4 });
      await page.mouse.up();
      await settle(page, 300);
      await page.getByPlaceholder("you@company.com").fill("hollis");
      await page.getByRole("button", { name: /company account/i }).click();
      await settle(page, 900);
    },
  },
  {
    name: "e-onboarding-steps",
    route: "/onboarding?step=welcome",
    description:
      "E: onboarding Welcome, toggle the glass switch, Continue to the name step, Back.",
    setup: async (page) => {
      await page.route("**/api/me", async (r) => {
        if (r.request().method() !== "GET") return r.fallback();
        const res = await r.fetch();
        const body = await res.json();
        body.user.onboarding = { step: 0, completedAt: null };
        body.user.needsName = true;
        body.user.name = null;
        await r.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(body),
        });
      });
      await page.route("**/api/me/onboarding", (r) =>
        r.fulfill({
          status: 200,
          contentType: "application/json",
          body: '{"ok":true}',
        }),
      );
      await page.goto(`${new URL(page.url()).origin}/onboarding?step=welcome`, {
        waitUntil: "load",
      });
      await settle(page, 1800);
    },
    run: async (page) => {
      const s = page.getByRole("switch").first();
      if (await s.count()) {
        await s.click();
        await settle(page, 600);
        await s.click();
        await settle(page, 400);
      }
      const next = await first(page, "Continue", (p) =>
        p.getByRole("button", { name: /^(continue|get started)$/i }),
      );
      await next.click();
      await settle(page, 800);
      const back = page.getByRole("button", { name: /^back$/i }).first();
      if (await back.count()) {
        await back.click();
        await settle(page, 700);
      }
    },
  },
  // ── Area A (foundation & shell) scenarios, appended ──────────────────────────────────────────
  {
    name: "a-settings-dialog",
    route: "/settings",
    description:
      "A: open the Name row's dialog (ui/dialog as a liquid float), type, close with Escape.",
    run: async (page) => {
      const t = await first(page, "Name row", (p) =>
        p.locator("main").getByRole("button", { name: /^name/i }),
      );
      await t.click();
      await page
        .getByRole("dialog")
        .first()
        .waitFor({ timeout: 2000 })
        .catch(() => {
          throw skip("no dialog opened");
        });
      await settle(page, 600);
      await page.keyboard.press("Escape");
      await settle(page, 600);
    },
  },
  {
    name: "a-toast",
    route: "/settings",
    description:
      "A: raise two toasts through the app's own manager (dev module), let them stack, dismiss.",
    run: async (page) => {
      const raised = await page.evaluate(async () => {
        try {
          const mod = await import(
            /* @vite-ignore */ `${location.origin}/src/components/ui/toast.tsx`
          );
          mod.toast.add({ title: "Skill saved", type: "success" });
          setTimeout(
            () =>
              mod.toast.add({
                title: "Couldn't reach the server",
                description: "Check the connection and try again.",
                type: "error",
              }),
            450,
          );
          setTimeout(() => mod.toast.close(), 1700);
          return true;
        } catch {
          return false;
        }
      });
      if (!raised) throw skip("toast module not reachable (not a dev server)");
      await settle(page, 2400);
    },
  },
  {
    name: "a-tab-bar",
    route: "/bots",
    description:
      "A: phone tab bar — press through Routines, Connections and back to Bots.",
    viewport: "mobile",
    run: async (page) => {
      const bar = await first(page, "mobile tab bar", (p) =>
        p.locator('[data-slot="mobile-tab-bar"]'),
      );
      for (const name of ["Routines", "Connections", "Bots"]) {
        await bar.getByRole("link", { name }).click();
        await settle(page, 550);
      }
    },
  },
  {
    name: "a-mobile-scroll",
    route: "/settings",
    description:
      "A: scroll a settings page on a phone, so the sticky page bar frosts over and shows the title.",
    viewport: "mobile",
    run: async (page) => {
      const vp = page.viewportSize();
      await page.mouse.move(vp.width / 2, vp.height / 2);
      for (let i = 0; i < 10; i++) {
        await page.mouse.wheel(0, 140);
        await page.waitForTimeout(50);
      }
      await settle(page, 300);
      for (let i = 0; i < 10; i++) {
        await page.mouse.wheel(0, -140);
        await page.waitForTimeout(50);
      }
      await settle(page, 300);
    },
  },
  {
    name: "a-detail-drawer",
    route: "/",
    description:
      "A: open a conversation from the sidebar, open and close its side drawer (layout/detail-panel).",
    viewport: "desktop",
    run: async (page) => {
      const row = await first(page, "sidebar conversation", (p) =>
        p.locator(
          '[data-slot="sidebar"] a[href^="/channel/"]:not([href$="/new"])',
        ),
      );
      await row.click();
      await settle(page, 900);
      const t = await first(
        page,
        "drawer trigger",
        (p) => p.getByRole("button", { name: /computer|screen/i }),
        (p) =>
          p.getByRole("button", { name: /this conversation's bot|settings/i }),
      );
      await t.click();
      await settle(page, 700);
      await t.click();
      await settle(page, 600);
    },
  },
  {
    name: "a-sidebar-hover",
    route: "/",
    description:
      "A: move the pointer down the sidebar's conversation rows and nav, then press one.",
    viewport: "desktop",
    run: async (page) => {
      const rows = page.locator(
        '[data-slot="sidebar"] a[href^="/channel/"], [data-slot="sidebar"] a[href="/bots"], [data-slot="sidebar"] a[href="/routines"]',
      );
      const n = Math.min(await rows.count(), 8);
      if (!n) throw skip("no sidebar rows");
      for (let i = 0; i < n; i++) {
        await rows.nth(i).hover();
        await page.waitForTimeout(90);
      }
      await rows.nth(n - 1).click();
      await settle(page, 500);
    },
  },
  ...LAB_SCENARIOS,
  // The same lab scenarios with none of the kit's WebGL elements mounted (`?kit=none`): what our
  // own CSS primitives cost by themselves. The plain names above run beside the kit's glass.
  ...[
    "lab-button-press",
    "lab-card-sheen",
    "lab-dialog",
    "lab-menu-popover",
    "lab-tabs",
    "lab-switch-checkbox",
    "lab-toast",
    "lab-scroll",
    "lab-row-menu-mobile",
  ].map((name): Scenario => {
    const base = LAB_SCENARIOS.find((scenario) => scenario.name === name);
    if (!base) throw new Error(`no lab scenario ${name}`);
    return {
      ...base,
      name: `${name}-css`,
      route: "/liquid-lab.html?kit=none",
      description: `${base.description} (no kit glass on the page)`,
    };
  }),
  // One kit element at a time beside a CSS dialog: which of them makes a dialog stutter.
  ...["primary", "tabs", "controls"].map((kit): Scenario => {
    const base = LAB_SCENARIOS.find(
      (scenario) => scenario.name === "lab-dialog",
    );
    if (!base) throw new Error("no lab-dialog");
    return {
      ...base,
      name: `lab-dialog-kit-${kit}`,
      route: `/liquid-lab.html?kit=${kit}`,
      description: `Lab: ui/dialog open and close with only the kit's ${kit} mounted.`,
    };
  }),
];

// Injected before any page script. FPS from rAF deltas, long tasks, CLS (no recent input).
function instrumentation() {
  const w = window as unknown as Record<string, unknown>;
  const s = {
    on: false,
    deltas: [] as number[],
    last: 0,
    lt: [] as number[],
    cls: 0,
    t0: 0,
    t1: 0,
  };
  const loop = (t: number) => {
    if (s.on) {
      if (s.last) s.deltas.push(t - s.last);
      s.last = t;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  try {
    new PerformanceObserver((l) => {
      if (s.on) for (const e of l.getEntries()) s.lt.push(e.duration);
    }).observe({ type: "longtask", buffered: false });
  } catch {}
  try {
    new PerformanceObserver((l) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if (s.on)
        for (const e of l.getEntries() as any[])
          if (!e.hadRecentInput) s.cls += e.value;
    }).observe({ type: "layout-shift", buffered: false });
  } catch {}
  w.__liquidMotion = {
    start() {
      Object.assign(s, {
        on: true,
        deltas: [],
        last: 0,
        lt: [],
        cls: 0,
        t0: performance.now(),
      });
    },
    stop() {
      s.on = false;
      s.t1 = performance.now();
      return {
        deltas: s.deltas,
        longTasks: s.lt,
        cls: s.cls,
        durationMs: s.t1 - s.t0,
      };
    },
  };
}

function summarise(raw: {
  deltas: number[];
  longTasks: number[];
  cls: number;
  durationMs: number;
}) {
  const fps = raw.deltas
    .filter((d) => d > 0)
    .map((d) => 1000 / d)
    .sort((a, b) => a - b);
  const q = (p: number) =>
    fps.length ? fps[Math.min(fps.length - 1, Math.floor(p * fps.length))] : 0;
  const r1 = (n: number) => Math.round(n * 10) / 10;
  return {
    fps: {
      median: r1(q(0.5)),
      p5: r1(q(0.05)),
      min: r1(fps[0] ?? 0),
      frames: fps.length,
    },
    longTasks: {
      count: raw.longTasks.length,
      maxMs: Math.round(Math.max(0, ...raw.longTasks)),
    },
    cls: Math.round(raw.cls * 10000) / 10000,
    durationMs: Math.round(raw.durationMs),
  };
}

function extractFrames(
  video: string,
  dir: string,
  n: number,
  fromSec: number,
  toSec: number,
) {
  mkdirSync(dir, { recursive: true });
  const span = Math.max(0.1, toSec - fromSec);
  for (let i = 0; i < n; i++) {
    const t = fromSec + (span * i) / Math.max(1, n - 1);
    try {
      execFileSync(
        "ffmpeg",
        [
          "-v",
          "error",
          "-y",
          "-ss",
          t.toFixed(3),
          "-i",
          video,
          "-frames:v",
          "1",
          join(dir, `${String(i).padStart(3, "0")}-${t.toFixed(2)}s.png`),
        ],
        { stdio: "ignore" },
      );
    } catch {}
  }
}

function table(rows: Record<string, unknown>[]) {
  const line = (r: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const m = r as any;
    return [
      String(m.scenario).padEnd(20),
      String(m.status ?? "")
        .slice(0, 34)
        .padEnd(34),
      String(m.fps?.median ?? "").padStart(6),
      String(m.fps?.p5 ?? "").padStart(6),
      String(m.longTasks?.count ?? "").padStart(4),
      String(m.longTasks?.maxMs ?? "").padStart(6),
      String(m.cls ?? "").padStart(7),
      String(m.durationMs ?? "").padStart(6),
      String(m.consoleErrors ?? "").padStart(4),
    ].join(" ");
  };
  console.log(
    [
      "scenario".padEnd(20),
      "status".padEnd(34),
      "fps50".padStart(6),
      "fps5".padStart(6),
      "LT".padStart(4),
      "LTmax".padStart(6),
      "CLS".padStart(7),
      "ms".padStart(6),
      "err".padStart(4),
    ].join(" "),
  );
  for (const r of rows) console.log(line(r));
}

function loadMetrics(p: string): Record<string, unknown>[] {
  if (p.endsWith(".json")) {
    const j = JSON.parse(readFileSync(p, "utf8"));
    return Array.isArray(j) ? j : [j];
  }
  const sum = join(p, "_summary.json");
  if (existsSync(sum)) return JSON.parse(readFileSync(sum, "utf8"));
  return readdirSync(p)
    .filter((d) => existsSync(join(p, d, "metrics.json")))
    .map((d) => JSON.parse(readFileSync(join(p, d, "metrics.json"), "utf8")));
}

// ── main ───────────────────────────────────────────────────────────────────────────────────────
const { flags, positional } = parseArgs(process.argv.slice(2));

// An area's own scenarios, kept in a file of its own so areas do not all append to the list above:
//   --scenarios-file tools/liquid/scenarios-chat.ts   (default export: Scenario[])
if (flags["scenarios-file"]) {
  const extra = await import(
    new URL(String(flags["scenarios-file"]), `file://${process.cwd()}/`).href
  );
  SCENARIOS.push(...(extra.default as Scenario[]));
}

if (flags.list) {
  for (const s of SCENARIOS)
    console.log(
      `${s.name.padEnd(20)} ${s.route.padEnd(16)} ${s.viewport ?? "any".padEnd(7)} ${s.description}`,
    );
  process.exit(0);
}
if (flags.compare) {
  const [a, b] = [String(flags.compare), positional[0]];
  if (!b) throw new Error("--compare A B");
  console.log(`A = ${a}`);
  table(loadMetrics(a));
  console.log(`\nB = ${b}`);
  table(loadMetrics(b));
  process.exit(0);
}

const BASE = String(flags.base ?? "http://127.0.0.1:4310").replace(/\/$/, "");
const OUT = String(flags.out ?? "/tmp/liquid-motion");
const want = String(flags.scenario ?? "all");
const reduced = !!flags["reduced-motion"];
const theme = String(flags.theme ?? "light");
const nFrames = Number(flags["fps-frames"] ?? 12);
const list =
  want === "all"
    ? SCENARIOS
    : SCENARIOS.filter((s) => want.split(",").includes(s.name));
if (!list.length) throw new Error(`unknown scenario "${want}" — try --list`);

const t0 = Date.now();
await ensureSignedIn(BASE);
const browser = await chromium.launch({ executablePath: CHROME });
const results: Record<string, unknown>[] = [];

for (const sc of list) {
  const vpName = String(flags.viewport ?? sc.viewport ?? "desktop");
  const size = VIEWPORTS[vpName];
  const route = String(flags.route ?? sc.route);
  const dir = join(OUT, sc.name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const metrics: Record<string, unknown> = {
    scenario: sc.name,
    route,
    viewport: vpName,
    theme,
    reducedMotion: reduced,
  };
  const ctx = await browser.newContext({
    viewport: size,
    deviceScaleFactor: 1,
    colorScheme: theme,
    reducedMotion: reduced ? "reduce" : "no-preference",
    hasTouch: vpName === "mobile",
    recordVideo: { dir, size },
  });
  await ctx.addInitScript((t: string) => {
    try {
      localStorage.setItem("openbot-theme", t);
    } catch {}
  }, theme);
  await ctx.addInitScript(instrumentation);
  if (flags.trace)
    await ctx.tracing.start({ screenshots: true, snapshots: true });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on(
    "console",
    (m: Page) =>
      m.type() === "error" &&
      errors.push(`${m.text()} ${m.location()?.url ?? ""}`.trim()),
  );
  page.on("pageerror", (e: Error) => errors.push(`pageerror: ${e.message}`));
  const pageStart = Date.now();
  let winFrom = 0;
  let winTo = 0;
  try {
    await page.goto(BASE + route, { waitUntil: "load", timeout: 30000 });
    await waitForApp(page);
    await page.waitForTimeout(800);
    if (sc.setup) await sc.setup(page);
    let stopFrames = () => {};
    const shots: Promise<void>[] = [];
    if (flags.frames) {
      // Frame-sequence mode: screenshot as fast as possible (~33ms target) during run().
      mkdirSync(join(dir, "frames"), { recursive: true });
      let on = true;
      let i = 0;
      stopFrames = () => {
        on = false;
      };
      shots.push(
        (async () => {
          while (on) {
            const t = Date.now();
            await page
              .screenshot({
                path: join(
                  dir,
                  "frames",
                  `${String(i++).padStart(4, "0")}.png`,
                ),
              })
              .catch(() => {});
            await new Promise((r) =>
              setTimeout(r, Math.max(0, 33 - (Date.now() - t))),
            );
          }
        })(),
      );
    }
    winFrom = (Date.now() - pageStart) / 1000;
    await page.evaluate(() =>
      (
        window as unknown as { __liquidMotion: { start(): void } }
      ).__liquidMotion.start(),
    );
    await sc.run(page);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw = await page.evaluate(() =>
      (window as any).__liquidMotion.stop(),
    );
    winTo = (Date.now() - pageStart) / 1000;
    stopFrames();
    await Promise.all(shots);
    Object.assign(metrics, { status: "ok", ...summarise(raw) });
  } catch (e) {
    const msg = String((e as Error).message).split("\n")[0];
    metrics.status = e instanceof Skip ? `skipped: ${msg}` : `error: ${msg}`;
  }
  metrics.finalPath = new URL(page.url()).pathname;
  metrics.consoleErrors = errors.length;
  if (errors.length)
    metrics.consoleErrorSamples = errors
      .slice(0, 3)
      .map((s) => s.slice(0, 300));
  if (flags.trace) await ctx.tracing.stop({ path: join(dir, "trace.zip") });
  const video = page.video();
  await ctx.close();
  const vpath = video ? await video.path().catch(() => null) : null;
  if (vpath && existsSync(vpath)) {
    renameSync(vpath, join(dir, "video.webm"));
    metrics.video = join(dir, "video.webm");
    // The recording starts with the context, so window offsets line up (±1 frame).
    if (!flags.frames && metrics.status === "ok")
      extractFrames(
        join(dir, "video.webm"),
        join(dir, "frames"),
        nFrames,
        winFrom,
        winTo,
      );
  }
  writeFileSync(join(dir, "metrics.json"), JSON.stringify(metrics, null, 2));
  results.push(metrics);
  console.log(`${sc.name}: ${metrics.status}`);
}

await browser.close();
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "_summary.json"), JSON.stringify(results, null, 2));
console.log("");
table(results);
console.log(`\nelapsed ${((Date.now() - t0) / 1000).toFixed(1)}s → ${OUT}`);
