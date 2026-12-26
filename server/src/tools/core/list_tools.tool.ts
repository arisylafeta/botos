import { defineTool, z } from "@openbot/toolkit/tool";
import type { ToolLoadout } from "../../runtime/tool-loadout";

export type ListToolsDeps = { readonly loadout: ToolLoadout };

export const listToolsInputSchema = z
  .object({
    toolset: z.string().trim().min(1).max(64).optional(),
    include_active: z.boolean().optional(),
  })
  .strict();

export default defineTool<typeof listToolsInputSchema, ListToolsDeps>({
  name: "list_tools",
  label: "List available tools",
  toolset: "core",
  description:
    "List toolsets and tool names granted for this run. Call search_tools to load a deferred tool before invoking it.",
  promptSnippet:
    "List granted toolsets and available tools for this conversation.",
  promptGuidelines: [
    "Only lists tools explicitly granted to this run.",
    "Use search_tools to activate a listed tool before calling it.",
  ],
  access: "read",
  input: listToolsInputSchema,
  async execute(args, ctx) {
    const items = ctx.deps.loadout.list({
      toolset: args.toolset,
      includeActive: args.include_active ?? true,
    });
    const active = items.filter((t) => t.status === "active");
    const deferred = items.filter((t) => t.status === "deferred");
    const lines: string[] = [];
    if (active.length > 0) {
      lines.push(`Active: ${active.map((t) => t.name).join(", ")}`);
    }
    if (deferred.length > 0) {
      const grouped = new Map<string, string[]>();
      for (const item of deferred) {
        const list = grouped.get(item.toolset) ?? [];
        list.push(item.name);
        grouped.set(item.toolset, list);
      }
      for (const [ts, names] of [...grouped.entries()].sort((a, b) =>
        a[0].localeCompare(b[0]),
      )) {
        lines.push(`Available (${ts}): ${names.join(", ")}`);
      }
    }
    if (lines.length === 0) {
      lines.push("No matching tools are available in this conversation.");
    }
    return {
      content: lines.join("\n"),
      details: { active, deferred, total: items.length },
    };
  },
});
