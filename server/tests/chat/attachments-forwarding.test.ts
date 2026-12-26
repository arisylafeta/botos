import { describe, expect, test } from "bun:test";
import { AgUiEventType as EventType } from "@openbot/toolkit/turn";
import { buildAgents, inlineMessageAttachments } from "../../src/agent-builder";
import type { StoredAttachment } from "../../src/channels/attachment-parts";
import { toAgUiMessages } from "../../src/chat/pause-tools";
import type { ChannelMessageRecord } from "../../src/chat/types";

const IMAGE_ID = "11111111-1111-4111-8111-111111111111";
const TEXT_ID = "22222222-2222-4222-8222-222222222222";
const OLD_MISSING_ID = "33333333-3333-4333-8333-333333333333";
const FOREIGN_ID = "44444444-4444-4444-8444-444444444444";

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TEXT_BYTES = Buffer.from("Q4 revenue rose 18%.", "utf8");

describe("chat attachment forwarding (toAgUiMessages → inlineMessageAttachments → buildAgents)", () => {
  test("resolves image and text file parts for the latest user message, marks only latest sent, and degrades missing history", async () => {
    const records: ChannelMessageRecord[] = [
      {
        id: "u-old",
        threadId: "t-1",
        runId: "r-0",
        seq: 1,
        role: "user",
        parts: [
          {
            type: "file",
            url: `/api/attachments/${OLD_MISSING_ID}`,
            mediaType: "image/png",
            filename: "old.png",
          },
          { type: "text", text: "Earlier image", state: "done" },
        ],
        createdAt: new Date("2026-12-21T00:00:00Z"),
      },
      {
        id: "a-old",
        threadId: "t-1",
        runId: "r-0",
        seq: 2,
        role: "assistant",
        parts: [{ type: "text", text: "Got it.", state: "done" }],
        createdAt: new Date("2026-12-21T00:00:01Z"),
      },
      {
        id: "u-now",
        threadId: "t-1",
        runId: "r-1",
        seq: 3,
        role: "user",
        parts: [
          {
            type: "file",
            url: `/api/attachments/${IMAGE_ID}`,
            mediaType: "image/png",
            filename: "chart.png",
          },
          {
            type: "file",
            url: `/api/attachments/${TEXT_ID}`,
            mediaType: "text/plain",
            filename: "summary.txt",
          },
          { type: "text", text: "Analyze both", state: "done" },
        ],
        createdAt: new Date("2026-12-21T00:00:02Z"),
      },
    ];

    const files = new Map<string, StoredAttachment>([
      [
        IMAGE_ID,
        { mimeType: "image/png", name: "chart.png", bytes: PNG_BYTES },
      ],
      [
        TEXT_ID,
        { mimeType: "text/plain", name: "summary.txt", bytes: TEXT_BYTES },
      ],
    ]);

    const loadedCalls: Array<{ id: string; threadId: string }> = [];
    const markedCalls: Array<{ ids: readonly string[]; threadId: string }> = [];

    const agUi = toAgUiMessages(records);
    const inlined = await inlineMessageAttachments(
      agUi,
      "t-1",
      async (id, threadId) => {
        loadedCalls.push({ id, threadId });
        return files.get(id) ?? null;
      },
      async (ids, threadId) => {
        markedCalls.push({ ids, threadId });
      },
    );

    expect(loadedCalls).toEqual([
      { id: IMAGE_ID, threadId: "t-1" },
      { id: TEXT_ID, threadId: "t-1" },
      { id: OLD_MISSING_ID, threadId: "t-1" },
    ]);
    // Only the latest user message's attachments are marked sent.
    expect(markedCalls).toEqual([
      { ids: [IMAGE_ID, TEXT_ID], threadId: "t-1" },
    ]);

    // Older missing attachment degrades cleanly to a note.
    expect(inlined[0]).toEqual({
      id: "u-old",
      role: "user",
      content: [
        { type: "text", text: "Earlier image" },
        {
          type: "text",
          text: '[attachment "old.png" is no longer available]',
        },
      ],
    });

    // Latest user message carries inline base64 image + extracted document text.
    expect(inlined[2]).toEqual({
      id: "u-now",
      role: "user",
      content: [
        { type: "text", text: "Analyze both" },
        {
          type: "image",
          source: {
            type: "data",
            value: PNG_BYTES.toString("base64"),
            mimeType: "image/png",
          },
          metadata: { attachmentId: IMAGE_ID, filename: "chart.png" },
        },
        {
          type: "text",
          text: 'Attached file "summary.txt":\n\nQ4 revenue rose 18%.',
        },
      ],
    });
  });

  test("buildAgents fails loudly with RUN_ERROR when the latest message references an unauthorized/missing attachment", async () => {
    const markedCalls: Array<{ ids: readonly string[]; threadId: string }> = [];
    const agents = await buildAgents(
      [
        {
          id: "bot-1",
          name: "Test Bot",
          type: "built_in",
          systemPrompt: "You are helpful.",
        },
      ],
      { provider: "openai", defaultModel: "gpt-4o-mini" },
      "sk-test-key",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => null,
      async (ids, threadId) => {
        markedCalls.push({ ids, threadId });
      },
    );

    const bot = agents["bot-1"];
    expect(bot).toBeDefined();

    const agUiMessages = toAgUiMessages([
      {
        id: "u-foreign",
        threadId: "t-1",
        runId: "r-1",
        seq: 1,
        role: "user",
        parts: [
          {
            type: "file",
            url: `/api/attachments/${FOREIGN_ID}`,
            mediaType: "image/png",
            filename: "secret.png",
          },
        ],
        createdAt: new Date("2026-12-21T00:00:00Z"),
      },
    ]);

    const events: Array<{ type: string; message?: string }> = [];
    await new Promise<void>((resolve) => {
      bot
        ?.run({
          threadId: "t-1",
          runId: "r-1",
          messages: agUiMessages,
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
        })
        .subscribe({
          next: (event) =>
            events.push(event as { type: string; message?: string }),
          error: () => resolve(),
          complete: () => resolve(),
        });
    });

    const errorEvent = events.find((e) => e.type === EventType.RUN_ERROR);
    expect(errorEvent).toBeDefined();
    expect(errorEvent?.message).toContain("secret.png");
    expect(errorEvent?.message).toContain(FOREIGN_ID);
    expect(markedCalls).toHaveLength(0);
  });
});
