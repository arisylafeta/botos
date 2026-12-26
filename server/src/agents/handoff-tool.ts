import { HANDED_OVER } from "@openbot/shared/handoff-markers";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  type ApprovalGate,
  ApprovalRefusedError,
  currentApprovalContext,
} from "../approvals/types";
import { type AuditStore, PERSON_INITIATOR, recordAuditEvent } from "../audit";
import type { Database } from "../db/client";
import { workItems } from "../db/schema";
import { REFUSAL_MARKER } from "../plugins/tools";
import type {
  CheckPrivateShare,
  PrivateShareInput,
  ShareAudience,
} from "../proactive/private-share";
import type { RunAssertion } from "./callback-token";
import {
  ESCALATE_TOOL,
  type EscalationRoute,
  escalationTool,
  PUT_TO,
} from "./escalation";
import { HANDOFF_KIND, type HandoffCaps, type HandoffDesk } from "./handoff";
import type { HandoffWork } from "./handoff-types";

export const HANDOFF_TOOL = "message_bot";
export { HANDED_OVER };

const parameters = z.object({
  bot: z
    .string()
    .describe(
      "The name of the Bot to hand this to, as it appears in the roster",
    ),
  task: z
    .string()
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
});

function offeredParameters(reachable: readonly { id: string; name: string }[]) {
  const counts = new Map<string, number>();
  for (const b of reachable)
    counts.set(
      b.name.toLowerCase(),
      (counts.get(b.name.toLowerCase()) ?? 0) + 1,
    );
  const choices = reachable.map((b) =>
    (counts.get(b.name.toLowerCase()) ?? 0) > 1 ? b.id : b.name,
  );
  const [first, ...rest] = choices;
  if (first === undefined) return parameters;
  return parameters.extend({
    bot: z
      .enum([first, ...rest])
      .describe(
        `The Bot to hand this to. The ones you can ask: ${choices.join(", ")}`,
      ),
  });
}

export type PrivateShareGate = {
  check: CheckPrivateShare;
  audienceFor: (
    from: RunAssertion,
    target: string,
  ) => Promise<ShareAudience | null>;
  questionAudience?: (from: RunAssertion) => Promise<{
    audience: ShareAudience;
    origin: PrivateShareInput["origin"];
  } | null>;
};

async function sharePermission(
  gate: PrivateShareGate,
  input: {
    from: RunAssertion;
    audience: ShareAudience;
    origin: PrivateShareInput["origin"];
    content: (string | undefined)[];
    refused: string;
  },
): Promise<string | undefined> {
  const continuation = currentApprovalContext();
  const verdict = await gate.check({
    ownerUserId: input.from.actorId,
    botId: input.from.botId,
    audience: input.audience,
    content: input.content.filter(Boolean).join("\n\n"),
    origin: input.origin,
    ...(continuation ? { continuation } : {}),
  });
  if (verdict.status === "allowed") return undefined;
  if (verdict.status === "denied")
    return `${input.refused}: ${verdict.message}`;
  const initiator = continuation?.initiator;
  if (initiator && initiator.kind !== "person") throw verdict.suspension;
  return `${input.refused} yet: ${verdict.message} Tell the person you are waiting for their permission on your page in Supabots.`;
}

export const handoffTool = (options: {
  desk: HandoffDesk;
  from: RunAssertion;
  hasSomebodyToAsk: boolean;
  maxDepth: number;
  maxPerRun: number;
  reachable?: readonly { id: string; name: string }[];
  approvalGate?: ApprovalGate;
  privateShare?: PrivateShareGate;
}): GrantedTool | null => {
  const {
    desk,
    from,
    hasSomebodyToAsk,
    maxDepth,
    maxPerRun,
    reachable,
    approvalGate,
    privateShare,
  } = options;
  if (
    maxDepth <= 0 ||
    maxPerRun <= 0 ||
    !hasSomebodyToAsk ||
    (from.depth ?? 0) >= maxDepth
  )
    return null;
  return {
    name: HANDOFF_TOOL,
    ref: `bot/${HANDOFF_TOOL}`,
    description:
      "Hand a piece of work to another Bot in this workspace and let it answer for itself. " +
      "Use this when the work needs a role you do not have. The other Bot's answer appears later " +
      "in this conversation, under its own name, so do not wait for it or repeat what it will say: " +
      "tell them who you have asked and what for. If the work is yours to do, do it, and if it needs a " +
      "person's judgement rather than another Bot's, ask the person instead.",
    parameters: reachable ? offeredParameters(reachable) : parameters,
    execute: async (args: unknown) => {
      const parsed = parameters.safeParse(args);
      if (!parsed.success)
        return "That handoff was not sent: name the Bot and say what you are asking it to do.";
      const self = await desk.addressesSelf?.(from, parsed.data.bot);
      if (self) return self;
      if (approvalGate) {
        try {
          const approval = await approvalGate({
            actorId: from.actorId,
            botId: from.botId,
            toolRef: `bot/${HANDOFF_TOOL}`,
            effect: "delegate",
            scope: parsed.data.bot,
            args: parsed.data,
            target: { bot: parsed.data.bot },
            continuation: currentApprovalContext(),
          });
          if (approval && "replay" in approval) {
            return typeof approval.replay === "string"
              ? approval.replay
              : JSON.stringify(approval.replay);
          }
        } catch (error) {
          if (error instanceof ApprovalRefusedError)
            return `That handoff was not sent: ${error.message}`;
          throw error;
        }
      }
      const audience = await privateShare?.audienceFor(from, parsed.data.bot);
      if (privateShare && audience) {
        const held = await sharePermission(privateShare, {
          from,
          audience,
          origin: { kind: "private_conversation" },
          content: [
            parsed.data.task,
            parsed.data.constraints,
            parsed.data.expecting,
          ],
          refused: "That handoff was not sent",
        });
        if (held) return held;
      }
      const outcome = await desk.send({
        from,
        target: parsed.data.bot,
        envelope: {
          task: parsed.data.task,
          ...(parsed.data.constraints
            ? { constraints: parsed.data.constraints }
            : {}),
          ...(parsed.data.expecting
            ? { expecting: parsed.data.expecting }
            : {}),
        },
        ...(parsed.data.attachments?.length
          ? { attachments: parsed.data.attachments }
          : {}),
      });
      return outcome.ok
        ? `${HANDED_OVER}${outcome.toName}. It has not replied yet: its answer arrives later as a separate message in this conversation. End your turn now with one sentence telling the person you asked it and what for, and do not answer on its behalf. Anything you say is its answer before then would be made up, even if you know the answer yourself.`
        : outcome.refusal;
    },
  };
};

export type CoordinationRunAuthority = {
  canUseBot: (run: RunAssertion) => Promise<boolean>;
  sourceThread: (run: RunAssertion) => Promise<{ botId: string } | null>;
  delegationFor: (
    claim: NonNullable<RunAssertion["handoff"]>,
  ) => Promise<{ work: HandoffWork; owner: string; active: boolean } | null>;
};

const baseRootInitiator = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person") }),
  z.object({ kind: z.literal("deployment") }),
  z.object({ kind: z.literal("routine"), id: z.string().min(1) }),
  z.object({ kind: z.literal("responsibility"), id: z.string().min(1) }),
  z.object({ kind: z.literal("memory"), id: z.string().min(1) }),
]);

const rootInitiator = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person") }),
  z.object({ kind: z.literal("deployment") }),
  z.object({ kind: z.literal("routine"), id: z.string().min(1) }),
  z.object({ kind: z.literal("responsibility"), id: z.string().min(1) }),
  z.object({ kind: z.literal("memory"), id: z.string().min(1) }),
  z.object({
    kind: z.literal("background_agent"),
    id: z.string().min(1),
    sessionId: z.string().min(1).optional(),
    origin: baseRootInitiator.optional(),
  }),
]);

export const delegatedWork = z.object({
  fromBotId: z.string().min(1),
  toBotId: z.string().min(1),
  actorId: z.string().min(1),
  threadId: z.string().min(1),
  runId: z.string().min(1),
  depth: z.number().int().nonnegative(),
  task: z.string(),
  initiator: z
    .union([
      rootInitiator,
      z.object({
        kind: z.literal("handoff"),
        id: z.string().min(1),
        origin: rootInitiator.optional(),
      }),
    ])
    .optional(),
});

export async function readCoordinationHandoffClaim(
  database: Database,
  claim: NonNullable<RunAssertion["handoff"]>,
): ReturnType<CoordinationRunAuthority["delegationFor"]> {
  const [row] = await database
    .select({ payload: workItems.payload })
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, HANDOFF_KIND),
        eq(workItems.key, claim.key),
        eq(workItems.claimedBy, claim.owner),
        isNull(workItems.finishedAt),
        sql`${workItems.leaseUntil} > now()`,
      ),
    )
    .limit(1);
  if (!row) return null;
  const parsed = delegatedWork.safeParse(row.payload);
  if (!parsed.success)
    throw new Error("The active handoff claim has invalid work context.");
  return { work: parsed.data, owner: claim.owner, active: true };
}

export async function authoriseCoordinationRun(
  run: RunAssertion,
  authority: CoordinationRunAuthority,
): Promise<boolean> {
  if (!run.threadId || !(await authority.canUseBot(run))) return false;
  const source = await authority.sourceThread(run);
  if (!source) return false;
  if (!run.handoff) return (run.depth ?? 0) === 0 && source.botId === run.botId;
  const claim = await authority.delegationFor(run.handoff);
  if (!claim?.active || claim.owner !== run.handoff.owner) return false;
  const work = claim.work;
  const wi = work.initiator ?? PERSON_INITIATOR;
  const ri = run.initiator ?? PERSON_INITIATOR;
  return (
    work.toBotId === run.botId &&
    work.actorId === run.actorId &&
    work.threadId === run.threadId &&
    work.depth === (run.depth ?? 0) &&
    wi.kind === ri.kind &&
    ("id" in wi ? wi.id : undefined) === ("id" in ri ? ri.id : undefined)
  );
}

export const createCoordinationTools = (options: {
  desk: HandoffDesk;
  caps: HandoffCaps;
  botsReachableFrom: (botId: string) => Promise<readonly string[]>;
  addressableBots?: (
    from: RunAssertion,
  ) => Promise<readonly { id: string; name: string }[]>;
  route: EscalationRoute;
  auditStore: AuditStore;
  authoriseRun: (run: RunAssertion) => Promise<boolean>;
  approvalGate?: ApprovalGate;
  privateShare?: PrivateShareGate;
}) => {
  const asking = (from: RunAssertion): GrantedTool => {
    const tool = escalationTool({
      from,
      route: options.route,
      auditStore: options.auditStore,
    });
    const gate = options.privateShare;
    if (!gate?.questionAudience) return tool;
    const questionAudience = gate.questionAudience;
    return {
      ...tool,
      execute: async (args: unknown) => {
        const reach = await questionAudience(from);
        if (reach) {
          const input = (args ?? {}) as { question?: unknown; why?: unknown };
          const held = await sharePermission(gate, {
            from,
            audience: reach.audience,
            origin: reach.origin,
            content: [
              typeof input.question === "string" ? input.question : undefined,
              typeof input.why === "string" ? input.why : undefined,
            ],
            refused: "That was not put to anybody",
          });
          if (held) return held;
        }
        return tool.execute(args);
      },
    };
  };
  return {
    async toolsForRun(from: RunAssertion): Promise<GrantedTool[]> {
      if (!(await options.authoriseRun(from))) return [];
      const canHandOn =
        options.caps.maxDepth > 0 &&
        options.caps.maxPerRun > 0 &&
        (from.depth ?? 0) < options.caps.maxDepth;
      const hasSomebodyToAsk =
        canHandOn && (await options.botsReachableFrom(from.botId)).length > 0;
      const reachable = hasSomebodyToAsk
        ? await options.addressableBots?.(from).catch(() => undefined)
        : undefined;
      const passing = canHandOn
        ? handoffTool({
            desk: options.desk,
            from,
            hasSomebodyToAsk,
            ...(reachable?.length ? { reachable } : {}),
            ...options.caps,
            ...(options.approvalGate
              ? { approvalGate: options.approvalGate }
              : {}),
            ...(options.privateShare
              ? { privateShare: options.privateShare }
              : {}),
          })
        : null;
      return passing ? [passing, asking(from)] : [asking(from)];
    },
    async call(input: {
      name: string;
      args: Record<string, unknown>;
      run: RunAssertion;
    }): Promise<{ text: string; isError: boolean } | null> {
      const name = input.name.replace(/^bot\//, "");
      if (name !== HANDOFF_TOOL && name !== ESCALATE_TOOL) return null;
      if (!(await options.authoriseRun(input.run))) {
        const text = `${REFUSAL_MARKER} This run no longer has permission to coordinate work in this conversation.`;
        await recordAuditEvent(options.auditStore, {
          eventType: "mcp.callback_refused",
          targetType: "agent",
          targetId: input.run.botId,
          actorUserId: input.run.actorId,
          ...(input.run.initiator ? { initiator: input.run.initiator } : {}),
          payload: {
            bot: input.run.botId,
            run: input.run.runId,
            tool: name,
            reason: "coordination_scope_refused",
          },
        });
        return { text, isError: true };
      }
      const tool =
        name === HANDOFF_TOOL
          ? handoffTool({
              desk: options.desk,
              from: input.run,
              hasSomebodyToAsk: true,
              maxDepth: Number.POSITIVE_INFINITY,
              maxPerRun: Number.POSITIVE_INFINITY,
              ...(options.approvalGate
                ? { approvalGate: options.approvalGate }
                : {}),
              ...(options.privateShare
                ? { privateShare: options.privateShare }
                : {}),
            })
          : asking(input.run);
      if (!tool)
        throw new Error("The coordination tool could not be constructed.");
      const text = await tool.execute(input.args);
      const isError = !text.startsWith(
        name === HANDOFF_TOOL ? HANDED_OVER : PUT_TO,
      );
      return { text: isError ? `${REFUSAL_MARKER} ${text}` : text, isError };
    },
  };
};
