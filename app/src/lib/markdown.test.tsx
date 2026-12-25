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
  ArtifactLinkProvider,
  artifactIdFromPath,
  BotMarkdown,
  markdownComponents,
} from "./markdown";

beforeAll(() => {
  GlobalRegistrator.register({ url: "https://bots.example.com/" });
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

afterEach(() => {
  cleanup();
});

describe("artifactIdFromPath", () => {
  test("extracts artifact ID from /artifacts/<id> paths and strips query/hash", () => {
    expect(artifactIdFromPath("/artifacts/art_123")).toBe("art_123");
    expect(artifactIdFromPath("/artifacts/art-abc_99?v=2#section")).toBe(
      "art-abc_99",
    );
    expect(artifactIdFromPath("/artifacts/art_123/edit")).toBe("art_123");
    expect(artifactIdFromPath("/artifacts/art_123/view?tab=data#top")).toBe(
      "art_123",
    );
  });

  test("returns null for non-artifact paths", () => {
    expect(artifactIdFromPath("/artifacts")).toBeNull();
    expect(artifactIdFromPath("/artifacts/")).toBeNull();
    expect(artifactIdFromPath("/channel/ch_123")).toBeNull();
    expect(artifactIdFromPath("/api/artifacts/art_123")).toBeNull();
    expect(artifactIdFromPath("/artifacts/bad id")).toBeNull();
  });
});

describe("BotMarkdown artifact link reconciliation", () => {
  test("clicking an /artifacts/art_123 link in BotMarkdown calls onOpenArtifact", () => {
    const opened: string[] = [];
    const view = render(
      <ArtifactLinkProvider onOpenArtifact={(id) => opened.push(id)}>
        <BotMarkdown components={markdownComponents}>
          {"Check out [Portfolio Dashboard](/artifacts/art_123) for details."}
        </BotMarkdown>
      </ArtifactLinkProvider>,
    );

    const pill = view.getByRole("button", { name: /Portfolio Dashboard/i });
    expect(pill.getAttribute("data-slot")).toBe("artifact-link-pill");
    expect(pill.getAttribute("data-artifact-id")).toBe("art_123");

    fireEvent.click(pill);
    expect(opened).toEqual(["art_123"]);
  });

  test("clicking a same-origin full URL artifact link calls onOpenArtifact", () => {
    const opened: string[] = [];
    const origin = window.location.origin;
    const view = render(
      <ArtifactLinkProvider onOpenArtifact={(id) => opened.push(id)}>
        <BotMarkdown components={markdownComponents}>
          {`Open [Q4 Sheet](${origin}/artifacts/art_456?v=2#summary) now.`}
        </BotMarkdown>
      </ArtifactLinkProvider>,
    );

    const pill = view.getByRole("button", { name: /Q4 Sheet/i });
    expect(pill.getAttribute("data-artifact-id")).toBe("art_456");

    fireEvent.click(pill);
    expect(opened).toEqual(["art_456"]);
  });

  test("falls back to a styled link pill when onOpenArtifact is not provided", () => {
    const view = render(
      <BotMarkdown components={markdownComponents}>
        {"See [Standalone Doc](/artifacts/art_789)."}
      </BotMarkdown>,
    );

    const link = view.getByRole("link", { name: /Standalone Doc/i });
    expect(link.getAttribute("data-slot")).toBe("artifact-link-pill");
    expect(link.getAttribute("data-artifact-id")).toBe("art_789");
    expect(link.getAttribute("href")).toBe("/artifacts/art_789");
  });
});
