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
  PluginRefusedError,
  type PluginStore,
  SkillOwnershipConflictError,
} from "./store";

export const MAX_GITHUB_SKILL_BYTES = 64 * 1024; // 64 KiB
export const MAX_SKILL_TITLE_CHARS = 200;
export const MAX_SKILL_SUMMARY_CHARS = 500;
export const MAX_SKILL_JSON_BODY_BYTES = 96 * 1024; // 96 KiB envelope for JSON-escaped 64 KiB instructions + metadata
export const MAX_GITHUB_FETCH_REQUEST_BYTES = 8 * 1024;
export const GITHUB_FETCH_TIMEOUT_MS = 10_000;
export const DEFAULT_GITHUB_FETCH_MAX_PER_MINUTE = 10;
export const DEFAULT_GITHUB_FETCH_MAX_CONCURRENT = 2;
const RATE_LIMIT_WINDOW_MS = 60_000;

const ALLOWED_GITHUB_HOSTS = new Set([
  "github.com",
  "raw.githubusercontent.com",
]);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

export type ResolvedGitHubSkillUrl =
  | {
      ok: true;
      rawUrl: string;
      githubUrl: string;
      fallbackName: string;
    }
  | {
      ok: false;
      error: string;
    };

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function hasUnsafeSegment(segments: string[]): boolean {
  for (const raw of segments) {
    if (!raw || raw === "." || raw === "..") return true;
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return true;
    }
    if (
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      hasControlChar(decoded)
    ) {
      return true;
    }
  }
  return false;
}

function fallbackNameFromPath(pathSegments: string[], repo: string): string {
  const last = pathSegments[pathSegments.length - 1] ?? "";
  if (last.toLowerCase() === "skill.md" && pathSegments.length >= 2) {
    return pathSegments[pathSegments.length - 2] ?? repo;
  }
  return last.replace(/\.md$/i, "") || repo;
}

/**
 * Strictly allowlists GitHub `SKILL.md` / Markdown URLs (`github.com` and
 * `raw.githubusercontent.com` over HTTPS only) to prevent SSRF.
 */
export function resolveGitHubSkillUrl(input: string): ResolvedGitHubSkillUrl {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, error: "Provide a valid GitHub HTTPS URL." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Provide a valid GitHub HTTPS URL." };
  }

  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      error: "Only HTTPS GitHub URLs are allowed.",
    };
  }
  if (parsed.username || parsed.password || parsed.port) {
    return {
      ok: false,
      error: "GitHub URLs must not include credentials or custom ports.",
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_GITHUB_HOSTS.has(host)) {
    return {
      ok: false,
      error:
        "Only github.com and raw.githubusercontent.com URLs are supported for skill import.",
    };
  }

  const rawSegments = parsed.pathname.split("/").filter(Boolean);
  if (hasUnsafeSegment(rawSegments)) {
    return { ok: false, error: "GitHub URL path contains invalid segments." };
  }

  if (host === "github.com") {
    // Expect /<owner>/<repo>/(blob|raw|tree)/<ref>/<path...>
    if (rawSegments.length < 5) {
      return {
        ok: false,
        error:
          "Use a GitHub file URL like https://github.com/owner/repo/blob/main/SKILL.md.",
      };
    }
    const [owner, repo, mode, ref, ...rest] = rawSegments;
    if (
      !owner ||
      !repo ||
      !ref ||
      (mode !== "blob" && mode !== "raw" && mode !== "tree")
    ) {
      return {
        ok: false,
        error:
          "Use a GitHub blob, raw, or tree URL pointing to a SKILL.md file.",
      };
    }

    const fileSegments = [...rest];
    const lastSegment = fileSegments[fileSegments.length - 1] ?? "";
    if (mode === "tree" && !lastSegment.toLowerCase().endsWith(".md")) {
      fileSegments.push("SKILL.md");
    }
    const finalSegment = fileSegments[fileSegments.length - 1] ?? "";
    if (!finalSegment.toLowerCase().endsWith(".md")) {
      return {
        ok: false,
        error: "GitHub skill imports must point to a Markdown (.md) file.",
      };
    }

    const filePath = fileSegments.join("/");
    return {
      ok: true,
      rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`,
      githubUrl: `https://github.com/${owner}/${repo}/blob/${ref}/${filePath}`,
      fallbackName: fallbackNameFromPath(fileSegments, repo),
    };
  }

  // raw.githubusercontent.com/<owner>/<repo>/<ref>/<path...>
  if (rawSegments.length < 4) {
    return {
      ok: false,
      error:
        "Use a raw GitHub URL like https://raw.githubusercontent.com/owner/repo/main/SKILL.md.",
    };
  }
  const [owner, repo, ref, ...fileSegments] = rawSegments;
  const finalSegment = fileSegments[fileSegments.length - 1] ?? "";
  if (!owner || !repo || !ref || !finalSegment.toLowerCase().endsWith(".md")) {
    return {
      ok: false,
      error: "GitHub skill imports must point to a Markdown (.md) file.",
    };
  }

  const filePath = fileSegments.join("/");
  return {
    ok: true,
    rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`,
    githubUrl: `https://github.com/${owner}/${repo}/blob/${ref}/${filePath}`,
    fallbackName: fallbackNameFromPath(fileSegments, repo),
  };
}

function isAllowedTextContentType(contentType: string | null): boolean {
  if (!contentType) return true;
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (!mime) return true;
  if (mime === "text/html" || mime === "application/xhtml+xml") return false;
  return (
    mime.startsWith("text/") ||
    mime === "application/markdown" ||
    mime === "application/x-markdown"
  );
}

async function readBoundedUtf8(
  response: Response,
  maxBytes: number,
): Promise<
  { ok: true; text: string } | { ok: false; status: 400 | 413; error: string }
> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null) {
    const parsed = Number.parseInt(declaredLength, 10);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: `Skill file exceeds the ${Math.round(maxBytes / 1024)} KiB limit.`,
      };
    }
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  if (response.body) {
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return {
            ok: false,
            status: 413,
            error: `Skill file exceeds the ${Math.round(maxBytes / 1024)} KiB limit.`,
          };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: `Skill file exceeds the ${Math.round(maxBytes / 1024)} KiB limit.`,
      };
    }
    chunks.push(buf);
    totalBytes = buf.byteLength;
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  if (merged.includes(0)) {
    return {
      ok: false,
      status: 400,
      error:
        "Skill file must be plain UTF-8 text (binary content is not allowed).",
    };
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(merged);
    return { ok: true, text };
  } catch {
    return {
      ok: false,
      status: 400,
      error: "Skill file is not valid UTF-8 text.",
    };
  }
}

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

/**
 * Authenticated Skill Marketplace endpoints:
 * - `GET /api/skills/marketplace`
 * - `POST /api/skills/marketplace/fetch-github`
 * - `POST /api/skills/marketplace/install`
 */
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
        // Scan the entire raw text so hidden payloads in frontmatter or metadata are caught too.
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

      // Enforce length/size caps BEFORE running the scanner.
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

      // Server-side static security scan (cannot be bypassed by client).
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

      // Protect existing skills owned by someone else or the deployment.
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

      // Never silently overwrite an already-installed skill without explicit confirmation.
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
      // Use "marketplace" (never "catalogue", which is reserved for boot-seeded tenant packages).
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
        // Grant only to Bots the actor owns (`mine`), or system/shared Bots when the actor is an admin.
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
