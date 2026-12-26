import {
  type BackgroundAgentDriverId,
  type BackgroundAgentLimitsConfig,
  BackgroundAgentLimitsConfigSchema,
  DEFAULT_BACKGROUND_AGENT_LIMITS,
  driverRunsHostSubprocess,
  type ExecutionLocality,
} from "@openbot/shared/background-agents";
import type { AuthenticatedActor } from "../auth/guards";
import { currentEdition, type Edition } from "../edition";
import { BgAgentForbiddenError } from "./errors";

export const BG_AGENT_PLUGIN_GRANT_KIND = "background_agent" as const;

export type BgAgentActor = Pick<AuthenticatedActor, "id" | "role">;

export type BotGrantPolicy = "auto" | "ask";

export type PersistedBackgroundAgentLimits = BackgroundAgentLimitsConfig & {
  botGrantPolicies?: Record<string, BotGrantPolicy>;
};

/**
 * Edition boundary resolver for local-host CLI scanning and subprocess execution:
 * enabled in `personal` edition or when explicitly opted in via
 * `SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS=true|1`.
 */
export function parseAllowLocalHostDetect(
  edition: Edition,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS?.trim().toLowerCase();
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return edition === "personal";
}

export function isLocalHostSubprocessAllowed(
  override?: boolean,
  edition?: Edition,
): boolean {
  if (override !== undefined) return override;
  return parseAllowLocalHostDetect(edition ?? currentEdition());
}

export function assertLocalHostSubprocessAllowed(
  driver: BackgroundAgentDriverId,
  locality: ExecutionLocality,
  options?: {
    allowLocalHostSubprocess?: boolean;
    edition?: Edition;
    actionLabel?: string;
  },
): void {
  if (
    !isLocalHostSubprocessAllowed(
      options?.allowLocalHostSubprocess,
      options?.edition,
    ) &&
    driverRunsHostSubprocess(driver, locality)
  ) {
    const label = options?.actionLabel ?? "Local host Background Agents";
    throw new BgAgentForbiddenError(
      `${label} are disabled on hosted team deployments. Use a Desktop bridge or remote gateway instead, or opt in explicitly with SUPABOTS_ALLOW_LOCAL_BACKGROUND_AGENTS=true.`,
    );
  }
}

export function readBotGrantPolicies(
  limitsConfig: unknown,
): Record<string, BotGrantPolicy> {
  if (
    !limitsConfig ||
    typeof limitsConfig !== "object" ||
    Array.isArray(limitsConfig)
  ) {
    return {};
  }
  const rawPolicies = (limitsConfig as { botGrantPolicies?: unknown })
    .botGrantPolicies;
  if (
    !rawPolicies ||
    typeof rawPolicies !== "object" ||
    Array.isArray(rawPolicies)
  ) {
    return {};
  }
  const out: Record<string, BotGrantPolicy> = {};
  for (const [botId, value] of Object.entries(
    rawPolicies as Record<string, unknown>,
  )) {
    if (botId && (value === "auto" || value === "ask")) {
      out[botId] = value;
    }
  }
  return out;
}

export function getBotGrantPolicy(
  limitsConfig: unknown,
  botId: string,
): BotGrantPolicy {
  return readBotGrantPolicies(limitsConfig)[botId] ?? "auto";
}

export function mergeLimitsPreservingGrantPolicies(
  existing: unknown,
  patch?: Partial<BackgroundAgentLimitsConfig>,
  overridePolicies?: Record<string, BotGrantPolicy>,
): PersistedBackgroundAgentLimits {
  const existingRecord =
    existing && typeof existing === "object" && !Array.isArray(existing)
      ? (existing as Partial<BackgroundAgentLimitsConfig>)
      : {};
  const parsed = BackgroundAgentLimitsConfigSchema.parse({
    ...DEFAULT_BACKGROUND_AGENT_LIMITS,
    ...existingRecord,
    ...(patch ?? {}),
  });
  const { botGrantPolicies: _dropped, ...base } =
    parsed as PersistedBackgroundAgentLimits;
  const policies = overridePolicies ?? readBotGrantPolicies(existing);
  return Object.keys(policies).length > 0
    ? { ...base, botGrantPolicies: policies }
    : base;
}
