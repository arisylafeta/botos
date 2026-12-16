// biome-ignore-all lint/suspicious/noExplicitAny: preview-only dev tooling around Playwright and untyped API JSON
// biome-ignore-all lint/style/noNonNullAssertion: preview-only dev tooling
// Shared helpers for tools/liquid/shoot.ts and tools/liquid/motion.ts.
//
// - playwright-core comes from the repo's own node_modules (createRequire on the repo package.json),
//   so nothing is downloaded. Chromium is the already-installed headless shell.
// - recordVideo needs Playwright's private ffmpeg build. We point PLAYWRIGHT_BROWSERS_PATH at a
//   scratch folder in the OS temp dir that symlinks the installed headless shell and the system
//   /usr/bin/ffmpeg, so video works without `playwright install ffmpeg`.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const ROUTES_DIR = join(REPO, "app/src/routes");

const PW_CACHE = join(homedir(), ".cache/ms-playwright");
const SHELL_DIR = "chromium_headless_shell-1248";
const FFMPEG_DIR = "ffmpeg-1011";
const SCRATCH = join(tmpdir(), "liquid-pw");

function prepareBrowsersPath() {
  mkdirSync(join(SCRATCH, FFMPEG_DIR), { recursive: true });
  const shell = join(SCRATCH, SHELL_DIR);
  if (!existsSync(shell)) symlinkSync(join(PW_CACHE, SHELL_DIR), shell);
  const ff = join(SCRATCH, FFMPEG_DIR, "ffmpeg-linux");
  if (!existsSync(ff) && existsSync("/usr/bin/ffmpeg"))
    symlinkSync("/usr/bin/ffmpeg", ff);
  process.env.PLAYWRIGHT_BROWSERS_PATH = SCRATCH;
}
prepareBrowsersPath();

const require = createRequire(join(REPO, "package.json"));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const { chromium } = require("playwright-core") as any;
export const CHROME = join(
  PW_CACHE,
  SHELL_DIR,
  "chrome-headless-shell-linux64/chrome-headless-shell",
);

export const VIEWPORTS: Record<string, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

/** Minimal `--flag value` / `--flag` parser. Repeated flags keep the last value. */
export function parseArgs(argv: string[]) {
  const out: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const [k, inline] = a.slice(2).split("=", 2);
    if (inline !== undefined) out[k] = inline;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--"))
      out[k] = argv[++i];
    else out[k] = true;
  }
  return { flags: out, positional };
}

/** Make sure onboarding is finished so routes do not bounce to /onboarding. Single-user mode
 *  makes every loopback request an admin, so this is all "signing in" amounts to. */
export async function ensureSignedIn(base: string) {
  const me = await fetch(`${base}/api/me`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  if (!me?.user)
    throw new Error(`GET ${base}/api/me failed — is the preview running?`);
  if (!me.user.onboarding?.completedAt) {
    const r = await fetch(`${base}/api/me/onboarding`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ completed: true }),
    });
    console.log(`onboarding completed -> ${r.status}`);
  }
  return me.user as { email: string; role: string };
}

export function walkRoutes(dir = ROUTES_DIR): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory()
      ? walkRoutes(p)
      : p.endsWith(".tsx")
        ? [p]
        : [];
  });
}

/** TanStack file route → URL template (params left as `$name`). Null for pure layouts. */
export function toTemplate(file: string): string | null {
  const rel = relative(ROUTES_DIR, file).replace(/\.tsx$/, "");
  if (rel === "__root" || rel === "_authed") return null;
  const segs = rel
    .split("/")
    .flatMap((s) => s.split("."))
    .filter((s) => s !== "index" && s !== "route")
    .filter((s) => !(s.startsWith("_") && s !== "_"))
    .map((s) => s.replace(/_$/, ""));
  return `/${segs.join("/")}`;
}

/** Layout files whose URL duplicates a real page. */
export const LAYOUT_FILES = new Set([
  "_authed/_app.tsx",
  "_authed/settings/_personal.tsx",
  "_authed/settings/route.tsx",
  "_authed/admin/route.tsx",
]);

export async function pool<T>(
  items: T[],
  n: number,
  fn: (item: T) => Promise<void>,
) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

/** Wait until the SPA has drawn something real (Vite dev loads route chunks after `load`). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function waitForApp(page: any, timeout = 10000) {
  await page
    .waitForFunction(
      () => {
        const root = document.getElementById("root") ?? document.body;
        const text = (root.innerText || "").trim().length > 0;
        const shell = document.querySelector(
          "main, [data-sidebar], [role=dialog], form, h1",
        );
        return text && !!shell && !document.querySelector('[aria-busy="true"]');
      },
      undefined,
      { timeout, polling: 100 },
    )
    .catch(() => {});
  await page.evaluate(() => document.fonts.ready).catch(() => {});
}

/** First visible match among candidate locators, polling up to `timeout` ms; null if none. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function firstVisible(
  page: any,
  cands: ((p: any) => any)[],
  timeout = 2000,
) {
  const end = Date.now() + timeout;
  do {
    for (const c of cands) {
      const loc = c(page).first();
      if (await loc.isVisible().catch(() => false)) return loc;
    }
    await page.waitForTimeout(100);
  } while (Date.now() < end);
  return null;
}
