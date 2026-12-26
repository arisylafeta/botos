/** Hard character ceiling for Tier-1 `<available_skills>` system-prompt index. */
export const SKILL_INDEX_MAX_CHARS = 4_000;

/** Default maximum byte size when reading a Tier-3 bundled skill resource. */
export const DEFAULT_MAX_RESOURCE_BYTES = 256 * 1024;

export type SkillPosture = "full" | "compact_categories";

export type SkillFrontmatter = {
  name: string;
  description: string;
  category: string;
  tags: readonly string[];
  tools: readonly string[];
};

export type SkillIndexEntry = SkillFrontmatter & {
  rootDir: string;
  skillDir: string;
  skillFile: string;
  mtimeMs: number;
};

export type SkillIndexOptions = {
  /** Requested cap; clamped to `<= SKILL_INDEX_MAX_CHARS` (4,000). */
  maxChars?: number;
  /** Optional starting posture; `"full"` demotes automatically when over budget. */
  posture?: SkillPosture;
};

export type SkillIndexResult = {
  xml: string;
  posture: SkillPosture;
  totalSkills: number;
  includedSkills: number;
  truncated: boolean;
  charLength: number;
  cached: boolean;
  entries: readonly SkillIndexEntry[];
};

export type LoadedSkill = {
  frontmatter: SkillFrontmatter;
  body: string;
  raw: string;
  skillDir: string;
  skillFile: string;
  resources: readonly string[];
};

export type SkillResourceResult = {
  relativePath: string;
  resolvedPath: string;
  content: string;
  bytes: number;
};

export class SkillTraversalError extends Error {
  readonly attemptedPath: string;
  readonly reason: string;

  constructor(attemptedPath: string, reason: string) {
    super(`Refusing skill path "${attemptedPath}": ${reason}`);
    this.name = "SkillTraversalError";
    this.attemptedPath = attemptedPath;
    this.reason = reason;
  }
}

export class SkillNotFoundError extends Error {
  readonly skillName: string;

  constructor(skillName: string) {
    super(`Skill "${skillName}" was not found in any configured skill root.`);
    this.name = "SkillNotFoundError";
    this.skillName = skillName;
  }
}
