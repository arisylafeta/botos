import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ActionCard as ActionCardModel } from "@openbot/shared/action-card";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ArtifactSummary } from "@/lib/artifacts";
import { parseBoardSearch } from "@/routes/_authed/_app/board";
import { ActionBoardView, formatHomeGreeting } from "./action-board-page";
import {
  filterBotsByQuery,
  findAtMentionTrigger,
  HomeComposer,
  resolveBotForSubmission,
} from "./home-composer";

beforeAll(() => {
  GlobalRegistrator.register();
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

afterEach(() => {
  cleanup();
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

function makeArtifact(
  id: string,
  title: string,
  kind: ArtifactSummary["kind"] = "widget",
  latestVersion = 2,
): ArtifactSummary {
  return {
    id,
    organizationId: "org-1",
    ownerUserId: "user-1",
    originChannelId: null,
    originBotId: null,
    kind,
    title,
    icon: null,
    visibility: "workspace",
    latestVersion,
    stateRevision: 1,
    errorCount: 0,
    archivedAt: null,
    createdAt: "2026-12-25T18:00:00.000Z",
    updatedAt: "2026-12-25T18:00:00.000Z",
  };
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

  test("renders greeting hero with user name & date, clean empty canvas with no All clear card, Open Pages quick tile, and Live Bots widget without fake green dots", () => {
    const onTogglePages = mock(() => {});
    const onOpenBotChat = mock((_botId: string) => {});
    const onOpenVoice = mock(() => {});

    const { queryByText, queryByLabelText, getByRole, getByText } =
      renderWithQuery(
        <ActionBoardView
          artifacts={[]}
          bots={bots}
          botsById={{}}
          cards={[]}
          isPagesOpen={false}
          liveSteers={{}}
          now={new Date(2026, 11, 25, 12, 0, 0)}
          onOpenBotChat={onOpenBotChat}
          onOpenVoice={onOpenVoice}
          onResolve={() => {}}
          onSteer={() => {}}
          onTogglePages={onTogglePages}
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

    // Recent Pages heading is used instead of Pinned Pages.
    expect(getByText("Recent Pages")).toBeTruthy();
    expect(queryByText("Pinned Pages")).toBeNull();

    // Pages toggle is present and interactive.
    const pagesButton = getByRole("button", { name: "Open Pages" });
    expect(pagesButton.textContent).toContain("Pages");
    fireEvent.click(pagesButton);
    expect(onTogglePages).toHaveBeenCalledTimes(1);

    // Empty Recent Pages shows clean "Open Pages" quick tile.
    fireEvent.click(getByText("Open Pages"));
    expect(onTogglePages).toHaveBeenCalledTimes(2);

    // Live Bots widget lists workspace Bots without fake running indicators.
    expect(queryByLabelText("Running")).toBeNull();
    fireEvent.click(getByText("Atlas"));
    expect(onOpenBotChat).toHaveBeenCalledWith("bot-1");

    // Bottom floating composer dock has combobox and circular Voice button.
    expect(
      getByRole("combobox", { name: "Ask anything, @ to invoke a Bot" }),
    ).toBeTruthy();
    fireEvent.click(getByRole("button", { name: "Voice chat" }));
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
    const onRetryArtifacts = mock(() => {});

    const loadingRender = renderWithQuery(
      <ActionBoardView
        artifacts={[]}
        artifactsLoading
        bots={[]}
        botsById={{}}
        botsLoading
        cards={[]}
        liveSteers={{}}
        onResolve={() => {}}
        onSteer={() => {}}
      />,
    );

    expect(loadingRender.getByLabelText("Loading recent pages")).toBeTruthy();
    expect(loadingRender.getByLabelText("Loading Bots")).toBeTruthy();
    expect(
      loadingRender.queryByText("No Bots in this workspace yet."),
    ).toBeNull();
    expect(loadingRender.queryByText("Open Pages")).toBeNull();
    loadingRender.unmount();

    const errorRender = renderWithQuery(
      <ActionBoardView
        artifacts={[]}
        artifactsError="Pages offline"
        bots={[]}
        botsById={{}}
        botsError="Bots offline"
        cards={[]}
        errorMessage="Cards offline"
        liveSteers={{}}
        onResolve={() => {}}
        onRetryArtifacts={onRetryArtifacts}
        onRetryBots={onRetryBots}
        onSteer={() => {}}
      />,
    );

    const alerts = errorRender.getAllByRole("alert");
    expect(alerts).toHaveLength(3);
    const retryButtons = errorRender.getAllByRole("button", { name: "Retry" });
    expect(retryButtons).toHaveLength(2);
    fireEvent.click(retryButtons[0]!);
    fireEvent.click(retryButtons[1]!);
    expect(onRetryArtifacts).toHaveBeenCalledTimes(1);
    expect(onRetryBots).toHaveBeenCalledTimes(1);
  });

  test("renders 2x2 Recent Pages tiles and opens artifact directly on click", () => {
    const onOpenArtifact = mock((_id: string) => {});
    const artifacts = [
      makeArtifact("art-1", "Q2 Revenue", "sheet", 3),
      makeArtifact("art-2", "Release Brief", "doc", 1),
      makeArtifact("art-3", "Deploy Status", "widget", 5),
      makeArtifact("art-4", "Sprint Board", "widget", 2),
      makeArtifact("art-5", "Extra Hidden", "doc", 1),
    ];

    const { getByText, queryByText } = renderWithQuery(
      <ActionBoardView
        artifacts={artifacts}
        bots={bots}
        botsById={{}}
        cards={[]}
        liveSteers={{}}
        onOpenArtifact={onOpenArtifact}
        onResolve={() => {}}
        onSteer={() => {}}
      />,
    );

    // Shows top 4 artifacts only.
    expect(getByText("Q2 Revenue")).toBeTruthy();
    expect(getByText("Sheet · v3")).toBeTruthy();
    expect(getByText("Release Brief")).toBeTruthy();
    expect(getByText("Deploy Status")).toBeTruthy();
    expect(getByText("Sprint Board")).toBeTruthy();
    expect(queryByText("Extra Hidden")).toBeNull();

    // Clicking a tile opens that artifact directly in the Pages pane.
    fireEvent.click(getByText("Q2 Revenue"));
    expect(onOpenArtifact).toHaveBeenCalledWith("art-1");
  });

  test("renders filter tabs and compact action cards when cards exist", () => {
    const card = makeCard();
    const { getByRole, getByText } = renderWithQuery(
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
    expect(getByRole("region", { name: "Action cards" })).toBeTruthy();
    expect(getByText("ACT-1")).toBeTruthy();
    expect(getByText("Review Q2 pricing sheet")).toBeTruthy();
    expect(getByText("Updated margins for enterprise plans.")).toBeTruthy();
  });

  test("HomeComposer wires combobox ARIA, prevents double-Enter duplicate dispatch, and dispatches in-place", async () => {
    const user = userEvent.setup({ document: globalThis.document });
    let resolveDispatch: (() => void) | null = null;
    const onDispatch = mock(
      (_bot: AgentProfile, _prompt: string) =>
        new Promise<void>((resolve) => {
          resolveDispatch = resolve;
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

    // Circular voice button triggers callback.
    await user.click(getByRole("button", { name: "Voice chat" }));
    expect(onOpenVoice).toHaveBeenCalledTimes(1);

    // Typing "@" opens the Bot picker popover and wires combobox ARIA.
    await user.type(textarea, "@no");
    await waitFor(() => {
      const listbox = getByRole("listbox", { name: "Choose a Bot" });
      expect(textarea.getAttribute("aria-expanded")).toBe("true");
      expect(textarea.getAttribute("aria-controls")).toBe(listbox.id);
      expect(textarea.getAttribute("aria-activedescendant")).toBe(
        `${listbox.id}-option-bot-2`,
      );
    });

    // Clicking Nova selects her pill and strips the @ trigger text.
    await user.click(getByText("Nova"));
    expect(queryByRole("listbox", { name: "Choose a Bot" })).toBeNull();
    expect(textarea.value).toBe("");

    // Rapid double Enter only dispatches once while in-flight.
    await user.type(textarea, "Ship the release notes");
    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(onDispatch).toHaveBeenCalledTimes(1);
    expect(onDispatch.mock.calls[0]?.[0]?.id).toBe("bot-2");
    expect(onDispatch.mock.calls[0]?.[1]).toBe("Ship the release notes");

    resolveDispatch?.();
    await waitFor(() => {
      expect(onDispatched).toHaveBeenCalledTimes(1);
      expect(textarea.value).toBe("");
    });
  });
});
