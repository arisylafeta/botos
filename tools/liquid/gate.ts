// biome-ignore-all lint/suspicious/noExplicitAny: preview-only dev tooling around Playwright
// biome-ignore-all lint/style/noNonNullAssertion: preview-only dev tooling
/**
 * The dark-mode gate, measured: text contrast from rendered pixels, and focus rings by keyboard.
 *
 *   bun tools/liquid/gate.ts --base http://127.0.0.1:4419 --out /tmp/gate \
 *     --paths /,/bots,/settings [--report <shoot _report.json>] \
 *     [--themes light,dark] [--viewports desktop,mobile] [--tabs 14] [--no-focus] [--no-contrast]
 *
 * Contrast: every visible text node in the page (or the open dialog) is measured against the pixels
 * actually drawn behind it, so glass, washes and scrims count. The page is screenshotted twice, with
 * and without its text; the background is the mean of the box without text and the foreground is
 * the pixel that moved furthest from it (a glyph's core). WCAG AA: 4.5:1, or 3:1 for large text
 * (24px, or 18.66px bold). Disabled controls and text hidden from sight are not counted.
 *
 * Focus: Tab is pressed N times from the top of the page. For each stop the focused element must
 * show a ring: an outline or a box-shadow that it did not have before focus, or pixels that change
 * around its edge. Each stop's ring is also measured against its surroundings (3:1 wanted). One
 * screenshot per route shows the last few stops' rings (`focus-<slug>--<viewport>--<theme>.png`).
 *
 * Output: `<out>/gate.json` (every sample) and `<out>/gate.md` (one row per route and theme: samples,
 * lowest and median ratio, failures; focus stops and stops without a ring). PNGs are decoded with
 * ImageMagick's `convert` (the repo has no PNG library).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CHROME,
  chromium,
  ensureSignedIn,
  parseArgs,
  pool,
  VIEWPORTS,
  waitForApp,
} from "./lib";

const { flags } = parseArgs(process.argv.slice(2));
const base = String(flags.base ?? "").replace(/\/$/, "");
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) {
  console.error("gate: --base must be a loopback preview");
  process.exit(2);
}
const out = String(flags.out ?? "/tmp/liquid-gate");
mkdirSync(out, { recursive: true });
const themes = String(flags.themes ?? "light,dark").split(",");
const viewports = String(flags.viewports ?? "desktop,mobile").split(",");
const tabs = Number(flags.tabs ?? 14);
let paths: string[] = flags.paths ? String(flags.paths).split(",") : [];
if (flags.report) {
  const report = JSON.parse(readFileSync(String(flags.report), "utf8"));
  const shots: any[] = report.shots ?? report;
  paths = [
    ...new Set([
      ...paths,
      ...shots.filter((s) => s.status === "ok" && !s.state).map((s) => s.path),
    ]),
  ];
}
if (!paths.length) {
  console.error("gate: give --paths or --report");
  process.exit(2);
}
const slug = (p: string) =>
  p
    .replace(/^\//, "")
    .replace(/[/?=&]/g, "__")
    .replace(/[^\w.-]/g, "_") || "home";

async function decode(png: Uint8Array) {
  const proc = Bun.spawn(["convert", "png:-", "-depth", "8", "rgba:-"], {
    stdin: "pipe",
    stdout: "pipe",
  });
  proc.stdin.write(png);
  proc.stdin.end();
  return new Uint8Array(await new Response(proc.stdout).arrayBuffer());
}
const lin = (c: number) => {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const lum = (r: number, g: number, b: number) =>
  0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a: number, b: number) =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const round = (n: number) => Math.round(n * 100) / 100;

type Sample = {
  path: string;
  theme: string;
  viewport: string;
  text: string;
  size: number;
  weight: number;
  ratio: number;
  need: number;
  fg: string;
  bg: string;
};
type Stop = {
  path: string;
  theme: string;
  viewport: string;
  index: number;
  what: string;
  ring: boolean;
  ringRatio: number | null;
};
const samples: Sample[] = [];
const stops: Stop[] = [];
const errors: string[] = [];

async function contrast(page: any, job: Job, width: number) {
  const items: any[] = await page.evaluate(() => {
    const scope =
      document.querySelector('[role="dialog"],[role="alertdialog"]') ??
      document.body;
    const seen = new Map<string, number>();
    const found: any[] = [];
    let i = 0;
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const text = node.textContent?.trim() ?? "";
      if (text.length < 2) continue;
      const el = node.parentElement!;
      const cs = getComputedStyle(el);
      if (
        cs.visibility === "hidden" ||
        cs.display === "none" ||
        Number(cs.opacity) === 0
      )
        continue;
      // Text kept for screen readers only is not drawn.
      if (el.closest(".sr-only,[aria-hidden=true]")) continue;
      if (el.closest(":disabled,[aria-disabled=true],[data-disabled]"))
        continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (
        box.width < 4 ||
        box.height < 4 ||
        box.top < 0 ||
        box.bottom > innerHeight ||
        box.left < 0 ||
        box.right > innerWidth
      )
        continue;
      // Covered by something else (a sticky bar, a float): not what the eye reads there.
      const top = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      if (top && !(el.contains(top) || top.contains(el))) continue;
      // At most four samples of one style per page keeps the run short and the table readable.
      const key = `${cs.color}|${cs.fontSize}|${cs.fontWeight}`;
      const n = seen.get(key) ?? 0;
      if (n >= 4) continue;
      seen.set(key, n + 1);
      el.setAttribute("data-gate", String(i++));
      found.push({
        text: text.slice(0, 48),
        size: Number.parseFloat(cs.fontSize),
        weight: Number(cs.fontWeight),
        x: Math.round(box.left),
        y: Math.round(box.top),
        w: Math.max(2, Math.round(box.width)),
        h: Math.max(2, Math.round(box.height)),
      });
    }
    return found;
  });
  const withText = await decode(await page.screenshot());
  const style = await page.addStyleTag({
    content:
      "[data-gate],[data-gate]::placeholder{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important}",
  });
  await page.waitForTimeout(120);
  const noText = await decode(await page.screenshot());
  await style.evaluate((node: Element) => node.remove());
  for (const it of items) {
    let br = 0;
    let bg = 0;
    let bb = 0;
    let n = 0;
    let best = -1;
    let fr = 0;
    let fg = 0;
    let fb = 0;
    for (let y = it.y; y < it.y + it.h; y++)
      for (let x = it.x; x < it.x + it.w; x++) {
        const i = (y * width + x) * 4;
        if (i < 0 || i + 2 >= noText.length) continue;
        br += noText[i];
        bg += noText[i + 1];
        bb += noText[i + 2];
        n++;
        const d =
          Math.abs(withText[i] - noText[i]) +
          Math.abs(withText[i + 1] - noText[i + 1]) +
          Math.abs(withText[i + 2] - noText[i + 2]);
        if (d > best) {
          best = d;
          fr = withText[i];
          fg = withText[i + 1];
          fb = withText[i + 2];
        }
      }
    if (!n || best < 12) continue;
    br /= n;
    bg /= n;
    bb /= n;
    const large = it.size >= 24 || (it.size >= 18.66 && it.weight >= 700);
    samples.push({
      path: job.path,
      theme: job.theme,
      viewport: job.viewport,
      text: it.text,
      size: it.size,
      weight: it.weight,
      ratio: round(ratio(lum(fr, fg, fb), lum(br, bg, bb))),
      need: large ? 3 : 4.5,
      fg: `rgb(${fr},${fg},${fb})`,
      bg: `rgb(${Math.round(br)},${Math.round(bg)},${Math.round(bb)})`,
    });
  }
}

async function focus(page: any, job: Job, width: number) {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  const height = VIEWPORTS[job.viewport].height;
  for (let index = 1; index <= tabs; index++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(140);
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const name =
        el.getAttribute("aria-label") ??
        el.textContent?.trim().slice(0, 32) ??
        "";
      return {
        what: `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[${el.getAttribute("role")}]` : ""} "${name}"`,
        styled:
          (cs.outlineStyle !== "none" &&
            Number.parseFloat(cs.outlineWidth) > 0) ||
          cs.boxShadow !== "none",
        x: r.left,
        y: r.top,
        w: r.width,
        h: r.height,
      };
    });
    if (!info) continue;
    // Pixels: the same frame with the element blurred, compared on a band around its edge.
    const focused = await decode(await page.screenshot());
    await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      el.setAttribute("data-gate-focus", "1");
      el.blur();
    });
    await page.waitForTimeout(140);
    const blurred = await decode(await page.screenshot());
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("[data-gate-focus]");
      el?.removeAttribute("data-gate-focus");
      el?.focus({ preventScroll: true });
    });
    const pad = 6;
    const x0 = Math.max(0, Math.floor(info.x - pad));
    const y0 = Math.max(0, Math.floor(info.y - pad));
    const x1 = Math.min(width - 1, Math.ceil(info.x + info.w + pad));
    const y1 = Math.min(height - 1, Math.ceil(info.y + info.h + pad));
    let changed = 0;
    let bestRatio = 1;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const inner =
          x > info.x + pad &&
          x < info.x + info.w - pad &&
          y > info.y + pad &&
          y < info.y + info.h - pad;
        if (inner) continue;
        const i = (y * width + x) * 4;
        const d =
          Math.abs(focused[i] - blurred[i]) +
          Math.abs(focused[i + 1] - blurred[i + 1]) +
          Math.abs(focused[i + 2] - blurred[i + 2]);
        if (d < 24) continue;
        changed++;
        const r = ratio(
          lum(focused[i], focused[i + 1], focused[i + 2]),
          lum(blurred[i], blurred[i + 1], blurred[i + 2]),
        );
        if (r > bestRatio) bestRatio = r;
      }
    const onScreen =
      info.w > 0 && info.h > 0 && info.y < height && info.y + info.h > 0;
    stops.push({
      path: job.path,
      theme: job.theme,
      viewport: job.viewport,
      index,
      what: info.what,
      ring: !onScreen ? info.styled : changed >= 12,
      ringRatio: changed >= 12 ? round(bestRatio) : null,
    });
    if (index === Math.min(tabs, 6))
      await page.screenshot({
        path: join(
          out,
          `focus-${slug(job.path)}--${job.viewport}--${job.theme}.png`,
        ),
      });
  }
}

type Job = { path: string; theme: string; viewport: string };
await ensureSignedIn(base);
const browser = await chromium.launch({ executablePath: CHROME });
const jobs: Job[] = [];
for (const viewport of viewports)
  for (const theme of themes)
    for (const path of paths) jobs.push({ path, theme, viewport });
await pool(jobs, Number(flags.concurrency ?? 2), async (job) => {
  const vp = VIEWPORTS[job.viewport];
  const context = await browser.newContext({
    viewport: vp,
    deviceScaleFactor: 1,
    colorScheme: job.theme,
    reducedMotion: "reduce",
  });
  await context.addInitScript((t: string) => {
    try {
      localStorage.setItem("openbot-theme", t);
    } catch {}
  }, job.theme);
  const page = await context.newPage();
  try {
    await page.goto(base + job.path, { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    await page.waitForTimeout(Number(flags.settle ?? 1500));
    if (flags.contrast !== false && !flags["no-contrast"])
      await contrast(page, job, vp.width);
    if (!flags["no-focus"]) await focus(page, job, vp.width);
  } catch (error) {
    errors.push(
      `${job.path} ${job.viewport} ${job.theme}: ${String(error).slice(0, 160)}`,
    );
  }
  await context.close();
});
await browser.close();

const fails = samples.filter((s) => s.ratio < s.need);
const noRing = stops.filter((s) => !s.ring);
writeFileSync(
  join(out, "gate.json"),
  JSON.stringify({ base, samples, stops, errors }, null, 1),
);
const lines = [
  `# Dark-mode gate, measured (${base})`,
  "",
  `Text samples: ${samples.length}. Under AA: ${fails.length}. Focus stops: ${stops.length}. Stops with no visible ring: ${noRing.length}. Pages that failed to load: ${errors.length}.`,
  "",
  "| Route | Viewport | Theme | Text samples | Lowest | Median | Under AA | Focus stops | No ring | Lowest ring contrast |",
  "|---|---|---|---|---|---|---|---|---|---|",
];
for (const job of jobs) {
  const own = (s: { path: string; theme: string; viewport: string }) =>
    s.path === job.path && s.theme === job.theme && s.viewport === job.viewport;
  const r = samples
    .filter(own)
    .map((s) => s.ratio)
    .sort((a, b) => a - b);
  const st = stops.filter(own);
  const rings = st
    .map((s) => s.ringRatio)
    .filter((v): v is number => v !== null);
  lines.push(
    `| ${job.path} | ${job.viewport} | ${job.theme} | ${r.length} | ${r[0] ?? "—"} | ${r[Math.floor(r.length / 2)] ?? "—"} | ${samples.filter((s) => own(s) && s.ratio < s.need).length} | ${st.length} | ${st.filter((s) => !s.ring).length} | ${rings.length ? Math.min(...rings) : "—"} |`,
  );
}
if (fails.length) {
  lines.push("", "## Text under AA", "");
  for (const f of fails)
    lines.push(
      `- ${f.path} (${f.viewport}, ${f.theme}): "${f.text}" ${f.size}px/${f.weight} — ${f.ratio}:1 (needs ${f.need}), ${f.fg} on ${f.bg}`,
    );
}
if (noRing.length) {
  lines.push("", "## Focus stops with no visible ring", "");
  for (const s of noRing)
    lines.push(
      `- ${s.path} (${s.viewport}, ${s.theme}) stop ${s.index}: ${s.what}`,
    );
}
if (errors.length)
  lines.push("", "## Errors", "", ...errors.map((e) => `- ${e}`));
writeFileSync(join(out, "gate.md"), `${lines.join("\n")}\n`);
console.log(lines.slice(2, 3).join("\n"));
console.log(`gate: wrote ${join(out, "gate.md")}`);
