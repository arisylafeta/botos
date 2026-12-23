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
import { handoffInputMessageId } from "@openbot/shared/handoff-markers";
import type { ClassifiedRunError } from "@openbot/shared/run-error";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { BotChatMessage } from "@/lib/chat/types";
import { MessageList } from "./message-list";
import { RunErrorCard } from "./run-error-card";

beforeAll(() => {
  GlobalRegistrator.register();
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

afterEach(() => {
  cleanup();
});

describe("RunErrorCard", () => {
  test("shows concise human reason and hides raw error details by default", () => {
    const raw =
      "429 Too Many Requests: Rate limit reached for gpt-5 (request req_abc123)";
    const view = render(<RunErrorCard error={raw} />);

    const alert = view.getByRole("alert");
    expect(alert.getAttribute("data-error-category")).toBe("rate_limit");
    expect(alert.textContent).toContain("Run failed");
    expect(alert.textContent).toContain("the model provider hit a rate limit");
    // Raw error string must NOT be visible before clicking Details.
    expect(view.queryByText(/req_abc123/)).toBeNull();
  });

  test("expands sanitized raw error on Details click and collapses again", () => {
    const raw =
      "401 Unauthorized: Incorrect API key sk-proj-supersecret1234567890 provided";
    const view = render(<RunErrorCard error={raw} />);

    const detailsBtn = view.getByRole("button", { name: /details/i });
    expect(detailsBtn.getAttribute("aria-expanded")).toBe("false");
    expect(view.queryByText(/Incorrect API key/)).toBeNull();

    fireEvent.click(detailsBtn);
    expect(detailsBtn.getAttribute("aria-expanded")).toBe("true");
    const pre = view.container.querySelector("pre");
    expect(pre).not.toBeNull();
    expect(pre?.textContent).toContain("401 Unauthorized");
    expect(pre?.textContent).toContain("[REDACTED]");
    expect(pre?.textContent).not.toContain("sk-proj-supersecret1234567890");

    fireEvent.click(detailsBtn);
    expect(detailsBtn.getAttribute("aria-expanded")).toBe("false");
    expect(view.container.querySelector("pre")).toBeNull();
  });

  test("fires onRetry and disables Retry button while retrying", () => {
    const onRetry = mock(() => {});
    const view = render(
      <RunErrorCard
        error="Request timed out after 30s"
        onRetry={onRetry}
        retrying={false}
      />,
    );

    const retryBtn = view.getByRole("button", { name: /retry/i });
    expect((retryBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(retryBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);

    view.rerender(
      <RunErrorCard
        error="Request timed out after 30s"
        onRetry={onRetry}
        retrying={true}
      />,
    );
    const retryingBtn = view.getByRole("button", { name: /retrying/i });
    expect((retryingBtn as HTMLButtonElement).disabled).toBe(true);
  });

  test("fires onLog with classified sanitized payload and transitions to Logged", async () => {
    const received: ClassifiedRunError[] = [];
    const onLog = mock(async (details: ClassifiedRunError) => {
      received.push(details);
    });

    const view = render(
      <RunErrorCard
        error="fetch failed: socket hang up with Bearer tok_secret_987654321"
        onLog={onLog}
      />,
    );

    const logBtn = view.getByRole("button", { name: /log error/i });
    fireEvent.click(logBtn);

    await waitFor(() => {
      expect(view.getByText("Logged")).toBeTruthy();
    });

    expect(onLog).toHaveBeenCalledTimes(1);
    expect(received).toHaveLength(1);
    expect(received[0]?.category).toBe("network");
    expect(received[0]?.summary).toBe(
      "the connection to the model provider was interrupted",
    );
    expect(received[0]?.sanitizedMessage).not.toContain("tok_secret_987654321");
    expect(received[0]?.sanitizedMessage).toContain("[REDACTED]");

    const loggedBtn = view.getByRole("button", { name: /error logged/i });
    expect((loggedBtn as HTMLButtonElement).disabled).toBe(true);
  });

  test("copies sanitized details when Copy button is clicked", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });

    const view = render(
      <RunErrorCard error="503 Service Unavailable (token=supersecret123)" />,
    );
    fireEvent.click(view.getByRole("button", { name: /details/i }));
    fireEvent.click(view.getByRole("button", { name: /copy error details/i }));

    await waitFor(() => {
      expect(written).toHaveLength(1);
    });
    expect(written[0]).toContain("503 Service Unavailable");
    expect(written[0]).not.toContain("supersecret123");
  });
});

describe("MessageList error presentation", () => {
  test("renders noticeError as a plain dismissible notice without a Retry button", () => {
    const onRetry = mock(() => {});
    const onDismiss = mock(() => {});
    const view = render(
      <MessageList
        botName="Ada"
        botSeed="ada"
        isStreaming={false}
        messages={[
          {
            id: "u-1",
            role: "user",
            parts: [{ type: "text", text: "Hello" }],
          } satisfies BotChatMessage,
        ]}
        noticeError="Couldn't stop this reply."
        onDismissNoticeError={onDismiss}
        onRetry={onRetry}
      />,
    );

    expect(view.getByText("Couldn't stop this reply.")).toBeTruthy();
    expect(view.queryByRole("button", { name: /retry/i })).toBeNull();
    fireEvent.click(view.getByRole("button", { name: /dismiss error/i }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  test("hides Retry on RunErrorCard when the last user message is a bot handoff input", () => {
    const onRetry = mock(() => {});
    const view = render(
      <MessageList
        botName="Ada"
        botSeed="ada"
        error="503 Service Unavailable"
        isStreaming={false}
        messages={[
          {
            id: handoffInputMessageId("bot-other", "run-h1"),
            role: "user",
            parts: [{ type: "text", text: "Delegated task" }],
          } satisfies BotChatMessage,
        ]}
        onRetry={onRetry}
      />,
    );

    expect(view.getByRole("alert").textContent).toContain("Run failed");
    expect(view.queryByRole("button", { name: /retry/i })).toBeNull();
  });
});
