import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Message } from "@openbot/shared/ag-ui-types";
import { cleanup, render, waitFor } from "@testing-library/react";
import {
  ChatTranscript,
  ServerToolLine,
} from "@/components/channels/chat-transcript";
import { BotMarkdown, markdownPlugins } from "@/lib/markdown";
import { settleReactWork } from "./settle-react-work";

/**
 * Code a Bot writes is highlighted, in a reply and in a tool's answer, with a colour for each theme
 * so the `.dark` switch picks between them.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const CODE = [
  "```python",
  "def greet(name):",
  '    return f"Hello, {name}!"',
  "```",
].join("\n");

/** The token `text` was drawn as, once the grammar has loaded. */
async function token(root: HTMLElement, text: string) {
  return waitFor(() => {
    const found = Array.from(
      root.querySelectorAll<HTMLElement>(
        '[data-streamdown="code-block-body"] code span',
      ),
    ).find((span) => span.textContent === text);
    expect(found?.getAttribute("style") ?? "").toContain("--shiki-dark");
    return found as HTMLElement;
  });
}

test("a reply's code block is highlighted for both themes", async () => {
  const messages: Message[] = [
    { id: "u1", role: "user", content: "Write greet." },
    { id: "a1", role: "assistant", content: `Here it is:\n\n${CODE}` },
  ];
  const view = render(<ChatTranscript messages={messages} restoring={false} />);

  const keyword = await token(view.container, "def");
  const name = await token(view.container, "greet");
  // A keyword and a function name are told apart, in light and in dark.
  const light = (span: HTMLElement) => span.style.getPropertyValue("--sdm-c");
  const dark = (span: HTMLElement) =>
    span.style.getPropertyValue("--shiki-dark");
  expect(light(keyword)).not.toBe(light(name));
  expect(dark(keyword)).not.toBe(dark(name));
  expect(keyword.className).toContain("dark:text-[var(--shiki-dark");
});

test("code in a tool's answer is highlighted too", async () => {
  const view = render(<ServerToolLine name="mcp__docs__fetch" result={CODE} />);
  (view.container.querySelector("details") as HTMLDetailsElement).open = true;
  await token(view.container, "def");
});

test("fenced code blocks omit noisy line numbers by default and mark unlabeled fences", async () => {
  const snippet = [
    "```",
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKey ari@botos",
    "```",
  ].join("\n");
  const messages: Message[] = [
    { id: "u1", role: "user", content: "Share the public key." },
    { id: "a1", role: "assistant", content: `Here is the key:\n\n${snippet}` },
  ];
  const view = render(<ChatTranscript messages={messages} restoring={false} />);

  const block = await waitFor(() => {
    const el = view.container.querySelector<HTMLElement>(
      '[data-streamdown="code-block"]',
    );
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });

  // Unlabeled fences carry an empty data-language so CSS collapses the empty header bar.
  expect(block.getAttribute("data-language")).toBe("");
  const header = block.querySelector('[data-streamdown="code-block-header"]');
  expect(header?.getAttribute("data-language")).toBe("");

  // No line-number counter gutter on chat code blocks by default.
  const code = block.querySelector('[data-streamdown="code-block-body"] code');
  expect(code?.className ?? "").not.toContain("counter-reset");
  const line = code?.querySelector(":scope > span");
  expect(line?.className ?? "").not.toContain("counter(line)");

  // Copy control remains rendered and accessible.
  expect(
    block.querySelector('[data-streamdown="code-block-copy-button"]'),
  ).not.toBeNull();
});

test("BotMarkdown callers can still opt into line numbers explicitly", async () => {
  const view = render(
    <BotMarkdown lineNumbers plugins={markdownPlugins}>
      {CODE}
    </BotMarkdown>,
  );

  const code = await waitFor(() => {
    const el = view.container.querySelector<HTMLElement>(
      '[data-streamdown="code-block-body"] code',
    );
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });
  expect(code.className).toContain("counter-reset");
});
