import { z } from "zod";

/*
 * `botos-theme/v1`: a theme pack is one JSON document that names a palette for light and dark, a
 * canvas backdrop, and the small chrome plays (composer rim, Bot accessory). It can be shared and
 * imported, so everything in it is untrusted until it passes this schema.
 *
 * Only the colour values ever reach CSS, and each one must match a narrow grammar (hex, or an
 * `rgb/rgba/hsl/hsla/oklch(...)` holding numbers only). Anything that could close a declaration,
 * open a block, load a resource or smuggle markup is refused outright, so an imported pack can never
 * inject CSS of its own.
 */

export const THEME_PACK_SCHEMA_ID = "botos-theme/v1";

export const BACKDROP_ENGINES = [
  "none",
  "alpine-dither",
  "sunset-peak",
  "amethyst-ridge",
  "koi-ascii",
  "ocean-dither",
  "pixel-ridge",
  "ios-frost",
  "dither",
  "faulty-terminal",
  "dark-veil",
  "ferrofluid",
  "gradient-ascii",
  "ascii-wave",
  "ascii-rain",
  "tokyo-leds",
] as const;
export type BackdropEngine = (typeof BACKDROP_ENGINES)[number];

export const COMPOSER_CHROMES = ["none", "snow-cap", "ascii-lip"] as const;
export const AGENT_ACCESSORIES = ["none", "santa-hat"] as const;

export const TOKEN_KEYS = [
  "background",
  "sidebar",
  "card",
  "foreground",
  "mutedForeground",
  "primary",
  "primaryForeground",
  "ring",
  "border",
  "sidebarAccent",
] as const;
export type ThemeTokenKey = (typeof TOKEN_KEYS)[number];

/* ── Safe CSS colour guard ─────────────────────────────────────────────────────────────────────── */

const FORBIDDEN = [
  ";",
  "{",
  "}",
  "<",
  ">",
  "\\",
  '"',
  "'",
  "url(",
  "@import",
  "expression",
  "/*",
  "*/",
];
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
/** Numbers, percentages, `deg`, `none`, and the separators the modern and legacy syntaxes use. */
const FN_COLOR =
  /^(?:rgba?|hsla?|oklch)\(\s*(?:[0-9.+\-%\s,/]|deg|none)+\s*\)$/i;

/** True only for a colour this compiler is willing to write into a stylesheet. */
export function isSafeCssColor(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const v = value.trim();
  if (v.length === 0 || v.length > 64) return false;
  const lower = v.toLowerCase();
  if (FORBIDDEN.some((bad) => lower.includes(bad))) return false;
  return HEX_COLOR.test(v) || FN_COLOR.test(v);
}

const SafeColor = z.string().trim().refine(isSafeCssColor, {
  message: "Use a hex, rgb(), rgba(), hsl() or oklch() colour",
});

const SafeHex = z
  .string()
  .trim()
  .regex(HEX_COLOR, { message: "Use a hex colour such as #22d3ee" });

/* ── Schema ────────────────────────────────────────────────────────────────────────────────────── */

export const ThemeTokenSetSchema = z.object({
  background: SafeColor,
  sidebar: SafeColor,
  card: SafeColor,
  foreground: SafeColor,
  mutedForeground: SafeColor,
  primary: SafeColor,
  primaryForeground: SafeColor,
  ring: SafeColor,
  border: SafeColor,
  sidebarAccent: SafeColor,
});
export type ThemeTokenSet = z.infer<typeof ThemeTokenSetSchema>;

export const BotOSThemePackSchema = z.object({
  $schema: z.literal(THEME_PACK_SCHEMA_ID),
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, {
    message: "Use lowercase letters, digits and dashes (max 48)",
  }),
  name: z.string().trim().min(1).max(40),
  author: z.string().trim().max(40).optional().default("Custom"),
  description: z.string().trim().min(1).max(120),
  tokens: z.object({
    dark: ThemeTokenSetSchema,
    light: ThemeTokenSetSchema,
  }),
  backdrop: z.object({
    engine: z.enum(BACKDROP_ENGINES),
    intensity: z.number().min(0).max(1).default(0.4),
    speed: z.number().min(0.1).max(2).default(0.7),
    /** Second hue for dual-hue engines (Gradient ASCII, Dark Veil) in dark mode. */
    accentHex: SafeHex.optional(),
    /** The same second hue tuned for light mode; falls back to `accentHex`. */
    accentHexLight: SafeHex.optional(),
  }),
  chrome: z
    .object({
      composer: z.enum(COMPOSER_CHROMES).default("none"),
      agentAccessory: z.enum(AGENT_ACCESSORIES).default("none"),
    })
    .default({ composer: "none", agentAccessory: "none" }),
});

export type BotOSThemePack = z.infer<typeof BotOSThemePackSchema>;
/** What a pack looks like on the way in, before defaults are filled. */
export type BotOSThemePackInput = z.input<typeof BotOSThemePackSchema>;

/* ── Parse / serialize ─────────────────────────────────────────────────────────────────────────── */

export type ParseResult =
  | { ok: true; pack: BotOSThemePack }
  | { ok: false; error: string };

/** Generous for a palette; refuses a pasted novel before JSON.parse has to read it. */
const MAX_JSON_BYTES = 32_000;

export function parseThemePackJson(raw: string): ParseResult {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, error: "Paste a theme pack's JSON first." };
  }
  if (raw.length > MAX_JSON_BYTES) {
    return { ok: false, error: "That file is too large to be a theme pack." };
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, error: "That isn't valid JSON." };
  }
  return validateThemePack(data);
}

export function validateThemePack(data: unknown): ParseResult {
  const result = BotOSThemePackSchema.safeParse(data);
  if (result.success) return { ok: true, pack: result.data };
  const issue = result.error.issues[0];
  const path = issue?.path.length ? `${issue.path.join(".")}: ` : "";
  return {
    ok: false,
    error: `${path}${issue?.message ?? "Not a botos-theme/v1 pack."}`,
  };
}

export function serializeThemePack(pack: BotOSThemePack): string {
  const ordered: BotOSThemePack = {
    $schema: THEME_PACK_SCHEMA_ID,
    id: pack.id,
    name: pack.name,
    author: pack.author,
    description: pack.description,
    tokens: pack.tokens,
    backdrop: pack.backdrop,
    chrome: pack.chrome,
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/* ── CSS compiler ──────────────────────────────────────────────────────────────────────────────── */

function declarations(t: ThemeTokenSet, mode: "light" | "dark"): string {
  const hover =
    mode === "dark"
      ? "color-mix(in srgb, var(--foreground) 6%, transparent)"
      : "color-mix(in srgb, var(--foreground) 5%, transparent)";
  const pressed =
    mode === "dark"
      ? "color-mix(in srgb, var(--foreground) 9%, transparent)"
      : "color-mix(in srgb, var(--foreground) 7%, transparent)";
  const vars: Array<[string, string]> = [
    ["color-scheme", mode],
    ["--background", t.background],
    ["--sidebar", t.sidebar],
    ["--card", t.card],
    ["--popover", t.card],
    ["--foreground", t.foreground],
    ["--card-foreground", t.foreground],
    ["--popover-foreground", t.foreground],
    ["--sidebar-foreground", t.foreground],
    ["--secondary", t.card],
    ["--secondary-foreground", t.foreground],
    ["--muted", t.card],
    ["--muted-foreground", t.mutedForeground],
    ["--accent", t.sidebarAccent],
    ["--accent-foreground", t.foreground],
    ["--primary", t.primary],
    ["--primary-foreground", t.primaryForeground],
    ["--sidebar-primary", t.primary],
    ["--sidebar-primary-foreground", t.primaryForeground],
    ["--ring", t.ring],
    ["--sidebar-ring", t.ring],
    ["--border", t.border],
    ["--input", t.border],
    ["--glass-hairline", t.border],
    ["--sidebar-border", t.border],
    ["--sidebar-accent", t.sidebarAccent],
    ["--sidebar-accent-foreground", t.foreground],
    ["--surface-selected", t.sidebarAccent],
    ["--empty-pattern-color", t.mutedForeground],
    ["--surface-hover", hover],
    ["--surface-pressed", pressed],
    // Classic skins set their own float tint; without this a pack's menus keep the skin's colour.
    ["--glass-float-fill", `color-mix(in srgb, ${t.card} 72%, transparent)`],
  ];
  return vars.map(([k, v]) => `  ${k}: ${v};`).join("\n");
}

/**
 * The stylesheet a pack draws with. The selectors carry `html` on top of `:root` on purpose: a
 * classic skin scopes itself to `:root[data-skin]` / `:root[data-skin].dark`, and the app's own
 * tokens sit on `:root` / `.dark`, so these out-rank both whatever order the browser loads them in.
 * The values are re-validated here, so even a pack built in code cannot write anything but colours.
 */
export function compileThemePackCss(pack: BotOSThemePack): string {
  const parsed = BotOSThemePackSchema.parse(pack);
  return [
    `/* botos-theme/v1: ${parsed.id} */`,
    `:root,\nhtml:root,\nhtml:root[data-skin] {\n${declarations(parsed.tokens.light, "light")}\n}`,
    `html.dark,\nhtml.dark:root,\nhtml.dark:root[data-skin] {\n${declarations(parsed.tokens.dark, "dark")}\n}`,
    // Matte glass keeps its opaque menus; the pack's float tint above would otherwise outrank it.
    `html:root[data-glass-level="matte"],\nhtml.dark:root[data-glass-level="matte"],\nhtml.dark:root[data-skin][data-glass-level="matte"] {\n  --glass-float-fill: var(--popover);\n}`,
    "",
  ].join("\n");
}
