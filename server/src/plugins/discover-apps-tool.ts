import { DISCOVER_APPS_TOOL } from "@openbot/shared/connect-prompt";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { BROKERED_PROFILE, type BrokerProvider, toolkitOfFor } from "./access";
import type { AppAccessState } from "./app-access";
import { CATALOGUE, offeredHere, summaryFor } from "./catalogue";
import { ownerAppsAllowed } from "./owner-grants";
import type {
  AppDirectory,
  SharedAudienceCheck,
} from "./plugin-store/app-access";
import type { PluginStore } from "./store";

export type DiscoveredAppStatus =
  | "ready"
  | "needs_connect"
  | "needs_enable"
  | "needs_grant";

export type DiscoveredAppSource = "enabled" | "catalogue" | "composio";

export type DiscoveredApp = {
  id: string;
  slug: string;
  name: string;
  description: string;
  status: DiscoveredAppStatus;
  source: DiscoveredAppSource;
};

export type DiscoverAppsToolOptions = {
  store: Pick<PluginStore, "appAccessForBot" | "listServers"> & {
    brokerProvider?: BrokerProvider;
  };
  botId: string;
  actorId: string;
  composioConfigured: boolean;
  /** Cached broker directory (10-min TTL in composio-client/directory.ts). */
  directory?: AppDirectory;
  sharedAudience?: SharedAudienceCheck;
  ownerGrantsAllowed?: boolean;
};

const MAX_RESULTS = 10;
const MAX_DESCRIPTION_CHARS = 200;

export const discoverAppsInputSchema = z
  .object({
    query: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe(
        "App name, slug, or capability to search for (e.g. 'github', 'gmail', 'slack', 'calendar'). Omit or leave empty to list enabled and popular apps.",
      ),
  })
  .strict();

function sanitizeDescription(raw: string | null | undefined): string {
  if (!raw) return "";
  const compact = raw.replace(/\s+/g, " ").trim();
  if (compact.length <= MAX_DESCRIPTION_CHARS) return compact;
  return `${compact.slice(0, MAX_DESCRIPTION_CHARS - 1).trimEnd()}…`;
}

function statusFromAccessState(state: AppAccessState): DiscoveredAppStatus {
  switch (state) {
    case "ready":
      return "ready";
    case "not_connected":
    case "reconnect":
    case "shared_not_connected":
    case "shared_not_approved":
      return "needs_connect";
    case "not_granted":
    case "owner_grantable":
      return "needs_grant";
    case "disabled":
      return "needs_enable";
  }
}

type RankedCandidate = {
  app: DiscoveredApp;
  sourcePriority: number;
  statusPriority: number;
  popularity: number;
  categories: readonly string[];
};

const STATUS_PRIORITY: Record<DiscoveredAppStatus, number> = {
  ready: 0,
  needs_connect: 1,
  needs_grant: 2,
  needs_enable: 3,
};

const SOURCE_PRIORITY: Record<DiscoveredAppSource, number> = {
  enabled: 0,
  catalogue: 1,
  composio: 2,
};

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

function matchScore(candidate: RankedCandidate, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const slug = candidate.app.slug.toLowerCase();
  const id = candidate.app.id.toLowerCase();
  const name = candidate.app.name.toLowerCase();
  const desc = candidate.app.description.toLowerCase();
  const cats = candidate.categories.map((c) => c.toLowerCase());

  if (slug === q || id === q || name === q) return 100;
  if (slug.startsWith(q) || name.startsWith(q) || id.startsWith(q)) return 80;
  if (name.includes(q) || slug.includes(q) || id.includes(q)) return 60;
  if (cats.some((cat) => cat === q || cat.includes(q))) return 45;
  if (desc.includes(q)) return 30;

  const tokens = tokenize(q);
  if (tokens.length === 0) return 0;
  const nameWords = new Set([...tokenize(name), ...tokenize(slug)]);
  const allWords = new Set([
    ...nameWords,
    ...tokenize(desc),
    ...cats.flatMap(tokenize),
  ]);
  let hits = 0;
  let nameHits = 0;
  for (const token of tokens) {
    if (nameWords.has(token) || [...nameWords].some((w) => w.startsWith(token)))
      nameHits += 1;
    if (allWords.has(token) || [...allWords].some((w) => w.startsWith(token)))
      hits += 1;
  }
  if (hits === 0) return 0;
  return nameHits * 20 + hits * 10;
}

/**
 * Read-only server tool for discovering work apps across enabled servers, the built-in catalogue,
 * and Composio's cached directory. Output is strictly sanitized — zero API key, env var, or
 * operator error messages ever leak — so it is safe for every role.
 */
export function createDiscoverAppsTool(
  options: DiscoverAppsToolOptions,
): GrantedTool {
  const brokerProvider: BrokerProvider =
    options.store.brokerProvider ?? "composio";
  const { idPrefix } = BROKERED_PROFILE[brokerProvider];

  const stripPrefix = (id: string) =>
    id.startsWith(idPrefix) ? id.slice(idPrefix.length) : id;

  return {
    name: DISCOVER_APPS_TOOL,
    ref: `app-access/${DISCOVER_APPS_TOOL}`,
    description:
      "Search available work apps across enabled connectors, built-in apps, and the app directory. Returns up to 10 matching apps with their id, slug, name, description, and whether they are ready, need connecting, need granting, or need enabling. Read-only.",
    parameters: discoverAppsInputSchema,
    concurrent: true,
    async execute(rawArgs) {
      const parsed = discoverAppsInputSchema.safeParse(rawArgs ?? {});
      const query = parsed.success ? (parsed.data.query ?? "") : "";

      const ownerGrantsAllowed =
        options.ownerGrantsAllowed !== undefined
          ? options.ownerGrantsAllowed
          : options.actorId
            ? await ownerAppsAllowed(options.actorId).catch(() => false)
            : false;

      const [botApps, servers, directoryApps] = await Promise.all([
        options.actorId
          ? options.store
              .appAccessForBot({
                userId: options.actorId,
                agentId: options.botId,
                composioConfigured: options.composioConfigured,
                ...(options.directory ? { directory: options.directory } : {}),
                ...(options.sharedAudience
                  ? { sharedAudience: options.sharedAudience }
                  : {}),
                ownerGrantsAllowed,
              })
              .catch(() => [])
          : Promise.resolve([]),
        options.store.listServers().catch(() => []),
        options.directory
          ? options.directory().catch(() => [])
          : Promise.resolve([]),
      ]);

      const accessByKey = new Map(botApps.map((app) => [app.key, app]));
      const seenKeys = new Set<string>();
      const seenSlugs = new Set<string>();
      const seenNames = new Set<string>();
      const candidates: RankedCandidate[] = [];

      const recordSeen = (id: string, slug: string, name: string) => {
        seenKeys.add(id.toLowerCase());
        seenSlugs.add(slug.toLowerCase());
        seenNames.add(name.toLowerCase());
      };

      // 1. Enabled servers from mcp_servers (merged with Bot's per-user access state).
      for (const server of servers) {
        const access = accessByKey.get(server.id);
        const toolkit =
          server.provenance === brokerProvider
            ? toolkitOfFor(brokerProvider, server.url)
            : null;
        const slug = toolkit ?? stripPrefix(server.id);
        const name = access?.displayName ?? server.title;
        const status: DiscoveredAppStatus = access
          ? statusFromAccessState(access.state)
          : "needs_grant";
        const app: DiscoveredApp = {
          id: server.id,
          slug,
          name,
          description: sanitizeDescription(server.summary),
          status,
          source: "enabled",
        };
        recordSeen(app.id, app.slug, app.name);
        candidates.push({
          app,
          sourcePriority: SOURCE_PRIORITY.enabled,
          statusPriority: STATUS_PRIORITY[status],
          popularity: 0,
          categories: [],
        });
      }

      // Include any Bot-held app whose server row is missing (e.g. disabled/removed row).
      for (const access of botApps) {
        if (seenKeys.has(access.key.toLowerCase())) continue;
        const slug = stripPrefix(access.key);
        const status = statusFromAccessState(access.state);
        const app: DiscoveredApp = {
          id: access.key,
          slug,
          name: access.displayName,
          description: "",
          status,
          source: "enabled",
        };
        recordSeen(app.id, app.slug, app.name);
        candidates.push({
          app,
          sourcePriority: SOURCE_PRIORITY.enabled,
          statusPriority: STATUS_PRIORITY[status],
          popularity: 0,
          categories: [],
        });
      }

      // 2. Built-in first-party catalogue entries offered in this edition.
      for (const entry of CATALOGUE) {
        if (!offeredHere(entry)) continue;
        if (
          seenKeys.has(entry.key.toLowerCase()) ||
          seenSlugs.has(entry.key.toLowerCase()) ||
          seenNames.has(entry.title.toLowerCase())
        ) {
          continue;
        }
        const app: DiscoveredApp = {
          id: entry.key,
          slug: entry.key,
          name: entry.title,
          description: sanitizeDescription(summaryFor(entry)),
          status: "needs_enable",
          source: "catalogue",
        };
        recordSeen(app.id, app.slug, app.name);
        candidates.push({
          app,
          sourcePriority: SOURCE_PRIORITY.catalogue,
          statusPriority: STATUS_PRIORITY.needs_enable,
          popularity: 0,
          categories: [],
        });
      }

      // 3. Broker directory (Composio cached 10-min listApps) — connectable apps only.
      for (const listed of directoryApps) {
        if (listed.connection.kind === "unsupported") continue;
        const id = `${idPrefix}${listed.slug}`;
        if (
          seenKeys.has(id.toLowerCase()) ||
          seenSlugs.has(listed.slug.toLowerCase()) ||
          seenNames.has(listed.name.toLowerCase())
        ) {
          continue;
        }
        const app: DiscoveredApp = {
          id,
          slug: listed.slug,
          name: listed.name,
          description: sanitizeDescription(listed.description),
          status: "needs_enable",
          source: "composio",
        };
        recordSeen(app.id, app.slug, app.name);
        candidates.push({
          app,
          sourcePriority: SOURCE_PRIORITY.composio,
          statusPriority: STATUS_PRIORITY.needs_enable,
          popularity: listed.actionCount,
          categories: listed.categories ?? [],
        });
      }

      const ranked = query
        ? candidates
            .map((candidate) => ({
              candidate,
              score: matchScore(candidate, query),
            }))
            .filter((entry) => entry.score > 0)
            .sort(
              (a, b) =>
                b.score - a.score ||
                a.candidate.sourcePriority - b.candidate.sourcePriority ||
                a.candidate.statusPriority - b.candidate.statusPriority ||
                b.candidate.popularity - a.candidate.popularity ||
                a.candidate.app.name.localeCompare(b.candidate.app.name),
            )
            .slice(0, MAX_RESULTS)
            .map((entry) => entry.candidate.app)
        : [...candidates]
            .sort(
              (a, b) =>
                a.sourcePriority - b.sourcePriority ||
                a.statusPriority - b.statusPriority ||
                b.popularity - a.popularity ||
                a.app.name.localeCompare(b.app.name),
            )
            .slice(0, MAX_RESULTS)
            .map((candidate) => candidate.app);

      return JSON.stringify({ apps: ranked });
    },
  };
}
