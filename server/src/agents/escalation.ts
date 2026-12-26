import { PUT_TO } from "@openbot/shared/handoff-markers";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { brandOrgScope } from "@openbot/toolkit/tool";
import type { AuditStore } from "../audit";
import escalateTool, {
  type EscalationRoute,
  escalateInputSchema,
  type QuestionPart,
  questionPartSchema,
} from "../tools/bots/escalate.tool";
import type { RunAssertion } from "./callback-token";

export const ESCALATE_TOOL = "ask_person";
export { type EscalationRoute, PUT_TO, type QuestionPart, questionPartSchema };

export const askTheirOwnPerson: EscalationRoute = async () => ({
  reached: "the person in this conversation",
});

export function escalationTool(options: {
  from: RunAssertion;
  route: EscalationRoute;
  auditStore?: AuditStore;
}): GrantedTool {
  const { from, route, auditStore } = options;
  return {
    name: ESCALATE_TOOL,
    ref: `bot/${ESCALATE_TOOL}`,
    description:
      "Put a question to a person only when you cannot go on without them: a wrong guess would " +
      "send, delete, pay or do something else hard to undo; the possible readings would lead to " +
      "materially different work; or only they know the answer. Otherwise make the call, say what " +
      "you assumed, and keep going. Do everything that does not depend on the answer before you " +
      "ask. Prefer it to asking another Bot when no other Bot could settle it either. Say what you " +
      "need and why, then stop and wait for their answer. Put each decision in `parts`, one " +
      "entry each: one decision is a single entry, and several are separate entries rather than " +
      "numbered inside one sentence. `options` is optional: give it when you can name the likely " +
      "answers, and leave it out when the person types the answer, such as a city, a name or a date.",
    parameters: escalateInputSchema,
    execute: async (args: unknown) => {
      const parsed = escalateInputSchema.safeParse(args);
      if (!parsed.success) {
        return "That was not put to anybody: say what you need a person to answer.";
      }
      const out = await escalateTool.execute(parsed.data, {
        scope: brandOrgScope({
          orgId: "default",
          actorId: from.actorId || "system",
          role: "user",
        }),
        signal: new AbortController().signal,
        safeFetch: fetch,
        deps: { from, route, auditStore },
      });
      return out.content;
    },
  };
}
