import {
  findMarketplaceSkill,
  SKILL_MARKETPLACE_CATEGORIES,
  SKILL_MARKETPLACE_PACKS,
  SKILL_MARKETPLACE_SKILLS,
} from "@openbot/shared/skill-marketplace";
import {
  parseSkillMarkdown,
  type SkillScanReport,
  scanSkillContent,
} from "@openbot/shared/skill-scanner";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppVariables } from "../auth/guards";
import {
  DEFAULT_GITHUB_FETCH_MAX_CONCURRENT,
  DEFAULT_GITHUB_FETCH_MAX_PER_MINUTE,
  GITHUB_FETCH_TIMEOUT_MS,
  isAllowedTextContentType,
  MAX_GITHUB_FETCH_REQUEST_BYTES,
  MAX_GITHUB_SKILL_BYTES,
  MAX_SKILL_JSON_BODY_BYTES,
  MAX_SKILL_SUMMARY_CHARS,
  MAX_SKILL_TITLE_CHARS,
  type ResolvedGitHubSkillUrl,
  readBoundedUtf8,
  resolveGitHubSkillUrl,
} from "./skill-marketplace-github";
import {
  PluginRefusedError,
  type PluginStore,
  SkillOwnershipConflictError,
} from "./store";

export {
  DEFAULT_GITHUB_FETCH_MAX_CONCURRENT,
  DEFAULT_GITHUB_FETCH_MAX_PER_MINUTE,
  GITHUB_FETCH_TIMEOUT_MS,
  MAX_GITHUB_FETCH_REQUEST_BYTES,
  MAX_GITHUB_SKILL_BYTES,
  MAX_SKILL_JSON_BODY_BYTES,
  MAX_SKILL_SUMMARY_CHARS,
  MAX_SKILL_TITLE_CHARS,
  type ResolvedGitHubSkillUrl,
  resolveGitHubSkillUrl,
};

const RATE_LIMIT_WINDOW_MS = 60_000;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

export type SkillMarketplaceRouteStore = Pick<
  PluginStore,
  "listSkills" | "skillOwner" | "agentOwner" | "installSkill" | "grant"
>;

export type GitHubFetchRateLimitOptions = {
  maxPerMinute?: number;
  maxConcurrent?: number;
  now?: () => number;
};

export type SkillMarketplaceRouteDeps = {
  store: SkillMarketplaceRouteStore;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  fetchImpl?: typeof fetch;
  fetchRateLimit?: GitHubFetchRateLimitOptions;
};

export function createSkillMarketplaceRoutes({
  store,
  requireUser,
  fetchImpl = globalThis.fetch,
  fetchRateLimit,
}: SkillMarketplaceRouteDeps) {
  const routes = new Hono<{ Variables: AppVariables }>();
  const maxPerMinute =
    fetchRateLimit?.maxPerMinute ?? DEFAULT_GITHUB_FETCH_MAX_PER_MINUTE;
  const maxConcurrent =
    fetchRateLimit?.maxConcurrent ?? DEFAULT_GITHUB_FETCH_MAX_CONCURRENT;
  const nowFn = fetchRateLimit?.now ?? (() => Date.now());
  const recentFetchesByActor = new Map<string, number[]>();
  const inFlightByActor = new Map<string, number>();

  const actorOf = (context: { var: AppVariables }) => ({
    id: context.var.actor.id,
    email: context.var.actor.email ?? "unknown",
    isAdmin: context.var.actor.role === "admin",
  });

  routes.get("/api/skills/marketplace", requireUser, async (context) => {
    const actor = actorOf(context);
    const existing = await store.listSkills({
      id: actor.id,
      isAdmin: actor.isAdmin,
    });
    const installedSlugs = existing.map((skill) => skill.slug);
    return context.json({
      skills: SKILL_MARKETPLACE_SKILLS,
      packs: SKILL_MARKETPLACE_PACKS,
      categories: SKILL_MARKETPLACE_CATEGORIES,
      installedSlugs,
    });
  });

  routes.post(
    "/api/skills/marketplace/fetch-github",
    requireUser,
    bodyLimit({
      maxSize: MAX_GITHUB_FETCH_REQUEST_BYTES,
      onError: (context) =>
        context.json(
          { error: "Request body exceeds the maximum allowed size." },
          413,
        ),
    }),
    async (context) => {
      const body = (await context.req.json().catch(() => null)) as {
        url?: unknown;
      } | null;
      if (typeof body?.url !== "string" || !body.url.trim()) {
        return context.json({ error: "A GitHub URL is required." }, 400);
      }
      const resolved = resolveGitHubSkillUrl(body.url);
      if (!resolved.ok) {
        return context.json({ error: resolved.error }, 400);
      }
      const actor = actorOf(context);
      const now = nowFn();
      const windowStart = now - RATE_LIMIT_WINDOW_MS;
      const recent = (recentFetchesByActor.get(actor.id) ?? []).filter(
        (ts) => ts > windowStart,
      );
      const inFlight = inFlightByActor.get(actor.id) ?? 0;
      if (inFlight >= maxConcurrent) {
        return context.json(
          {
            error:
              "Too many concurrent GitHub skill fetches. Wait for an active request to finish.",
          },
          429,
        );
      }
      if (recent.length >= maxPerMinute) {
        recentFetchesByActor.set(actor.id, recent);
        return context.json(
          {
            error:
              "Rate limit exceeded for GitHub skill fetches. Please wait a minute and try again.",
          },
          429,
        );
      }
      recent.push(now);
      recentFetchesByActor.set(actor.id, recent);
      inFlightByActor.set(actor.id, inFlight + 1);
      let response: Response;
      try {
        try {
          response = await fetchImpl(resolved.rawUrl, {
            method: "GET",
            redirect: "error",
            signal: AbortSignal.timeout(GITHUB_FETCH_TIMEOUT_MS),
            headers: {
              Accept: "text/plain, text/markdown;q=0.9",
              "User-Agent": "Supabots-Skill-Importer/1.0",
            },
          });
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : "Failed to fetch from GitHub.";
          if (/redirect/i.test(message)) {
            return context.json(
              {
                error:
                  "Redirects are not allowed when fetching a GitHub SKILL.md URL.",
              },
              400,
            );
          }
          if (error instanceof DOMException && error.name === "TimeoutError") {
            return context.json(
              { error: "Timed out fetching the file from GitHub." },
              504,
            );
          }
          return context.json(
            { error: `Could not fetch from GitHub: ${message}` },
            502,
          );
        }
        if (response.status >= 300 && response.status < 400) {
          return context.json(
            {
              error:
                "Redirects are not allowed when fetching a GitHub SKILL.md URL.",
            },
            400,
          );
        }
        if (response.status === 404) {
          return context.json(
            {
              error:
                "File not found on GitHub. Check the repository, branch, and path.",
            },
            404,
          );
        }
        if (!response.ok) {
          return context.json(
            { error: `GitHub returned HTTP ${response.status}.` },
            502,
          );
        }
        if (!isAllowedTextContentType(response.headers.get("content-type"))) {
          return context.json(
            {
              error:
                "GitHub response must be plain UTF-8 Markdown or text content.",
            },
            400,
          );
        }
        const bounded = await readBoundedUtf8(response, MAX_GITHUB_SKILL_BYTES);
        if (!bounded.ok) {
          return context.json({ error: bounded.error }, bounded.status);
        }
        if (!bounded.text.trim()) {
          return context.json(
            { error: "The GitHub skill file is empty." },
            400,
          );
        }
        const parsed = parseSkillMarkdown(bounded.text, resolved.fallbackName);
        const scan: SkillScanReport = scanSkillContent(bounded.text);
        return context.json({
          title: parsed.title.slice(0, MAX_SKILL_TITLE_CHARS),
          slug: parsed.slug,
          summary: parsed.summary.slice(0, MAX_SKILL_SUMMARY_CHARS),
          instructions: parsed.instructions,
          githubUrl: resolved.githubUrl,
          scan,
        });
      } finally {
        const remaining = (inFlightByActor.get(actor.id) ?? 1) - 1;
        if (remaining <= 0) {
          inFlightByActor.delete(actor.id);
        } else {
          inFlightByActor.set(actor.id, remaining);
        }
      }
    },
  );

  routes.post(
    "/api/skills/marketplace/install",
    requireUser,
    bodyLimit({
      maxSize: MAX_SKILL_JSON_BODY_BYTES,
      onError: (context) =>
        context.json(
          { error: "Request body exceeds the maximum allowed size." },
          413,
        ),
    }),
    async (context) => {
      const body = (await context.req.json().catch(() => null)) as {
        slug?: unknown;
        title?: unknown;
        summary?: unknown;
        instructions?: unknown;
        botIds?: unknown;
        acknowledgeWarnings?: unknown;
        overwrite?: unknown;
      } | null;
      if (
        typeof body?.slug !== "string" ||
        typeof body?.title !== "string" ||
        !body.title.trim() ||
        typeof body?.instructions !== "string" ||
        !body.instructions.trim()
      ) {
        return context.json(
          { error: "A slug, title, and instructions are required." },
          400,
        );
      }
      const slug = body.slug.trim();
      if (!SLUG_RE.test(slug)) {
        return context.json(
          { error: "A slug is lower-case letters, numbers and hyphens." },
          400,
        );
      }
      if (body.summary !== undefined && typeof body.summary !== "string") {
        return context.json(
          { error: "Summary must be a string when present." },
          400,
        );
      }
      if (
        body.acknowledgeWarnings !== undefined &&
        typeof body.acknowledgeWarnings !== "boolean"
      ) {
        return context.json(
          { error: "acknowledgeWarnings must be a boolean when present." },
          400,
        );
      }
      if (body.overwrite !== undefined && typeof body.overwrite !== "boolean") {
        return context.json(
          { error: "overwrite must be a boolean when present." },
          400,
        );
      }
      if (body.botIds !== undefined) {
        if (
          !Array.isArray(body.botIds) ||
          body.botIds.some((id) => typeof id !== "string" || !id.trim())
        ) {
          return context.json(
            { error: "botIds must be an array of Bot IDs." },
            400,
          );
        }
      }
      const title = body.title.trim();
      const summary = (body.summary ?? "").trim();
      const instructions = body.instructions.trim();
      if (title.length > MAX_SKILL_TITLE_CHARS) {
        return context.json(
          {
            error: `Skill title must be at most ${MAX_SKILL_TITLE_CHARS} characters.`,
          },
          400,
        );
      }
      if (summary.length > MAX_SKILL_SUMMARY_CHARS) {
        return context.json(
          {
            error: `Skill summary must be at most ${MAX_SKILL_SUMMARY_CHARS} characters.`,
          },
          400,
        );
      }
      if (
        new TextEncoder().encode(instructions).byteLength >
        MAX_GITHUB_SKILL_BYTES
      ) {
        return context.json(
          { error: "Skill instructions exceed the 64 KiB limit." },
          413,
        );
      }
      const scan = scanSkillContent(`${title}\n${summary}\n${instructions}`);
      if (scan.status === "blocked") {
        return context.json(
          {
            error:
              "Skill blocked by static security scanner and cannot be installed.",
            scan,
          },
          400,
        );
      }
      if (scan.status === "warning" && body.acknowledgeWarnings !== true) {
        return context.json(
          {
            error:
              "Skill contains security warnings. Review the findings and acknowledge them to install.",
            requiresAcknowledgement: true,
            scan,
          },
          400,
        );
      }
      const actor = actorOf(context);
      const existingOwner = await store.skillOwner(slug);
      if (!actor.isAdmin) {
        if (existingOwner === null) {
          return context.json(
            {
              error: `${slug} belongs to everyone. Only an admin can replace it.`,
            },
            403,
          );
        }
        if (existingOwner !== undefined && existingOwner !== actor.id) {
          return context.json(
            { error: `${slug} is somebody else's skill.` },
            403,
          );
        }
      }
      if (existingOwner !== undefined && body.overwrite !== true) {
        return context.json(
          {
            error: `A skill named "${slug}" is already installed. Confirm overwrite to replace it.`,
            requiresOverwrite: true,
            slug,
          },
          409,
        );
      }
      const catalogEntry = findMarketplaceSkill(slug);
      const isVerifiedCatalog =
        catalogEntry !== undefined &&
        catalogEntry.instructions.trim() === instructions;
      const origin = isVerifiedCatalog ? "marketplace" : "yours";
      try {
        await store.installSkill({
          slug,
          title,
          summary,
          instructions,
          origin,
          ownerUserId: actor.id,
          allowAnyOwner: actor.isAdmin,
          autoGrant: false,
          by: actor.email,
        });
      } catch (error) {
        if (error instanceof SkillOwnershipConflictError) {
          return context.json({ error: error.message }, 403);
        }
        if (error instanceof PluginRefusedError) {
          return context.json({ error: error.message }, 400);
        }
        throw error;
      }
      const requestedBotIds = [
        ...new Set(
          Array.isArray(body.botIds)
            ? (body.botIds as string[]).map((id) => id.trim())
            : [],
        ),
      ];
      const grantedBotIds: string[] = [];
      const skippedBotIds: string[] = [];
      for (const botId of requestedBotIds) {
        const botOwner = await store.agentOwner(botId);
        const allowed =
          botOwner === actor.id || (actor.isAdmin && botOwner === null);
        if (!allowed) {
          skippedBotIds.push(botId);
          continue;
        }
        await store.grant(
          "skill",
          slug,
          botId,
          actor.email,
          actor.isAdmin ? "admin" : "owner",
        );
        grantedBotIds.push(botId);
      }
      return context.json({
        ok: true,
        slug,
        origin,
        scan,
        grantedBotIds,
        skippedBotIds,
      });
    },
  );

  return routes;
}
