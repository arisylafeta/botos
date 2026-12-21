import type { Tool } from "@ag-ui/client";
import type {
  LearnedSkillContent,
  LearningDeliveryStatus,
  LearningSettings,
  LearningTarget,
} from "@openbot/shared/learning";
import type { IntelligenceClientLike } from "../intelligence-types";
import type { LearningSettingsStore } from "./settings";
import type { OpenSkillSource } from "./sharing";

export type LearnedSkillInvocation = {
  readonly catalog: string;
  readonly tools: readonly Tool[];
  execute(name: string, args: unknown): Promise<string>;
};

export type AcquireLearnedSkills = (
  agentId: string,
  signal?: AbortSignal,
  userId?: string,
) => Promise<LearnedSkillInvocation | undefined>;

export const LEARNED_SKILL_TOOL_NAMES = new Set([
  "copilotkit_load_skill",
  "copilotkit_read_skill_file",
]);

export type LearnedSkillsRead =
  | {
      skills: LearnedSkillContent[];
      revision?: string;
    }
  | {
      unavailable: "off" | "unavailable";
    };

export type LearningRuntime = {
  acquire: AcquireLearnedSkills;
  status: () => Promise<LearningDeliveryStatus>;
  containerSkills: (containerId: string) => Promise<LearnedSkillsRead>;
  personalSkills: (userId: string) => Promise<LearnedSkillsRead>;
};

export type PersonalSkillSources = {
  containerFor: (userId: string) => string;
  opened: () => Promise<OpenSkillSource[]>;
  withheld: (userId: string) => Promise<ReadonlySet<string>>;
};

export function clearLearningRevisionFallback(
  _containerId?: string,
  _agentId?: string,
): void {
  // No-op: CopilotKit Cloud learned-skills runtime removed in LIB-4.
}

export function createLearningRuntime(_options: {
  client: IntelligenceClientLike;
  settings: LearningSettingsStore;
  personal?: PersonalSkillSources;
  onMissingContainer?: (
    containerId: string,
    target: LearningTarget,
    settings: LearningSettings,
  ) => void;
}): LearningRuntime {
  return {
    acquire: async () => undefined,
    status: async () => "disabled" as unknown as LearningDeliveryStatus,
    containerSkills: async () => ({ unavailable: "unavailable" }),
    personalSkills: async () => ({ unavailable: "unavailable" }),
  };
}
