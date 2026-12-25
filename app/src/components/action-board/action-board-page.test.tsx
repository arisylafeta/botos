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
import type {
  ActionCard as ActionCardModel,
  AwaySummaryCounts,
} from "@openbot/shared/action-card";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ArtifactSummary } from "@/lib/artifacts";
import { ActionBoardView } from "./action-board-page";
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

const EMPTY_SUMMARY: AwaySummaryCounts = {
  needsYou: 0,
  ready: 0,
  failed: 0,
  working: 0,
  doneToday: 0,
};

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
    title: "Review Q2 pricing sheet",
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

  test("renders quiet top OS status strip, compact All clear slab, Open Pages quick tile, and Live Bots widget when 0 cards and 0 artifacts exist", () => {
    const onTogglePages = mock(() => {});
    const onOpenBotChat = mock((_botId: string) => {});
    const onOpenVoice = mock(() => {});

    const { queryByText, getByRole, getByText } = renderWithQuery(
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
        summary={EMPTY_SUMMARY}
      />,
    );

    // Ugly Action Board header box is gone.
    expect(queryByText("Action Board")).toBeNull();

    // Quiet top OS status pill shows date & live Bot count.
    expect(getByText("Fri, Dec 25")).toBeTruthy();
    expect(getByText("2 Bots")).toBeTruthy();

    // Compact tempered "All clear" status slab is shown.
    expect(getByText("All clear")).toBeTruthy();

    // Flat micro-filter tabs are present.
    expect(getByRole("tablist", { name: "Filter action cards" })).toBeTruthy();

    // Pages toggle is present and interactive.
    const pagesButton = getByRole("button", { name: "Open Pages" });
    expect(pagesButton.textContent).toContain("Pages");
    fireEvent.click(pagesButton);
    expect(onTogglePages).toHaveBeenCalledTimes(1);

    // Empty Pinned Pages shows clean "Open Pages" quick tile.
    fireEvent.click(getByText("Open Pages"));
    expect(onTogglePages).toHaveBeenCalledTimes(2);

    // Live Bots widget lists workspace Bots and opens bot chat on click.
    fireEvent.click(getByText("Atlas"));
    expect(onOpenBotChat).toHaveBeenCalledWith("bot-1");

    // Bottom floating composer dock has textbox and circular Voice button.
    expect(
      getByRole("textbox", { name: "Ask anything, @ to invoke a Bot" }),
    ).toBeTruthy();
    fireEvent.click(getByRole("button", { name: "Voice chat" }));
    expect(onOpenVoice).toHaveBeenCalledTimes(1);
  });

  test("renders 2x2 Pinned Pages tiles and opens artifact directly on click", () => {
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
        summary={EMPTY_SUMMARY}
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

  test("renders filter tabs and action cards when cards exist", () => {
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
        summary={{ ...EMPTY_SUMMARY, needsYou: 1 }}
      />,
    );

    expect(getByRole("tablist", { name: "Filter action cards" })).toBeTruthy();
    expect(getByRole("region", { name: "Action cards" })).toBeTruthy();
    expect(getByText("ACT-1")).toBeTruthy();
  });

  test("HomeComposer opens @ bot popover, selects a bot, and dispatches in-place without navigating", async () => {
    const user = userEvent.setup({ document: globalThis.document });
    const onDispatch = mock(async (_bot: AgentProfile, _prompt: string) => {});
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

    const textarea = getByRole("textbox", {
      name: "Ask anything, @ to invoke a Bot",
    }) as HTMLTextAreaElement;

    // Circular voice button triggers callback.
    await user.click(getByRole("button", { name: "Voice chat" }));
    expect(onOpenVoice).toHaveBeenCalledTimes(1);

    // Typing "@" opens the Bot picker popover.
    await user.type(textarea, "@no");
    await waitFor(() => {
      expect(getByRole("listbox", { name: "Choose a Bot" })).toBeTruthy();
    });

    // Clicking Nova selects her pill and strips the @ trigger text.
    await user.click(getByText("Nova"));
    expect(queryByRole("listbox", { name: "Choose a Bot" })).toBeNull();
    expect(textarea.value).toBe("");

    // Typing a prompt and pressing Enter dispatches to Nova in place and clears input.
    await user.type(textarea, "Ship the release notes{Enter}");

    await waitFor(() => {
      expect(onDispatch).toHaveBeenCalledTimes(1);
    });

    expect(onDispatch.mock.calls[0]?.[0]?.id).toBe("bot-2");
    expect(onDispatch.mock.calls[0]?.[1]).toBe("Ship the release notes");
    expect(onDispatched).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe("");
  });
});
