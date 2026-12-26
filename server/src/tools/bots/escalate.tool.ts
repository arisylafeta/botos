import { PUT_TO } from "@openbot/shared/handoff-markers";
import {
  defineTool,
  type ToolContext,
  type ToolResult,
  z,
} from "@openbot/toolkit/tool";
import type { RunAssertion } from "../../agents/callback-token";
import {
  type AuditInitiator,
  type AuditStore,
  recordAuditEvent,
} from "../../audit";

export const questionPartSchema = z
  .object({
    header: z.string().trim().min(1).max(40),
    question: z.string().trim().min(1).max(500),
    options: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
  })
  .strict();

export type QuestionPart = z.infer<typeof questionPartSchema>;

export type EscalationRoute = (input: {
  actorId: string;
  botId: string;
  threadId?: string;
  runId: string;
  initiator?: AuditInitiator;
  question: string;
  why?: string;
  parts?: QuestionPart[];
}) => Promise<{ reached: string } | { refusal: string }>;

export const escalateInputSchema = z
  .object({
    question: z.string().describe("Question a person needs to answer."),
    why: z.string().optional().describe("Why this needs a person."),
    parts: z.array(questionPartSchema).min(1).max(6).optional(),
  })
  .strict();

export type EscalateDeps = {
  readonly from: RunAssertion;
  readonly route: EscalationRoute;
  readonly auditStore?: AuditStore;
};

const stripEmptyOptions = (part: QuestionPart): QuestionPart => {
  if (part.options?.length) return part;
  const { options: _omit, ...rest } = part;
  return rest;
};

type EscalateDetails =
  | { ok: false }
  | { reached: string }
  | { refusal: string };

export default defineTool<
  typeof escalateInputSchema,
  EscalateDeps,
  EscalateDetails
>({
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
  async execute(
    args,
    ctx: ToolContext<EscalateDeps>,
  ): Promise<ToolResult<EscalateDetails>> {
    const question = args.question.trim();
    if (!question) {
      return {
        content:
          "That was not put to anybody: say what you need a person to answer.",
        details: { ok: false },
      };
    }
    const { from, route, auditStore } = ctx.deps;
    let thrown: string | undefined;
    let outcome: { reached: string } | { refusal: string };
    try {
      outcome = await route({
        actorId: from.actorId,
        botId: from.botId,
        ...(from.threadId ? { threadId: from.threadId } : {}),
        runId: from.runId,
        ...(from.initiator ? { initiator: from.initiator } : {}),
        question,
        ...(args.why ? { why: args.why } : {}),
        ...(args.parts ? { parts: args.parts.map(stripEmptyOptions) } : {}),
      });
    } catch (error) {
      thrown = (error instanceof Error ? error.message : String(error)).slice(
        0,
        400,
      );
      outcome = {
        refusal:
          "That did not reach anybody: nobody could be asked just now. Say so plainly, answer " +
          "only what you can settle yourself, and do not tell them a person has been asked.",
      };
    }
    if (auditStore) {
      await recordAuditEvent(auditStore, {
        eventType:
          "reached" in outcome ? "agent.escalated" : "agent.escalation_failed",
        targetType: "agent",
        targetId: from.botId,
        ...(from.actorId ? { actorUserId: from.actorId } : {}),
        ...(from.initiator ? { initiator: from.initiator } : {}),
        payload: {
          bot: from.botId,
          run: from.runId,
          question,
          ...(args.why ? { why: args.why } : {}),
          ...("reached" in outcome
            ? { reached: outcome.reached }
            : { reason: outcome.refusal }),
          ...(thrown ? { failure: thrown } : {}),
        },
      });
    }
    const content =
      "reached" in outcome
        ? `${PUT_TO}${outcome.reached}. Ask it in your own words now, plainly, and stop there: do not answer it yourself and do not hand it to another Bot.`
        : outcome.refusal;
    return { content, details: outcome };
  },
});
