import { describe, expect, test } from "bun:test";
import {
  answeredBy,
  answerMessageId,
  HANDED_OVER,
  HANDOFF_INPUT_PREFIX,
  handedOffBy,
  handoffInputMessageId,
} from "@openbot/shared/handoff-markers";
import {
  AgUiAbstractAgent as AbstractAgent,
  type AgUiBaseEvent as BaseEvent,
  AgUiEventType as EventType,
} from "@openbot/toolkit/turn";
import { createHandoffDesk } from "../src/agents/handoff";
import { createHandoffDelivery } from "../src/agents/handoff-delivery";
import { handoffTool } from "../src/agents/handoff-tool";
import type { createAuditStore } from "../src/audit";
import { runChannelTurn } from "../src/chat/runner";
import type { ChatStore } from "../src/chat/store";
import { InMemoryRunHub } from "../src/chat/stream-bus";
import type { ChannelMessageRecord, RunContext } from "../src/chat/types";
import type { WorkQueue } from "../src/work/queue";
import { from, TestObservable as Observable } from "./support/stream";

function makeFakeAgent() {
  return new (class extends AbstractAgent {
    run() {
      return from([
        {
          type: EventType.RUN_STARTED,
          threadId: "t",
          runId: "r",
        },
        {
          type: EventType.TEXT_MESSAGE_START,
          messageId: "m-1",
          role: "assistant",
        },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "m-1",
          delta: "Done.",
        },
        { type: EventType.TEXT_MESSAGE_END, messageId: "m-1" },
        {
          type: EventType.RUN_FINISHED,
          threadId: "t",
          runId: "r",
        },
      ] as BaseEvent[]);
    }
  })();
}

describe("handoff input markers", () => {
  test("round-trips bot-handoff ids including colons inside fromBotId", () => {
    const id = handoffInputMessageId("org:bot-a", "run-123");
    expect(id.startsWith(HANDOFF_INPUT_PREFIX)).toBe(true);
    expect(id).toBe("bot-handoff:org:bot-a:run-123");
    expect(handedOffBy(id)).toBe("org:bot-a");
    expect(handedOffBy("user-msg-1")).toBeNull();
    expect(handedOffBy("bot-handoff:")).toBeNull();
    expect(handedOffBy("bot-handoff::run-1")).toBeNull();
    expect(handedOffBy("bot-answer:bot-a:run-1")).toBeNull();
  });
});

describe("synchronous attachment validation in message_bot", () => {
  const fromAssertion = {
    botId: "bot-a",
    actorId: "user-1",
    threadId: "thread-a",
    runId: "run-1",
    depth: 0,
  };

  function setup(
    validateAttachments: NonNullable<
      Parameters<typeof createHandoffDesk>[0]["validateAttachments"]
    >,
  ) {
    const offered: unknown[] = [];
    const queue = {
      offer: async (item: unknown) => {
        offered.push(item);
        return "offered" as const;
      },
    } as unknown as WorkQueue;
    const profiles = {
      list: async () => [
        {
          id: "bot-a",
          name: "Alpha",
          hidden: false,
          deletedAt: null,
          ownerUserId: "user-1",
        },
        {
          id: "bot-b",
          name: "Beta",
          hidden: false,
          deletedAt: null,
          ownerUserId: "user-1",
        },
      ],
    };
    const desk = createHandoffDesk({
      queue,
      profiles: profiles as never,
      mayAddress: async () => true,
      actorFor: async () => ({ id: "user-1", role: "user" }) as never,
      auditStore: { insert: async () => {} } as unknown as ReturnType<
        typeof createAuditStore
      >,
      caps: { maxDepth: 3, maxPerRun: 3 },
      validateAttachments,
    });
    const tool = handoffTool({
      desk,
      from: fromAssertion,
      hasSomebodyToAsk: true,
      maxDepth: 3,
      maxPerRun: 3,
    });
    return { tool: tool!, offered };
  }

  test("refuses foreign/invalid attachment ids immediately without queuing HANDED_OVER", async () => {
    const { tool, offered } = setup(async () => ({
      ok: false,
      refusal: "Nothing was sent: an attachment isn't available to share.",
    }));

    const out = await tool.execute({
      bot: "Beta",
      task: "Edit this image",
      attachments: ["11111111-1111-4111-8111-111111111111"],
    });
    expect(out.startsWith(HANDED_OVER)).toBe(false);
    expect(out).toContain("attachment isn't available");
    expect(offered).toHaveLength(0);
  });

  test("carries validated attachment ids into queued handoff payload", async () => {
    const validId = "22222222-2222-4222-8222-222222222222";
    const { tool, offered } = setup(async (_scope, ids) => ({
      ok: true,
      ids: [...ids],
    }));

    const out = await tool.execute({
      bot: "Beta",
      task: "Edit this image",
      attachments: [validId],
    });
    expect(out.startsWith(HANDED_OVER)).toBe(true);
    expect(offered).toHaveLength(1);
    expect(
      (offered[0] as { payload: { attachments?: string[] } }).payload
        .attachments,
    ).toEqual([validId]);
  });
});

describe("handoff delivery to real target direct channel", () => {
  test("resolves target direct channel, strips uncloned foreign attachments, rewrites cloned ones, and excludes duplicate input id", async () => {
    const busySignals: Array<{ threadId: string; busy: boolean }> = [];
    const requests: Array<{
      threadId: string;
      input: { messages: Array<{ id: string; content: unknown }> };
      persistedInputMessages?: readonly unknown[];
    }> = [];
    const clonedId = "99999999-9999-4999-8999-999999999999";
    const sourceClonedId = "11111111-1111-4111-8111-111111111111";
    const sourceForeignId = "33333333-3333-4333-8333-333333333333";
    let prepareCalledAfterLock = false;
    let lockHeld = false;

    const delivery = createHandoffDelivery({
      admission: async () => new AbortController().signal,
      agentFor: async () => makeFakeAgent(),
      history: async () => [
        {
          id: "u-1",
          role: "user",
          content: [
            { type: "text", text: "Check both files" },
            {
              type: "image",
              source: {
                type: "url",
                value: `/api/attachments/${sourceClonedId}`,
                mimeType: "image/png",
              },
              metadata: { attachmentId: sourceClonedId, filename: "hero.png" },
            },
            {
              type: "document",
              source: {
                type: "url",
                value: `/api/attachments/${sourceForeignId}`,
                mimeType: "application/pdf",
              },
              metadata: {
                attachmentId: sourceForeignId,
                filename: "secret.pdf",
              },
            },
          ],
        },
        {
          // Same deterministic id should never be duplicated in prior history.
          id: handoffInputMessageId("bot-a", "ask-run-1"),
          role: "user",
          content: "stale duplicate",
        },
      ],
      mintThreadId: () => "unused-scratch",
      resolveTargetThread: async () => ({
        threadId: "thread-bot-b-direct",
        channelId: "chan-bot-b",
      }),
      prepareInputAttachments: async ({ targetChannelId }) => {
        prepareCalledAfterLock = lockHeld;
        expect(targetChannelId).toBe("chan-bot-b");
        return [
          {
            id: clonedId,
            sourceId: sourceClonedId,
            name: "hero.png",
            mimeType: "image/png",
            sizeBytes: 128,
            url: `/api/attachments/${clonedId}`,
          },
        ];
      },
      setBusy: async (signal) => {
        busySignals.push(signal);
      },
      newRunId: () => "run-b-1",
      lock: {
        acquire: async () => {
          lockHeld = true;
          return { runId: "platform-b-1" };
        },
        renew: async () => {},
        release: async () => {
          lockHeld = false;
        },
      },
      runner: {
        run: (request) => {
          requests.push({
            threadId: request.threadId,
            input: request.input as {
              messages: Array<{ id: string; content: unknown }>;
            },
            persistedInputMessages: request.persistedInputMessages,
          });
          return new Observable<BaseEvent>((subscriber) => {
            subscriber.next?.({
              type: EventType.TEXT_MESSAGE_START,
              messageId: "m-1",
              role: "assistant",
            } as BaseEvent);
            subscriber.next?.({
              type: EventType.TEXT_MESSAGE_CONTENT,
              messageId: "m-1",
              delta: "Done.",
            } as BaseEvent);
            subscriber.next?.({
              type: EventType.TEXT_MESSAGE_END,
              messageId: "m-1",
            } as BaseEvent);
            subscriber.complete?.();
          });
        },
      },
    });

    await delivery.deliver({
      work: {
        fromBotId: "bot-a",
        toBotId: "bot-b",
        actorId: "user-1",
        threadId: "thread-bot-a",
        runId: "ask-run-1",
        depth: 1,
        fromName: "Alpha",
        toName: "Beta",
        task: "Inspect hero.png",
        attachments: [sourceClonedId],
      },
      message: "Full envelope",
      shown: "Inspect hero.png",
      assertion: "signed",
    });

    expect(prepareCalledAfterLock).toBe(true);
    expect(requests[0]?.threadId).toBe("thread-bot-b-direct");
    expect(requests[0]?.persistedInputMessages).toEqual([
      {
        id: "bot-handoff:bot-a:ask-run-1",
        role: "user",
        content: "Inspect hero.png",
        files: [
          {
            type: "file",
            mediaType: "image/png",
            url: `/api/attachments/${clonedId}`,
            filename: "hero.png",
          },
        ],
      },
    ]);
    const askedContent = requests[0]?.input.messages[0]?.content as Array<{
      type: string;
      text?: string;
      source?: { value?: string };
    }>;
    expect(JSON.stringify(askedContent)).not.toContain(sourceClonedId);
    expect(JSON.stringify(askedContent)).not.toContain(sourceForeignId);
    expect(JSON.stringify(askedContent)).not.toContain("stale duplicate");
    expect(JSON.stringify(askedContent)).toContain(
      `/api/attachments/${clonedId}`,
    );
    expect(JSON.stringify(askedContent)).toContain("was not forwarded");
    expect(busySignals).toEqual([
      { threadId: "thread-bot-a", busy: true },
      { threadId: "thread-bot-b-direct", busy: true },
      { threadId: "thread-bot-b-direct", busy: false },
      { threadId: "thread-bot-a", busy: false },
    ]);
  });
});

describe("runChannelTurn preserves explicit assistantMessageId", () => {
  test("persists bot-answer:<fromBotId>:<runId> verbatim for relay attribution", async () => {
    const persisted: ChannelMessageRecord[] = [];
    const store: ChatStore = {
      resolveThreadAccess: async () => null,
      listMessages: async () => [],
      getActiveRun: async () => null,
      startRun: async () => {
        throw new Error("unused");
      },
      heartbeatRun: async () => true,
      appendMessage: async (input) => {
        const record: ChannelMessageRecord = {
          id: input.id,
          threadId: input.threadId,
          runId: input.runId,
          seq: persisted.length + 1,
          role: input.role,
          parts: input.parts,
          createdAt: new Date(),
        };
        persisted.push(record);
        return record;
      },
      finishRunCas: async () => null,
      submitToolOutputCas: async () => {
        throw new Error("unused");
      },
      sweepStaleRuns: async () => [],
    };
    const explicitId = answerMessageId("beta", "relay-run-42");
    const ctx: RunContext = {
      kind: "handoff",
      threadId: "thread-alpha",
      agentId: "alpha",
      fromAgentId: "beta",
      handoffDepth: 1,
      sourceThreadId: "thread-alpha",
      actorUserId: "user-1",
      initiator: { kind: "handoff", id: "beta" },
    };

    const result = await runChannelTurn(
      ctx,
      {
        runId: "relay-run-42",
        workerId: "w-1",
        messages: [],
        assistantMessageId: explicitId,
      },
      {
        store,
        streamBus: new InMemoryRunHub(),
        resolveExecution: async () => ({
          kind: "chunks",
          stream: (async function* () {
            yield { type: "text-start", id: explicitId };
            yield { type: "text-delta", id: explicitId, delta: "All done!" };
            yield { type: "text-end", id: explicitId };
          })(),
        }),
      },
    );

    expect(result.assistantMessageId).toBe(explicitId);
    expect(persisted[0]?.id).toBe(explicitId);
    expect(answeredBy(persisted[0]?.id ?? "")).toBe("beta");
  });
});
