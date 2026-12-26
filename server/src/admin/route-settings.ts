import { z } from "zod";
import type { EnterpriseSettings } from "./capability-types";
import type { EnterpriseStore } from "./settings-store";

const MODEL = z.string().trim().min(1).max(200);
const SERVER = z.string().trim().min(1).max(200);
const DAILY_RUNS_ERROR = "Enter a whole number of check-ins from 1 to 1440.";

const settingSchemas = {
  ssoRequired: z.boolean(),
  actionRecording: z.boolean(),
  inactiveComputerDays: z.number().int().min(0).max(3650),
  modelAllowlist: z.strictObject({
    enabled: z.boolean(),
    models: z.array(MODEL).max(500),
  }),
  mcpAllowlist: z.strictObject({
    enabled: z.boolean(),
    servers: z.array(SERVER).max(500),
  }),
  skillSharing: z.boolean(),
  modelSelection: z.boolean(),
  proactiveDailyRuns: z
    .number({ error: DAILY_RUNS_ERROR })
    .int({ error: DAILY_RUNS_ERROR })
    .min(1, { error: DAILY_RUNS_ERROR })
    .max(1440, { error: DAILY_RUNS_ERROR }),
} satisfies {
  [K in keyof EnterpriseSettings]: z.ZodType<EnterpriseSettings[K]>;
};

export type ParsedSetting = {
  [K in keyof EnterpriseSettings]: { key: K; value: EnterpriseSettings[K] };
}[keyof EnterpriseSettings];

export function parseSettingEntry(
  rawKey: string,
  rawValue: unknown,
): { ok: true; entry: ParsedSetting } | { ok: false; error: string } {
  const check = <K extends keyof EnterpriseSettings>(
    key: K,
  ): { ok: true; entry: ParsedSetting } | { ok: false; error: string } => {
    const parsed = settingSchemas[key].safeParse(rawValue);
    return parsed.success
      ? { ok: true, entry: { key, value: parsed.data } as ParsedSetting }
      : {
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Invalid value.",
        };
  };
  switch (rawKey) {
    case "ssoRequired":
    case "actionRecording":
    case "inactiveComputerDays":
    case "modelAllowlist":
    case "mcpAllowlist":
    case "skillSharing":
    case "modelSelection":
    case "proactiveDailyRuns":
      return check(rawKey);
    default:
      return { ok: false, error: "Unknown setting." };
  }
}

export async function persistSetting(
  store: EnterpriseStore,
  entry: ParsedSetting,
  by: string,
): Promise<void> {
  switch (entry.key) {
    case "ssoRequired":
      return store.setSetting("ssoRequired", entry.value, by);
    case "actionRecording":
      return store.setSetting("actionRecording", entry.value, by);
    case "inactiveComputerDays":
      return store.setSetting("inactiveComputerDays", entry.value, by);
    case "modelAllowlist":
      return store.setSetting("modelAllowlist", entry.value, by);
    case "mcpAllowlist":
      return store.setSetting("mcpAllowlist", entry.value, by);
    case "skillSharing":
      return store.setSetting("skillSharing", entry.value, by);
    case "modelSelection":
      return store.setSetting("modelSelection", entry.value, by);
    case "proactiveDailyRuns":
      return store.setSetting("proactiveDailyRuns", entry.value, by);
  }
}
