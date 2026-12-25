import {
  BACKGROUND_AGENT_DRIVERS,
  type BackgroundAgentDriverId,
  type BackgroundAgentManifest,
} from "./types";

export const OFFICIAL_ACP_REGISTRY_PREFIX =
  "https://cdn.agentclientprotocol.com/registry/";

export const BANNED_SUBPROCESS_ENV_VARS = [
  "DATABASE_URL",
  "KEY_ENCRYPTION_KEY",
  "BETTER_AUTH_SECRET",
  "AGENT_TOOL_TOKEN",
  "WORKER_SHARED_SECRET",
  "INTELLIGENCE_API_KEY",
  "COMPOSIO_API_KEY",
  "ARCADE_API_KEY",
] as const;

const BANNED_ENV_SET = new Set<string>(BANNED_SUBPROCESS_ENV_VARS);

export const BACKGROUND_AGENT_SLUG_REGEX = /^[a-z0-9-]+$/;
export const HERMES_PROFILE_REGEX = /^[a-zA-Z0-9._-]{1,64}$/;

const DRIVER_SET = new Set<string>(BACKGROUND_AGENT_DRIVERS);

const BLOCKED_METADATA_HOSTS = [
  "169.254.169.254",
  "169.254.170.2",
  "metadata.google.internal",
  "metadata.goog",
  "100.100.100.200",
  "fd00:ec2::254",
];

const REBINDING_SUFFIXES = [
  ".nip.io",
  ".sslip.io",
  ".xip.io",
  ".localtest.me",
  ".lvh.me",
];

export type EndpointUrlCheckResult =
  | { ok: true; normalized: string }
  | { ok: false; error: string; code: "invalid_url" | "ssrf_blocked" };

/**
 * Client-side preview guard mirroring server `checkAgentEndpointDns` / SSRF protections.
 * Flags cloud metadata IPs, DNS rebinding domains, non-HTTP(S)/WS(S) schemes, and embedded
 * credentials before a request ever leaves the browser. The server enforces authoritative DNS checks.
 */
export function checkClientEndpointUrl(
  rawUrl: string,
  options: { allowWs?: boolean } = {},
): EndpointUrlCheckResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: "invalid_url",
      error: "Endpoint URL is required.",
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      code: "invalid_url",
      error: "Endpoint must be a valid absolute URL.",
    };
  }

  const allowedSchemes = options.allowWs
    ? new Set(["http:", "https:", "ws:", "wss:"])
    : new Set(["http:", "https:"]);
  if (!allowedSchemes.has(parsed.protocol)) {
    return {
      ok: false,
      code: "invalid_url",
      error: options.allowWs
        ? "URL must start with https://, http://, wss://, or ws://."
        : "URL must start with https:// or http://.",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: "ssrf_blocked",
      error:
        "Credentials must not be embedded in the URL. Put secrets in the token field.",
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    BLOCKED_METADATA_HOSTS.includes(host) ||
    host.startsWith("169.254.") ||
    host === "0.0.0.0" ||
    host === "::"
  ) {
    return {
      ok: false,
      code: "ssrf_blocked",
      error: `SSRF guard blocked forbidden metadata/unspecified host: ${host}`,
    };
  }

  if (REBINDING_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return {
      ok: false,
      code: "ssrf_blocked",
      error: `SSRF guard blocked DNS rebinding domain: ${host}`,
    };
  }

  return { ok: true, normalized: parsed.toString() };
}

/**
 * Mirrors server `isPinnedOfficialAcpRegistryUrl`: only official ACP Registry HTTPS URLs
 * without traversal segments, custom ports, or credentials can be fetched by non-admin users.
 */
export function isPinnedOfficialAcpRegistryUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith(OFFICIAL_ACP_REGISTRY_PREFIX)) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.hostname.toLowerCase() !== "cdn.agentclientprotocol.com") {
    return false;
  }
  if (parsed.port !== "") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (!parsed.pathname.startsWith("/registry/")) return false;
  if (trimmed.includes("..") || parsed.pathname.includes("..")) return false;
  return true;
}

export function validateHermesProfile(profile: string): string | null {
  const trimmed = profile.trim();
  if (!trimmed) return null;
  if (trimmed === "." || trimmed === "..") {
    return 'Profile cannot be "." or "..".';
  }
  if (!HERMES_PROFILE_REGEX.test(trimmed)) {
    return "Profile must be 1–64 letters, digits, dots, underscores, or hyphens.";
  }
  return null;
}

export type ManifestValidationResult =
  | {
      ok: true;
      id: string;
      name: string;
      driver: string;
      locality: string;
      capabilityCount: number;
      adaptedFromAcp: boolean;
      parsed: Record<string, unknown>;
    }
  | {
      ok: false;
      error: string;
      category: "json" | "schema" | "ssrf" | "security";
    };

/**
 * Client-side live validator for 1-file `agent.json` manifests (and upstream ACP Registry entries).
 * Enforces schemaVersion 1, kebab-case `id`, SSRF URL guard, and banned subprocess secret checks.
 */
export function validateBackgroundAgentManifest(
  raw: string,
): ManifestValidationResult {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      category: "json",
      error: `JSON syntax error: ${err instanceof Error ? err.message : "Invalid JSON"}`,
    };
  }

  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return {
      ok: false,
      category: "schema",
      error: "Manifest root must be a JSON object.",
    };
  }

  const record = obj as Record<string, unknown>;
  const hasDistribution =
    typeof record.distribution === "object" &&
    record.distribution !== null &&
    !Array.isArray(record.distribution);

  // Allow official ACP Registry entries (which omit schemaVersion/driver) OR full SupaBots v1 manifests.
  const isUpstreamAcpShape =
    record.schemaVersion === undefined &&
    record.driver === undefined &&
    hasDistribution;

  if (!isUpstreamAcpShape && record.schemaVersion !== 1) {
    return {
      ok: false,
      category: "schema",
      error:
        "Expected `schemaVersion: 1` (or an ACP Registry distribution entry).",
    };
  }

  const id = typeof record.id === "string" ? record.id.trim() : "";
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (!id || !name) {
    return {
      ok: false,
      category: "schema",
      error: "Missing required `id` or `name` field.",
    };
  }

  if (!BACKGROUND_AGENT_SLUG_REGEX.test(id)) {
    return {
      ok: false,
      category: "schema",
      error: "`id` must be lowercase kebab-case (`^[a-z0-9-]+$`).",
    };
  }

  const rawDriver =
    typeof record.driver === "string"
      ? record.driver
      : typeof record.protocol === "string"
        ? record.protocol
        : isUpstreamAcpShape
          ? "acp_stdio"
          : "";

  if (!rawDriver) {
    return {
      ok: false,
      category: "schema",
      error:
        "Missing `driver` (e.g. `acp_stdio`, `a2a_http`, `http_async`, `hermes_gateway`, `openclaw_gateway`).",
    };
  }

  // Accept canonical 11 drivers or legacy prototype aliases (e.g. `acp-stdio`) cleanly.
  const normalizedDriver = rawDriver.replaceAll("-", "_");
  if (!DRIVER_SET.has(normalizedDriver)) {
    return {
      ok: false,
      category: "schema",
      error: `Unsupported driver "${rawDriver}". Choose one of: ${BACKGROUND_AGENT_DRIVERS.join(", ")}.`,
    };
  }

  // SSRF URL check on remote.defaultBaseUrl (or top-level endpointUrl if present)
  const remoteObj =
    record.remote && typeof record.remote === "object"
      ? (record.remote as Record<string, unknown>)
      : null;
  const candidateUrl =
    typeof remoteObj?.defaultBaseUrl === "string"
      ? remoteObj.defaultBaseUrl
      : typeof record.endpointUrl === "string"
        ? record.endpointUrl
        : "";
  if (candidateUrl.trim()) {
    const urlCheck = checkClientEndpointUrl(candidateUrl, { allowWs: true });
    if (!urlCheck.ok) {
      return {
        ok: false,
        category: urlCheck.code === "ssrf_blocked" ? "ssrf" : "schema",
        error: urlCheck.error,
      };
    }
  }

  // Security check: local.spawn.envAllowlist must never expose server secrets
  const localObj =
    record.local && typeof record.local === "object"
      ? (record.local as Record<string, unknown>)
      : null;
  const spawnObj =
    localObj?.spawn && typeof localObj.spawn === "object"
      ? (localObj.spawn as Record<string, unknown>)
      : null;
  const envAllowlist = Array.isArray(spawnObj?.envAllowlist)
    ? spawnObj.envAllowlist
    : [];
  for (const entry of envAllowlist) {
    if (
      typeof entry === "string" &&
      BANNED_ENV_SET.has(entry.trim().toUpperCase())
    ) {
      return {
        ok: false,
        category: "security",
        error: `Security check failed: envAllowlist must never expose server secret ${entry}.`,
      };
    }
  }

  const caps =
    record.capabilities && typeof record.capabilities === "object"
      ? Object.values(record.capabilities as Record<string, unknown>).filter(
          (val) => val === true || (typeof val === "string" && val !== "none"),
        ).length
      : 0;

  return {
    ok: true,
    id,
    name,
    driver: normalizedDriver,
    locality:
      typeof record.locality === "string" ? record.locality : "local_host",
    capabilityCount: caps,
    adaptedFromAcp: isUpstreamAcpShape,
    parsed: record,
  };
}

/**
 * Curated upstream ACP & cloud catalog used as a fallback / quick-load starter set
 * when the backend registry endpoint returns an empty list or is not yet populated.
 */
export const FALLBACK_REGISTRY_MANIFESTS: readonly BackgroundAgentManifest[] = [
  {
    $schema: "https://supabots.dev/schemas/background-agent/v1.json",
    schemaVersion: 1,
    id: "goose-acp",
    name: "Goose (Block)",
    version: "1.4.0",
    description:
      "Extensible open-source local engineering agent over native ACP stdio.",
    maintainer: "community",
    category: "coding",
    locality: "local_host",
    driver: "acp_stdio",
    mark: null,
    supportedAuthModes: ["api_key", "none"],
    tosPolicy: { allowConsumerOAuthInTeam: false },
    distribution: {
      npx: { package: "@block/goose-acp", args: ["acp"] },
    },
    local: {
      detect: { binaries: ["goose"], versionArgs: ["--version"] },
      spawn: {
        command: "$DETECTED",
        args: ["acp"],
        envAllowlist: ["PATH", "HOME", "LANG", "TERM"],
      },
      worktree: { supported: true, defaultEnabled: true },
    },
    capabilities: {
      streaming: true,
      nativeMidTurnSteer: true,
      sessionResume: true,
      sessionFork: false,
      gitWorktree: true,
      interactivePermissions: true,
      structuredDiffs: true,
      mcpInjection: true,
      httpPushHooks: false,
      pushWebhooks: false,
      costTelemetry: "none",
      resumableWatchCursor: false,
    },
  },
  {
    $schema: "https://supabots.dev/schemas/background-agent/v1.json",
    schemaVersion: 1,
    id: "copilot-cli",
    name: "GitHub Copilot CLI",
    version: "1.0.0",
    description:
      "Official ACP Registry build for repo edits, test verification, and PR drafts.",
    maintainer: "partnership",
    category: "coding",
    locality: "local_host",
    driver: "acp_stdio",
    mark: null,
    supportedAuthModes: ["enterprise_cloud", "api_key"],
    tosPolicy: { allowConsumerOAuthInTeam: false },
    distribution: {
      npx: { package: "@github/copilot-acp", args: ["--acp"] },
    },
    local: {
      detect: { binaries: ["copilot"], versionArgs: ["--version"] },
      spawn: {
        command: "$DETECTED",
        args: ["--acp"],
        envAllowlist: ["PATH", "HOME", "GITHUB_TOKEN"],
      },
      worktree: { supported: true, defaultEnabled: true },
    },
    capabilities: {
      streaming: true,
      nativeMidTurnSteer: false,
      sessionResume: true,
      sessionFork: false,
      gitWorktree: true,
      interactivePermissions: true,
      structuredDiffs: true,
      mcpInjection: true,
      httpPushHooks: false,
      pushWebhooks: false,
      costTelemetry: "none",
      resumableWatchCursor: false,
    },
  },
  {
    $schema: "https://supabots.dev/schemas/background-agent/v1.json",
    schemaVersion: 1,
    id: "cursor-cloud",
    name: "Cursor Background Agents",
    version: "1.0.0",
    description:
      "Cloud sandboxes that edit repos, run tests, and open PRs asynchronously.",
    maintainer: "community",
    category: "coding",
    locality: "remote_http",
    driver: "http_async",
    mark: null,
    supportedAuthModes: ["api_key"],
    tosPolicy: { allowConsumerOAuthInTeam: false },
    remote: {
      defaultBaseUrl: "https://api.cursor.com",
      auth: { type: "bearer" },
    },
    capabilities: {
      streaming: false,
      nativeMidTurnSteer: true,
      sessionResume: true,
      sessionFork: false,
      gitWorktree: false,
      interactivePermissions: false,
      structuredDiffs: true,
      mcpInjection: false,
      httpPushHooks: false,
      pushWebhooks: true,
      costTelemetry: "none",
      resumableWatchCursor: false,
    },
  },
  {
    $schema: "https://supabots.dev/schemas/background-agent/v1.json",
    schemaVersion: 1,
    id: "openhands-a2a",
    name: "OpenHands Cloud",
    version: "1.0.0",
    description:
      "Remote container worker speaking A2A v1.0 Agent Card + push webhooks.",
    maintainer: "community",
    category: "coding",
    locality: "remote_http",
    driver: "a2a_http",
    mark: null,
    supportedAuthModes: ["service_token", "api_key"],
    tosPolicy: { allowConsumerOAuthInTeam: false },
    remote: {
      defaultBaseUrl: "https://app.all-hands.dev",
      auth: { type: "bearer" },
    },
    capabilities: {
      streaming: true,
      nativeMidTurnSteer: true,
      sessionResume: true,
      sessionFork: false,
      gitWorktree: false,
      interactivePermissions: true,
      structuredDiffs: true,
      mcpInjection: false,
      httpPushHooks: false,
      pushWebhooks: true,
      costTelemetry: "tokens_only",
      resumableWatchCursor: true,
    },
  },
];

export function driverTransportLabel(driver: BackgroundAgentDriverId): string {
  switch (driver) {
    case "acp_stdio":
      return "ACP · stdio";
    case "desktop_acp":
      return "Desktop · ACP";
    case "acp_remote":
      return "ACP · remote";
    case "a2a_http":
      return "A2A · HTTP";
    case "http_async":
      return "HTTP · Async";
    case "cli_jsonl":
      return "CLI · JSONL";
    case "hermes_gateway":
      return "Gateway :8642";
    case "openclaw_gateway":
      return "WS :18789";
    case "codex_app_server":
      return "app-server";
    case "claude_native":
      return "Claude · hooks";
    case "pi_rpc":
      return "Pi · JSONL RPC";
  }
}

export function slugifyAgentName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return base || "background-agent";
}
