/**
 * Pass-1 LLM tool selector retired (Wave 1 A08): zero LLM calls.
 * Kept as a minimal type-only & deterministic compat stub for agent-builder.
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
