import { and, asc, eq, inArray, sql } from "drizzle-orm";
import postgres from "postgres";
import { backgroundAgentMessages } from "../../db/schema";
import type { BackgroundAgentRuntime } from "../runtime";
import { BG_REPLY_NOTIFY_CHANNEL } from "../runtime/constants";

export const DEFAULT_INLINE_WAIT_MS = 90_000;
export const DEFAULT_POLL_INTERVAL_MS = 2_000;
const CAS_WIN_SETTLE_POLL_MS = 20;
const CAS_WIN_SETTLE_MAX_MS = 2_000;

export type InlineWaitInput = {
  sessionId: string;
  questionId: string;
  timeoutMs: number;
  signal?: AbortSignal;
};

export type InlineWaitResult =
  | { answered: true; inline: true; answer: string; replyId: string }
  | { answered: false; timedOut: true };

export type InlineWaitController = {
  waitForInlineReply(input: InlineWaitInput): Promise<InlineWaitResult>;
  close(): Promise<void>;
};

export function createInlineWaitController(deps: {
  runtime: BackgroundAgentRuntime;
  databaseUrl?: string;
  pollIntervalMs: number;
}): InlineWaitController {
  const { runtime, databaseUrl, pollIntervalMs } = deps;
  let closing = false;
  const activeListenClients = new Set<ReturnType<typeof postgres>>();
  const activeWaitWakers = new Set<() => void>();

  async function findReplyForQuestion(
    sessionId: string,
    questionId: string,
  ): Promise<{ id: string; contentText: string } | null> {
    const [reply] = await runtime.database
      .select({
        id: backgroundAgentMessages.id,
        contentText: backgroundAgentMessages.contentText,
      })
      .from(backgroundAgentMessages)
      .where(
        and(
          eq(backgroundAgentMessages.sessionId, sessionId),
          eq(backgroundAgentMessages.inReplyToId, questionId),
          inArray(backgroundAgentMessages.direction, [
            "bot_to_agent",
            "human_to_agent",
          ]),
          // STRICT inline-only filter: deferred replies after CAS expiry carry `payload.inline !== true`.
          sql`(${backgroundAgentMessages.payload}->>'inline') = 'true'`,
        ),
      )
      .orderBy(asc(backgroundAgentMessages.seq))
      .limit(1);
    return reply ?? null;
  }

  function clearInlineWaitCas(sessionId: string, questionId: string) {
    return runtime.database
      .update(backgroundAgentMessages)
      .set({ inlineWaitExpiresAt: null })
      .where(
        and(
          eq(backgroundAgentMessages.id, questionId),
          eq(backgroundAgentMessages.sessionId, sessionId),
          sql`${backgroundAgentMessages.inlineWaitExpiresAt} IS NOT NULL`,
        ),
      )
      .returning({ id: backgroundAgentMessages.id });
  }

  /**
   * Cross-replica race-free blocking wait for `ask_bot({ blocking: true })`:
   * uses `LISTEN openbot_bg_reply` (+ poll backstop) up to `timeoutMs`, then an atomic Postgres CAS
   * on `inline_wait_expires_at` so inline answer vs timeout follow-up are mutually exclusive.
   */
  async function waitForInlineReply(
    input: InlineWaitInput,
  ): Promise<InlineWaitResult> {
    const deadline = Date.now() + input.timeoutMs;
    let wakeResolve: (() => void) | null = null;
    const triggerWake = () => {
      const fn = wakeResolve;
      wakeResolve = null;
      fn?.();
    };
    const onAbort = () => triggerWake();
    activeWaitWakers.add(triggerWake);

    if (closing || input.signal?.aborted) {
      activeWaitWakers.delete(triggerWake);
      await clearInlineWaitCas(input.sessionId, input.questionId).catch(
        () => {},
      );
      return { answered: false, timedOut: true };
    }
    input.signal?.addEventListener("abort", onAbort, { once: true });

    let listenClient: ReturnType<typeof postgres> | null = null;
    if (databaseUrl && !closing) {
      try {
        listenClient = postgres(databaseUrl, { max: 1, onnotice: () => {} });
        activeListenClients.add(listenClient);
        await listenClient.listen(BG_REPLY_NOTIFY_CHANNEL, (payload) => {
          try {
            const parsed: unknown = JSON.parse(payload);
            if (
              typeof parsed === "object" &&
              parsed !== null &&
              "sessionId" in parsed &&
              "questionId" in parsed &&
              parsed.sessionId === input.sessionId &&
              parsed.questionId === input.questionId
            ) {
              triggerWake();
            }
          } catch {
            triggerWake();
          }
        });
      } catch {
        if (listenClient) {
          activeListenClients.delete(listenClient);
          await listenClient.end({ timeout: 1 }).catch(() => {});
          listenClient = null;
        }
      }
    }

    try {
      while (true) {
        const reply = await findReplyForQuestion(
          input.sessionId,
          input.questionId,
        );
        if (reply) {
          return {
            answered: true,
            inline: true,
            answer: reply.contentText,
            replyId: reply.id,
          };
        }
        if (closing || input.signal?.aborted) break;
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;

        const waitSlice = Math.min(remaining, pollIntervalMs);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            wakeResolve = null;
            resolve();
          }, waitSlice);
          wakeResolve = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }

      const [claimedTimeout] = await clearInlineWaitCas(
        input.sessionId,
        input.questionId,
      );
      if (claimedTimeout || closing || input.signal?.aborted) {
        return { answered: false, timedOut: true };
      }

      // CAS returned 0 rows -> a reply cleared `inline_wait_expires_at` moments ago; wait for commit.
      const settleDeadline = Date.now() + CAS_WIN_SETTLE_MAX_MS;
      while (Date.now() < settleDeadline) {
        const wonReply = await findReplyForQuestion(
          input.sessionId,
          input.questionId,
        );
        if (wonReply) {
          return {
            answered: true,
            inline: true,
            answer: wonReply.contentText,
            replyId: wonReply.id,
          };
        }
        await new Promise((resolve) =>
          setTimeout(resolve, CAS_WIN_SETTLE_POLL_MS),
        );
      }

      return { answered: false, timedOut: true };
    } finally {
      activeWaitWakers.delete(triggerWake);
      input.signal?.removeEventListener("abort", onAbort);
      if (listenClient) {
        activeListenClients.delete(listenClient);
        await listenClient.end({ timeout: 2 }).catch(() => {});
      }
    }
  }

  async function close(): Promise<void> {
    closing = true;
    const wakers = Array.from(activeWaitWakers);
    activeWaitWakers.clear();
    for (const wake of wakers) {
      try {
        wake();
      } catch {
        // Best-effort wakeup on shutdown.
      }
    }
    const clients = Array.from(activeListenClients);
    activeListenClients.clear();
    if (clients.length > 0) {
      await Promise.allSettled(
        clients.map((client) => client.end({ timeout: 2 }).catch(() => {})),
      );
    }
  }

  return { waitForInlineReply, close };
}
