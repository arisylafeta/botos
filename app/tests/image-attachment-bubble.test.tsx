import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { GroupChat } from "@/components/channels/group-chat";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { MessageList } from "@/components/chat/message-list";
import { attachmentAddress, attachmentUrl } from "@/lib/channels/attachments";
import type { BotChatMessage } from "@/lib/chat/types";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { answerGroupRead } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

const CHANNEL = "group-img-1";
const BOT_ID = "personal-assistant";
const IMG_ID = "11111111-1111-4111-8111-111111111111";
const PDF_ID = "22222222-2222-4222-8222-222222222222";

let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    if (url.pathname === ME_PATH) {
      return meResponse({
        user: { id: "ari", role: "user", email: "ari@example.test" },
      });
    }
    const bots = answerBotsList(url, init, {
      visible: [
        { id: BOT_ID, name: "Personal Assistant", avatarSeed: "personal" },
      ],
    });
    if (bots) return bots;
    if (url.pathname.includes("/attachments/")) {
      return new Response(null, { status: 200 });
    }
    const read = answerGroupRead(url, init, CHANNEL, {
      bots: [{ id: BOT_ID, name: "Personal Assistant" }],
      people: [
        {
          userId: "ari",
          email: "ari@example.test",
          name: "Ari",
          creator: true,
        },
      ],
      messages: [
        {
          id: "gm-1",
          ownerUserId: "ari",
          agentId: null,
          text: "Check this screenshot",
          status: "completed",
          createdAt: "2026-12-23T01:00:00.000Z",
          files: [
            {
              id: IMG_ID,
              name: "screenshot.png",
              mimeType: "image/png",
              sizeBytes: 0,
            },
          ],
        },
      ],
    });
    if (read) return read;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    return new Response(null, { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

describe("Image attachment bubble cleanup", () => {
  test("SentFileCard renders image attachments as a clean rounded image with hover-only download icon and no metadata clutter", () => {
    for (const compact of [false, true]) {
      const view = render(
        <SentFileCard
          compact={compact}
          file={{
            attachmentId: IMG_ID,
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 0,
            url: attachmentUrl(IMG_ID),
          }}
        />,
      );

      const bubble = view.container.querySelector(
        '[data-slot="image-attachment"]',
      ) as HTMLElement | null;
      expect(bubble).not.toBeNull();
      expect(bubble?.textContent?.trim()).toBe("");
      expect(bubble?.textContent).not.toContain("image.png");
      expect(bubble?.textContent).not.toContain("PNG image");
      expect(bubble?.textContent).not.toContain("0 bytes");
      expect(bubble?.textContent).not.toContain("Download");

      const img = bubble?.querySelector("img") as HTMLImageElement | null;
      expect(img).not.toBeNull();
      expect(img?.getAttribute("src")).toBe(
        attachmentAddress(attachmentUrl(IMG_ID)),
      );
      expect(img?.getAttribute("alt")).toBe("image.png");

      // Click-to-enlarge lightbox trigger is preserved.
      expect(
        within(bubble as HTMLElement).getByRole("button", {
          name: "Open image.png",
        }),
      ).toBeTruthy();

      // Subtle hover-only download icon button in the top-right corner.
      const download = within(bubble as HTMLElement).getByRole("link", {
        name: "Download image",
      });
      expect(download.getAttribute("href")).toBe(
        attachmentAddress(attachmentUrl(IMG_ID)),
      );
      expect(download.getAttribute("download")).toBe("image.png");
      expect(download.className).toContain("opacity-0");
      expect(download.className).toContain("group-hover:opacity-100");
      expect(download.className).toContain("focus-visible:opacity-100");

      cleanup();
    }
  });

  test("SentFileCard keeps filename, size, and Download button for non-image file attachments", async () => {
    const view = render(
      <SentFileCard
        compact
        file={{
          attachmentId: PDF_ID,
          name: "quarterly-report.pdf",
          mimeType: "application/pdf",
          sizeBytes: 24_576,
          url: attachmentUrl(PDF_ID),
        }}
      />,
    );

    const card = view.getByRole("figure", {
      name: "File from the Bot: quarterly-report.pdf",
    });
    expect(card.textContent).toContain("quarterly-report.pdf");
    expect(card.textContent).toContain("PDF · 24 KB");
    expect(
      within(card).getByRole("button", {
        name: "Download quarterly-report.pdf",
      }),
    ).toBeTruthy();
    expect(card.querySelector("img")).toBeNull();
    await waitFor(() => expect(card).toBeTruthy());
  });

  test("1-on-1 MessageList renders attached images cleanly without filename or bytes clutter while keeping PDF metadata", () => {
    const messages: BotChatMessage[] = [
      {
        id: "user-msg-1",
        role: "user",
        parts: [
          {
            type: "file",
            url: attachmentUrl(IMG_ID),
            mediaType: "image/png",
            filename: "image.png",
          },
          {
            type: "file",
            url: attachmentUrl(PDF_ID),
            mediaType: "application/pdf",
            filename: "brief.pdf",
          },
          { type: "text", text: "Here are both files" },
        ],
      },
    ];

    const view = render(
      <MessageList
        botName="Helper"
        botSeed="seed-helper"
        isStreaming={false}
        messages={messages}
      />,
    );

    const imageBubble = view.container.querySelector(
      '[data-slot="image-attachment"]',
    ) as HTMLElement | null;
    expect(imageBubble).not.toBeNull();
    expect(imageBubble?.textContent?.trim()).toBe("");
    expect(imageBubble?.querySelector('img[alt="image.png"]')).not.toBeNull();
    expect(
      within(imageBubble as HTMLElement).getByRole("link", {
        name: "Download image",
      }),
    ).toBeTruthy();

    // Non-image PDF keeps its filename, kind/size, and Download button.
    const pdfCard = view.getByRole("figure", {
      name: "File from the Bot: brief.pdf",
    });
    expect(pdfCard.textContent).toContain("brief.pdf");
    expect(pdfCard.textContent).toContain("PDF");
    expect(
      within(pdfCard).getByRole("button", { name: "Download brief.pdf" }),
    ).toBeTruthy();
  });

  test("GroupChat renders user image attachments in a clean right-aligned image bubble", async () => {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <GroupChat channelId={CHANNEL} />
      </QueryClientProvider>,
    );

    const imageBubble = await waitFor(() => {
      const node = view.container.querySelector(
        '[data-slot="image-attachment"]',
      ) as HTMLElement | null;
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });

    expect(imageBubble.textContent?.trim()).toBe("");
    expect(imageBubble.textContent).not.toContain("screenshot.png");
    expect(imageBubble.textContent).not.toContain("PNG image");
    expect(
      imageBubble.querySelector('img[alt="screenshot.png"]'),
    ).not.toBeNull();
    expect(
      within(imageBubble).getByRole("link", { name: "Download image" }),
    ).toBeTruthy();

    const attachmentsRow = imageBubble.closest(
      '[data-slot="message-attachments"]',
    );
    expect(attachmentsRow?.className).toContain("self-end");
  });
});
