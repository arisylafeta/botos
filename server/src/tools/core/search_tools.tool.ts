import { defineTool, z } from "@openbot/toolkit/tool";
import {
  createToolsFoundPayload,
  type ToolLoadout,
} from "../../runtime/tool-loadout";

export type SearchToolsDeps = {
  readonly loadout: ToolLoadout;
};

export const searchToolsInputSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe(
        "Keywords describing the capability or action you need (e.g. 'send email', 'web search', 'generate image').",
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(24)
      .optional()
      .describe("Maximum number of matching tools to load (default 8)."),
  })
  .strict();

export default defineTool<typeof searchToolsInputSchema, SearchToolsDeps>({
  name: "search_tools",
  label: "Search available tools",
  toolset: "core",
  description:
    "Search and load additional tools granted to this Bot by keyword or capability. Loaded tools stay active for the next few turns.",
  promptSnippet: "Search and activate additional granted tools by keyword.",
  promptGuidelines: [
    "Call this before claiming a capability is unavailable.",
    "Wait for the result before deciding what tools you hold.",
  ],
  access: "read",
  input: searchToolsInputSchema,
  async execute(args, ctx) {
    const matches = ctx.deps.loadout.search(args.query, args.limit ?? 8);
    if (matches.length === 0) {
      return {
        content: `No additional granted tools matched "${args.query}".`,
        details: { matched: [] as string[], query: args.query },
      };
    }
    const names = matches.map((m) => m.name);
    const body = matches
      .map(
        (m) =>
          `- ${m.name} (${m.toolset}): ${m.promptSnippet || m.description}`,
      )
      .join("\n");
    return createToolsFoundPayload(
      names,
      `Loaded ${names.length} tool${names.length === 1 ? "" : "s"}:\n${body}`,
      { query: args.query, matched: names },
    );
  },
});
