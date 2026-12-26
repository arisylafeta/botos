import { isDeepStrictEqual } from "node:util";
import { approvalPhrase } from "@openbot/shared/tool-name";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import type { IntelligenceLike } from "@openbot/toolkit/turn-types";
import { type RunAssertion, readRunAssertion } from "../agents/callback-token";
import type { AgentProfileStore } from "../agents/profile-store";
import type { AgentActor } from "../agents/profile-types";
import { type AuditInitiator, PERSON_INITIATOR } from "../audit";
import type { DeploymentConfig } from "../config";
import type { Database } from "../db/client";
import type { DeliveryScope } from "../delivery/types";
import type { ReviewModel } from "./policy";
import { createApprovalQuestions, type PersonQuestion } from "./questions";
import { createApprovalService } from "./service";
import {
  type ApprovalRecord,
  ApprovalRefusedError,
  type ApprovalStore,
} from "./types";

type Hist = Awaited<ReturnType<IntelligenceLike["getThreadMessages"]>>;
export async function savedToolCall(
  read: () => Promise<Hist>,
  s: { toolCallId: string; toolName: string; args: unknown },
  w: { attempts?: number; sleep?: (ms: number) => Promise<void> } = {},
) {
  const [n, sl] = [
    w.attempts ?? 10,
    w.sleep ?? ((ms: number) => Bun.sleep(ms)),
  ];
  let h = await read();
  const ok = () => {
    const c = h.messages
      .flatMap((m) => m.toolCalls ?? [])
      .find((x) => x.id === s.toolCallId);
    if (!c || c.name !== s.toolName) return false;
    try {
      return isDeepStrictEqual(JSON.parse(c.args), s.args);
    } catch {
      return false;
    }
  };
  for (let i = 0; !ok() && i < n; i++) {
    await sl(500);
    h = await read();
  }
  return {
    matches: ok(),
    answered: h.messages.some(
      (m) => m.role === "tool" && m.toolCallId === s.toolCallId,
    ),
  };
}
const safe = (f: () => void) => {
  try {
    f();
  } catch {}
};
export function createServerApprovalService(d: {
  storedApprovals: ApprovalStore;
  config: Pick<DeploymentConfig, "keyEncryptionKey">;
  sourceForCoordinationRun: (
    r: RunAssertion,
  ) => Promise<{ channelId: string; botId: string } | null>;
  agentProfileStore: AgentProfileStore;
  actorFor: (u: string) => Promise<AgentActor>;
  database: Database;
  authoriseQuestion: (q: PersonQuestion) => Promise<void>;
  readThreadMessages: (p: {
    threadId: string;
    userId: string;
  }) => Promise<Hist>;
  approvalComputerTools: (
    u: string,
    b: string,
    i: AuditInitiator,
  ) => Promise<HeadlessTool[]>;
  review: ReviewModel;
  notify: (
    s: DeliveryScope,
    i: { id: string; kind: "approval"; requestId: string; text: string },
  ) => Promise<void>;
  onApprovalPending?: (e: {
    ownerUserId: string;
    botId: string;
    channelId: string | null;
    approvalId: string;
    actionPhrase: string;
    botName?: string;
    handOff?: boolean;
  }) => void;
  onApprovalSettled?: (e: {
    ownerUserId: string;
    approvalId: string;
    status: ApprovalRecord["status"];
  }) => void;
}) {
  const sp = d.storedApprovals.policy;
  return createApprovalService(
    {
      ...d.storedApprovals,
      open: async (a) => {
        const req = await d.storedApprovals.open(a);
        if (req.status === "pending") {
          const f = a.continuation?.forwardedProps;
          const sig =
            f && typeof f === "object" && "openbotRun" in f
              ? readRunAssertion(f.openbotRun, d.config.keyEncryptionKey)
              : null;
          const run =
            sig?.actorId === a.actorId && sig.botId === a.botId
              ? sig
              : {
                  actorId: a.actorId,
                  botId: a.botId,
                  runId: a.runId,
                  threadId: a.threadId,
                  depth: 0,
                };
          const src = await d.sourceForCoordinationRun(run);
          const botName = src
            ? ((
                await d.agentProfileStore
                  .get(await d.actorFor(a.actorId), a.botId)
                  .catch(() => null)
              )?.name ?? a.botId)
            : a.botId;
          const ph = approvalPhrase(a);
          if (src && run.threadId)
            await d.notify(
              {
                ownerUserId: a.actorId,
                channelId: src.channelId,
                agentId: src.botId,
                threadId: run.threadId,
              },
              {
                id: req.id,
                kind: "approval",
                requestId: req.id,
                text: `${botName} wants to ${ph}. Open the Bot's page in Supabots to review it.`,
              },
            );
          safe(() =>
            d.onApprovalPending?.({
              ownerUserId: a.actorId,
              botId: a.botId,
              channelId: src?.channelId ?? null,
              approvalId: req.id,
              actionPhrase: ph,
              botName,
              handOff: req.action.policy?.behaviour === "hand_off",
            }),
          );
        }
        return req;
      },
      decide: async (u, id, dec) => {
        const upd = await d.storedApprovals.decide(u, id, dec);
        safe(() =>
          d.onApprovalSettled?.({
            ownerUserId: u,
            approvalId: id,
            status: upd.status,
          }),
        );
        return upd;
      },
      ...(sp
        ? {
            policy: {
              ...sp,
              withdrawPending: async (u, r, m, o) => {
                const ids = await sp.withdrawPending(u, r, m, o);
                for (const id of ids)
                  safe(() =>
                    d.onApprovalSettled?.({
                      ownerUserId: u,
                      approvalId: id,
                      status: "denied",
                    }),
                  );
                return ids;
              },
            },
          }
        : {}),
    },
    createApprovalQuestions(d.database, d.authoriseQuestion),
    async (u, b, s) => {
      if (
        !(await d.sourceForCoordinationRun({
          actorId: u,
          botId: b,
          threadId: s.threadId,
          runId: s.runId,
          depth: 0,
          initiator: PERSON_INITIATOR,
        }))
      )
        throw new ApprovalRefusedError(
          "That conversation is no longer available to this Bot and person.",
        );
      const sv = await savedToolCall(
        () => d.readThreadMessages({ threadId: s.threadId, userId: u }),
        s,
      );
      if (!sv.matches || sv.answered)
        throw new ApprovalRefusedError(
          "That unanswered tool call is not saved in this conversation.",
        );
      const t = (await d.approvalComputerTools(u, b, PERSON_INITIATOR)).find(
        (x) => x.definition.name === s.toolName,
      );
      if (!t)
        throw new ApprovalRefusedError("That computer tool is not available.");
      return t.execute(s.args, {
        toolCallId: s.toolCallId,
        signal: new AbortController().signal,
      });
    },
    { review: d.review },
  );
}
