export const MAX_GITHUB_SKILL_BYTES = 64 * 1024;
export const MAX_SKILL_TITLE_CHARS = 200;
export const MAX_SKILL_SUMMARY_CHARS = 500;
export const MAX_SKILL_JSON_BODY_BYTES = 96 * 1024;
export const MAX_GITHUB_FETCH_REQUEST_BYTES = 8 * 1024;
export const GITHUB_FETCH_TIMEOUT_MS = 10_000;
export const DEFAULT_GITHUB_FETCH_MAX_PER_MINUTE = 10;
export const DEFAULT_GITHUB_FETCH_MAX_CONCURRENT = 2;

const ALLOWED_GITHUB_HOSTS = new Set([
  "github.com",
  "raw.githubusercontent.com",
]);

export type ResolvedGitHubSkillUrl =
  | { ok: true; rawUrl: string; githubUrl: string; fallbackName: string }
  | { ok: false; error: string };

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
    return { ok: false, error: "Only HTTPS GitHub URLs are allowed." };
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

export function isAllowedTextContentType(contentType: string | null): boolean {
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

export async function readBoundedUtf8(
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
