import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import {
  ArtifactCreateCard,
  ArtifactEditCard,
  type ArtifactToolPartLike,
  createdArtifactFromToolPart,
  editedArtifactFromToolPart,
  parseArtifactToolOutput,
} from "./artifact-chat-card";

beforeAll(() => {
  GlobalRegistrator.register();
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

afterEach(() => {
  cleanup();
});

/** Exact persisted `tool-artifact_create` output shape recorded in Postgres for Stoki's widget. */
const STOKI_CREATE_OUTPUT = {
  ok: true,
  artifact: {
    id: "art_98871a6ee0814e03b130c3831fce64c1",
    kind: "widget",
    title: "Portfolio dashboard",
    pinned: true,
    version: 1,
    visibility: "private",
    collections: [],
    stateRevision: 0,
  },
};

const STOKI_EDIT_OUTPUT = {
  ok: true,
  artifactId: "art_98871a6ee0814e03b130c3831fce64c1",
  version: 2,
  updatedAt: "2026-12-22T23:55:00.000Z",
};

describe("artifact tool-part parsing and inline cards", () => {
  test("extracts created artifact from direct object, JSON string, raw wrapper, MCP content envelope, and dynamic-tool parts", () => {
    const variants: Array<{
      label: string;
      part: {
        type: string;
        toolName?: string;
        state: string;
        output: unknown;
      };
    }> = [
      {
        label: "direct object (prod Postgres shape)",
        part: {
          type: "tool-artifact_create",
          state: "output-available",
          output: STOKI_CREATE_OUTPUT,
        },
      },
      {
        label: "JSON string output",
        part: {
          type: "tool-artifact_create",
          state: "output-available",
          output: JSON.stringify(STOKI_CREATE_OUTPUT),
        },
      },
      {
        label: "wrapped raw string output",
        part: {
          type: "tool-artifact_create",
          state: "output-available",
          output: { raw: JSON.stringify(STOKI_CREATE_OUTPUT) },
        },
      },
      {
        label: "MCP/Pi content envelope",
        part: {
          type: "tool-artifact_create",
          state: "output-available",
          output: {
            content: [
              { type: "text", text: JSON.stringify(STOKI_CREATE_OUTPUT) },
            ],
          },
        },
      },
      {
        label: "dynamic-tool part",
        part: {
          type: "dynamic-tool",
          toolName: "artifact_create",
          state: "output-available",
          output: STOKI_CREATE_OUTPUT,
        },
      },
    ];

    for (const { label, part } of variants) {
      expect(createdArtifactFromToolPart(part), label).toEqual({
        id: "art_98871a6ee0814e03b130c3831fce64c1",
        title: "Portfolio dashboard",
        kind: "widget",
        version: 1,
      });
    }
  });

  test("extracts edited artifact across direct, stringified, envelope, and dynamic-tool shapes", () => {
    expect(
      editedArtifactFromToolPart({
        type: "tool-artifact_edit",
        state: "output-available",
        output: STOKI_EDIT_OUTPUT,
      }),
    ).toEqual({
      artifactId: "art_98871a6ee0814e03b130c3831fce64c1",
      version: 2,
    });

    expect(
      editedArtifactFromToolPart({
        type: "tool-artifact_edit",
        state: "output-available",
        output: JSON.stringify(STOKI_EDIT_OUTPUT),
      }),
    ).toEqual({
      artifactId: "art_98871a6ee0814e03b130c3831fce64c1",
      version: 2,
    });

    expect(
      editedArtifactFromToolPart({
        type: "dynamic-tool",
        toolName: "artifact_edit",
        state: "output-available",
        output: {
          content: [{ type: "text", text: JSON.stringify(STOKI_EDIT_OUTPUT) }],
        },
      }),
    ).toEqual({
      artifactId: "art_98871a6ee0814e03b130c3831fce64c1",
      version: 2,
    });
  });

  test("ignores non-JSON strings, failed outputs, and incomplete tool states", () => {
    expect(parseArtifactToolOutput("not json")).toEqual({});
    expect(
      createdArtifactFromToolPart({
        type: "tool-artifact_create",
        state: "input-available",
        output: STOKI_CREATE_OUTPUT,
      }),
    ).toBeNull();
    expect(
      createdArtifactFromToolPart({
        type: "tool-artifact_create",
        state: "output-available",
        output: { ok: false, error: "Limit reached" },
      }),
    ).toBeNull();
  });

  test("ArtifactCreateCard renders sleek single-line pill with compact Open button for object and stringified outputs", () => {
    const opened: string[] = [];
    const part: ArtifactToolPartLike = {
      type: "tool-artifact_create",
      toolCallId: "toolu_01JWHB6AYSAqwMtdvnuoXrdT",
      state: "output-available",
      input: { kind: "widget", title: "Portfolio dashboard" },
      output: STOKI_CREATE_OUTPUT,
    };

    const view = render(
      <ArtifactCreateCard
        onOpenArtifact={(id) => opened.push(id)}
        part={part}
      />,
    );

    const root = view.container.querySelector(
      '[data-slot="artifact-create-card"]',
    );
    expect(root?.getAttribute("data-artifact-id")).toBe(
      "art_98871a6ee0814e03b130c3831fce64c1",
    );
    expect(view.container.textContent).toContain("Portfolio dashboard");
    expect(view.container.textContent).toContain("v1");
    expect(view.container.textContent).not.toContain("Open in Artifact Pane");

    const openBtn = view.getByRole("button", {
      name: /^Open$/i,
    });
    fireEvent.click(openBtn);
    expect(opened).toEqual(["art_98871a6ee0814e03b130c3831fce64c1"]);

    // Also verify stringified MCP envelope output works identically.
    view.rerender(
      <ArtifactCreateCard
        onOpenArtifact={(id) => opened.push(id)}
        part={{
          ...part,
          output: {
            content: [
              { type: "text", text: JSON.stringify(STOKI_CREATE_OUTPUT) },
            ],
          },
        }}
      />,
    );
    fireEvent.click(view.getByRole("button", { name: /^Open$/i }));
    expect(opened).toEqual([
      "art_98871a6ee0814e03b130c3831fce64c1",
      "art_98871a6ee0814e03b130c3831fce64c1",
    ]);
  });

  test("ArtifactCreateCard renders running, tables count, and failed states cleanly", () => {
    const runningView = render(
      <ArtifactCreateCard
        onOpenArtifact={() => {}}
        part={{
          type: "tool-artifact_create",
          toolCallId: "toolu_running",
          state: "input-streaming",
          input: { kind: "doc", title: "Quarterly memo" },
        }}
      />,
    );
    expect(runningView.container.textContent).toContain("Quarterly memo");
    expect(runningView.container.textContent).toContain("Creating…");
    expect(runningView.queryByRole("button", { name: /^Open$/i })).toBeNull();
    runningView.unmount();

    const tablesView = render(
      <ArtifactCreateCard
        onOpenArtifact={() => {}}
        part={{
          type: "tool-artifact_create",
          toolCallId: "toolu_tables",
          state: "output-available",
          output: {
            ok: true,
            artifact: {
              ...STOKI_CREATE_OUTPUT.artifact,
              collections: [{ name: "holdings" }, { name: "trades" }],
            },
          },
        }}
      />,
    );
    expect(tablesView.container.textContent).toContain("2 tables");
    tablesView.unmount();

    const failedView = render(
      <ArtifactCreateCard
        onOpenArtifact={() => {}}
        part={{
          type: "tool-artifact_create",
          toolCallId: "toolu_failed",
          state: "output-error",
          input: { kind: "widget", title: "Broken widget" },
          errorText: "Limit reached",
        }}
      />,
    );
    expect(failedView.getByRole("alert").textContent).toBe("Limit reached");
    expect(failedView.queryByRole("button", { name: /^Open$/i })).toBeNull();
  });

  test("ArtifactEditCard renders Open button and invokes onOpenArtifact for wrapped output", () => {
    const opened: string[] = [];
    const view = render(
      <ArtifactEditCard
        onOpenArtifact={(id) => opened.push(id)}
        part={{
          type: "tool-artifact_edit",
          toolCallId: "toolu_edit_1",
          state: "output-available",
          input: {
            artifactId: "art_98871a6ee0814e03b130c3831fce64c1",
            edits: [{ old: "a", new: "b" }],
          },
          output: JSON.stringify(STOKI_EDIT_OUTPUT),
        }}
      />,
    );

    fireEvent.click(view.getByRole("button", { name: /^Open$/i }));
    expect(opened).toEqual(["art_98871a6ee0814e03b130c3831fce64c1"]);
  });

  test("ArtifactCreateCard and ArtifactEditCard render flat Tabler icons and fall back from legacy emojis to code", () => {
    const createValid = render(
      <ArtifactCreateCard
        part={{
          type: "tool-artifact_create",
          toolCallId: "toolu_icon_valid",
          state: "output-available",
          input: {
            kind: "widget",
            title: "Pipeline",
            icon: "kanban",
          },
          output: {
            ok: true,
            artifact: {
              ...STOKI_CREATE_OUTPUT.artifact,
              title: "Pipeline",
              icon: "kanban",
            },
          },
        }}
      />,
    );
    expect(
      createValid.container
        .querySelector("svg[data-artifact-icon]")
        ?.getAttribute("data-artifact-icon"),
    ).toBe("kanban");
    createValid.unmount();

    const createEmoji = render(
      <ArtifactCreateCard
        part={{
          type: "tool-artifact_create",
          toolCallId: "toolu_icon_emoji",
          state: "output-available",
          input: {
            kind: "widget",
            title: "Legacy Emoji Widget",
            icon: "📊",
          },
          output: {
            ok: true,
            artifact: {
              ...STOKI_CREATE_OUTPUT.artifact,
              title: "Legacy Emoji Widget",
              icon: "📊",
            },
          },
        }}
      />,
    );
    expect(
      createEmoji.container
        .querySelector("svg[data-artifact-icon]")
        ?.getAttribute("data-artifact-icon"),
    ).toBe("code");
    expect(createEmoji.container.textContent).not.toContain("📊");
    createEmoji.unmount();

    const editWithIcon = render(
      <ArtifactEditCard
        part={{
          type: "tool-artifact_edit",
          toolCallId: "toolu_edit_icon",
          state: "output-available",
          input: {
            artifactId: "art_98871a6ee0814e03b130c3831fce64c1",
            edits: [{ old: "a", new: "b" }],
          },
          output: {
            ...STOKI_EDIT_OUTPUT,
            kind: "widget",
            icon: "chart-line",
          },
        }}
      />,
    );
    expect(
      editWithIcon.container
        .querySelector("svg[data-artifact-icon]")
        ?.getAttribute("data-artifact-icon"),
    ).toBe("chart-line");
    editWithIcon.unmount();

    const editFallback = render(
      <ArtifactEditCard
        part={{
          type: "tool-artifact_edit",
          toolCallId: "toolu_edit_emoji",
          state: "output-available",
          input: {
            artifactId: "art_98871a6ee0814e03b130c3831fce64c1",
            edits: [{ old: "a", new: "b" }],
          },
          output: {
            ...STOKI_EDIT_OUTPUT,
            kind: "widget",
            icon: "📊",
          },
        }}
      />,
    );
    expect(
      editFallback.container
        .querySelector("svg[data-artifact-icon]")
        ?.getAttribute("data-artifact-icon"),
    ).toBe("code");
    expect(editFallback.container.textContent).not.toContain("📊");
  });
});
