import { defineTool, z } from "@openbot/toolkit/tool";
import type { RunAssertion } from "../../agents/callback-token";
import { type EscalationRoute, escalationTool } from "../../agents/escalation";
import type { AuditStore } from "../../audit";

export type EscalateDeps = {
  readonly from: RunAssertion;
  readonly route: EscalationRoute;
  readonly auditStore?: AuditStore;
};

const strictQuestionPartSchema = z
  .object({
    header: z.string().trim().min(1).max(40),
    question: z.string().trim().min(1).max(500),
    options: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
  })
  .strict();

export const escalateInputSchema = z
  .object({
    question: z
      .string()
      .trim()
      .min(1)
      .describe("The question you need a person to answer, in one sentence"),
    why: z
      .string()
      .optional()
      .describe(
        "Why this needs a person rather than you: what you cannot settle on your own",
      ),
    parts: z.array(strictQuestionPartSchema).min(1).max(6).optional(),
  })
  .strict();

export default defineTool<typeof escalateInputSchema, EscalateDeps>({
  name: "ask_person",
  label: "Ask a person",
  toolset: "bots",
  deferred: true,
  description:
    "Put a question to a person only when you cannot proceed without their judgement or information.",
  promptSnippet:
    "Escalate a blocking question or choice to the person when you cannot proceed.",
  promptGuidelines: [
    "Finish work that does not depend on the answer before calling.",
    "Put each decision in parts with optional choices.",
  ],
  access: "write",
  actionKind: "sending",
  input: escalateInputSchema,
  async execute(args, ctx) {
    const tool = escalationTool(ctx.deps);
    const content = await tool.execute(args, { signal: ctx.signal });
    return { content };
  },
});
