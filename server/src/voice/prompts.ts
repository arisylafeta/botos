import { readFileSync } from "node:fs";
import { join } from "node:path";

export type VoicePromptName = "live-voice-system" | "live-brain-system";

export type VoicePromptVars = {
  agentName: string;
  agentTitle?: string;
  agentRole?: string;
};

const templateCache = new Map<VoicePromptName, string>();

function readPromptTemplate(name: VoicePromptName): string {
  const cached = templateCache.get(name);
  if (cached !== undefined) return cached;
  const content = readFileSync(
    join(import.meta.dir, "prompts", `${name}.md`),
    "utf8",
  );
  templateCache.set(name, content);
  return content;
}

export function loadVoicePrompt(
  name: VoicePromptName,
  vars: VoicePromptVars,
): string {
  const template = readPromptTemplate(name);
  const replacements: Record<string, string> = {
    agentNameJson: JSON.stringify(vars.agentName),
    agentTitleLine: vars.agentTitle
      ? `Your title: ${JSON.stringify(vars.agentTitle)}.\n`
      : "",
    agentRoleLine: vars.agentRole
      ? `Your standing role: ${JSON.stringify(vars.agentRole)}\n`
      : "",
  };
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) =>
    Object.hasOwn(replacements, key) ? (replacements[key] ?? "") : match,
  );
}
