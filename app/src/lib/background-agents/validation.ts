import {
  BACKGROUND_AGENT_DRIVERS,
  BACKGROUND_AGENT_SLUG_REGEX,
  BANNED_SUBPROCESS_ENV_VARS,
  type BackgroundAgentDriverId,
  HERMES_PROFILE_REGEX,
  isBannedSubprocessEnvVar,
  parseOrAdaptBackgroundAgentManifest,
} from "@openbot/shared/background-agents";

export {
  BACKGROUND_AGENT_SLUG_REGEX,
  BANNED_SUBPROCESS_ENV_VARS,
  HERMES_PROFILE_REGEX,
  isBannedSubprocessEnvVar,
  parseOrAdaptBackgroundAgentManifest,
};

export const OFFICIAL_ACP_REGISTRY_PREFIX =
  "https://cdn.agentclientprotocol.com/registry/";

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

function countCapabilities(rawCaps: unknown): number {
  if (!rawCaps || typeof rawCaps !== "object") return 0;
  return Object.values(rawCaps as Record<string, unknown>).filter(
    (val) => val === true || (typeof val === "string" && val !== "none"),
  ).length;
}

const DEFAULT_CAPABILITIES = {
  streaming: false,
  nativeMidTurnSteer: false,
  sessionResume: false,
  sessionFork: false,
  gitWorktree: false,
  interactivePermissions: false,
  structuredDiffs: false,
  mcpInjection: false,
  httpPushHooks: false,
  pushWebhooks: false,
  costTelemetry: "none" as const,
  resumableWatchCursor: false,
};

/**
 * Fills omitted optional metadata fields for compact hand-authored `schemaVersion: 1`
 * manifests before handing them to the canonical shared `parseOrAdaptBackgroundAgentManifest`.
 */
function hydrateMinimalV1Manifest(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const id = typeof record.id === "string" ? record.id.trim() : "";
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const rawDriver =
    typeof record.driver === "string"
      ? record.driver.replaceAll("-", "_")
      : typeof record.protocol === "string"
        ? record.protocol.replaceAll("-", "_")
        : "";
  const locality =
    typeof record.locality === "string" ? record.locality : "local_host";

  const localObj =
    record.local && typeof record.local === "object"
      ? (record.local as Record<string, unknown>)
      : undefined;
  const spawnObj =
    localObj?.spawn && typeof localObj.spawn === "object"
      ? (localObj.spawn as Record<string, unknown>)
      : undefined;
  const hydratedLocal = localObj
    ? {
        ...localObj,
        detect: localObj.detect ?? {
          binaries: [
            typeof spawnObj?.command === "string" &&
            spawnObj.command !== "$DETECTED"
              ? spawnObj.command
              : id || "agent",
          ],
          versionArgs: ["--version"],
        },
      }
    : undefined;

  const remoteObj =
    record.remote && typeof record.remote === "object"
      ? (record.remote as Record<string, unknown>)
      : undefined;
  const hydratedRemote = remoteObj
    ? {
        defaultBaseUrl: null,
        ...remoteObj,
        auth: remoteObj.auth ?? { type: "none" },
      }
    : undefined;

  const rawCaps =
    record.capabilities && typeof record.capabilities === "object"
      ? (record.capabilities as Record<string, unknown>)
      : {};

  return {
    version: "1.0.0",
    description: name || id,
    maintainer: "community",
    category: "coding",
    locality,
    mark: null,
    supportedAuthModes: ["none"],
    tosPolicy: { allowConsumerOAuthInTeam: false },
    configFields: [],
    ...record,
    ...(rawDriver ? { driver: rawDriver } : {}),
    ...(hydratedLocal ? { local: hydratedLocal } : {}),
    ...(hydratedRemote ? { remote: hydratedRemote } : {}),
    capabilities: { ...DEFAULT_CAPABILITIES, ...rawCaps },
  };
}

/**
 * Client-side live validator for 1-file `agent.json` manifests (and upstream ACP Registry entries).
 * Delegates schema validation to shared `parseOrAdaptBackgroundAgentManifest()` while enforcing
 * SSRF URL checks and banned subprocess secret checks with typed failure categories.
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
    if (typeof entry === "string" && isBannedSubprocessEnvVar(entry)) {
      return {
        ok: false,
        category: "security",
        error: `Security check failed: envAllowlist must never expose server secret ${entry}.`,
      };
    }
  }

  // Try canonical shared validator directly first (covers full manifests + upstream ACP entries)
  const direct = parseOrAdaptBackgroundAgentManifest(record);
  if (direct.ok) {
    return {
      ok: true,
      id: direct.manifest.id,
      name: direct.manifest.name,
      driver: direct.manifest.driver,
      locality: direct.manifest.locality,
      capabilityCount: countCapabilities(
        record.capabilities ?? direct.manifest.capabilities,
      ),
      adaptedFromAcp: direct.adaptedFromAcp,
      parsed: record,
    };
  }

  // Support compact hand-authored schemaVersion 1 manifests by filling omitted optional defaults
  // and re-validating through the same canonical shared parser.
  if (record.schemaVersion === 1) {
    const rawDriver =
      typeof record.driver === "string"
        ? record.driver
        : typeof record.protocol === "string"
          ? record.protocol
          : "";
    if (rawDriver && !DRIVER_SET.has(rawDriver.replaceAll("-", "_"))) {
      return {
        ok: false,
        category: "schema",
        error: `Unsupported driver "${rawDriver}". Choose one of: ${BACKGROUND_AGENT_DRIVERS.join(", ")}.`,
      };
    }

    const hydrated = parseOrAdaptBackgroundAgentManifest(
      hydrateMinimalV1Manifest(record),
    );
    if (hydrated.ok) {
      return {
        ok: true,
        id: hydrated.manifest.id,
        name: hydrated.manifest.name,
        driver: hydrated.manifest.driver,
        locality: hydrated.manifest.locality,
        capabilityCount: countCapabilities(record.capabilities),
        adaptedFromAcp: hydrated.adaptedFromAcp,
        parsed: record,
      };
    }
    return {
      ok: false,
      category: "schema",
      error: hydrated.error,
    };
  }

  return {
    ok: false,
    category: "schema",
    error: direct.error,
  };
}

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
