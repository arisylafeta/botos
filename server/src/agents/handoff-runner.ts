import { type AuditStore, recordAuditEvent } from "../audit";
import { cutAtCodeUnits } from "../channels/text";
import { DEFAULT_MAX_ATTEMPTS, type WorkQueue } from "../work/queue";
import { isEndpointRefusal } from "./endpoint";
import { HANDOFF_KIND } from "./handoff";
import {
  type HandoffDelivery,
  type HandoffRunReport,
  type HandoffWork,
  parseHandoffWork,
  ThreadBusyError,
} from "./handoff-types";
import { BOT_PAUSED_REASON, isBotPaused } from "./lifecycle";

export type { HandoffDelivery, HandoffRunReport, HandoffWork };

const RENEW_EVERY_MS = 20_000;
const BUSY_RETRY_FIRST_MS = 5_000;
const BUSY_RETRY_MAX_MS = 60_000;
const REAP_OLDER_THAN_MS = 24 * 60 * 60 * 1_000;
const RELAY_ANSWER_LIMIT = 12_000;

export function createHandoffRunner(options: {
  queue: WorkQueue;
  delivery: HandoffDelivery;
  owner: string;
  sign: (work: HandoffWork, claim: { key: string; owner: string }) => string;
  auditStore: AuditStore;
  leaseMs?: number;
  limit?: number;
  maxAttempts?: number;
  answerGone?: (work: HandoffWork) => Promise<string | null>;
  busyRetryFirstMs?: number;
  renewEveryMs?: number;
  onSettled?: (work: HandoffWork) => Promise<void>;
}) {
  const {
    queue,
    delivery,
    owner,
    sign,
    auditStore,
    leaseMs = 60_000,
    limit = 5,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    renewEveryMs = RENEW_EVERY_MS,
    busyRetryFirstMs = BUSY_RETRY_FIRST_MS,
    answerGone,
    onSettled,
  } = options;

  const settled = async (work: HandoffWork) => {
    try {
      await onSettled?.(work);
    } catch {}
  };

  const auditHop = (
    eventType:
      | "agent.handoff_failed"
      | "agent.handoff_retried"
      | "agent.handoff_delivered",
    work: HandoffWork,
    extra: Record<string, unknown>,
  ) =>
    recordAuditEvent(auditStore, {
      eventType,
      targetType: "agent",
      targetId: work.toBotId,
      ...(work.actorId ? { actorUserId: work.actorId } : {}),
      initiator: { kind: "handoff", id: work.fromBotId },
      payload: {
        bot: work.fromBotId,
        from: work.fromBotId,
        to: work.toBotId,
        run: work.runId,
        ...extra,
      },
    });

  const notDelivered = async (
    report: HandoffRunReport,
    work: HandoffWork,
    item: { key: string; attempts: number },
    reason: string,
    startedAt?: number,
  ) => {
    await queue.finish({ kind: HANDOFF_KIND, key: item.key, owner });
    report.skipped.push({ key: item.key, reason });
    await settled(work);
    await auditHop("agent.handoff_failed", work, {
      attempt: item.attempts,
      reason: `not delivered: ${reason}`,
      final: true,
      ...(startedAt === undefined ? {} : { ms: Date.now() - startedAt }),
    });
  };

  const relay = (work: HandoffWork, key: string, answer: string) => {
    const payload: Record<string, unknown> = {
      fromBotId: work.toBotId,
      toBotId: work.fromBotId,
      actorId: work.actorId,
      threadId: work.threadId,
      runId: work.runId,
      depth: work.depth,
      ...(work.initiator ? { initiator: work.initiator } : {}),
      ...(work.toName ? { fromName: work.toName } : {}),
      ...(work.fromName ? { toName: work.fromName } : {}),
      answerIn: work.threadId,
      answer: clip(answer),
      task: `You asked ${work.toName ?? work.toBotId} to help with this: ${work.task}\n\nIt answered:\n\n${clip(answer)}\n\nGive the person the outcome. Keep what matters, drop the pleasantries, and say it came from ${work.toName ?? work.toBotId}.`,
    };
    return queue.offer({ kind: HANDOFF_KIND, key: `relay:${key}`, payload });
  };

  const tell = (work: HandoffWork, key: string, reason: string) => {
    const payload: Record<string, unknown> = {
      fromBotId: work.toBotId,
      toBotId: work.fromBotId,
      actorId: work.actorId,
      threadId: work.threadId,
      runId: work.runId,
      depth: work.depth,
      ...(work.initiator ? { initiator: work.initiator } : {}),
      answerIn: work.threadId,
      task: `You asked ${work.toBotId} to help with this and it never answered: ${forThePerson(reason)}. Tell the person plainly that it did not come back, say what you had asked it for, and offer what you can do yourself.`,
    };
    return queue.offer({ kind: HANDOFF_KIND, key: `notice:${key}`, payload });
  };

  return {
    reap: () =>
      queue.purge({
        kind: HANDOFF_KIND,
        olderThanMs: REAP_OLDER_THAN_MS,
        maxAttempts,
      }),
    async sweep(): Promise<HandoffRunReport> {
      const claimed = await queue.claim({
        kind: HANDOFF_KIND,
        owner,
        leaseMs,
        limit,
        maxAttempts,
      });
      const report: HandoffRunReport = { delivered: [], skipped: [] };
      const ours = new Set(claimed.map((item) => item.key));
      const heartbeat = setInterval(() => {
        for (const key of ours) {
          void queue
            .renew({ kind: HANDOFF_KIND, key, owner, leaseMs })
            .then((kept) => {
              if (!kept) ours.delete(key);
            })
            .catch(() => {});
        }
      }, renewEveryMs);

      try {
        for (const item of claimed) {
          const work = parseHandoffWork(item.payload);
          if (!work?.toBotId || !work.threadId) {
            await queue.finish({ kind: HANDOFF_KIND, key: item.key, owner });
            report.skipped.push({ key: item.key, reason: "not a hop" });
            continue;
          }
          if (await isBotPaused(work.actorId, work.toBotId)) {
            ours.delete(item.key);
            await notDelivered(report, work, item, BOT_PAUSED_REASON);
            continue;
          }
          if (item.attempts > 1) {
            await auditHop("agent.handoff_retried", work, {
              attempt: item.attempts,
              note: "A previous attempt may already have run this Bot.",
            });
          }
          const startedAt = Date.now();
          const stillOurs = await queue.renew({
            kind: HANDOFF_KIND,
            key: item.key,
            owner,
            leaseMs,
          });
          if (!stillOurs) {
            ours.delete(item.key);
            report.skipped.push({
              key: item.key,
              reason: "the lease went elsewhere",
            });
            continue;
          }
          try {
            const shown = summarise(work);
            const { answer } = await delivery.deliver({
              work,
              message: attribute(work),
              ...(shown ? { shown } : {}),
              assertion: sign(work, { key: item.key, owner }),
            });
            const kept = await queue.finish({
              kind: HANDOFF_KIND,
              key: item.key,
              owner,
            });
            ours.delete(item.key);
            if (!kept) {
              report.skipped.push({
                key: item.key,
                reason: "delivered, but the lease had gone elsewhere",
              });
              await auditHop("agent.handoff_retried", work, {
                attempt: item.attempts,
                note: "This replica delivered a hop whose lease had already gone elsewhere. Another may have delivered it too.",
              });
              continue;
            }
            report.delivered.push(work.toBotId);
            if (!work.answerIn && answer) {
              await relay(work, item.key, answer).catch((err) =>
                console.warn(
                  "Could not queue the relay for a delivered hop.",
                  err,
                ),
              );
            }
            await settled(work);
            await auditHop("agent.handoff_delivered", work, {
              depth: work.depth,
              ms: Date.now() - startedAt,
            });
          } catch (error) {
            const reason =
              error instanceof Error ? error.message : "could not be delivered";
            if (error instanceof ThreadBusyError) {
              ours.delete(item.key);
              const gone = await answerGone?.(work).catch(() => null);
              if (gone) {
                await notDelivered(report, work, item, gone, startedAt);
                continue;
              }
              const waited = Number(
                (item.payload as { busyRetries?: unknown }).busyRetries ?? 0,
              );
              const busyRetries = Number.isFinite(waited) ? waited : 0;
              await queue.release({
                kind: HANDOFF_KIND,
                key: item.key,
                owner,
                delayMs: Math.min(
                  busyRetryFirstMs * 2 ** busyRetries,
                  BUSY_RETRY_MAX_MS,
                ),
                reason,
                uncounted: true,
                payload: { busyRetries: busyRetries + 1 },
              });
              report.skipped.push({ key: item.key, reason });
              await settled(work);
              continue;
            }
            const refused =
              (error instanceof Error &&
                error.name === "CapabilityRefusedError") ||
              isEndpointRefusal(error);
            if ((refused || item.attempts >= maxAttempts) && !work.answerIn) {
              await tell(work, item.key, reason).catch((err) =>
                console.warn(
                  "Could not queue the notice for a hop that failed for good.",
                  err,
                ),
              );
            }
            if (refused) {
              await queue.finish({ kind: HANDOFF_KIND, key: item.key, owner });
            } else {
              await queue.release({
                kind: HANDOFF_KIND,
                key: item.key,
                owner,
                delayMs: 60_000,
                reason,
              });
            }
            ours.delete(item.key);
            report.skipped.push({ key: item.key, reason });
            await settled(work);
            await auditHop("agent.handoff_failed", work, {
              attempt: item.attempts,
              reason,
              ms: Date.now() - startedAt,
            });
          }
        }
      } finally {
        clearInterval(heartbeat);
      }
      return report;
    },
  };
}

const clip = (answer: string) =>
  answer.length <= RELAY_ANSWER_LIMIT
    ? answer
    : `${cutAtCodeUnits(answer, RELAY_ANSWER_LIMIT)}\n\n[…the answer was cut here for length]`;

function forThePerson(reason: string): string {
  const m = reason.match(/^Intelligence platform error (\d{3})\b/);
  return m
    ? `the platform answered ${m[1]} (the full response is in the trail)`
    : reason;
}

function attribute(work: HandoffWork): string {
  if (work.answerIn) {
    return `${work.task}\n\nSay this in your own words to the person in this conversation, in a sentence or two. Do not hand it to another Bot.`;
  }
  const asker = work.fromName ?? work.fromBotId;
  const self = work.toName ?? work.toBotId;
  const lines = [
    `You are ${self}. ${asker}, another Bot, has asked you to help with this, on behalf of the person it is talking to.`,
    "",
    `Task: ${work.task}`,
  ];
  if (work.constraints) lines.push(`Constraints: ${work.constraints}`);
  if (work.expecting) {
    lines.push(`What a good answer looks like: ${work.expecting}`);
  }
  lines.push(
    "",
    `Answer it yourself, as ${self}, with what you can reach. Your answer is shown to the person in their conversation with ${asker}, under your own name, so write it for them rather than for the Bot that asked.`,
  );
  return lines.join("\n");
}

function summarise(work: HandoffWork): string | null {
  if (work.answerIn) return null;
  const lines = [work.task.trim()];
  if (work.constraints?.trim()) {
    lines.push(`Constraints: ${work.constraints.trim()}`);
  }
  if (work.expecting?.trim()) {
    lines.push(`Expecting: ${work.expecting.trim()}`);
  }
  return lines.join("\n");
}
