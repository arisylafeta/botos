import { getBuiltinBackgroundAgentManifest } from "@openbot/shared/background-agents";
import type { Context } from "hono";
import type { AppVariables } from "../../auth/guards";
import {
  type DetectLocalOptions,
  detectLocalBackgroundAgents as detectLocalClis,
  type DetectedLocalAgent as RawDetectedLocalAgent,
} from "../drivers/detect-local";
import type { BgAgentRegistryStore } from "../store";

export const DEFAULT_DETECT_LOCAL_CACHE_TTL_MS = 30_000;

export interface DetectedLocalCliDto {
  id: string;
  manifestId: string;
  name: string;
  driver: RawDetectedLocalAgent["driver"];
  nativeUpgradeDriver?: RawDetectedLocalAgent["nativeUpgradeDriver"];
  mark: string | null;
  binaryPath: string;
  command: string;
  args: string[];
  version: string | null;
  authStatus: RawDetectedLocalAgent["authStatus"];
  authSource?: RawDetectedLocalAgent["authSource"];
  authHint: string;
  loginCommand?: string;
  alreadyEnabled: boolean;
  registeredAgentId: string | null;
  worktreeSupported: boolean;
}

const READY_AUTH_HINTS: Record<string, string> = {
  cli_status: "Signed in locally (CLI auth verified)",
  config_file: "Local credentials detected",
  env_var: "API key configured in environment",
};

function extractLoginCommand(
  loginHint: string | undefined,
  binary: string,
): string {
  const extracted = loginHint ? /`([^`]+)`/.exec(loginHint)?.[1]?.trim() : "";
  return extracted || `${binary} login`;
}

function buildAuthHint(entry: RawDetectedLocalAgent): string {
  if (entry.authStatus === "ready") {
    return (
      (entry.authSource ? READY_AUTH_HINTS[entry.authSource] : undefined) ??
      "Ready to connect"
    );
  }
  return entry.loginHint ?? "Sign in locally to enable this agent.";
}

function toDetectedLocalCliDto(
  entry: RawDetectedLocalAgent,
  registeredByKey: ReadonlyMap<string, string>,
): DetectedLocalCliDto | null {
  if (!entry.installed || !entry.binary || !entry.binaryPath) return null;
  const manifest = getBuiltinBackgroundAgentManifest(entry.id);
  const spawnCmd = manifest?.local?.spawn.command;
  const command =
    spawnCmd && spawnCmd !== "$DETECTED" ? spawnCmd : entry.binary;
  const args = manifest?.local?.spawn.args
    ? [...manifest.local.spawn.args]
    : [...entry.defaultArgs];
  const registeredAgentId = registeredByKey.get(entry.id) ?? null;

  return {
    id: entry.id,
    manifestId: entry.id,
    name: entry.name,
    driver: entry.driver,
    ...(entry.nativeUpgradeDriver
      ? { nativeUpgradeDriver: entry.nativeUpgradeDriver }
      : {}),
    mark: manifest?.mark ?? null,
    binaryPath: entry.binaryPath,
    command,
    args,
    version: entry.version ?? null,
    authStatus: entry.authStatus,
    ...(entry.authSource ? { authSource: entry.authSource } : {}),
    authHint: buildAuthHint(entry),
    loginCommand: extractLoginCommand(entry.loginHint, entry.binary),
    alreadyEnabled: registeredAgentId !== null,
    registeredAgentId,
    worktreeSupported: manifest?.local?.worktree?.supported ?? true,
  };
}

export function createDetectLocalResolver(deps: {
  store: BgAgentRegistryStore;
  isLocalHostDetectAllowed: () => boolean;
  detectLocalFn?: (
    options?: DetectLocalOptions,
  ) => Promise<RawDetectedLocalAgent[]>;
  detectLocalCacheTtlMs?: number;
}) {
  const detectLocalFn = deps.detectLocalFn ?? detectLocalClis;
  const cacheTtlMs = Math.max(
    0,
    deps.detectLocalCacheTtlMs ?? DEFAULT_DETECT_LOCAL_CACHE_TTL_MS,
  );
  type ScanSnapshot = { results: RawDetectedLocalAgent[]; scannedAt: string };
  let cache: (ScanSnapshot & { expiresAt: number }) | null = null;
  let inFlight: Promise<ScanSnapshot> | null = null;

  const runScan = async (
    forceRescan: boolean,
  ): Promise<ScanSnapshot & { cached: boolean }> => {
    if (!forceRescan && cache && Date.now() < cache.expiresAt) {
      return {
        results: cache.results,
        scannedAt: cache.scannedAt,
        cached: true,
      };
    }
    if (!forceRescan && inFlight) {
      return { ...(await inFlight), cached: true };
    }
    const scanPromise = (async () => {
      const results = await detectLocalFn();
      const completedAt = Date.now();
      const scannedAt = new Date(completedAt).toISOString();
      cache = { results, scannedAt, expiresAt: completedAt + cacheTtlMs };
      return { results, scannedAt };
    })();
    if (!forceRescan) inFlight = scanPromise;
    try {
      return { ...(await scanPromise), cached: false };
    } finally {
      if (inFlight === scanPromise) inFlight = null;
    }
  };

  return async (
    actor: Context<{ Variables: AppVariables }>["var"]["actor"],
    options: {
      forceRescan: boolean;
      knownAgents?: readonly {
        id: string;
        manifestId: string | null;
        slug: string;
      }[];
    },
  ): Promise<{
    detected: DetectedLocalCliDto[];
    scope: "local_host" | "desktop_only";
    cached: boolean;
    scannedAt: string | null;
  }> => {
    if (!deps.isLocalHostDetectAllowed()) {
      return {
        detected: [],
        scope: "desktop_only",
        cached: false,
        scannedAt: null,
      };
    }

    const { results, scannedAt, cached } = await runScan(options.forceRescan);
    const registeredAgents =
      options.knownAgents ?? (await deps.store.list(actor));
    const registeredByKey = new Map<string, string>();
    for (const agent of registeredAgents) {
      if (agent.manifestId && !registeredByKey.has(agent.manifestId)) {
        registeredByKey.set(agent.manifestId, agent.id);
      }
      if (!registeredByKey.has(agent.slug)) {
        registeredByKey.set(agent.slug, agent.id);
      }
    }

    const detected: DetectedLocalCliDto[] = [];
    for (const entry of results) {
      const mapped = toDetectedLocalCliDto(entry, registeredByKey);
      if (mapped) detected.push(mapped);
    }

    return { detected, scope: "local_host", cached, scannedAt };
  };
}
