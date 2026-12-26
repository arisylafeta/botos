import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  answeredBy,
  answerMessageId,
  HANDED_OVER,
  handedOffBy,
  handoffInputMessageId,
} from "@openbot/shared/handoff-markers";
import {
  AgUiAbstractAgent as AbstractAgent,
  type AgUiBaseEvent as BaseEvent,
  AgUiEventType as EventType,
} from "@openbot/toolkit/turn";
import { eq, sql } from "drizzle-orm";
import { createHandoffDesk } from "../src/agents/handoff";
import { createHandoffDelivery } from "../src/agents/handoff-delivery";
import {
  createHandoffRunner,
  type HandoffWork,
} from "../src/agents/handoff-runner";
import { handoffTool } from "../src/agents/handoff-tool";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createAuditStore } from "../src/audit";
import {
  cloneAttachmentsToChannel,
  validateAttachmentsForHandoff,
} from "../src/channels/attachments";
import { createChannelStore } from "../src/channels/routes";
import { runChannelTurn } from "../src/chat/runner";
import { createChatStore } from "../src/chat/store";
import { InMemoryRunHub } from "../src/chat/stream-bus";
import type {
  ChannelMessageFilePart,
  ChannelMessagePart,
  ChannelMessageRole,
  RunContext,
} from "../src/chat/types";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  attachments,
  channelAgents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  pluginGrants,
  users,
  workItems,
} from "../src/db/schema";
import { createPluginStore } from "../src/plugins/store";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { from, TestObservable as Observable } from "./support/stream";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);

const suite = randomUUID().slice(0, 8);
const OWNER = `b2b-owner-${suite}`;
const OTHER_USER = `b2b-other-${suite}`;
const BOT_A = `b2b-bot-a-${suite}`;
const BOT_B = `b2b-bot-b-${suite}`;
const BOT_ORG = `b2b-bot-org-${suite}`;
const BOT_OTHER = `b2b-bot-other-${suite}`;
const RUN_ID = randomUUID();

const auditStore = createAuditStore(database);
const queue = createWorkQueue(database);
const profiles = createAgentProfileStore(database);
const channelStore = createChannelStore(database, profiles, {
  mint: () => `thread-${randomUUID()}`,
  validate: () => true,
  describe: () => "test",
} as never);
const chatStore = createChatStore(database);
const pluginStore = createPluginStore({
  database,
  auditStore,
  credentials: createCredentialStore(database),
  encryptionKey: Buffer.alloc(32, 7).toString("base64"),
  brokerProvider: "composio",
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
});

async function clean() {
  await database
    .delete(workItems)
    .where(sql`${workItems.payload}->>'actorId' = ${OWNER}`);
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, BOT_A));
  const ownChannels = await database
    .select({ channelId: channelMemberships.channelId })
    .from(channelMemberships)
    .where(sql`${channelMemberships.userId} IN (${OWNER}, ${OTHER_USER})`);
  for (const row of ownChannels) {
    await database.delete(channels).where(eq(channels.id, row.channelId));
  }
  for (const id of [BOT_A, BOT_B, BOT_ORG, BOT_OTHER]) {
    await database.delete(channelAgents).where(eq(channelAgents.agentId, id));
    await database.delete(agentProfiles).where(eq(agentProfiles.agentId, id));
    await database.delete(agents).where(eq(agents.id, id));
  }
  await database.delete(users).where(eq(users.id, OWNER));
  await database.delete(users).where(eq(users.id, OTHER_USER));
}

beforeEach(async () => {
  await clean();
  await database.insert(users).values([
    { id: OWNER, email: `${OWNER}@example.test`, name: "Owner" },
    { id: OTHER_USER, email: `${OTHER_USER}@example.test`, name: "Other" },
  ]);
  for (const [id, name, ownerUserId, visibility] of [
    [BOT_A, "Alpha", OWNER, "private"],
    [BOT_B, "Beta", OWNER, "private"],
    [BOT_ORG, "OrgBot", null, "public"],
    [BOT_OTHER, "OtherBot", OTHER_USER, "private"],
  ] as const) {
    await database.insert(agents).values({
      id,
      name,
      type: "built_in",
      configuration: {},
    });
    await database.insert(agentProfiles).values({
      agentId: id,
      ownerUserId,
      title: "",
      roleDescription: "",
      avatarSeed: id,
      visibility,
    });
  }
});

afterAll(async () => {
  await clean();
});

function fakeReplyAgent(text: string) {
  return new (class extends AbstractAgent {
    run() {
      return from([
        { type: EventType.RUN_STARTED, threadId: "t", runId: "r" },
        {
          type: EventType.TEXT_MESSAGE_START,
          messageId: "m-1",
          role: "assistant",
        },
        { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m-1", delta: text },
        { type: EventType.TEXT_MESSAGE_END, messageId: "m-1" },
        { type: EventType.RUN_FINISHED, threadId: "t", runId: "r" },
      ] as BaseEvent[]);
    }
  })();
}

describe("B2B-1 Postgres integration", () => {
  test("team mode implicitly allows same-owner bots while keeping org and cross-owner bots gated", async () => {
    const reachable = await pluginStore.botsReachableFrom(BOT_A);
    expect(reachable).toContain(BOT_B);
    expect(reachable).not.toContain(BOT_A);
    expect(reachable).not.toContain(BOT_ORG);
    expect(reachable).not.toContain(BOT_OTHER);
  });

  test("validateAttachmentsForHandoff and cloneAttachmentsToChannel enforce membership, live source, attachedAt IS NOT NULL, and copy bytea independently", async () => {
    const chanA = await channelStore.direct({ id: OWNER, role: "user" }, BOT_A);
    const chanB = await channelStore.direct({ id: OWNER, role: "user" }, BOT_B);
    const chanOther = await channelStore.direct(
      { id: OTHER_USER, role: "user" },
      BOT_OTHER,
    );
    const payloadBytes = Buffer.from("hello-handoff-bytes", "utf8");

    const [validAtt] = await database
      .insert(attachments)
      .values({
        channelId: chanA.id,
        uploadedBy: OWNER,
        name: "brief.txt",
        mimeType: "text/plain",
        sizeBytes: payloadBytes.length,
        bytes: payloadBytes,
        attachedAt: new Date(),
      })
      .returning();
    const [stagedAtt] = await database
      .insert(attachments)
      .values({
        channelId: chanA.id,
        uploadedBy: OWNER,
        name: "draft.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        bytes: Buffer.from("draft"),
        attachedAt: null,
      })
      .returning();
    const [foreignAtt] = await database
      .insert(attachments)
      .values({
        channelId: chanOther.id,
        uploadedBy: OTHER_USER,
        name: "secret.txt",
        mimeType: "text/plain",
        sizeBytes: 6,
        bytes: Buffer.from("secret"),
        attachedAt: new Date(),
      })
      .returning();

    expect(
      (
        await validateAttachmentsForHandoff(
          database,
          { actorId: OWNER, threadId: chanA.threadId },
          [validAtt!.id],
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await validateAttachmentsForHandoff(
          database,
          { actorId: OWNER, threadId: chanA.threadId },
          [stagedAtt!.id],
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await validateAttachmentsForHandoff(
          database,
          { actorId: OWNER, threadId: chanA.threadId },
          [foreignAtt!.id],
        )
      ).ok,
    ).toBe(false);

    // Fail-closed transactional clone: mixing valid + foreign throws and leaves zero rows in chanB.
    await expect(
      cloneAttachmentsToChannel(
        database,
        {
          actorId: OWNER,
          sourceThreadId: chanA.threadId,
          targetChannelId: chanB.id,
        },
        [validAtt!.id, foreignAtt!.id],
      ),
    ).rejects.toThrow();
    const afterFailedClone = await database
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.channelId, chanB.id));
    expect(afterFailedClone).toHaveLength(0);

    // Valid clone copies bytea independently so deleting chanA doesn't break chanB's attachment.
    const cloned = await cloneAttachmentsToChannel(
      database,
      {
        actorId: OWNER,
        sourceThreadId: chanA.threadId,
        targetChannelId: chanB.id,
      },
      [validAtt!.id],
    );
    expect(cloned).toHaveLength(1);
    expect(cloned[0]!.id).not.toBe(validAtt!.id);

    await database
      .update(channels)
      .set({ deletedAt: new Date() })
      .where(eq(channels.id, chanA.id));
    const [copiedRow] = await database
      .select()
      .from(attachments)
      .where(eq(attachments.id, cloned[0]!.id));
    expect(copiedRow?.channelId).toBe(chanB.id);
    expect(copiedRow?.attachedAt).not.toBeNull();
    expect(Buffer.from(copiedRow!.bytes).toString("utf8")).toBe(
      "hello-handoff-bytes",
    );
  });

  test("full Bot A -> message_bot (with attachment) -> Bot B visible input + cloned file + retry idempotency -> relay with preserved bot-answer id", async () => {
    const actor = { id: OWNER, role: "user" as const };
    const chanA = await channelStore.direct(actor, BOT_A);
    const chanB = await channelStore.direct(actor, BOT_B);
    const fileBytes = Buffer.from("png-data-for-beta");
    const [srcFile] = await database
      .insert(attachments)
      .values({
        channelId: chanA.id,
        uploadedBy: OWNER,
        name: "photo.png",
        mimeType: "image/png",
        sizeBytes: fileBytes.length,
        bytes: fileBytes,
        attachedAt: new Date(),
      })
      .returning();

    const desk = createHandoffDesk({
      queue,
      profiles,
      actorFor: async () => actor,
      mayAddress: async (fromBotId, toBotId) =>
        (await pluginStore.botsReachableFrom(fromBotId)).includes(toBotId),
      auditStore,
      caps: { maxDepth: 2, maxPerRun: 3 },
      validateAttachments: (scope, ids) =>
        validateAttachmentsForHandoff(database, scope, ids),
    });

    const tool = handoffTool({
      desk,
      from: {
        botId: BOT_A,
        actorId: OWNER,
        threadId: chanA.threadId,
        runId: RUN_ID,
        depth: 0,
      },
      hasSomebodyToAsk: true,
      maxDepth: 2,
      maxPerRun: 3,
    })!;

    const toolOut = await tool.execute({
      bot: "Beta",
      task: "Review photo.png for lighting",
      attachments: [srcFile!.id],
    });
    expect(toolOut.startsWith(HANDED_OVER)).toBe(true);

    const streamBus = new InMemoryRunHub();
    const delivery = createHandoffDelivery({
      admission: async () => new AbortController().signal,
      agentFor: async () => fakeReplyAgent("Lighting looks balanced."),
      history: async () => [],
      mintThreadId: () => `unused-${randomUUID()}`,
      resolveTargetThread: async (work) => {
        const ch = await channelStore.direct(actor, work.toBotId);
        return { threadId: ch.threadId, channelId: ch.id };
      },
      prepareInputAttachments: async ({
        work,
        targetThreadId,
        targetChannelId,
        inputMessageId,
      }) => {
        const existing = (await chatStore.listMessages(targetThreadId)).find(
          (m) => m.id === inputMessageId,
        );
        if (existing) {
          return existing.parts
            .filter((p): p is ChannelMessageFilePart => p.type === "file")
            .map((p) => {
              const id = p.url.replace(/^\/api\/attachments\//, "");
              return {
                id,
                sourceId: id,
                name: p.filename ?? "Attachment",
                mimeType: p.mediaType,
                sizeBytes: 0,
                url: p.url,
              };
            });
        }
        return cloneAttachmentsToChannel(
          database,
          {
            actorId: work.actorId,
            sourceThreadId: work.threadId,
            targetChannelId,
          },
          work.attachments ?? [],
        );
      },
      newRunId: () => randomUUID(),
      lock: {
        acquire: async ({ threadId, runId, userId, agentId }) => {
          const started = await chatStore.startRun({
            id: runId,
            threadId,
            agentId,
            actorUserId: userId,
            workerId: "w-test",
          });
          return { runId: started.id };
        },
        renew: async () => {},
        release: async ({ runId }) => {
          await chatStore.finishRunCas(runId, "failed").catch(() => {});
        },
      },
      runner: {
        run: ({ threadId, agent, input, persistedInputMessages }) => {
          const runInput = input as { runId: string };
          const runId = runInput.runId;
          return new Observable<BaseEvent>((subscriber) => {
            void (async () => {
              const isRelay = threadId === chanA.threadId;
              const existing = await chatStore.listMessages(threadId);
              const existingIds = new Set(existing.map((m) => m.id));
              if (persistedInputMessages?.length) {
                for (const raw of persistedInputMessages) {
                  const msg = raw as {
                    id: string;
                    role: ChannelMessageRole;
                    content: string;
                    files?: ChannelMessageFilePart[];
                  };
                  if (existingIds.has(msg.id)) continue;
                  const parts: ChannelMessagePart[] = [
                    ...(msg.files ?? []),
                    { type: "text", text: msg.content, state: "done" },
                  ];
                  await chatStore.appendMessage({
                    id: msg.id,
                    threadId,
                    runId,
                    role: msg.role,
                    parts,
                    ifNotExists: true,
                  });
                }
              }
              const ctx: RunContext = {
                kind: "handoff",
                threadId,
                agentId: isRelay ? BOT_A : BOT_B,
                fromAgentId: isRelay ? BOT_B : BOT_A,
                handoffDepth: 1,
                sourceThreadId: chanA.threadId,
                actorUserId: OWNER,
                initiator: { kind: "handoff", id: isRelay ? BOT_B : BOT_A },
              };
              const res = await runChannelTurn(
                ctx,
                {
                  runId,
                  workerId: "w-test",
                  messages: [],
                  ...(isRelay
                    ? { assistantMessageId: answerMessageId(BOT_B, runId) }
                    : {}),
                },
                {
                  store: chatStore,
                  streamBus,
                  resolveExecution: async () => ({
                    kind: "ag_ui_events",
                    events: (async function* () {
                      const evs: BaseEvent[] = [];
                      await agent.runAgent(
                        runInput as never,
                        {
                          onEvent: ({ event }: { event: BaseEvent }) => {
                            evs.push(event);
                            subscriber.next?.(event);
                          },
                        } as never,
                      );
                      for (const ev of evs) yield ev as never;
                    })(),
                  }),
                },
              );
              if (res.status === "failed") {
                subscriber.error?.(new Error(res.error ?? "failed"));
                return;
              }
              subscriber.complete?.();
            })().catch((err) => subscriber.error?.(err));
          });
        },
      },
    });

    const handoffRunner = createHandoffRunner({
      queue,
      delivery,
      owner: `w-${suite}`,
      sign: () => "signed",
      auditStore,
    });

    // Sweep 1: forward hop -> Bot B direct channel.
    const report1 = await handoffRunner.sweep();
    expect(report1.delivered).toEqual([BOT_B]);

    const botBMessagesAfter1 = await chatStore.listMessages(chanB.threadId);
    const inputMsgId = handoffInputMessageId(BOT_A, RUN_ID);
    const inputRow = botBMessagesAfter1.find((m) => m.id === inputMsgId);
    expect(inputRow).toBeTruthy();
    expect(handedOffBy(inputRow!.id)).toBe(BOT_A);
    expect(inputRow!.parts.some((p) => p.type === "file")).toBe(true);
    expect(
      inputRow!.parts.some(
        (p) => p.type === "text" && p.text.includes("Review photo.png"),
      ),
    ).toBe(true);

    // Confirm attachment was cloned once in chanB.
    const clonedRows1 = await database
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.channelId, chanB.id));
    expect(clonedRows1).toHaveLength(1);

    // Sweep 2: relay back to Bot A with preserved `bot-answer:` ID!
    const report2 = await handoffRunner.sweep();
    expect(report2.delivered).toEqual([BOT_A]);
    const botAMessages = await chatStore.listMessages(chanA.threadId);
    const relayed = botAMessages.find((m) => answeredBy(m.id) === BOT_B);
    expect(relayed).toBeTruthy();
    expect(relayed!.id.startsWith(`bot-answer:${BOT_B}:`)).toBe(true);
    expect(
      relayed!.parts.some(
        (p) => p.type === "text" && p.text.includes("Lighting looks balanced."),
      ),
    ).toBe(true);

    // Retry idempotency: re-delivering the exact same forward work does NOT duplicate input bubble
    // or re-clone attachment rows.
    const forwardWork: HandoffWork = {
      fromBotId: BOT_A,
      toBotId: BOT_B,
      actorId: OWNER,
      threadId: chanA.threadId,
      runId: RUN_ID,
      depth: 1,
      fromName: "Alpha",
      toName: "Beta",
      task: "Review photo.png for lighting",
      attachments: [srcFile!.id],
    };
    await delivery.deliver({
      work: forwardWork,
      message: "Retry envelope",
      shown: "Review photo.png for lighting",
      assertion: "signed",
    });

    const botBMessagesAfterRetry = await chatStore.listMessages(chanB.threadId);
    expect(
      botBMessagesAfterRetry.filter((m) => m.id === inputMsgId),
    ).toHaveLength(1);
    const clonedRowsAfterRetry = await database
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.channelId, chanB.id));
    expect(clonedRowsAfterRetry).toHaveLength(1);
    expect(
      (
        await database
          .select({ id: intelligenceChannelMappings.channelId })
          .from(intelligenceChannelMappings)
          .where(eq(intelligenceChannelMappings.threadId, chanB.threadId))
      ).length,
    ).toBe(1);
  });
});
