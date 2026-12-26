import type { WorkQueue } from "../work/queue";

/**
 * Unified automation trigger taxonomy: cron schedules sit alongside external event triggers
 * (webhook, GitHub, Slack, email) and enqueue onto the single Postgres `work_items` queue.
 */
export type AutomationTriggerKind =
  | "cron"
  | "webhook"
  | "github"
  | "slack"
  | "email";

export const AUTOMATION_TRIGGER_KINDS: readonly AutomationTriggerKind[] = [
  "cron",
  "webhook",
  "github",
  "slack",
  "email",
];

export const ROUTINE_WORK_KIND = "routine.fire";
export const RESPONSIBILITY_WORK_KIND = "responsibility.run";

export interface AutomationTriggerEnvelope {
  readonly kind: AutomationTriggerKind;
  readonly dedupeKey: string;
  readonly targetId: string;
  readonly runId: string;
  readonly ownerUserId: string;
  readonly botId: string;
  readonly channelId: string;
  readonly payload?: Record<string, unknown>;
  readonly runAt?: Date;
}

export function isAutomationTriggerKind(
  value: unknown,
): value is AutomationTriggerKind {
  return (
    typeof value === "string" &&
    (AUTOMATION_TRIGGER_KINDS as readonly string[]).includes(value)
  );
}

/** Maps a unified trigger kind to its existing Postgres `work_items.kind` queue lane. */
export function workKindForTrigger(kind: AutomationTriggerKind): string {
  return kind === "cron" ? ROUTINE_WORK_KIND : RESPONSIBILITY_WORK_KIND;
}

/**
 * Enqueues either a scheduled (`cron`) or event-driven (`webhook`/`github`/`slack`/`email`)
 * trigger onto the shared `work_items` queue with idempotent key deduplication.
 */
export async function enqueueAutomationTrigger(
  queue: Pick<WorkQueue, "offer">,
  envelope: AutomationTriggerEnvelope,
): Promise<{ queued: boolean; workKind: string; key: string }> {
  const workKind = workKindForTrigger(envelope.kind);
  const key = envelope.dedupeKey;
  const basePayload: Record<string, unknown> =
    envelope.kind === "cron"
      ? {
          routineId: envelope.targetId,
          routineRunId: envelope.runId,
          ownerUserId: envelope.ownerUserId,
          botId: envelope.botId,
          channelId: envelope.channelId,
          triggerKind: envelope.kind,
          ...(envelope.runAt
            ? { scheduledFor: envelope.runAt.toISOString() }
            : {}),
          ...(envelope.payload ?? {}),
        }
      : {
          responsibilityId: envelope.targetId,
          runId: envelope.runId,
          ownerUserId: envelope.ownerUserId,
          botId: envelope.botId,
          channelId: envelope.channelId,
          triggerKind: envelope.kind,
          ...(envelope.payload ?? {}),
        };
  const status = await queue.offer({
    kind: workKind,
    key,
    payload: basePayload,
    ...(envelope.runAt ? { runAt: envelope.runAt } : {}),
  });
  return { queued: status === "queued", workKind, key };
}
