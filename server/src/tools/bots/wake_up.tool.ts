import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import {
  brandOrgScope,
  defineTool,
  type ToolContext,
  z,
} from "@openbot/toolkit/tool";
import type { AuditInitiator } from "../../audit";
import { REFUSAL_MARKER } from "../../plugins/tools";

export const WAKE_UP_MIN_DELAY_MS = 60_000;
export const WAKE_UP_MAX_DELAY_MS = 7 * 24 * 60 * 60_000;
export const WAKE_UP_MAX_PENDING = 5;

export const wakeUpScheduleSchema = z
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
  .strict()
  .refine((v) => (v.in_minutes === undefined) !== (v.at === undefined), {
    message: "Give exactly one of in_minutes or at.",
  });

type ScheduleFn = (input: {
  ownerUserId: string;
  agentId: string;
  reason: string;
  dueAt: Date;
  instruction?: string;
  initiator?: AuditInitiator;
}) => Promise<{ id: string; dueAt: string }>;

export type WakeUpToolDeps = {
  readonly schedule: ScheduleFn;
  readonly agentId: string;
  readonly initiator?: AuditInitiator;
  readonly now?: () => Date;
};

const scheduleFollowUpTool = defineTool({
  name: "schedule_follow_up",
  label: "Schedule a follow-up",
  toolset: "bots",
  deferred: true,
  description:
    "Wake yourself up once later (1 minute to 7 days) to continue work without the person asking.",
  promptSnippet:
    "Schedule a one-shot follow-up turn 1 minute to 7 days from now.",
  promptGuidelines: [
    "Provide exactly one of in_minutes or at (ISO-8601 timestamp with offset).",
  ],
  access: "write",
  actionKind: "publishing",
  input: wakeUpScheduleSchema,
  async execute(args, ctx: ToolContext<WakeUpToolDeps>) {
    const now = ctx.deps.now ?? (() => new Date());
    const dueAt =
      args.at !== undefined
        ? new Date(args.at)
        : new Date(now().getTime() + (args.in_minutes ?? 0) * 60_000);
    const record = await ctx.deps.schedule({
      ownerUserId: ctx.scope.actorId,
      agentId: ctx.deps.agentId,
      reason: args.reason,
      dueAt,
      ...(args.instruction ? { instruction: args.instruction } : {}),
      ...(ctx.deps.initiator ? { initiator: ctx.deps.initiator } : {}),
    });
    return {
      content: JSON.stringify({ scheduled: record.id, dueAt: record.dueAt }),
      details: { scheduled: record.id, dueAt: record.dueAt },
    };
  },
});

export default scheduleFollowUpTool;

export type WakeUpStoreLike = {
  schedule: ScheduleFn;
  list(
    ownerUserId: string,
    agentId: string,
  ): Promise<
    Array<{ id: string; reason: string; dueAt: string; state: string }>
  >;
  cancel(
    ownerUserId: string,
    agentId: string,
    id: string,
    initiator?: AuditInitiator,
  ): Promise<boolean>;
};

export const buildWakeUpGrantedTools = (options: {
  store: WakeUpStoreLike;
  ownerUserId: string;
  agentId: string;
  initiator?: AuditInitiator;
  now?: () => Date;
}): GrantedTool[] => {
  const { store, ownerUserId, agentId, initiator } = options;
  const now = options.now ?? (() => new Date());
  const make = <T>(
    name: string,
    description: string,
    parameters: z.ZodType<T>,
    run: (value: T) => Promise<string>,
  ): GrantedTool => ({
    name,
    ref: `lifecycle/${name}`,
    description,
    parameters,
    async execute(args) {
      const parsed = parameters.safeParse(args);
      if (!parsed.success)
        return `${REFUSAL_MARKER} ${parsed.error.issues[0]?.message ?? "Invalid follow-up arguments."}`;
      try {
        return await run(parsed.data);
      } catch (e) {
        if (e instanceof Error && e.name === "WakeUpRefusedError")
          return `${REFUSAL_MARKER} ${e.message}`;
        throw e;
      }
    },
  });
  return [
    make(
      "schedule_follow_up",
      `Wake yourself up later to continue this work without the person asking: once, at one moment between 1 minute and 7 days from now. Give the reason (shown to the person) and either in_minutes or an ISO-8601 time in at. At most ${WAKE_UP_MAX_PENDING} may be waiting at once. Use it when something needs checking again later, not to repeat on a schedule (that is a routine).`,
      wakeUpScheduleSchema,
      async (v) =>
        (
          await scheduleFollowUpTool.execute(v, {
            scope: brandOrgScope({
              orgId: "default",
              actorId: ownerUserId || "system",
              role: "user",
            }),
            signal: new AbortController().signal,
            safeFetch: fetch,
            deps: { schedule: store.schedule, agentId, initiator, now },
          })
        ).content,
    ),
    make(
      "list_follow_ups",
      "List the follow-ups you have scheduled for yourself with this person.",
      z.object({}).strict(),
      async () =>
        JSON.stringify(
          (await store.list(ownerUserId, agentId))
            .filter((r) => r.state !== "done")
            .map(({ id, reason, dueAt, state }) => ({
              id,
              reason,
              dueAt,
              state,
            })),
        ),
    ),
    make(
      "cancel_follow_up",
      "Cancel a follow-up you scheduled that has not started yet.",
      z.object({ id: z.string().min(1).max(400) }).strict(),
      async ({ id }) =>
        JSON.stringify({
          cancelled: await store.cancel(ownerUserId, agentId, id, initiator),
        }),
    ),
  ];
};
