export const CAPABILITIES = [
  "useBots",
  "cloudBrowser",
  "cloudNetwork",
  "cloudComputer",
  "localComputer",
  "customRules",
  "passwordManager",
  "slackTeams",
  "teamBots",
  "ownerApps",
  "isolatedComputers",
  "proactive",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

export function isCapability(value: unknown): value is Capability {
  return (
    typeof value === "string" &&
    (CAPABILITIES as readonly string[]).includes(value)
  );
}

export const CAPABILITY_LABELS: Record<
  Capability,
  { title: string; description: string }
> = {
  useBots: {
    title: "Use Bots",
    description: "Talk to Bots and let them run work in this person's name.",
  },
  cloudBrowser: {
    title: "Cloud browser use",
    description: "Bots may drive the browser on their cloud computer.",
  },
  cloudNetwork: {
    title: "Cloud network access",
    description:
      "Bot computers may reach the internet, within the network policy.",
  },
  cloudComputer: {
    title: "Cloud computer use",
    description:
      "Bots may run commands and read and write files on their computer.",
  },
  localComputer: {
    title: "Local computer access",
    description:
      "Bots may use folders and commands on this person's own machine.",
  },
  customRules: {
    title: "Custom rules",
    description: "People may save their own always-allow and ask-first rules.",
  },
  passwordManager: {
    title: "Password manager",
    description: "People may save logins and hand sign-ins to a Bot's browser.",
  },
  slackTeams: {
    title: "Add Bots to Slack and Teams",
    description: "People may connect a Bot to a Slack or Teams conversation.",
  },
  teamBots: {
    title: "Team Bots",
    description: "People may publish a Bot for the whole team to use.",
  },
  ownerApps: {
    title: "Give apps to their own Bots",
    description:
      "People may let Bots they own use apps they connected themselves.",
  },
  isolatedComputers: {
    title: "Isolated Bots",
    description:
      "People may give a Bot a computer of its own instead of sharing theirs.",
  },
  proactive: {
    title: "Check-ins",
    description:
      "Bots check people's apps in the background and tell them when something needs them.",
  },
};

export const DEFAULT_CAPABILITIES: Record<Capability, boolean> = {
  useBots: true,
  cloudBrowser: true,
  cloudNetwork: true,
  cloudComputer: true,
  localComputer: true,
  customRules: true,
  passwordManager: true,
  slackTeams: true,
  teamBots: true,
  ownerApps: true,
  isolatedComputers: true,
  proactive: true,
};

export type CapabilityRow = {
  scopeKind: "organization" | "role" | "group";
  scopeId: string;
  capability: string;
  allowed: boolean;
};

export type Member = { role: "admin" | "user"; groups: readonly string[] };

export type CapabilityAnswer = {
  allowed: boolean;
  decidedBy: "default" | "organization" | "role" | "group";
  scopeId: string;
};

export type CapabilitySwitch = Omit<CapabilityRow, "allowed"> & {
  allowed: boolean | null;
};

export type EnterpriseSettings = {
  ssoRequired: boolean;
  actionRecording: boolean;
  inactiveComputerDays: number;
  modelAllowlist: { enabled: boolean; models: string[] };
  mcpAllowlist: { enabled: boolean; servers: string[] };
  skillSharing: boolean;
  proactiveDailyRuns: number;
  modelSelection: boolean;
};

export const DEFAULT_ENTERPRISE_SETTINGS: EnterpriseSettings = {
  ssoRequired: false,
  actionRecording: false,
  inactiveComputerDays: 30,
  modelAllowlist: { enabled: false, models: [] },
  mcpAllowlist: { enabled: false, servers: [] },
  skillSharing: false,
  proactiveDailyRuns: 24,
  modelSelection: false,
};

export type NetworkPolicyRow = {
  scopeKind: "organization" | "group";
  scopeId: string;
  mode: "allow_all" | "defaults_plus_allowlist" | "allowlist_only";
  rules: unknown[];
  locked: boolean;
  updatedBy: string | null;
  updatedAt: string;
};

export type ModelUsageSummary = {
  model: string;
  source: string;
  runs: number;
  refused: number;
  people: number;
  lastUsedAt: string;
};
