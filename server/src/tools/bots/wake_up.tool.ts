import { defineTool, z } from "@openbot/toolkit/tool";
import {
  WAKE_UP_MAX_DELAY_MS,
  WAKE_UP_MIN_DELAY_MS,
  WakeUpRefusedError,
  type WakeUpStore,
} from "../../agents/wake-up";
import type { AuditInitiator } from "../../audit";
import { REFUSAL_MARKER } from "../../plugins/tools";

export type WakeUpDeps = {
  readonly store: WakeUpStore;
  readonly botId: string;
  readonly ownerUserId?: string;
  readonly channelId?: string;
  readonly initiator?: AuditInitiator;
  readonly now?: () => Date;
};

export const wakeUpInputSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
    in_minutes: z
      .number()
      .int()
      .min(WAKE_UP_MIN_DELAY_MS / 60_000)
      .max(WAKE_UP_MAX_DELAY_MS / 60_000)
      .optional(),
    at: z.string().datetime({ offset: true }).optional(),
    instruction: z.string().trim().max(2000).optional(),
  })
  .strict();

export default defineTool<typeof wakeUpInputSchema, WakeUpDeps>({
  name: "schedule_follow_up",
  label: "Schedule a follow-up",
  toolset: "bots",
  deferred: true,
  description:
    "Schedule one future follow-up turn for this Bot (1 minute to 7 days ahead) with a stated reason.",
  promptSnippet:
    "Schedule a one-shot follow-up turn 1 minute to 7 days from now.",
  promptGuidelines: [
    "Provide exactly one of in_minutes or at (ISO-8601 timestamp with offset).",
  ],
  access: "write",
  actionKind: "publishing",
  input: wakeUpInputSchema,
  async execute(args, ctx) {
    if ((args.in_minutes === undefined) === (args.at === undefined)) {
      return {
        content: `${REFUSAL_MARKER} Give exactly one of in_minutes or at.`,
      };
    }
    const now = ctx.deps.now ?? (() => new Date());
    const dueAt =
      args.in_minutes !== undefined
        ? new Date(now().getTime() + args.in_minutes * 60_000)
        : new Date(args.at ?? "");
    try {
      const record = await ctx.deps.store.schedule({
        ownerUserId: ctx.deps.ownerUserId ?? ctx.scope.actorId,
        agentId: ctx.deps.botId,
        reason: args.reason,
        dueAt,
        ...(args.instruction ? { instruction: args.instruction } : {}),
        ...(ctx.deps.channelId ? { channelId: ctx.deps.channelId } : {}),
        ...(ctx.deps.initiator ? { initiator: ctx.deps.initiator } : {}),
      });
      return {
        content: `Follow-up scheduled for ${record.dueAt} (id: ${record.id}).`,
        details: record,
      };
    } catch (error) {
      if (error instanceof WakeUpRefusedError) {
        return { content: `${REFUSAL_MARKER} ${error.message}` };
      }
      throw error;
    }
  },
});
