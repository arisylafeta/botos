#!/usr/bin/env bun
// biome-ignore-all lint/suspicious/noExplicitAny: preview-only dev tooling around Playwright and untyped API JSON
// biome-ignore-all lint/style/noNonNullAssertion: preview-only dev tooling
/**
 * Screenshot OpenBot routes (and interactive states) at desktop/mobile × light/dark.
 *
 *   bun tools/liquid/shoot.ts --base http://127.0.0.1:4411 --out /tmp/shots \
 *     [--routes settings,bots | --routes '^/admin'] [--area A..F] \
 *     [--viewports desktop,mobile] [--themes light,dark] [--states | --no-states] \
 *     [--concurrency 4] [--settle 600] [--motion]
 *
 * Routes come from app/src/routes of the checkout this script lives in (works in worktrees).
 * Dynamic params are filled from live API data; routes with no data are reported as
 * "skipped: no data". States are on by default when --routes or --area is given.
 * Shots run with prefers-reduced-motion: reduce for stable pixels (pass --motion to disable).
 *
 * Output: <out>/<slug>[--<state>]--<viewport>--<theme>.png and <out>/_report.json.
 *
 * ── Adding a state ─────────────────────────────────────────────────────────────────────────────
 * Append to STATES below:
 *   { name: "kebab-name",            // goes into the file name
 *     route: "/settings" | /regex/,   // matched against the route *template* (e.g. /channel/$channelId)
 *     viewports?: ["mobile"],         // optional filter
 *     run: async (page) => { ... } }  // drive the page; throw skip("reason") if a locator is missing
 * The page is already loaded and settled; after run() the tool waits ~400ms and screenshots.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  CHROME,
  chromium,
  ensureSignedIn,
  firstVisible,
  LAYOUT_FILES,
  parseArgs,
  pool,
  ROUTES_DIR,
  toTemplate,
  VIEWPORTS,
  waitForApp,
  walkRoutes,
} from "./lib.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Page = any;

class Skip extends Error {}
const skip = (reason: string) => new Skip(reason);

/** First visible match of any of the given locators, or throw skip(). */
async function first(
  page: Page,
  what: string,
  ...cands: ((p: Page) => Page)[]
) {
  const loc = await firstVisible(page, cands);
  if (loc) return loc;
  throw skip(`no ${what}`);
}

const composer = (page: Page) =>
  first(
    page,
    "composer",
    (p) => p.getByRole("textbox", { name: /message|ask|write|type/i }),
    (p) => p.locator("main textarea"),
    (p) => p.locator("main [contenteditable=true]"),
    (p) => p.locator("textarea"),
  );

export type State = {
  name: string;
  route: string | RegExp;
  viewports?: string[];
  themes?: string[];
  run: (page: Page) => Promise<void>;
};

export const STATES: State[] = [
  {
    name: "composer-text",
    route: /^\/$|^\/channel\/\$channelId$|^\/group\/\$channelId$/,
    run: async (page) => {
      const box = await composer(page);
      await box.click();
      await page.keyboard.type(
        "Summarise last week's support tickets and draft a reply to the angriest one.",
      );
    },
  },
  {
    name: "command-menu",
    route: "/",
    run: async (page) => {
      await page.keyboard.press(
        process.platform === "darwin" ? "Meta+K" : "Control+K",
      );
      await page
        .getByRole("dialog")
        .first()
        .waitFor({ timeout: 1500 })
        .catch(() => {
          throw skip("command menu did not open");
        });
    },
  },
  {
    name: "sidebar-user-menu",
    route: "/",
    viewports: ["desktop"],
    run: async (page) => {
      const btn = await first(
        page,
        "sidebar user menu",
        (p) => p.locator('[data-sidebar="footer"] [aria-haspopup="menu"]'),
        (p) =>
          p.locator('[data-sidebar="sidebar"] [aria-haspopup="menu"]').last(),
      );
      await btn.click();
      await page
        .getByRole("menu")
        .first()
        .waitFor({ timeout: 1500 })
        .catch(() => {
          throw skip("menu did not open");
        });
    },
  },
  {
    name: "mobile-nav-open",
    route: "/",
    viewports: ["mobile"],
    run: async (page) => {
      const btn = await first(
        page,
        "sidebar trigger",
        (p) =>
          p.getByRole("button", {
            name: /show sidebar|toggle sidebar|open menu|menu/i,
          }),
        (p) => p.locator('[data-sidebar="trigger"]'),
      );
      await btn.click();
      await page
        .getByRole("dialog")
        .first()
        .waitFor({ timeout: 1500 })
        .catch(() => {});
    },
  },
  {
    name: "first-dialog",
    route: "/settings",
    run: async (page) => {
      // A settings row (summary + chevron) that opens a dialog: a plain button in main.
      const row = await first(
        page,
        "dialog row",
        (p) => p.locator('main button[aria-haspopup="dialog"]'),
        (p) =>
          p
            .locator("main button:not([aria-haspopup]):not([role])")
            .filter({ hasText: /\S/ }),
      );
      await row.click();
      await page
        .getByRole("dialog")
        .first()
        .waitFor({ timeout: 1500 })
        .catch(() => {
          throw skip("no dialog opened");
        });
    },
  },
  {
    name: "select-open",
    route: /^\/settings$|^\/admin\/proactive$/,
    run: async (page) => {
      const trig = await first(
        page,
        "select/combobox",
        (p) => p.locator("main").getByRole("combobox"),
        (p) => p.locator('main [aria-haspopup="listbox"]'),
        (p) => p.locator('main [aria-haspopup="menu"]'),
      );
      await trig.click();
      await page
        .getByRole(/listbox|menu/ as never)
        .first()
        .waitFor({ timeout: 1000 })
        .catch(() => {});
    },
  },
  {
    name: "channel-finished",
    route: "/channel/$channelId",
    run: async (page) => {
      // Seeded channels just need their history rendered; scroll to the end.
      await page.mouse.wheel(0, 5000);
      await page.waitForTimeout(300);
    },
  },
];

// Route file (relative to app/src/routes) → area, from /root/liquid-ui-work/areas.md.
const AREA_RULES: [string, RegExp][] = [
  ["A", /^(__root|_authed|_authed\/_app)\.tsx$/],
  [
    "B",
    /^_authed\/_app\/(index|bot|approvals|start\.\$startId)\.tsx$|^_authed\/_app\/(channel|group|s)\//,
  ],
  [
    "C",
    /^_authed\/_app\/(agents\/|bots\.|team-bots|responsibilities|reachability)/,
  ],
  ["D", /^_authed\/admin\//],
  [
    "E",
    /^_authed\/settings\/|^sign\.tsx$|^_authed\/(sign-in\/|onboarding|desktop-return)/,
  ],
  [
    "F",
    /^_authed\/_app\/(connections|browser|routines|skills|memory|capabilities)/,
  ],
];
const areaOf = (rel: string) =>
  AREA_RULES.find(([, re]) => re.test(rel))?.[0] ?? "?";

// ── data for dynamic params ─────────────────────────────────────────────────────────────────────
async function getJson(base: string, path: string) {
  try {
    const r = await fetch(base + path);
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function loadParams(base: string) {
  const [
    agents,
    channels,
    plugins,
    routines,
    goals,
    checkIns,
    components,
    policy,
  ] = await Promise.all(
    [
      "/api/agents",
      "/api/channels",
      "/api/plugins",
      "/api/routines",
      "/api/responsibilities",
      "/api/proactive/settings",
      "/api/components",
      "/api/computers/policy",
    ].map((p) => getJson(base, p)),
  );
  const agentList: { id: string }[] = agents?.agents ?? [];
  const chans: Record<string, unknown>[] = channels?.channels ?? [];
  const isGroup = (c: Record<string, unknown>) =>
    c.kind === "group" ||
    c.isGroup === true ||
    c.group === true ||
    c.type === "group" ||
    // The channels list carries no kind: a group is a conversation with more than one Bot.
    (Array.isArray(c.agentIds) && c.agentIds.length > 1);
  const server = plugins?.servers?.[0];
  const rules = policy?.policy?.rules ?? policy?.rules ?? [];
  const p: Record<string, string | undefined> = {
    agentId:
      agentList.find((a) => a.id === "general-assistant")?.id ??
      agentList[0]?.id,
    channelId: (chans.find((c) => !isGroup(c)) ?? chans[0])?.id as
      | string
      | undefined,
    groupChannelId: (chans.find(isGroup) ?? chans[0])?.id as string | undefined,
    slug: plugins?.skills?.[0]?.slug,
    routineId: routines?.routines?.[0]?.id,
    goalId: goals?.responsibilities?.[0]?.id,
    checkInId: checkIns?.settings?.[0]?.id,
    key: server?.id ?? plugins?.catalogue?.[0]?.key,
    tool: server?.tools?.[0]?.name,
    name: components?.components?.[0]?.name,
    index: Array.isArray(rules) && rules.length ? "0" : undefined,
  };
  return p;
}

function fill(
  template: string,
  p: Record<string, string | undefined>,
): string | null {
  let missing = false;
  const out = template.replace(/\$([A-Za-z]*)/g, (_, name: string) => {
    let v: string | undefined;
    if (name === "channelId" && template.startsWith("/group/"))
      v = p.groupChannelId;
    else if (name === "")
      v = undefined; // splat routes are redirects
    else v = p[name];
    if (!v) missing = true;
    return encodeURIComponent(v ?? "");
  });
  return missing ? null : out;
}

// ── main ────────────────────────────────────────────────────────────────────────────────────────
const { flags } = parseArgs(process.argv.slice(2));
const BASE = String(flags.base ?? "http://127.0.0.1:4310").replace(/\/$/, "");
const OUT = String(flags.out ?? "/tmp/liquid-shots");
const viewports = String(flags.viewports ?? "desktop,mobile")
  .split(",")
  .filter((v) => VIEWPORTS[v]);
const themes = String(flags.themes ?? "light,dark").split(",");
const CONC = Number(flags.concurrency ?? 4);
const SETTLE = Number(flags.settle ?? 600);
const filtered = flags.routes !== undefined || flags.area !== undefined;
const withStates = flags["no-states"] ? false : flags.states ? true : filtered;

function routeMatcher(spec: string) {
  const parts = spec
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const isRegex = parts.length === 1 && /[\^$\\|()[\]*+?]/.test(parts[0]);
  if (isRegex) {
    const re = new RegExp(parts[0]);
    return (...xs: string[]) => xs.some((x) => re.test(x));
  }
  return (...xs: string[]) => parts.some((p) => xs.some((x) => x.includes(p)));
}

const t0 = Date.now();
mkdirSync(OUT, { recursive: true });
const user = await ensureSignedIn(BASE);
const params = await loadParams(BASE);

type Job = { template: string; path: string | null; area: string; rel: string };
const seen = new Set<string>();
let jobs: Job[] = [];
for (const file of walkRoutes().sort()) {
  const rel = relative(ROUTES_DIR, file);
  if (LAYOUT_FILES.has(rel)) continue;
  const template = toTemplate(file);
  if (!template || seen.has(template)) continue;
  seen.add(template);
  jobs.push({ template, path: fill(template, params), area: areaOf(rel), rel });
}
if (flags.area) {
  const areas = String(flags.area).toUpperCase().split(",");
  jobs = jobs.filter((j) => areas.includes(j.area));
}
if (typeof flags.routes === "string") {
  const m = routeMatcher(flags.routes);
  jobs = jobs.filter((j) => m(j.template, j.path ?? "", j.rel));
}

const slug = (p: string) =>
  p === "/"
    ? "home"
    : p
        .slice(1)
        .replace(/[/]/g, "__")
        .replace(/[^\w.-]+/g, "_");
const matchesRoute = (s: State, template: string) =>
  typeof s.route === "string" ? s.route === template : s.route.test(template);

type Shot = { job: Job; vp: string; theme: string; state?: State };
const shots: Shot[] = [];
const report: Record<string, unknown>[] = [];
for (const job of jobs) {
  for (const vp of viewports)
    for (const theme of themes) {
      if (!job.path) {
        report.push({
          path: job.template,
          template: job.template,
          area: job.area,
          viewport: vp,
          theme,
          state: null,
          status: "skipped: no data",
        });
        continue;
      }
      shots.push({ job, vp, theme });
      if (withStates)
        for (const s of STATES)
          if (
            matchesRoute(s, job.template) &&
            (!s.viewports || s.viewports.includes(vp)) &&
            (!s.themes || s.themes.includes(theme))
          )
            shots.push({ job, vp, theme, state: s });
    }
}

const browser = await chromium.launch({ executablePath: CHROME });
const contexts = new Map<string, Page>();
for (const vp of viewports)
  for (const theme of themes) {
    const ctx = await browser.newContext({
      viewport: VIEWPORTS[vp],
      deviceScaleFactor: 1,
      colorScheme: theme,
      reducedMotion: flags.motion ? "no-preference" : "reduce",
      hasTouch: vp === "mobile",
    });
    await ctx.addInitScript((t: string) => {
      try {
        localStorage.setItem("openbot-theme", t);
      } catch {}
    }, theme);
    contexts.set(`${vp}/${theme}`, ctx);
  }

await pool(shots, CONC, async ({ job, vp, theme, state }) => {
  const ctx = contexts.get(`${vp}/${theme}`);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on(
    "console",
    (m: Page) =>
      m.type() === "error" &&
      errors.push(`${m.text()} ${m.location()?.url ?? ""}`.trim()),
  );
  page.on("pageerror", (e: Error) => errors.push(`pageerror: ${e.message}`));
  const file = `${slug(job.path!)}${state ? `--${state.name}` : ""}--${vp}--${theme}.png`;
  const entry: Record<string, unknown> = {
    path: job.path,
    template: job.template,
    area: job.area,
    viewport: vp,
    theme,
    state: state?.name ?? null,
  };
  const started = Date.now();
  try {
    const res = await page.goto(BASE + job.path, {
      waitUntil: "load",
      timeout: 30000,
    });
    const status = res && res.status() >= 400 ? `http ${res.status()}` : "ok";
    await waitForApp(page);
    await page.waitForTimeout(SETTLE);
    if (state) {
      await state.run(page);
      await page.waitForTimeout(400);
    }
    // A frame with nothing drawn is not a shot: wait for words on screen, and take the frame again
    // when it comes out as one flat colour (a redirect caught mid-way, or the software renderer
    // dropping a frame under load). A frame that stays empty is reported as blank, never as ok.
    let blank = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      const words = await page
        .waitForFunction(
          () => {
            const scope =
              document.querySelector('[role="dialog"],[role="alertdialog"]') ??
              document.querySelector("main") ??
              document.body;
            const walker = document.createTreeWalker(
              scope,
              NodeFilter.SHOW_TEXT,
            );
            while (walker.nextNode()) {
              const node = walker.currentNode;
              if ((node.textContent ?? "").trim().length < 2) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              const box = range.getBoundingClientRect();
              if (
                box.width > 2 &&
                box.height > 2 &&
                box.bottom > 0 &&
                box.top < innerHeight
              )
                return true;
            }
            return false;
          },
          undefined,
          { timeout: 8000, polling: 200 },
        )
        .then(() => true)
        .catch(() => false);
      const png: Uint8Array = await page.screenshot({ path: join(OUT, file) });
      // One flat colour compresses to a few kilobytes at either size.
      blank = !words || png.byteLength < 9000;
      if (!blank) break;
      await page.waitForTimeout(1500);
    }
    Object.assign(entry, { file, status: blank ? "blank" : status });
  } catch (e) {
    const msg = String((e as Error).message).split("\n")[0];
    entry.status = e instanceof Skip ? `skipped: ${msg}` : `error: ${msg}`;
  }
  entry.finalPath = new URL(page.url()).pathname;
  entry.ms = Date.now() - started;
  entry.consoleErrors = errors.length;
  if (errors.length)
    entry.consoleErrorSamples = errors.slice(0, 3).map((s) => s.slice(0, 300));
  report.push(entry);
  await page.close();
});

await browser.close();
report.sort(
  (a, b) =>
    String(a.path).localeCompare(String(b.path)) ||
    String(a.state).localeCompare(String(b.state)),
);
writeFileSync(join(OUT, "_report.json"), JSON.stringify(report, null, 2));

const by = (pred: (r: Record<string, unknown>) => boolean) =>
  report.filter(pred).length;
const ok = by((r) => r.status === "ok");
const noData = [
  ...new Set(
    report.filter((r) => r.status === "skipped: no data").map((r) => r.path),
  ),
];
const stateSkips = report.filter(
  (r) => String(r.status).startsWith("skipped:") && r.state,
);
const errs = report.filter(
  (r) =>
    String(r.status).startsWith("error") ||
    String(r.status).startsWith("http") ||
    r.status === "blank",
);
const withConsole = by((r) => Number(r.consoleErrors) > 0);
console.log(
  `signed in as ${user.email} (${user.role}); ${jobs.length} routes, ${shots.length} shots → ${OUT}`,
);
console.log(
  `ok ${ok}, errors ${errs.length}, state skips ${stateSkips.length}, shots with console errors ${withConsole}`,
);
if (noData.length) console.log(`skipped (no data): ${noData.join(" ")}`);
const grouped = new Map<string, string[]>();
for (const r of stateSkips) {
  const k = `${r.state} @ ${r.path}: ${r.status}`;
  grouped.set(k, [...(grouped.get(k) ?? []), `${r.viewport}/${r.theme}`]);
}
for (const [k, v] of grouped) console.log(`  state ${k} [${v.join(" ")}]`);
for (const r of errs)
  console.log(
    `  ${r.path} ${r.state ?? ""} ${r.viewport}/${r.theme}: ${r.status}`,
  );
console.log(`elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s`);
