import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type {
  ActionCard as ActionCardModel,
  ResolveActionCardInput,
} from "@openbot/shared/action-card";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import {
  ActionBoardView,
  matchesBoardFilter,
} from "@/components/action-board/action-board-page";
import { VoiceSteerButton } from "@/components/action-board/voice-steer-button";
import { deploymentKeys } from "@/lib/deployment/queries";
import * as recording from "@/lib/dictation/recording";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  const speech = globalThis as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  delete speech.SpeechRecognition;
  delete speech.webkitSpeechRecognition;
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const NOW = new Date().toISOString();

function makeCard(
  overrides: Partial<ActionCardModel> & Pick<ActionCardModel, "id" | "ref">,
): ActionCardModel {
  return {
    botId: "bot-sourcing",
    channelId: "ch-1",
    sourceKind: "tool",
    sourceRef: null,
    topic: "ReBattery",
    stage: { step: 3, total: 5, label: "Negotiate" },
    status: "needs_you",
    stopReason: "decision",
    kind: "draft",
    icons: ["email", "payment"],
    headline: "Send counter-offer to NordCell GmbH",
    summary: "Countering at €2,040/t protects 14.2% net margin.",
    recommendation: "Recommend approving before Friday 17:00 CET.",
    verification: { passed: true, summary: "Margin floor verified" },
    rows: [
      {
        key: "Offer",
        lead: "€2,040/t · 18t LFP",
        tone: "good",
        details: [
          { k: "Total Value", v: "€36,720" },
          { k: "Incoterms", v: "DAP Rotterdam" },
        ],
      },
      {
        key: "Notes",
        lead: "Spot index context",
        body: "Two comparable German lots cleared at €1,990/t last week.",
      },
      {
        key: "Quotes",
        lead: "3 carrier options",
        table: {
          columns: ["Carrier", "Price", "ETA"],
          rows: [
            ["Kühne+Nagel", "€1,420", "Thu"],
            ["DHL Freight", "€1,580", "Fri"],
          ],
        },
      },
    ],
    preview: {
      type: "draft",
      channel: "email",
      to: "l.weber@nordcell.de",
      subject: "ReBattery Counter-Offer",
      body: "Hi Lukas, we can commit at €2,040/t DAP Rotterdam.",
    },
    ctaLabel: "Slide to send",
    safetyFloor: "External email requires human confirmation.",
    recipientLabel: "l.weber@nordcell.de",
    createdAt: NOW,
    updatedAt: NOW,
    resolvedAt: null,
    resolution: null,
    ...overrides,
  };
}

function renderWithQuery(ui: ReactNode, transcription = false) {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    transcription,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

describe("ActionBoardView", () => {
  it("expands kv details, prose body, and compact table row accordions", () => {
    const card = makeCard({ id: "c-1", ref: "ACT-001" });
    const view = renderWithQuery(
      <ActionBoardView
        botsById={{ "bot-sourcing": { name: "Sourcing", avatarSeed: "s1" } }}
        cards={[card]}
        liveSteers={{}}
        onResolve={() => {}}
        onSteer={() => {}}
      />,
    );

    fireEvent.click(view.getByRole("button", { name: /^Details$/i }));

    const offerBtn = view.getByRole("button", { name: /^Offer\b/i });
    expect(offerBtn.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(offerBtn);
    expect(offerBtn.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByText("€36,720")).toBeTruthy();
    expect(view.getByText("DAP Rotterdam")).toBeTruthy();

    const notesBtn = view.getByRole("button", { name: /Notes/i });
    fireEvent.click(notesBtn);
    expect(notesBtn.getAttribute("aria-expanded")).toBe("true");
    expect(
      view.getByText(
        "Two comparable German lots cleared at €1,990/t last week.",
      ),
    ).toBeTruthy();

    const quotesBtn = view.getByRole("button", { name: /Quotes/i });
    fireEvent.click(quotesBtn);
    expect(quotesBtn.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByText("Kühne+Nagel")).toBeTruthy();
    expect(view.getByText("€1,420")).toBeTruthy();
  });

  it("resolves via SlideToConfirm and supports Undo on resolved cards", () => {
    const resolvedCalls: Array<{
      cardId: string;
      input: ResolveActionCardInput;
    }> = [];
    const activeCard = makeCard({ id: "c-active", ref: "ACT-010" });
    const doneCard = makeCard({
      id: "c-done",
      ref: "ACT-011",
      status: "done",
      stopReason: "done",
      resolution: { outcome: "approved", verb: "Sent" },
    });

    const view = renderWithQuery(
      <ActionBoardView
        botsById={{ "bot-sourcing": { name: "Sourcing", avatarSeed: "s1" } }}
        cards={[activeCard, doneCard]}
        liveSteers={{}}
        onResolve={(cardId, input) => resolvedCalls.push({ cardId, input })}
        onSteer={() => {}}
      />,
    );

    // Expand active card details and click SlideToConfirm
    fireEvent.click(view.getByRole("button", { name: /^Details$/i }));
    fireEvent.click(view.getByRole("button", { name: "Slide to send" }));
    expect(resolvedCalls).toEqual([
      { cardId: "c-active", input: { outcome: "approved" } },
    ]);

    // Switch to Done tab and click Undo
    fireEvent.click(view.getByRole("tab", { name: /Done/i }));
    fireEvent.click(view.getByRole("button", { name: /Undo/i }));
    expect(resolvedCalls[1]).toEqual({
      cardId: "c-done",
      input: { outcome: "undo" },
    });
  });

  it("renders live rolling steer text and dispatches inline text steering fallback", async () => {
    const steerCalls: Array<{ cardId: string; prompt: string }> = [];
    const card = makeCard({ id: "c-steer", ref: "ACT-020" });

    const view = renderWithQuery(
      <ActionBoardView
        botsById={{ "bot-sourcing": { name: "Sourcing", avatarSeed: "s1" } }}
        cards={[card]}
        liveSteers={{
          "c-steer": {
            active: true,
            prompt: "Drop offer to €1,990",
            text: "Sharpening the counter-offer to €1,990/t with 7-day settlement.",
          },
        }}
        onResolve={() => {}}
        onSteer={(cardId, prompt) => steerCalls.push({ cardId, prompt })}
      />,
    );

    expect(
      view.getByText(
        "Sharpening the counter-offer to €1,990/t with 7-day settlement.",
      ),
    ).toBeTruthy();

    const user = userEvent.setup({ document: view.container.ownerDocument });
    // Tap Voice button (no SpeechRecognition in HappyDOM -> opens quiet inline text fallback)
    await user.click(
      view.getByRole("button", {
        name: /Speak to steer Sourcing on Send counter-offer to NordCell GmbH/i,
      }),
    );
    const input = view.getByLabelText("Steer Sourcing");
    await user.type(input, "Switch to WhatsApp{Enter}");

    expect(steerCalls).toEqual([
      { cardId: "c-steer", prompt: "Switch to WhatsApp" },
    ]);
  });

  it("buckets cards accurately across All, Needs You, Review, Blocked, Failed, and Done", () => {
    const needsYou = makeCard({
      id: "1",
      ref: "ACT-1",
      status: "needs_you",
      stopReason: "decision",
    });
    const review = makeCard({
      id: "2",
      ref: "ACT-2",
      status: "ready",
      stopReason: "review",
    });
    const blocked = makeCard({
      id: "3",
      ref: "ACT-3",
      status: "needs_you",
      stopReason: "blocked",
    });
    const failed = makeCard({
      id: "4",
      ref: "ACT-4",
      status: "failed",
      stopReason: "failed",
    });
    const done = makeCard({
      id: "5",
      ref: "ACT-5",
      status: "done",
      stopReason: "done",
    });

    expect(matchesBoardFilter(needsYou, "all")).toBe(true);
    expect(matchesBoardFilter(done, "all")).toBe(false);
    expect(matchesBoardFilter(needsYou, "needs_you")).toBe(true);
    expect(matchesBoardFilter(review, "review")).toBe(true);
    expect(matchesBoardFilter(blocked, "blocked")).toBe(true);
    expect(matchesBoardFilter(failed, "failed")).toBe(true);
    expect(matchesBoardFilter(done, "done")).toBe(true);
  });

  it("auto-expands and scrolls into view when initialCardId (?card=<id>) is provided", () => {
    const scrolled: string[] = [];
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset.cardId ?? "");
    };

    try {
      const cardA = makeCard({ id: "card_a", ref: "ACT-001" });
      const cardB = makeCard({ id: "card_b", ref: "ACT-002" });

      const { container } = renderWithQuery(
        <ActionBoardView
          botsById={{ bot_1: { name: "Devin", avatarSeed: "bot_1" } }}
          cards={[cardA, cardB]}
          initialCardId="card_b"
          liveSteers={{}}
          onResolve={() => {}}
          onSteer={() => {}}
        />,
      );

      const elA = container.querySelector('[data-card-id="card_a"]');
      const elB = container.querySelector('[data-card-id="card_b"]');
      expect(elA?.getAttribute("data-expanded")).toBe("false");
      expect(elB?.getAttribute("data-expanded")).toBe("true");
      expect(scrolled).toContain("card_b");
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("renders VoiceSteerButton with speech-to-text microphone attributes and icons", () => {
    const view = render(
      <VoiceSteerButton
        ariaLabel="Speak to steer Sourcing"
        onClick={() => {}}
        state="idle"
      />,
    );

    const btn = view.getByRole("button", { name: "Speak to steer Sourcing" });
    expect(btn.getAttribute("data-slot")).toBe("voice-steer-button");
    expect(btn.getAttribute("data-listening")).toBe("false");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(btn.querySelector(".tabler-icon-microphone")).toBeTruthy();

    view.rerender(
      <VoiceSteerButton
        ariaLabel="Speak to steer Sourcing"
        onClick={() => {}}
        state="listening"
      />,
    );
    expect(btn.getAttribute("data-listening")).toBe("true");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(btn.querySelector(".tabler-icon-player-stop-filled")).toBeTruthy();

    view.rerender(
      <VoiceSteerButton
        ariaLabel="Speak to steer Sourcing"
        onClick={() => {}}
        state="transcribing"
      />,
    );
    expect(btn.getAttribute("data-listening")).toBe("false");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(btn.querySelector(".tabler-icon-loader-2")).toBeTruthy();
  });

  it("records and dispatches server-transcribed dictation into onSteer", async () => {
    const steerCalls: Array<{ cardId: string; prompt: string }> = [];
    const card = makeCard({ id: "c-dictate", ref: "ACT-030" });

    const supportedSpy = spyOn(recording, "recordingSupported").mockReturnValue(
      true,
    );
    const startSpy = spyOn(recording, "startRecording").mockResolvedValue({
      finish: async () => new Blob(["audio"], { type: "audio/mp4" }),
      cancel: () => {},
    });
    const transcribeSpy = spyOn(
      recording,
      "transcribeRecording",
    ).mockResolvedValue("Lower bid to €1,950/t");

    try {
      const view = renderWithQuery(
        <ActionBoardView
          botsById={{ "bot-sourcing": { name: "Sourcing", avatarSeed: "s1" } }}
          cards={[card]}
          liveSteers={{}}
          onResolve={() => {}}
          onSteer={(cardId, prompt) => steerCalls.push({ cardId, prompt })}
        />,
        true,
      );

      const micBtn = view.getByRole("button", {
        name: /Speak to steer Sourcing on Send counter-offer to NordCell GmbH/i,
      });

      // First tap starts recording
      fireEvent.click(micBtn);
      await waitFor(() => {
        expect(micBtn.getAttribute("data-listening")).toBe("true");
      });

      // Second tap stops recording and transcribes via /api/dictation
      fireEvent.click(micBtn);
      await waitFor(() => {
        expect(steerCalls).toEqual([
          { cardId: "c-dictate", prompt: "Lower bid to €1,950/t" },
        ]);
      });
    } finally {
      supportedSpy.mockRestore();
      startSpy.mockRestore();
      transcribeSpy.mockRestore();
    }
  });

  it("does not auto-dispatch on 120s recording timeout (intent='draft'); populates draft input instead", async () => {
    const steerCalls: Array<{ cardId: string; prompt: string }> = [];
    const card = makeCard({ id: "c-timeout", ref: "ACT-031" });
    let now = 1_000_000;
    const nowSpy = spyOn(Date, "now").mockImplementation(() => now);
    const supportedSpy = spyOn(recording, "recordingSupported").mockReturnValue(
      true,
    );
    const startSpy = spyOn(recording, "startRecording").mockResolvedValue({
      finish: async () => new Blob(["audio"], { type: "audio/mp4" }),
      cancel: () => {},
    });
    const transcribeSpy = spyOn(
      recording,
      "transcribeRecording",
    ).mockResolvedValue("Background room chatter");

    try {
      const view = renderWithQuery(
        <ActionBoardView
          botsById={{ "bot-sourcing": { name: "Sourcing", avatarSeed: "s1" } }}
          cards={[card]}
          liveSteers={{}}
          onResolve={() => {}}
          onSteer={(cardId, prompt) => steerCalls.push({ cardId, prompt })}
        />,
        true,
      );

      const micBtn = view.getByRole("button", {
        name: /Speak to steer Sourcing/i,
      });
      fireEvent.click(micBtn);
      await waitFor(() => {
        expect(micBtn.getAttribute("data-listening")).toBe("true");
        expect(micBtn.getAttribute("aria-label")).toBe("Stop recording");
      });

      // Advance clock past 120s so DictationSession auto-finishes with intent="draft".
      now += 121_000;
      await waitFor(
        () => {
          const input = view.getByLabelText(
            "Steer Sourcing",
          ) as HTMLInputElement;
          expect(input.value).toBe("Background room chatter");
        },
        { timeout: 1500 },
      );

      expect(steerCalls).toEqual([]);
    } finally {
      nowSpy.mockRestore();
      supportedSpy.mockRestore();
      startSpy.mockRestore();
      transcribeSpy.mockRestore();
    }
  });

  it("does not auto-dispatch on live dictation abort, preserves partial speech, and supports Cancel & Retry on error", async () => {
    const steerCalls: Array<{ cardId: string; prompt: string }> = [];
    const card = makeCard({ id: "c-live-err", ref: "ACT-032" });

    // 1. Live mode: aborted recognition must not auto-dispatch and must keep partial speech in draft
    let lastRec: {
      onresult?: (e: {
        results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }>;
      }) => void;
      onerror?: (e: { error: string }) => void;
      onend?: () => void;
      start: () => void;
      stop: () => void;
      abort: () => void;
    } | null = null;
    class FakeRecognition {
      lang = "";
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onresult?: (e: {
        results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }>;
      }) => void;
      onerror?: (e: { error: string }) => void;
      onend?: () => void;
      constructor() {
        lastRec = this;
      }
      start() {}
      stop() {
        this.onend?.();
      }
      abort() {
        this.onend?.();
      }
    }
    (globalThis as { SpeechRecognition?: unknown }).SpeechRecognition =
      FakeRecognition;

    const liveView = renderWithQuery(
      <ActionBoardView
        botsById={{ "bot-sourcing": { name: "Sourcing", avatarSeed: "s1" } }}
        cards={[card]}
        liveSteers={{}}
        onResolve={() => {}}
        onSteer={(cardId, prompt) => steerCalls.push({ cardId, prompt })}
      />,
      false,
    );

    const liveMic = liveView.getByRole("button", {
      name: /Speak to steer Sourcing/i,
    });
    fireEvent.click(liveMic);
    await waitFor(() => {
      expect(liveMic.getAttribute("data-listening")).toBe("true");
    });

    // Simulate partial speech followed by unsolicited recognizer abort/end (no Stop click)
    lastRec?.onresult?.({
      results: [{ 0: { transcript: "Check tariff" }, isFinal: false }],
    });
    lastRec?.onend?.();

    await waitFor(() => {
      const input = liveView.getByLabelText(
        "Steer Sourcing",
      ) as HTMLInputElement;
      expect(input.value).toBe("Check tariff");
    });
    expect(steerCalls).toEqual([]);
    liveView.unmount();

    // 2. Recording mode: Cancel button + Escape abort without dispatching; transcription error renders role=alert with Retry
    let cancelCount = 0;
    const supportedSpy = spyOn(recording, "recordingSupported").mockReturnValue(
      true,
    );
    const startSpy = spyOn(recording, "startRecording").mockResolvedValue({
      finish: async () => new Blob(["audio"], { type: "audio/mp4" }),
      cancel: () => {
        cancelCount++;
      },
    });
    let attempt = 0;
    const transcribeSpy = spyOn(
      recording,
      "transcribeRecording",
    ).mockImplementation(async () => {
      attempt++;
      if (attempt === 1) throw new Error("Upstream timeout");
      return "Retry succeeded";
    });

    try {
      const recView = renderWithQuery(
        <ActionBoardView
          botsById={{ "bot-sourcing": { name: "Sourcing", avatarSeed: "s1" } }}
          cards={[card]}
          liveSteers={{}}
          onResolve={() => {}}
          onSteer={(cardId, prompt) => steerCalls.push({ cardId, prompt })}
        />,
        true,
      );

      const recMic = recView.getByRole("button", {
        name: /Speak to steer Sourcing/i,
      });

      // Start then press Escape to cancel without dispatch
      fireEvent.click(recMic);
      await waitFor(() => {
        expect(recMic.getAttribute("data-listening")).toBe("true");
      });
      expect(
        recView.getByRole("button", { name: "Cancel dictation" }),
      ).toBeTruthy();
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => {
        expect(recMic.getAttribute("data-listening")).toBe("false");
      });
      expect(cancelCount).toBeGreaterThanOrEqual(1);
      expect(steerCalls).toEqual([]);

      // Start, stop, fail transcription -> shows role=alert + Retry; clicking Retry succeeds and dispatches
      fireEvent.click(recMic);
      await waitFor(() => {
        expect(recMic.getAttribute("data-listening")).toBe("true");
      });
      fireEvent.click(recMic);
      await waitFor(() => {
        const alert = recView.getByRole("alert");
        expect(alert.textContent).toContain("Upstream timeout");
      });
      expect(steerCalls).toEqual([]);

      fireEvent.click(recView.getByRole("button", { name: "Retry" }));
      await waitFor(() => {
        expect(steerCalls).toEqual([
          { cardId: "c-live-err", prompt: "Retry succeeded" },
        ]);
      });
    } finally {
      supportedSpy.mockRestore();
      startSpy.mockRestore();
      transcribeSpy.mockRestore();
    }
  });

  it("enforces mutual exclusion across multiple ActionCards when starting dictation on a second card", async () => {
    const steerCalls: Array<{ cardId: string; prompt: string }> = [];
    const cardA = makeCard({
      id: "c-card-a",
      ref: "ACT-040",
      headline: "First card",
    });
    const cardB = makeCard({
      id: "c-card-b",
      ref: "ACT-041",
      headline: "Second card",
    });

    let cancelledA = false;
    let callIdx = 0;
    const supportedSpy = spyOn(recording, "recordingSupported").mockReturnValue(
      true,
    );
    const startSpy = spyOn(recording, "startRecording").mockImplementation(
      async () => {
        const current = ++callIdx;
        return {
          finish: async () => new Blob([`audio-${current}`]),
          cancel: () => {
            if (current === 1) cancelledA = true;
          },
        };
      },
    );
    const transcribeSpy = spyOn(
      recording,
      "transcribeRecording",
    ).mockResolvedValue("Second card steer");

    try {
      const view = renderWithQuery(
        <ActionBoardView
          botsById={{ "bot-sourcing": { name: "Sourcing", avatarSeed: "s1" } }}
          cards={[cardA, cardB]}
          liveSteers={{}}
          onResolve={() => {}}
          onSteer={(cardId, prompt) => steerCalls.push({ cardId, prompt })}
        />,
        true,
      );

      const micA = view.getByRole("button", {
        name: /Speak to steer Sourcing on First card/i,
      });
      const micB = view.getByRole("button", {
        name: /Speak to steer Sourcing on Second card/i,
      });

      fireEvent.click(micA);
      await waitFor(() => {
        expect(micA.getAttribute("data-listening")).toBe("true");
      });

      // Starting dictation on card B must cleanly cancel card A without dispatching
      fireEvent.click(micB);
      await waitFor(() => {
        expect(micB.getAttribute("data-listening")).toBe("true");
        expect(micA.getAttribute("data-listening")).toBe("false");
      });
      expect(cancelledA).toBe(true);
      expect(steerCalls).toEqual([]);
    } finally {
      supportedSpy.mockRestore();
      startSpy.mockRestore();
      transcribeSpy.mockRestore();
    }
  });

  it("renders MergeCardBody with branch, PR link, file list, expandable patch, and Approve/Request changes actions", async () => {
    const resolved: Array<{ id: string; input: ResolveActionCardInput }> = [];
    const mergeCard = makeCard({
      id: "c-merge",
      ref: "ACT-050",
      kind: "merge",
      ctaLabel: undefined,
      headline: "Merge auth token refresh fix",
      summary: "Fixes race on concurrent 401 refresh.",
      rows: [{ key: "CI", lead: "2 failing checks", tone: "danger" }],
      preview: {
        type: "diff",
        branch: "feat/auth-refresh",
        baseBranch: "main",
        prUrl: "https://github.com/arisylafeta/supabots/pull/42",
        prNumber: 42,
        commitCount: 2,
        filesChanged: 2,
        insertions: 48,
        deletions: 12,
        files: [
          {
            path: "server/src/auth/refresh.ts",
            status: "modified",
            additions: 36,
            deletions: 12,
          },
          {
            path: "server/tests/auth-refresh.test.ts",
            status: "added",
            additions: 12,
            deletions: 0,
          },
        ],
        patchPreview: "@@ -1,2 +1,2 @@\n-oldLine()\n+newLine()",
      },
    });

    const view = renderWithQuery(
      <ActionBoardView
        botsById={{ "bot-sourcing": { name: "Devin", avatarSeed: "d1" } }}
        cards={[mergeCard]}
        liveSteers={{}}
        onResolve={(id, input) => resolved.push({ id, input })}
        onSteer={() => {}}
      />,
    );

    expect(view.getByText("feat/auth-refresh")).toBeTruthy();
    expect(view.getByText("main")).toBeTruthy();
    const prLink = view.getByRole("link", { name: /PR #42/i });
    expect(prLink.getAttribute("href")).toBe(
      "https://github.com/arisylafeta/supabots/pull/42",
    );
    expect(prLink.getAttribute("rel")).toBe("noopener noreferrer");
    expect(view.getByText("server/src/auth/refresh.ts")).toBeTruthy();
    expect(view.getByText("+48")).toBeTruthy();
    expect(view.getAllByText("-12").length).toBeGreaterThanOrEqual(1);
    expect(view.getByText("CI")).toBeTruthy();
    expect(view.getByText("2 failing checks")).toBeTruthy();

    // Expandable patch preview
    expect(
      view.container.querySelector('[data-slot="merge-patch-preview"]'),
    ).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "View patch" }));
    expect(
      view.container.querySelector('[data-slot="merge-patch-preview"]')
        ?.textContent,
    ).toContain("+newLine()");

    fireEvent.click(view.getByRole("button", { name: "Approve & Merge" }));
    fireEvent.click(view.getByRole("button", { name: "Request changes" }));
    expect(resolved).toEqual([
      { id: "c-merge", input: { outcome: "approved" } },
      { id: "c-merge", input: { outcome: "rejected" } },
    ]);
  });

  it("renders MediaCardBody with image lightbox, video controls, and Approve action without Dismiss", async () => {
    const resolved: Array<{ id: string; input: ResolveActionCardInput }> = [];
    const mediaCard = makeCard({
      id: "c-media",
      ref: "ACT-051",
      kind: "media",
      status: "needs_you",
      ctaLabel: undefined,
      headline: "Review homepage hero renders",
      rows: [],
      preview: {
        type: "media",
        items: [
          {
            url: "/api/artifacts/art-1/raw",
            mimeType: "image/png",
            alt: "Homepage hero dark mode",
            caption: "Updated dither sky backdrop",
          },
          {
            url: "https://cdn.example.com/demo.mp4",
            mimeType: "video/mp4",
            alt: "Transition walkthrough",
          },
        ],
      },
    });

    const view = renderWithQuery(
      <ActionBoardView
        botsById={{ "bot-sourcing": { name: "Designer", avatarSeed: "d2" } }}
        cards={[mediaCard]}
        liveSteers={{}}
        onResolve={(id, input) => resolved.push({ id, input })}
        onSteer={() => {}}
      />,
    );

    const img = view.getByAltText(
      "Homepage hero dark mode",
    ) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("/api/artifacts/art-1/raw");
    const video = view.container.querySelector("video");
    expect(video?.getAttribute("src")).toBe("https://cdn.example.com/demo.mp4");

    expect(view.queryByRole("button", { name: "Dismiss" })).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Approve" }));
    expect(resolved).toEqual([
      { id: "c-media", input: { outcome: "approved" } },
    ]);

    // Clicking image opens lightbox dialog
    fireEvent.click(
      view.getByRole("button", { name: "Inspect Homepage hero dark mode" }),
    );
    await waitFor(() => {
      expect(view.getByRole("dialog")).toBeTruthy();
      expect(view.getByText("Updated dither sky backdrop")).toBeTruthy();
    });
  });

  it("renders BrowserControlCardBody with mode badge, target site, screenshot, Enter secret CTA, and Cancel", () => {
    const resolved: Array<{ id: string; input: ResolveActionCardInput }> = [];
    const openedChannels: string[] = [];
    const browserCard = makeCard({
      id: "c-browser",
      ref: "ACT-052",
      kind: "browser_control",
      ctaLabel: undefined,
      channelId: "ch-live-browser",
      headline: "Stripe dashboard requires 2FA",
      summary: "Enter your authenticator code to finish exporting invoices.",
      rows: [],
      preview: {
        type: "browser_control",
        mode: "secret",
        site: "dashboard.stripe.com",
        url: "https://dashboard.stripe.com/login",
        reason: "Enter your authenticator code to finish exporting invoices.",
        fieldLabel: "6-digit verification code",
        screenshotUrl: "/api/computer/sessions/s1/frame.png",
      },
    });

    const view = renderWithQuery(
      <ActionBoardView
        botsById={{ "bot-sourcing": { name: "Ops", avatarSeed: "o1" } }}
        cards={[browserCard]}
        liveSteers={{}}
        onOpenChat={(channelId) => openedChannels.push(channelId)}
        onResolve={(id, input) => resolved.push({ id, input })}
        onSteer={() => {}}
      />,
    );

    expect(view.getByText("Secret input")).toBeTruthy();
    expect(view.getByText("dashboard.stripe.com")).toBeTruthy();
    expect(view.getByText("6-digit verification code")).toBeTruthy();
    // Reason matches summary, so it should only appear once (not duplicated)
    expect(
      view.getAllByText(
        "Enter your authenticator code to finish exporting invoices.",
      ),
    ).toHaveLength(1);
    expect(
      view
        .getByAltText("Browser screen for dashboard.stripe.com")
        .getAttribute("src"),
    ).toBe("/api/computer/sessions/s1/frame.png");

    fireEvent.click(view.getByRole("button", { name: "Enter secret" }));
    expect(openedChannels).toEqual(["ch-live-browser"]);

    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    expect(resolved).toEqual([
      { id: "c-browser", input: { outcome: "rejected" } },
    ]);
    // No duplicate footer "Chat" button when BrowserControlCardBody already renders the CTA
    expect(view.queryByRole("button", { name: "Chat" })).toBeNull();
  });

  it("handles Merge no-Undo, BrowserControl botId fallback, and Media video extension + onError guard", () => {
    const openedBotChats: string[] = [];

    // 1. Approved merge card must NOT offer Undo
    const approvedMerge = makeCard({
      id: "c-merge-done",
      ref: "ACT-053",
      kind: "merge",
      status: "done",
      resolution: {
        outcome: "approved",
        verb: "Merged",
        resolvedAt: NOW,
      },
      rows: [],
    });

    // 2. BrowserControl card with channelId: null falls back to onOpenBotChat(botId)
    const nullChannelBrowser = makeCard({
      id: "c-browser-null",
      ref: "ACT-054",
      kind: "browser_control",
      botId: "bot-ops",
      channelId: null,
      ctaLabel: undefined,
      headline: "Sign in to portal",
      rows: [],
      preview: {
        type: "browser_control",
        mode: "sign_in",
        site: "portal.example.com",
        reason: "SSO session expired.",
      },
    });

    // 3. Media card with video URL lacking mimeType + multi-item caption + broken image onError disabling Approve
    const mediaEdgeCard = makeCard({
      id: "c-media-edge",
      ref: "ACT-055",
      kind: "media",
      status: "needs_you",
      ctaLabel: undefined,
      headline: "Verify build artifacts",
      rows: [],
      preview: {
        type: "media",
        items: [
          {
            url: "/api/artifacts/art-broken/raw",
            alt: "Broken render",
          },
          {
            url: "https://cdn.example.com/clip.mp4",
            alt: "Screen recording",
            caption: "Captured at 60fps",
          },
        ],
      },
    });

    const view = renderWithQuery(
      <ActionBoardView
        botsById={{
          "bot-sourcing": { name: "Devin", avatarSeed: "d1" },
          "bot-ops": { name: "Ops", avatarSeed: "o1" },
        }}
        cards={[approvedMerge, nullChannelBrowser, mediaEdgeCard]}
        liveSteers={{}}
        onOpenBotChat={(botId) => openedBotChats.push(botId)}
        onResolve={() => {}}
        onSteer={() => {}}
      />,
    );

    // Approved merge card in Done tab has no Undo button
    fireEvent.click(view.getByRole("tab", { name: /Done/i }));
    expect(view.queryByRole("button", { name: "Undo" })).toBeNull();

    // Switch back to All tab
    fireEvent.click(view.getByRole("tab", { name: /^All/i }));

    // BrowserControl with channelId: null uses onOpenBotChat fallback
    fireEvent.click(view.getByRole("button", { name: "Sign in" }));
    expect(openedBotChats).toEqual(["bot-ops"]);

    // Video detected via .mp4 extension without mimeType + multi-item caption shown
    const video = view.container.querySelector("video");
    expect(video?.getAttribute("src")).toBe("https://cdn.example.com/clip.mp4");
    expect(view.getByText("Captured at 60fps")).toBeTruthy();

    // Broken image triggers onError -> shows fallback + disables Approve
    const brokenImg = view.getByAltText("Broken render");
    expect(brokenImg.getAttribute("referrerpolicy")).toBe("no-referrer");
    fireEvent.error(brokenImg);
    expect(view.getByText("Couldn't load media")).toBeTruthy();
    const approveBtn = view.getByRole("button", {
      name: "Approve",
    }) as HTMLButtonElement;
    expect(approveBtn.disabled).toBe(true);
  });

  it("hides card.summary behind the headline InfoTip rather than rendering it inline", async () => {
    const card = makeCard({
      id: "c-summary-tip",
      ref: "ACT-060",
      headline: "Approve vendor payout",
      summary: "Wire transfer verified against signed PO #8841.",
      rows: [],
      preview: undefined,
    });

    const view = renderWithQuery(
      <ActionBoardView
        botsById={{ "bot-sourcing": { name: "Finance", avatarSeed: "f1" } }}
        cards={[card]}
        liveSteers={{}}
        onResolve={() => {}}
        onSteer={() => {}}
      />,
    );

    expect(
      view.queryByText("Wire transfer verified against signed PO #8841."),
    ).toBeNull();

    const tipTrigger = view.getByRole("button", {
      name: "Details for Approve vendor payout",
    });
    expect(tipTrigger.getAttribute("data-slot")).toBe("info-tip");

    fireEvent.click(tipTrigger);
    await waitFor(() => {
      expect(
        view.getByText("Wire transfer verified against signed PO #8841."),
      ).toBeTruthy();
    });
  });

  it("renders QuestionsCardBody as a single checkpoint list with zero inputs, zero Send answers/Dismiss, and non-interactive option pills", () => {
    const questionsCard = makeCard({
      id: "c-questions",
      ref: "ACT-061",
      kind: "questions",
      headline: "Clarify launch rollout details",
      summary: "Need two quick answers before publishing.",
      rows: [],
      preview: {
        type: "questions",
        items: [
          {
            id: "q-region",
            prompt: "Which region should go live first?",
            options: ["eu-central-1", "us-east-1"],
          },
          {
            id: "q-notify",
            prompt: "Should we notify beta customers?",
            options: ["Yes, email", "Hold off"],
          },
        ],
      },
    });

    const view = renderWithQuery(
      <ActionBoardView
        botsById={{ "bot-sourcing": { name: "Launch", avatarSeed: "l1" } }}
        cards={[questionsCard]}
        liveSteers={{}}
        onResolve={() => {}}
        onSteer={() => {}}
      />,
    );

    const body = view.container.querySelector(
      '[data-slot="questions-card-body"]',
    );
    expect(body).toBeTruthy();
    const lists = body?.querySelectorAll("ol") ?? [];
    expect(lists).toHaveLength(1);
    expect(lists[0]?.querySelectorAll("li")).toHaveLength(2);
    expect(body?.querySelectorAll("input")).toHaveLength(0);
    expect(body?.querySelectorAll("button")).toHaveLength(0);

    expect(view.queryByRole("button", { name: /Send answers/i })).toBeNull();
    // Quiet accessible Dismiss icon button lives in the card footer (not in the card body)
    expect(
      view.getByRole("button", {
        name: "Dismiss Clarify launch rollout details",
      }),
    ).toBeTruthy();

    const pill = view.getByText("eu-central-1");
    expect(pill.tagName).toBe("SPAN");
    expect(view.getByText("us-east-1").tagName).toBe("SPAN");
    expect(view.getByText("Should we notify beta customers?")).toBeTruthy();
  });

  it("provides keyboard-accessible Dismiss across Decision, Questions, Briefing, and Media cards plus Decision arrow-key roving focus", () => {
    const resolved: Array<{ id: string; input: ResolveActionCardInput }> = [];
    const decisionCard = makeCard({
      id: "c-decision",
      ref: "ACT-062",
      kind: "decision",
      ctaLabel: undefined,
      headline: "Choose shipping carrier",
      rows: [],
      preview: {
        type: "choices",
        options: [
          { id: "dhl", title: "DHL Express", meta: "2 days · €1,420" },
          { id: "kn", title: "Kühne+Nagel", meta: "4 days · €1,180" },
        ],
      },
    });
    const briefingCard = makeCard({
      id: "c-briefing",
      ref: "ACT-063",
      kind: "briefing",
      status: "ready",
      stopReason: "review",
      channelId: "ch-briefing",
      headline: "Weekly margin digest",
      summary: "All regions closed above target.",
      rows: [{ key: "Net margin", lead: "14.8%", tone: "good" }],
      preview: undefined,
    });
    const mediaCard = makeCard({
      id: "c-media-nodismiss",
      ref: "ACT-064",
      kind: "media",
      status: "needs_you",
      ctaLabel: undefined,
      headline: "Approve launch banner",
      rows: [],
      preview: {
        type: "media",
        items: [
          {
            url: "/api/artifacts/banner-1/raw",
            mimeType: "image/png",
            alt: "Launch banner preview",
          },
        ],
      },
    });
    const questionsCard = makeCard({
      id: "c-questions-dismiss",
      ref: "ACT-065",
      kind: "questions",
      headline: "Confirm launch timezone",
      rows: [],
      preview: {
        type: "questions",
        items: [{ id: "q-tz", prompt: "Preferred timezone?" }],
      },
    });

    const view = renderWithQuery(
      <ActionBoardView
        botsById={{ "bot-sourcing": { name: "Ops", avatarSeed: "o1" } }}
        cards={[decisionCard, briefingCard, mediaCard, questionsCard]}
        liveSteers={{}}
        onOpenChat={() => {}}
        onResolve={(id, input) => resolved.push({ id, input })}
        onSteer={() => {}}
      />,
    );

    // DecisionCardBody roving tabIndex + ArrowDown keyboard navigation
    const dhlRadio = view.getByRole("radio", { name: /DHL Express/i });
    const knRadio = view.getByRole("radio", { name: /Kühne\+Nagel/i });
    expect(dhlRadio.getAttribute("tabindex")).toBe("0");
    expect(knRadio.getAttribute("tabindex")).toBe("-1");
    fireEvent.keyDown(dhlRadio, { key: "ArrowDown" });
    expect(knRadio.getAttribute("aria-checked")).toBe("true");
    expect(knRadio.getAttribute("tabindex")).toBe("0");
    fireEvent.click(view.getByRole("button", { name: "Confirm" }));

    // Quiet keyboard-accessible Dismiss button exists on all 4 archetypes
    fireEvent.click(
      view.getByRole("button", { name: "Dismiss Choose shipping carrier" }),
    );
    fireEvent.click(
      view.getByRole("button", { name: "Dismiss Weekly margin digest" }),
    );
    fireEvent.click(
      view.getByRole("button", { name: "Dismiss Approve launch banner" }),
    );
    fireEvent.click(
      view.getByRole("button", { name: "Dismiss Confirm launch timezone" }),
    );

    expect(resolved).toEqual([
      { id: "c-decision", input: { outcome: "approved", choiceId: "kn" } },
      { id: "c-decision", input: { outcome: "rejected" } },
      { id: "c-briefing", input: { outcome: "rejected" } },
      { id: "c-media-nodismiss", input: { outcome: "rejected" } },
      { id: "c-questions-dismiss", input: { outcome: "rejected" } },
    ]);
    expect(view.getByRole("button", { name: "Open chat" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Approve" })).toBeTruthy();
  });

  it("supports direct Type answer on Questions (even with mic), resolves background_agent Questions, recovers steer errors, and renders artifact/error briefings", async () => {
    const resolved: Array<{ id: string; input: ResolveActionCardInput }> = [];
    const steers: Array<{ cardId: string; prompt: string }> = [];
    const supportedSpy = spyOn(recording, "recordingSupported").mockReturnValue(
      true,
    );

    try {
      const toolQuestions = makeCard({
        id: "c-q-tool",
        ref: "ACT-070",
        kind: "questions",
        sourceKind: "tool",
        headline: "Pick release window",
        rows: [],
        preview: {
          type: "questions",
          items: [{ id: "q-1", prompt: "Tuesday or Thursday?" }],
        },
      });
      const bgaQuestions = makeCard({
        id: "c-q-bga",
        ref: "BGA-071",
        kind: "questions",
        sourceKind: "background_agent",
        sourceRef: "bg-run-1",
        headline: "Codex needs env var name",
        rows: [],
        preview: {
          type: "questions",
          items: [{ id: "q-env", prompt: "Which secret key?" }],
        },
      });
      const artifactBriefing = makeCard({
        id: "c-art-brief",
        ref: "ACT-072",
        kind: "briefing",
        status: "ready",
        stopReason: "review",
        headline: "Q4 Report ready",
        summary: "",
        rows: [],
        preview: {
          type: "artifact",
          artifactId: "art-9",
          title: "Q4 Margin Deck",
          summary: "14 slides covering EU & US unit economics.",
        },
      });
      const errorBriefing = makeCard({
        id: "c-err-brief",
        ref: "ACT-073",
        kind: "briefing",
        status: "failed",
        stopReason: "failed",
        headline: "Sync failed",
        summary: "",
        rows: [],
        preview: {
          type: "error",
          summary: "OAuth token expired for Stripe.",
          trace: "401 Unauthorized at /v1/invoices",
          retryable: true,
        },
      });

      const view = renderWithQuery(
        <ActionBoardView
          botsById={{ "bot-sourcing": { name: "Launch", avatarSeed: "l1" } }}
          cards={[toolQuestions, bgaQuestions, artifactBriefing, errorBriefing]}
          liveSteers={{
            "c-q-tool": {
              active: false,
              prompt: "Ship Thursday morning",
              text: "",
              error: "Network dropped",
            },
          }}
          onResolve={(id, input) => resolved.push({ id, input })}
          onSteer={(cardId, prompt) => steers.push({ cardId, prompt })}
        />,
        true,
      );

      // 1. Steer failure restores prompt into input and renders role=alert error
      await waitFor(() => {
        expect(view.getByRole("alert").textContent).toContain(
          "Network dropped",
        );
        const restoredInput = view.getByLabelText(
          "Steer Launch",
        ) as HTMLInputElement;
        expect(restoredInput.value).toBe("Ship Thursday morning");
      });

      // 2. Direct "Type" button on background_agent Questions opens input without mic and resolves via onResolve
      fireEvent.click(
        view.getByRole("button", {
          name: "Type answer for Codex needs env var name",
        }),
      );
      const bgaCardEl = view.container.querySelector(
        '[data-card-id="c-q-bga"]',
      ) as HTMLElement;
      const bgaInput = bgaCardEl.querySelector(
        'input[aria-label="Steer Launch"]',
      ) as HTMLInputElement;
      const user = userEvent.setup({ document: view.container.ownerDocument });
      await user.type(bgaInput, "STRIPE_LIVE_KEY{Enter}");
      expect(resolved).toEqual([
        {
          id: "c-q-bga",
          input: { outcome: "approved", note: "STRIPE_LIVE_KEY" },
        },
      ]);
      expect(steers).toEqual([]);

      // 3. Artifact & Error briefings render preview content even when card.summary is empty
      expect(view.getByText("Q4 Margin Deck")).toBeTruthy();
      expect(
        view.getByText("14 slides covering EU & US unit economics."),
      ).toBeTruthy();
      expect(view.getByText("OAuth token expired for Stripe.")).toBeTruthy();
    } finally {
      supportedSpy.mockRestore();
    }
  });
});
