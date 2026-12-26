import { textOf } from "../agents/message-text";

/**
 * Pass-1 LLM tool selector retired (Wave 1 A08): zero LLM calls.
 * Kept as a minimal deterministic compat stub for agent-builder & legacy tests.
 */
export type SelectableSkill = {
  slug: string;
  title: string;
  summary: string;
  tools: readonly string[];
  instructions?: string;
};

export type SelectableTool = { ref: string };

export type SelectionReason =
  | "under-floor"
  | "nothing-declared"
  | "unavailable"
  | "nothing-chosen"
  | "selected";

export type Selection<Tool extends SelectableTool> = {
  offered: Tool[];
  skills: string[];
  chosen: Tool[];
  reason: SelectionReason;
  granted: number;
  limit?: number;
};

export const SELECTION_FLOOR = 12;

export async function selectTools<Tool extends SelectableTool>(input: {
  tools: readonly Tool[];
  skills: readonly SelectableSkill[];
  text: string;
  choose?: (prompt: string, signal?: AbortSignal) => unknown;
  signal?: AbortSignal;
  floor?: number;
}): Promise<Selection<Tool>> {
  input.signal?.throwIfAborted();
  const reason: SelectionReason =
    input.tools.length <= (input.floor ?? SELECTION_FLOOR)
      ? "under-floor"
      : "unavailable";
  return {
    offered: [...input.tools],
    skills: [],
    chosen: [],
    reason,
    granted: input.tools.length,
  };
}

export function latestUserText(
  messages: readonly { role?: string; content?: unknown }[],
): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.role === "user") {
      return typeof m.content === "string" ? m.content : textOf(m.content);
    }
  }
  return "";
}
