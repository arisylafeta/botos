import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ActionCard as ActionCardModel } from "@openbot/shared/action-card";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { AgentProfile } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import * as recording from "@/lib/dictation/recording";
import { queryClient } from "@/query-client";
import { parseBoardSearch } from "@/routes/_authed/_app/board";
import { ActionBoardView, formatHomeGreeting } from "./action-board-page";
import {
  filterBotsByQuery,
  findAtMentionTrigger,
  HomeComposer,
  resolveBotForSubmission,
} from "./home-composer";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterAll(() => {
  GlobalRegistrator.unregister();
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

function makeBot(
  id: string,
  name: string,
  roleDescription?: string,
): AgentProfile {
  return {
    id,
    name,
    title: roleDescription ?? "",
    roleDescription: roleDescription ?? "",
    avatarSeed: id,
    mine: true,
    canManage: true,
    systemOwned: false,
    visibility: "private",
    avatarDesign: null,
  } as unknown as AgentProfile;
}

function makeCard(overrides: Partial<ActionCardModel> = {}): ActionCardModel {
  return {
    id: "card-1",
    ref: "ACT-1",
    organizationId: "org-1",
    botId: "bot-1",
    channelId: "chan-1",
    headline: "Review Q2 pricing sheet",
    summary: "Updated margins for enterprise plans.",
    status: "needs_you",
    stopReason: "review",
    kind: "approval",
    rows: [],
    createdAt: "2026-12-25T18:00:00.000Z",
    updatedAt: "2026-12-25T18:00:00.000Z",
    ...overrides,
  } as ActionCardModel;
}

function renderWithQuery(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

describe("board route validateSearch (parseBoardSearch)", () => {
  test("parses card, artifact, and pane params cleanly", () => {
    expect(
      parseBoardSearch({
        card: " card-1 ",
        artifact: " art-42 ",
        pane: "artifacts",
      }),
    ).toEqual({
      card: "card-1",
      artifact: "art-42",
      pane: "artifacts",
    });

    expect(
      parseBoardSearch({
        card: "   ",
        artifact: 123,
        pane: "other",
      }),
    ).toEqual({
      card: undefined,
      artifact: undefined,
      pane: undefined,
    });
  });
});

describe("home-composer mention helpers", () => {
  const bots = [
    makeBot("bot-1", "Atlas", "Research"),
    makeBot("bot-2", "Capy Ops", "Operations"),
  ];

  test("detects @ mention triggers at start or after whitespace", () => {
    expect(findAtMentionTrigger("@", 1)).toEqual({
      start: 0,
      end: 1,
      query: "",
    });
    expect(findAtMentionTrigger("ask @at", 7)).toEqual({
      start: 4,
      end: 7,
      query: "at",
    });
    expect(findAtMentionTrigger("email@example.com", 17)).toBeNull();
    expect(findAtMentionTrigger("@atlas hello", 12)).toBeNull();
  });

  test("filters bots by name and role", () => {
    expect(filterBotsByQuery(bots, "")).toHaveLength(2);
    expect(filterBotsByQuery(bots, "atl").map((b) => b.id)).toEqual(["bot-1"]);
    expect(filterBotsByQuery(bots, "oper").map((b) => b.id)).toEqual(["bot-2"]);
  });

  test("resolves selected bot, inline @BotName, or first bot", () => {
    expect(
      resolveBotForSubmission("Check revenue", bots[1], bots).bot?.id,
    ).toBe("bot-2");
    expect(
      resolveBotForSubmission("Hey @Capy Ops check deploys", null, bots).bot
        ?.id,
    ).toBe("bot-2");
    expect(resolveBotForSubmission("Summarize today", null, bots).bot?.id).toBe(
      "bot-1",
    );
  });
});

describe("ActionBoardView Spatial OS Home layout", () => {
  const bots = [
    makeBot("bot-1", "Atlas", "Research"),
    makeBot("bot-2", "Nova", "Engineering"),
  ];

  test("renders greeting hero with user name & date, clean empty canvas with no All clear card, no Pages chrome, and Live Bots widget without fake green dots", () => {
    const onOpenBotChat = mock((_botId: string) => {});
    const onOpenVoice = mock(() => {});

    const { queryByText, queryByLabelText, queryByRole, getByRole, getByText } =
      renderWithQuery(
        <ActionBoardView
          bots={bots}
          botsById={{}}
          cards={[]}
          liveSteers={{}}
          now={new Date(2026, 11, 25, 12, 0, 0)}
          onOpenBotChat={onOpenBotChat}
          onOpenVoice={onOpenVoice}
          onResolve={() => {}}
          onSteer={() => {}}
          userName="Ari Chen"
        />,
      );

    // Ugly Action Board header box is gone.
    expect(queryByText("Action Board")).toBeNull();

    // Home Greeting + Date Hero renders full date eyebrow and time-of-day greeting with first name.
    expect(getByText("Friday, December 25")).toBeTruthy();
    expect(
      getByRole("heading", { level: 1, name: "What's up, Ari" }),
    ).toBeTruthy();

    // Clean empty canvas: NO "All clear" empty-state card or status link when nothing is done.
    expect(queryByText("All clear")).toBeNull();
    expect(queryByText("Nothing waiting on you right now.")).toBeNull();
    expect(queryByText("Show all")).toBeNull();

    // Flat micro-filter tabs are present.
    expect(getByRole("tablist", { name: "Filter action cards" })).toBeTruthy();

    // Pages toggle and Recent Pages widget are removed from Home.
    expect(queryByText("Recent Pages")).toBeNull();
    expect(queryByText("Pinned Pages")).toBeNull();
    expect(queryByText("Open Pages")).toBeNull();
    expect(queryByRole("button", { name: "Open Pages" })).toBeNull();

    // Live Bots widget lists workspace Bots without fake running indicators.
    expect(queryByLabelText("Running")).toBeNull();
    fireEvent.click(getByText("Atlas"));
    expect(onOpenBotChat).toHaveBeenCalledWith("bot-1");

    // Bottom floating composer dock has combobox and primary Live Voice button when empty.
    expect(
      getByRole("combobox", { name: "Ask anything, @ to invoke a Bot" }),
    ).toBeTruthy();
    fireEvent.click(getByRole("button", { name: "Start voice chat" }));
    expect(onOpenVoice).toHaveBeenCalledTimes(1);
  });

  test("formats time-of-day home greetings with and without user name", () => {
    expect(formatHomeGreeting(new Date(2026, 11, 25, 8, 0, 0), "Ari")).toBe(
      "Let's get cooking, Ari",
    );
    expect(formatHomeGreeting(new Date(2026, 11, 25, 8, 0, 0))).toBe(
      "Let's get cooking",
    );
    expect(formatHomeGreeting(new Date(2026, 11, 25, 14, 0, 0), "Ari")).toBe(
      "What's up, Ari",
    );
    expect(formatHomeGreeting(new Date(2026, 11, 25, 20, 0, 0), "Ari")).toBe(
      "Let's get to work, Ari",
    );
    expect(formatHomeGreeting(new Date(2026, 11, 25, 1, 0, 0), "Ari")).toBe(
      "Late night session, Ari",
    );
  });

  test("shows quiet borderless text link without card container when empty with done cards or non-all filter", () => {
    const doneCard = makeCard({ id: "card-done", status: "done" });
    const { getByRole, queryByText } = renderWithQuery(
      <ActionBoardView
        bots={bots}
        botsById={{}}
        cards={[doneCard]}
        liveSteers={{}}
        onResolve={() => {}}
        onSteer={() => {}}
      />,
    );

    expect(queryByText("All clear")).toBeNull();
    const viewDoneLink = getByRole("button", { name: "View 1 done" });
    expect(viewDoneLink).toBeTruthy();

    // Switching to another empty filter shows borderless "Show all" link.
    fireEvent.click(getByRole("tab", { name: "Review" }));
    expect(getByRole("button", { name: "Show all" })).toBeTruthy();
  });

  test("renders shimmer skeletons while loading and role=alert with Retry on error", () => {
    const onRetryBots = mock(() => {});
    const onRetryCards = mock(() => {});

    const loadingRender = renderWithQuery(
      <ActionBoardView
        bots={[]}
        botsById={{}}
        botsLoading
        cards={[]}
        liveSteers={{}}
        onResolve={() => {}}
        onSteer={() => {}}
      />,
    );

    expect(loadingRender.getByLabelText("Loading Bots")).toBeTruthy();
    expect(
      loadingRender.queryByText("No Bots in this workspace yet."),
    ).toBeNull();
    loadingRender.unmount();

    const errorRender = renderWithQuery(
      <ActionBoardView
        bots={[]}
        botsById={{}}
        botsError="Bots offline"
        cards={[]}
        errorMessage="Cards offline"
        liveSteers={{}}
        onResolve={() => {}}
        onRetryBots={onRetryBots}
        onRetryCards={onRetryCards}
        onSteer={() => {}}
      />,
    );

    const alerts = errorRender.getAllByRole("alert");
    expect(alerts).toHaveLength(2);
    const retryButtons = errorRender.getAllByRole("button", { name: "Retry" });
    expect(retryButtons).toHaveLength(2);
    fireEvent.click(retryButtons[0]!);
    fireEvent.click(retryButtons[1]!);
    expect(onRetryCards).toHaveBeenCalledTimes(1);
    expect(onRetryBots).toHaveBeenCalledTimes(1);
  });

  test("renders filter tabs and compact action cards in a container-query grid when cards exist", () => {
    const card = makeCard();
    const { getByRole, getByText, queryByText } = renderWithQuery(
      <ActionBoardView
        bots={bots}
        botsById={{
          "bot-1": { name: "Atlas", avatarSeed: "bot-1", avatarDesign: null },
        }}
        cards={[card]}
        liveSteers={{}}
        onResolve={() => {}}
        onSteer={() => {}}
      />,
    );

    expect(getByRole("tablist", { name: "Filter action cards" })).toBeTruthy();
    const cardsSection = getByRole("region", { name: "Action cards" });
    expect(cardsSection).toBeTruthy();
    expect(cardsSection.className).toContain("@[560px]:grid-cols-2");
    expect(cardsSection.className).toContain("@[880px]:grid-cols-3");
    expect(cardsSection.parentElement?.className).toContain("@container");
    expect(getByText("Review Q2 pricing sheet")).toBeTruthy();
    expect(queryByText("Updated margins for enterprise plans.")).toBeNull();
    expect(
      getByRole("button", { name: "Details for Review Q2 pricing sheet" }),
    ).toBeTruthy();
  });

  test("HomeComposer wires combobox ARIA, prevents double-Enter duplicate dispatch, and dispatches in-place", async () => {
    const user = userEvent.setup({ document: globalThis.document });
    const dispatchRef: { resolve: (() => void) | null } = { resolve: null };
    const onDispatch = mock(
      (_bot: AgentProfile, _prompt: string) =>
        new Promise<void>((resolve) => {
          dispatchRef.resolve = resolve;
        }),
    );
    const onDispatched = mock((_bot: AgentProfile, _prompt: string) => {});
    const onOpenVoice = mock(() => {});

    const { getByRole, getByText, queryByRole } = renderWithQuery(
      <HomeComposer
        bots={bots}
        onDispatch={onDispatch}
        onDispatched={onDispatched}
        onOpenVoice={onOpenVoice}
      />,
    );

    const textarea = getByRole("combobox", {
      name: "Ask anything, @ to invoke a Bot",
    }) as HTMLTextAreaElement;

    // Primary circle starts as Live Voice when empty (no Send button yet).
    expect(queryByRole("button", { name: "Send message" })).toBeNull();
    await user.click(getByRole("button", { name: "Start voice chat" }));
    expect(onOpenVoice).toHaveBeenCalledTimes(1);

    // Typing "@" opens the Bot picker popover and switches primary circle to Send.
    await user.type(textarea, "@no");
    expect(queryByRole("button", { name: "Start voice chat" })).toBeNull();
    expect(getByRole("button", { name: "Send message" })).toBeTruthy();
    await waitFor(() => {
      const listbox = getByRole("listbox", { name: "Choose a Bot" });
      expect(textarea.getAttribute("aria-expanded")).toBe("true");
      expect(textarea.getAttribute("aria-controls")).toBe(listbox.id);
      expect(textarea.getAttribute("aria-activedescendant")).toBe(
        `${listbox.id}-option-bot-2`,
      );
    });

    // Clicking Nova selects her pill, strips the @ trigger text, and restores Live Voice.
    await user.click(getByText("Nova"));
    expect(queryByRole("listbox", { name: "Choose a Bot" })).toBeNull();
    expect(textarea.value).toBe("");
    expect(getByRole("button", { name: "Start voice chat" })).toBeTruthy();
    expect(queryByRole("button", { name: "Send message" })).toBeNull();

    // Typing text switches Live Voice to Send; rapid double Enter only dispatches once while in-flight.
    await user.type(textarea, "Ship the release notes");
    expect(queryByRole("button", { name: "Start voice chat" })).toBeNull();
    expect(getByRole("button", { name: "Send message" })).toBeTruthy();
    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(onDispatch).toHaveBeenCalledTimes(1);
    expect(onDispatch.mock.calls[0]?.[0]?.id).toBe("bot-2");
    expect(onDispatch.mock.calls[0]?.[1]).toBe("Ship the release notes");

    dispatchRef.resolve?.();
    await waitFor(() => {
      expect(onDispatched).toHaveBeenCalledTimes(1);
      expect(textarea.value).toBe("");
      expect(getByRole("button", { name: "Start voice chat" })).toBeTruthy();
    });
  });

  test("renders desktop top-right Pages toggle when onTogglePages is provided and reflects isPagesOpen", () => {
    const onTogglePages = mock(() => {});
    const view = renderWithQuery(
      <ActionBoardView
        bots={bots}
        botsById={{}}
        cards={[]}
        isPagesOpen={false}
        liveSteers={{}}
        onResolve={() => {}}
        onSteer={() => {}}
        onTogglePages={onTogglePages}
      />,
    );

    const pagesBtn = view.getByRole("button", { name: "Open Pages" });
    expect(pagesBtn.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(pagesBtn);
    expect(onTogglePages).toHaveBeenCalledTimes(1);

    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ActionBoardView
          bots={bots}
          botsById={{}}
          cards={[]}
          isPagesOpen
          liveSteers={{}}
          onResolve={() => {}}
          onSteer={() => {}}
          onTogglePages={onTogglePages}
        />
      </QueryClientProvider>,
    );
    const closeBtn = view.getByRole("button", { name: "Close Pages" });
    expect(closeBtn.getAttribute("aria-pressed")).toBe("true");
  });

  test("HomeComposer dictation: draft fills without sending, send dispatches, and live dictation blocks Send/LiveVoice & releases on @", async () => {
    const onDispatch = mock(async (_bot: AgentProfile, _prompt: string) => {});
    const onOpenVoice = mock(() => {});

    // 1. Recording mode: Stop -> draft (does not auto-send), Send -> dispatches
    queryClient.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      transcription: true,
    });
    const supportedSpy = spyOn(recording, "recordingSupported").mockReturnValue(
      true,
    );
    const startSpy = spyOn(recording, "startRecording").mockResolvedValue({
      finish: async () => new Blob(["audio"], { type: "audio/mp4" }),
      cancel: () => {},
    });
    let transcriptText = "Draft note only";
    const transcribeSpy = spyOn(
      recording,
      "transcribeRecording",
    ).mockImplementation(async () => transcriptText);

    try {
      const recView = renderWithQuery(
        <HomeComposer
          bots={bots}
          onDispatch={onDispatch}
          onOpenVoice={onOpenVoice}
        />,
      );

      // Record and click "Stop and transcribe" (intent="draft")
      fireEvent.click(
        recView.getByRole("button", { name: "Dictate a message" }),
      );
      await waitFor(() => {
        expect(
          recView.getByRole("button", { name: "Stop and transcribe" }),
        ).toBeTruthy();
      });
      fireEvent.click(
        recView.getByRole("button", { name: "Stop and transcribe" }),
      );
      await waitFor(() => {
        const box = recView.getByRole("combobox", {
          name: "Ask anything, @ to invoke a Bot",
        }) as HTMLTextAreaElement;
        expect(box.value).toBe("Draft note only");
      });
      expect(onDispatch).toHaveBeenCalledTimes(0);

      // Record and click "Transcribe and send" (intent="send")
      transcriptText = "and ship it";
      fireEvent.click(
        recView.getByRole("button", { name: "Dictate a message" }),
      );
      await waitFor(() => {
        expect(
          recView.getByRole("button", { name: "Transcribe and send" }),
        ).toBeTruthy();
      });
      fireEvent.click(
        recView.getByRole("button", { name: "Transcribe and send" }),
      );
      await waitFor(() => {
        expect(onDispatch).toHaveBeenCalledTimes(1);
        expect(onDispatch.mock.calls[0]?.[1]).toBe(
          "Draft note only and ship it",
        );
      });
      recView.unmount();
    } finally {
      supportedSpy.mockRestore();
      startSpy.mockRestore();
      transcribeSpy.mockRestore();
    }

    // 2. Live mode: disables Send / hides Live Voice while active; clicking @ releases live session cleanly
    queryClient.setQueryData(deploymentKeys.capabilities(), {
      transcription: false,
    });
    const recRef: {
      current: {
        onresult?: (e: {
          results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }>;
        }) => void;
        onend?: () => void;
        aborted: boolean;
        start: () => void;
        stop: () => void;
        abort: () => void;
      } | null;
    } = { current: null };
    class FakeRecognition {
      lang = "";
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      aborted = false;
      onresult?: (e: {
        results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }>;
      }) => void;
      onend?: () => void;
      constructor() {
        recRef.current = this;
      }
      start() {}
      stop() {
        this.onend?.();
      }
      abort() {
        this.aborted = true;
        this.onend?.();
      }
    }
    (globalThis as { SpeechRecognition?: unknown }).SpeechRecognition =
      FakeRecognition;

    const liveView = renderWithQuery(
      <HomeComposer
        bots={bots}
        onDispatch={onDispatch}
        onOpenVoice={onOpenVoice}
      />,
    );

    fireEvent.click(
      liveView.getByRole("button", { name: "Dictate a message" }),
    );
    await waitFor(() => {
      expect(liveView.queryByRole("button", { name: "Start voice chat" })).toBe(
        null,
      );
      const sendBtn = liveView.getByRole("button", {
        name: "Send message",
      }) as HTMLButtonElement;
      expect(sendBtn.disabled).toBe(true);
    });

    // Clicking @ releases live dictation so subsequent recognition events cannot clobber @
    fireEvent.click(liveView.getByRole("button", { name: "Mention a Bot" }));
    expect(recRef.current?.aborted).toBe(true);
    const box = liveView.getByRole("combobox", {
      name: "Ask anything, @ to invoke a Bot",
    }) as HTMLTextAreaElement;
    expect(box.value).toBe("@");
  });
});
