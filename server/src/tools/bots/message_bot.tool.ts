import { HANDED_OVER } from "@openbot/shared/handoff-markers";
import {
  defineTool,
  type ToolContext,
  type ToolResult,
  z,
} from "@openbot/toolkit/tool";
import type { RunAssertion } from "../../agents/callback-token";
import type { HandoffDesk, HandoffOutcome } from "../../agents/handoff";

export const messageBotInputSchema = z
  .object({
    bot: z.string().describe("Name or ID of the target Bot in the roster."),
    task: z.string().describe("What you are asking that Bot to do."),
    constraints: z.string().optional().describe("Bounds, rules, or systems."),
    expecting: z.string().optional().describe("Expected shape of the answer."),
    attachments: z.array(z.string()).max(5).optional(),
  })
  .strict();

export type MessageBotDeps = {
  readonly desk: HandoffDesk;
  readonly from: RunAssertion;
  readonly beforeSend?: (
    args: z.infer<typeof messageBotInputSchema>,
  ) => Promise<string | undefined>;
};

type MessageBotDetails = HandoffOutcome | { ok: false; refusal: string };

export default defineTool<
  typeof messageBotInputSchema,
  MessageBotDeps,
  MessageBotDetails
>({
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
  async execute(
    args,
    ctx: ToolContext<MessageBotDeps>,
  ): Promise<ToolResult<MessageBotDetails>> {
    const self = await ctx.deps.desk.addressesSelf?.(ctx.deps.from, args.bot);
    if (self) return { content: self, details: { ok: false, refusal: self } };
    const held = await ctx.deps.beforeSend?.(args);
    if (held) return { content: held, details: { ok: false, refusal: held } };
    const outcome = await ctx.deps.desk.send({
      from: ctx.deps.from,
      target: args.bot,
      envelope: {
        task: args.task,
        ...(args.constraints ? { constraints: args.constraints } : {}),
        ...(args.expecting ? { expecting: args.expecting } : {}),
      },
      ...(args.attachments?.length ? { attachments: args.attachments } : {}),
    });
    const content = outcome.ok
      ? `${HANDED_OVER}${outcome.toName}. It has not replied yet: its answer arrives later as a separate message in this conversation. End your turn now with one sentence telling the person you asked it and what for, and do not answer on its behalf. Anything you say is its answer before then would be made up, even if you know the answer yourself.`
      : outcome.refusal;
    return { content, details: outcome };
  },
});
