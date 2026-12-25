import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  ARTIFACT_ICON_NAMES,
  normalizeArtifactIconName,
  resolveArtifactIconName,
} from "@openbot/shared/artifact-icons";
import { cleanup, render } from "@testing-library/react";
import type { ArtifactSummary } from "@/lib/artifacts";
import { ArtifactIcon } from "./artifact-icon";
import { ArtifactPaneHeader } from "./artifact-pane";

beforeAll(() => {
  GlobalRegistrator.register();
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

afterEach(() => {
  cleanup();
});

function makeSummary(
  overrides: Partial<ArtifactSummary> & { id: string; title: string },
): ArtifactSummary {
  return {
    organizationId: "org_1",
    ownerUserId: "user_1",
    originChannelId: "chan_1",
    originBotId: "bot_1",
    kind: "widget",
    icon: null,
    visibility: "private",
    latestVersion: 1,
    stateRevision: 0,
    errorCount: 0,
    archivedAt: null,
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
    ...overrides,
  };
}

describe("curated flat artifact icon registry", () => {
  test("renders every curated flat icon name cleanly as a Tabler SVG", () => {
    expect(ARTIFACT_ICON_NAMES.length).toBe(24);

    for (const name of ARTIFACT_ICON_NAMES) {
      expect(normalizeArtifactIconName(name)).toBe(name);
      expect(normalizeArtifactIconName(`  ${name.toUpperCase()}  `)).toBe(name);

      const { container, unmount } = render(
        <ArtifactIcon icon={name} kind="widget" />,
      );
      const svg = container.querySelector("svg");
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute("data-artifact-icon")).toBe(name);
      expect(container.textContent).toBe("");
      unmount();
    }
  });

  test("ignores legacy emojis and unknown icon names and falls back by artifact kind", () => {
    const legacyInputs = [
      "📊",
      "🚀",
      "💼",
      "✨",
      "not-a-real-icon",
      "",
      "   ",
      null,
      undefined,
    ];

    for (const raw of legacyInputs) {
      expect(normalizeArtifactIconName(raw)).toBeNull();
      expect(resolveArtifactIconName(raw, "widget")).toBe("code");
      expect(resolveArtifactIconName(raw, "doc")).toBe("file-text");
      expect(resolveArtifactIconName(raw, "sheet")).toBe("table");
    }

    // Legacy emoji on a widget must render flat </> ("code"), never the raw emoji string.
    const widgetView = render(<ArtifactIcon icon="📊" kind="widget" />);
    expect(
      widgetView.container
        .querySelector("svg")
        ?.getAttribute("data-artifact-icon"),
    ).toBe("code");
    expect(widgetView.container.textContent).not.toContain("📊");
    widgetView.unmount();

    // Doc falls back to flat file-text, sheet falls back to flat table.
    const docView = render(<ArtifactIcon icon="📝" kind="doc" />);
    expect(
      docView.container
        .querySelector("svg")
        ?.getAttribute("data-artifact-icon"),
    ).toBe("file-text");
    expect(docView.container.textContent).not.toContain("📝");
    docView.unmount();

    const sheetView = render(<ArtifactIcon icon="📈" kind="sheet" />);
    expect(
      sheetView.container
        .querySelector("svg")
        ?.getAttribute("data-artifact-icon"),
    ).toBe("table");
    expect(sheetView.container.textContent).not.toContain("📈");
    sheetView.unmount();
  });

  test("ArtifactPaneHeader renders Antigravity-clean active pill, bare inactive tabs, and flat icons with zero raw emojis", () => {
    const tabs: ArtifactSummary[] = [
      makeSummary({
        id: "art_chart",
        title: "Revenue",
        kind: "widget",
        icon: "chart-line",
      }),
      makeSummary({
        id: "art_legacy",
        title: "Legacy Tracker",
        kind: "widget",
        icon: "📊",
      }),
      makeSummary({
        id: "art_kanban",
        title: "Board",
        kind: "widget",
        icon: "kanban",
      }),
    ];

    const view = render(
      <ArtifactPaneHeader
        activeTab={{ kind: "artifact", artifactId: "art_chart" }}
        hasComputer={true}
        onClose={() => {}}
        onSelectArtifact={() => {}}
        onSelectBrowser={() => {}}
        onSelectTerminal={() => {}}
        tabs={tabs}
      />,
    );

    const browserTab = view.getByRole("tab", { name: "Browser" });
    const activeTab = view.getByRole("tab", { name: "Revenue" });
    const legacyTab = view.getByRole("tab", { name: "Legacy Tracker" });
    const kanbanTab = view.getByRole("tab", { name: "Board" });
    const addTabButton = view.getByRole("button", { name: "Open tab" });

    // Active tab gets soft full-rounded pill; inactive tabs stay bare with no resting background fill.
    const browserTabPill = browserTab.closest(
      '[data-slot="computer-tab-pill"]',
    );
    const activeTabPill = activeTab.closest('[data-slot="artifact-tab-pill"]');
    const legacyTabPill = legacyTab.closest('[data-slot="artifact-tab-pill"]');
    expect(activeTab.getAttribute("aria-selected")).toBe("true");
    expect(activeTabPill?.className).toContain("bg-foreground/[0.11]");
    expect(activeTabPill?.className).toContain("rounded-full");

    expect(browserTab.getAttribute("aria-selected")).toBe("false");
    expect(browserTab.className).not.toContain("bg-foreground/");
    expect(browserTabPill?.className).not.toContain("bg-foreground/[0.11]");
    expect(browserTabPill?.className).toContain("text-muted-foreground");

    expect(legacyTab.getAttribute("aria-selected")).toBe("false");
    expect(legacyTab.className).not.toContain("bg-foreground/");
    expect(legacyTabPill?.className).not.toContain("bg-foreground/[0.11]");
    expect(legacyTabPill?.className).toContain("text-muted-foreground");

    // Valid flat icons render their Tabler SVGs; legacy emoji never leaks as text and falls back to code (</>).
    expect(
      activeTab.querySelector("svg")?.getAttribute("data-artifact-icon"),
    ).toBe("chart-line");
    expect(
      kanbanTab.querySelector("svg")?.getAttribute("data-artifact-icon"),
    ).toBe("kanban");
    expect(
      legacyTab.querySelector("svg")?.getAttribute("data-artifact-icon"),
    ).toBe("code");
    expect(legacyTab.textContent).toBe("Legacy Tracker");
    expect(view.container.textContent).not.toContain("📊");

    // Browser is always present, Terminal is opened via the + menu, and no combined Computer tab exists.
    expect(browserTab.querySelector("svg")).not.toBeNull();
    expect(addTabButton.querySelector("svg")).not.toBeNull();
    expect(view.queryByRole("tab", { name: "Terminal" })).toBeNull();
    expect(view.queryByRole("tab", { name: "Computer" })).toBeNull();
  });
});
