import { defineTool, z } from "@openbot/toolkit/tool";
import type { RunAssertion } from "../../agents/callback-token";
import type { HandoffDesk } from "../../agents/handoff";
import { handoffTool, type PrivateShareGate } from "../../agents/handoff-tool";
import type { ApprovalGate } from "../../approvals/types";

export type MessageBotDeps = {
  readonly desk: HandoffDesk;
  readonly from: RunAssertion;
  readonly hasSomebodyToAsk: boolean;
  readonly maxDepth: number;
  readonly maxPerRun: number;
  readonly reachable?: readonly { id: string; name: string }[];
  readonly approvalGate?: ApprovalGate;
  readonly privateShare?: PrivateShareGate;
};

export const messageBotInputSchema = z
  .object({
    bot: z
      .string()
      .trim()
      .min(1)
      .describe(
        "The name of the Bot to hand this to, as it appears in the roster",
      ),
    task: z
      .string()
      .trim()
      .min(1)
      .describe("What you are asking that Bot to do, in a sentence or two"),
    constraints: z
      .string()
      .optional()
      .describe(
        "Anything that bounds the work: a date range, a system to look in, a rule it must not break",
      ),
    expecting: z
      .string()
      .optional()
      .describe(
        "What a good answer looks like coming back: a list, a number, a recommendation with reasons",
      ),
    attachments: z
      .array(z.string())
      .max(5)
      .optional()
      .describe(
        "Optional attachment IDs (from /api/attachments/<id>) in this conversation to share with the target Bot.",
      ),
  })
  .strict();

export default defineTool<typeof messageBotInputSchema, MessageBotDeps>({
  name: "message_bot",
  label: "Ask another Bot",
  toolset: "bots",
  deferred: true,
  description:
    "Hand a piece of work to another Bot in this workspace and let it answer for itself.",
  promptSnippet:
    "Delegate a bounded task to another granted Bot in this workspace.",
  promptGuidelines: [
    "Use only when work needs another Bot's role; state task, constraints, and expected output.",
  ],
  access: "write",
  actionKind: "sending",
  input: messageBotInputSchema,
  async execute(args, ctx) {
    const tool = handoffTool(ctx.deps);
    if (!tool) {
      return {
        content:
          "That handoff was not sent: no other Bot can be reached from this run.",
      };
    }
    const content = await tool.execute(args, { signal: ctx.signal });
    return { content };
  },
});
