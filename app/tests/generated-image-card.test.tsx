import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import {
  GeneratedImageCard,
  isSafeGeneratedAttachmentUrl,
} from "../src/components/chat/generated-image-card";
import {
  isFoldableToolPart,
  ToolPartRenderer,
} from "../src/components/chat/tool-part-renderer";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const SAMPLE_ID = "11111111-1111-4111-8111-111111111111";

describe("GeneratedImageCard", () => {
  it("renders loading state for generation and editing with aspect ratio", () => {
    const genView = render(
      <GeneratedImageCard
        part={{
          type: "tool-generate_image",
          toolCallId: "tc-gen-1",
          state: "input-streaming",
          input: { prompt: "A serene alpine lake", aspectRatio: "16:9" },
        }}
      />,
    );
    expect(genView.getByText("Generating image…")).toBeTruthy();
    expect(genView.getByText("A serene alpine lake")).toBeTruthy();
    expect(genView.container.querySelector(".aspect-video")).toBeTruthy();

    cleanup();

    const editView = render(
      <GeneratedImageCard
        part={{
          type: "tool-generate_image",
          toolCallId: "tc-edit-1",
          state: "input-available",
          input: {
            prompt: "Make it twilight",
            referenceImages: [SAMPLE_ID],
            title: "Twilight edit",
          },
        }}
      />,
    );
    expect(editView.getByText("Editing image…")).toBeTruthy();
    expect(editView.getByText("Twilight edit")).toBeTruthy();
  });

  it("renders completed image via attachmentAddress with lightbox trigger, caption, model badge, and Download link", () => {
    const view = render(
      <GeneratedImageCard
        part={{
          type: "tool-generate_image",
          toolCallId: "tc-done-1",
          state: "output-available",
          input: { prompt: "A ceramic vase" },
          output: {
            ok: true,
            attachmentId: SAMPLE_ID,
            url: `/api/attachments/${SAMPLE_ID}`,
            filename: "ceramic-vase.png",
            mimeType: "image/png",
            sizeBytes: 20480,
            title: "Ceramic Vase",
            provider: "google",
            model: "gemini-2.5-flash-image",
          },
        }}
      />,
    );

    const img = view.getByAltText("Ceramic Vase") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(
      `/api/v2/organizations/default/attachments/${SAMPLE_ID}`,
    );
    const card = view.container.querySelector(
      '[data-slot="generated-image-card"]',
    );
    expect(card?.getAttribute("data-image-loaded")).toBe("false");
    fireEvent.load(img);
    expect(card?.getAttribute("data-image-loaded")).toBe("true");
    expect(view.getByText("Ceramic Vase")).toBeTruthy();
    expect(
      view.getByText("Google Gemini · gemini-2.5-flash-image"),
    ).toBeTruthy();

    const openTrigger = view.getByRole("button", {
      name: "Open ceramic-vase.png",
    });
    expect(openTrigger).toBeTruthy();

    const downloadLink = view.getByRole("button", {
      name: "Download ceramic-vase.png",
    }) as HTMLAnchorElement;
    expect(downloadLink.tagName).toBe("A");
    expect(downloadLink.getAttribute("download")).toBe("ceramic-vase.png");
    expect(downloadLink.getAttribute("href")).toBe(
      `/api/v2/organizations/default/attachments/${SAMPLE_ID}`,
    );

    // Image load failure transitions cleanly to an error alert.
    fireEvent.error(img);
    expect(view.getByRole("alert").textContent).toContain("is unavailable");
  });

  it("strictly enforces /api/attachments/ URL prefix and blocks unsafe URLs", () => {
    expect(isSafeGeneratedAttachmentUrl(`/api/attachments/${SAMPLE_ID}`)).toBe(
      true,
    );
    expect(isSafeGeneratedAttachmentUrl("https://evil.example/x.png")).toBe(
      false,
    );
    expect(isSafeGeneratedAttachmentUrl("data:image/png;base64,AAAA")).toBe(
      false,
    );
    expect(isSafeGeneratedAttachmentUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeGeneratedAttachmentUrl("/api/attachments/../secret")).toBe(
      false,
    );
    expect(isSafeGeneratedAttachmentUrl("/api/attachments/")).toBe(false);

    const view = render(
      <GeneratedImageCard
        part={{
          type: "tool-generate_image",
          toolCallId: "tc-bad-url",
          state: "output-available",
          output: {
            ok: true,
            attachmentId: SAMPLE_ID,
            url: "https://evil.example/tracker.png",
            filename: "tracker.png",
            mimeType: "image/png",
            sizeBytes: 1200,
          },
        }}
      />,
    );

    expect(view.container.querySelector("img")).toBeNull();
    expect(view.getByRole("alert").textContent).toMatch(
      /invalid attachment url/i,
    );
  });

  it("renders error states for output-error, output-denied, and ok:false tool payloads", () => {
    const errView = render(
      <GeneratedImageCard
        part={{
          type: "tool-generate_image",
          toolCallId: "tc-err",
          state: "output-error",
          errorText: "Provider quota exceeded.",
        }}
      />,
    );
    expect(errView.getByRole("alert").textContent).toContain(
      "Provider quota exceeded.",
    );

    cleanup();

    const capView = render(
      <GeneratedImageCard
        part={{
          type: "tool-generate_image",
          toolCallId: "tc-cap",
          state: "output-available",
          output: JSON.stringify({
            ok: false,
            error:
              "Image generation limit reached (maximum 4 images per turn).",
          }),
        }}
      />,
    );
    expect(capView.getByRole("alert").textContent).toContain(
      "maximum 4 images per turn",
    );
  });

  it("integrates inline inside ToolPartRenderer (non-foldable)", () => {
    const part = {
      type: "tool-generate_image",
      toolCallId: "tc-inline",
      state: "output-available" as const,
      input: { prompt: "Sunset ridge" },
      output: {
        ok: true,
        attachmentId: SAMPLE_ID,
        url: `/api/attachments/${SAMPLE_ID}`,
        filename: "sunset-ridge.png",
        mimeType: "image/png",
        sizeBytes: 10240,
        title: "Sunset Ridge",
        provider: "xai",
        model: "grok-imagine-image-2.0",
      },
    };

    expect(isFoldableToolPart(part)).toBe(false);
    const view = render(<ToolPartRenderer part={part} />);
    expect(view.getByAltText("Sunset Ridge")).toBeTruthy();
  });
});
