import { PICKED_SKILL_PROP } from "@openbot/toolkit/turn-types";
import { textOf } from "../agents/message-text";

export { PICKED_SKILL_PROP };

export type PickableSkill = {
  slug: string;
  title: string;
  instructions?: string;
};

export type PickedSkillInput = {
  messages: readonly { role?: string; content?: unknown }[];
  forwardedProps?: unknown;
};

export function latestUserText(
  messages: readonly { role?: string; content?: unknown }[],
): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    if (typeof message.content === "string") return message.content;
    return textOf(message.content);
  }
  return "";
}

export function leadingSkillCommand(text: string): string | undefined {
  return /^\s*\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/.exec(text)?.[1];
}

export function pickedSkillCommand(
  input: PickedSkillInput,
): string | undefined {
  const props = input.forwardedProps as Record<string, unknown> | undefined;
  const stated = props?.[PICKED_SKILL_PROP];
  if (typeof stated === "string") return stated;
  return leadingSkillCommand(latestUserText(input.messages));
}

export function pickedSkillGuidance(
  input: PickedSkillInput,
  held: readonly PickableSkill[],
): string | undefined {
  const command = pickedSkillCommand(input);
  if (!command) return undefined;
  const skill = held.find((candidate) => candidate.slug === command);
  const instructions = skill?.instructions?.trim();
  if (!skill || !instructions) return undefined;
  return [
    `The person picked the skill "${skill.title || skill.slug}" (/${skill.slug}) for their latest message. Follow its instructions for this reply:`,
    instructions,
  ].join("\n\n");
}
