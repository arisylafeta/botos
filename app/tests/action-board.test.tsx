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

    fireEvent.click(view.getByRole("button", { name: /Details/i }));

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
    fireEvent.click(view.getByRole("button", { name: /Details/i }));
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
});
