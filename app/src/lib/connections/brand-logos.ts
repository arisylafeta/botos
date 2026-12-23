import { keyedLookup } from "@/lib/lookup";

/**
 * Real marks for the apps OpenBot lists without one.
 *
 * The catalogue's own entries (Parallel, Exa, Firecrawl) and the identity links (GitHub, Slack)
 * arrive with `logo: null`, and a column of grey initials told nobody anything. Each is mapped to
 * its vendor's domain and drawn from that domain's own favicon, so the mark is the vendor's artwork
 * and nothing here redraws it.
 *
 * Keyed by a squashed slug (lowercase, alphanumerics only), so a catalogue key (`google-drive`), a
 * Composio slug (`googledrive`), a broker-prefixed app id (`composio-gmail`) and a title
 * (`Google Drive`) all land on the same entry. A Map, read through `keyedLookup`, because the key
 * can come out of a URL.
 */
const BRAND_DOMAINS: ReadonlyMap<string, string> = new Map([
  ["parallel", "parallel.ai"],
  ["parallelsearch", "parallel.ai"],
  ["exa", "exa.ai"],
  ["exasearch", "exa.ai"],
  ["firecrawl", "firecrawl.dev"],
  ["treg", "treg.to"],
  ["monid", "monid.ai"],
  ["github", "github.com"],
  ["supabase", "supabase.com"],
  ["anthropic", "anthropic.com"],
  ["vercel", "vercel.com"],
  ["gmail", "mail.google.com"],
  ["googlecalendar", "calendar.google.com"],
  ["googledrive", "drive.google.com"],
  ["googledocs", "docs.google.com"],
  ["googlesheets", "sheets.google.com"],
  ["slack", "slack.com"],
  ["notion", "notion.so"],
  ["linear", "linear.app"],
  ["hubspot", "hubspot.com"],
  ["discord", "discord.com"],
  ["twitter", "x.com"],
  ["x", "x.com"],
  ["jira", "atlassian.com"],
  ["confluence", "atlassian.com"],
  ["stripe", "stripe.com"],
  ["asana", "asana.com"],
  ["airtable", "airtable.com"],
  ["trello", "trello.com"],
  ["figma", "figma.com"],
  ["dropbox", "dropbox.com"],
  ["outlook", "outlook.com"],
  ["salesforce", "salesforce.com"],
  ["shopify", "shopify.com"],
  ["todoist", "todoist.com"],
  ["zoom", "zoom.us"],
]);

/** `composio-google-drive`, `Google Drive (API key)` and `googledrive` all read `googledrive`. */
export function brandSlug(value: string): string {
  return value
    .toLowerCase()
    .replace(/^(?:composio|arcade)-/, "")
    .replace(/-authenticated$/, "")
    .replace(/\(api key\)/, "")
    .replace(/[^a-z0-9]/g, "");
}

/** A domain's favicon at 64px, which is crisp at the 24px a mark is drawn. */
export function faviconFor(domain: string): string {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`;
}

/**
 * The squashed slugs the broker's logo service spells differently. Every other known slug is the
 * same there and here.
 */
const LOGO_SLUGS: ReadonlyMap<string, string> = new Map([
  ["parallelsearch", "parallel"],
  ["exasearch", "exa"],
  ["x", "twitter"],
]);

/**
 * First-party vendors not carried by Composio's logo service. `logos.composio.dev/api/<slug>`
 * answers unknown slugs with HTTP 200 and a generic placeholder grid SVG (so `<img>` never fires
 * `onError`), so these go straight to their own domain's favicon instead.
 */
const FAVICON_ONLY_SLUGS = new Set(["treg", "monid"]);

/**
 * The marks for a known vendor, by any of its names, best first, or none for one this map doesn't
 * know: the vendor's SVG from Composio's public logo service, crisp at any size, then the favicon
 * of its own domain should that fail. Google's favicon service answers every Google product with
 * the same "G", so the SVG comes first.
 */
export function brandLogos(...names: (string | null | undefined)[]): string[] {
  for (const name of names) {
    if (!name) continue;
    const slug = brandSlug(name);
    const domain = keyedLookup(BRAND_DOMAINS, slug);
    if (!domain) continue;
    if (FAVICON_ONLY_SLUGS.has(slug)) return [faviconFor(domain)];
    const logoSlug = keyedLookup(LOGO_SLUGS, slug) ?? slug;
    return [`https://logos.composio.dev/api/${logoSlug}`, faviconFor(domain)];
  }
  return [];
}

/**
 * Marks that are black on transparent. On the dark squircle they would vanish, so those alone keep
 * a white plate in dark mode; every other mark sits on the translucent one.
 */
const DARK_MARKS = new Set([
  "github",
  "notion",
  "x",
  "twitter",
  "parallel",
  "parallelsearch",
  "anthropic",
  "vercel",
]);

export function isDarkMark(...names: (string | null | undefined)[]): boolean {
  return names.some((name) => !!name && DARK_MARKS.has(brandSlug(name)));
}
