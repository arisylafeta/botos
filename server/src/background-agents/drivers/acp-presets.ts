import {
  type BackgroundAgentManifest,
  BUILTIN_BACKGROUND_AGENT_MANIFESTS,
} from "@openbot/shared/background-agents";
import type { DriverConnectionContext } from "./types";

export interface AcpPresetCommand {
  command: string;
  args: readonly string[];
  apiKeyEnvVar?: string;
  nativeMidTurnSteer?: boolean;
}

function inferPrimaryApiKeyEnvVar(
  manifest: BackgroundAgentManifest,
): string | undefined {
  const envVars = manifest.local?.detect.authCheck?.envVarsAny ?? [];
  const apiKeys = envVars.filter((key) => key.endsWith("_API_KEY"));
  if (apiKeys.length === 1) return apiKeys[0];
  if (apiKeys.length > 1) {
    // Allow an agent-specific alias (e.g. CODEX_API_KEY alongside OPENAI_API_KEY).
    const idPrefix = `${manifest.id.toUpperCase().replace(/-/g, "_")}_`;
    const primaryKeys = apiKeys.filter((key) => !key.startsWith(idPrefix));
    if (primaryKeys.length === 1) return primaryKeys[0];
  }
  return undefined;
}

function buildPresetFromManifest(
  manifest: BackgroundAgentManifest,
): AcpPresetCommand | null {
  const local = manifest.local;
  const npxDist = manifest.distribution?.npx;
  if (!local && !npxDist) return null;

  let command: string | undefined;
  let args: readonly string[] = [];

  if (local) {
    if (local.spawn.command !== "$DETECTED") {
      command = local.spawn.command;
      args = local.spawn.args;
    } else if (local.detect.binaries[0]) {
      command = local.detect.binaries[0];
      args = local.spawn.args;
    }
  } else if (npxDist) {
    command = "npx";
    args = ["-y", npxDist.package, ...(npxDist.args ?? [])];
  }

  if (!command) return null;

  // Pure ACP manifests reflect their ACP mid-turn steer capability directly;
  // manifests with a separate native/gateway driver use ACP bridges that do not.
  const nativeMidTurnSteer =
    manifest.driver === "acp_stdio" && !manifest.nativeUpgradeDriver
      ? manifest.capabilities.nativeMidTurnSteer
      : false;

  const apiKeyEnvVar = inferPrimaryApiKeyEnvVar(manifest);
  return {
    command,
    args,
    ...(apiKeyEnvVar ? { apiKeyEnvVar } : {}),
    nativeMidTurnSteer,
  };
}

function buildKnownAcpPresets(): Readonly<Record<string, AcpPresetCommand>> {
  const presets: Record<string, AcpPresetCommand> = {};

  for (const manifest of BUILTIN_BACKGROUND_AGENT_MANIFESTS) {
    const preset = buildPresetFromManifest(manifest);
    if (!preset) continue;

    const idKey = manifest.id.toLowerCase();
    presets[idKey] = preset;

    if (idKey.endsWith("-cli")) {
      const shortAlias = idKey.slice(0, -4);
      if (shortAlias && !(shortAlias in presets)) {
        presets[shortAlias] = preset;
      }
    }

    for (const binary of manifest.local?.detect.binaries ?? []) {
      const binKey = binary.toLowerCase();
      if (binKey && !(binKey in presets)) {
        presets[binKey] = preset;
      }
    }
  }

  return Object.freeze(presets);
}

/**
 * Known ACP CLI presets derived directly from `BUILTIN_BACKGROUND_AGENT_MANIFESTS`
 * so manifests remain the single source of truth for commands, pinned adapter packages,
 * API-key env vars, and native mid-turn steer capabilities.
 */
export const KNOWN_ACP_PRESETS: Readonly<Record<string, AcpPresetCommand>> =
  buildKnownAcpPresets();

export function resolveAcpCommand(
  ctx: DriverConnectionContext,
): AcpPresetCommand {
  const cfg = ctx.commandConfig;
  const key = (cfg?.manifestId ?? ctx.slug).toLowerCase();
  const preset = KNOWN_ACP_PRESETS[key];

  if (cfg?.command && cfg.command !== "$DETECTED") {
    return {
      command: cfg.command,
      args: cfg.args ?? [],
      apiKeyEnvVar: preset?.apiKeyEnvVar,
      nativeMidTurnSteer: preset?.nativeMidTurnSteer,
    };
  }
  if (cfg?.acpAdapterPackage) {
    return {
      command: "npx",
      args: ["-y", cfg.acpAdapterPackage, ...(cfg.args ?? [])],
      apiKeyEnvVar: preset?.apiKeyEnvVar,
      nativeMidTurnSteer: preset?.nativeMidTurnSteer,
    };
  }
  if (preset) {
    return {
      ...preset,
      args: cfg?.args && cfg.args.length > 0 ? cfg.args : preset.args,
    };
  }
  throw new Error(
    `ACP driver "${ctx.slug}" requires commandConfig.command, commandConfig.acpAdapterPackage, or a known manifestId.`,
  );
}
