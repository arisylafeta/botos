import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  mock,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ToolPartRenderer } from "../src/components/chat/tool-part-renderer";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

describe("ToolPartRenderer", () => {
  it("renders showNotice directly from part.input in a single pass", () => {
    const view = render(
      <ToolPartRenderer
        part={{
          type: "tool-showNotice",
          toolCallId: "tc-notice",
          state: "output-available",
          input: {
            title: "Heads up",
            body: "Deployment finishes in 2 minutes.",
            tone: "positive",
          },
          output: "Shown.",
        }}
      />,
    );
    expect(view.getByText("Heads up")).toBeTruthy();
    expect(view.getByText("Deployment finishes in 2 minutes.")).toBeTruthy();
  });

  it("renders RefusedCard when server returns [not shown] marker", () => {
    const view = render(
      <ToolPartRenderer
        part={{
          type: "tool-showBarChart",
          toolCallId: "tc-refused",
          state: "output-available",
          input: { title: "Revenue" },
          output: "[not shown] Not granted for this Bot.",
        }}
      />,
    );
    expect(view.getByText("Not granted for this Bot.")).toBeTruthy();
  });

  it("renders SandboxedHtmlFrame for generateSandboxedUi", () => {
    const view = render(
      <ToolPartRenderer
        part={{
          type: "tool-generateSandboxedUi",
          toolCallId: "tc-sandbox",
          state: "output-available",
          input: {
            title: "Demo Widget",
            html: "<div id='root'>Hello</div>",
            css: "body { color: black; } </STYLE><script>bad()</script>",
            jsFunctions: "console.log(window.__args);",
            args: { greeting: "hi" },
          },
        }}
      />,
    );
    const frame = view.getByTitle("Demo Widget") as HTMLIFrameElement;
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    const srcdoc = frame.getAttribute("srcdoc") ?? "";
    expect(srcdoc).toContain('"greeting":"hi"');
    expect(srcdoc).toContain('http-equiv="Content-Security-Policy"');
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).toContain("<\\/style>");
    expect(srcdoc).not.toContain("</STYLE>");
  });

  it("renders computer_run_command as a calm folded ToolLine instead of a giant terminal card", () => {
    const view = render(
      <ToolPartRenderer
        computerId="bot-1"
        part={{
          type: "tool-computer_run_command",
          toolCallId: "tc-cmd",
          state: "output-available",
          input: { command: "echo ok" },
          output: { stdout: "ok\n", exitCode: 0 },
        }}
      />,
    );
    const details = view.container.querySelector("details.tool-line");
    expect(details).toBeTruthy();
    expect(details?.getAttribute("data-failed")).toBeNull();
    expect(details?.querySelector("summary")?.textContent).toContain(
      "Ran command",
    );
    expect(details?.querySelector("summary")?.textContent).toContain("echo ok");
    expect(details?.querySelector(".text-destructive")).toBeNull();
    // Output and Open terminal link live inside the disclosure body, not an inline terminal card.
    expect(details?.querySelector(".tool-line-body")?.textContent).toContain(
      "$ echo ok",
    );
    expect(details?.querySelector(".tool-line-body")?.textContent).toContain(
      "ok",
    );
    expect(view.getByRole("button", { name: "Open terminal" })).toBeTruthy();
  });

  it("turns a command ToolLine red (text-destructive) on timeout, non-zero exit, or tool error without Stopped: too long badges", () => {
    const cases = [
      {
        name: "timed out computer_run_command",
        expectedLabel: "Ran command",
        hasDetail: true,
        part: {
          type: "tool-computer_run_command",
          toolCallId: "tc-timeout",
          state: "output-available" as const,
          input: { command: "sleep 120" },
          output: { stdout: "partial", exitCode: 124, timedOut: true },
        },
      },
      {
        name: "non-zero exit computer_run_command",
        expectedLabel: "Ran command",
        hasDetail: true,
        part: {
          type: "tool-computer_run_command",
          toolCallId: "tc-exit-1",
          state: "output-available" as const,
          input: { command: "false" },
          output: { stderr: "boom", exitCode: 1, timedOut: false },
        },
      },
      {
        name: "output-error bash",
        expectedLabel: "Ran tests",
        hasDetail: false,
        part: {
          type: "tool-bash",
          toolCallId: "tc-bash-err",
          state: "output-error" as const,
          input: {
            command: "cd /workspace/computers/agent_25053d10-1234 && npm test",
          },
          errorText: "Process terminated",
        },
      },
      {
        name: "output-denied run_command",
        expectedLabel: "Updated files",
        hasDetail: false,
        part: {
          type: "tool-run_command",
          toolCallId: "tc-run-denied",
          state: "output-denied" as const,
          input: { command: "rm -rf /tmp/x" },
        },
      },
      {
        name: "string exit code execute_command",
        expectedLabel: "Checked git status",
        hasDetail: false,
        part: {
          type: "tool-execute_command",
          toolCallId: "tc-exec-fail",
          state: "output-available" as const,
          input: { command: "git status" },
          output: "Exit code 128\nfatal: not a git repository",
        },
      },
    ];

    for (const testCase of cases) {
      const view = render(<ToolPartRenderer part={testCase.part} />);
      const details = view.container.querySelector("details.tool-line");
      expect(details).toBeTruthy();
      expect(details?.getAttribute("data-failed")).toBe("true");
      const summary = details?.querySelector("summary");
      expect(summary?.querySelector(".text-destructive")).toBeTruthy();
      expect(summary?.textContent).toContain(testCase.expectedLabel);
      expect(summary?.textContent).not.toContain("Stopped: too long");
      expect(summary?.textContent).not.toContain("didn't work");
      expect(summary?.textContent).not.toContain("agent_25053d10");
      // Long/failed commands with detail stay truncated on one line in the rail.
      const detailSpan = summary?.querySelector(".truncate");
      if (testCase.hasDetail) {
        expect(detailSpan).toBeTruthy();
      }
      cleanup();
    }
  });

  it("summarizes shell commands cleanly without workspace boilerplate in ToolLine", () => {
    const view = render(
      <ToolPartRenderer
        part={{
          type: "tool-computer_run_command",
          toolCallId: "tc-smart-cmd",
          state: "input-available",
          input: {
            command:
              "cd /workspace/computers/agent_25053d10-abcd && bun test shared/",
          },
        }}
      />,
    );
    const summary = view.container.querySelector("details.tool-line summary");
    expect(summary?.textContent).toContain("Running tests");
    expect(summary?.textContent).not.toContain("agent_25053d10");
    expect(summary?.textContent).not.toContain("Running a command");
  });

  it("submits askApproval decision with runId and toolCallId", async () => {
    const submit = mock(async () => ({ ok: true as const }));
    const view = render(
      <ToolPartRenderer
        onSubmitToolOutput={submit}
        part={{
          type: "tool-askApproval",
          toolCallId: "tc-app-1",
          state: "input-available",
          input: {
            title: "Approve deploy?",
            summary: "Ready to ship.",
            approveLabel: "Ship it",
          },
        }}
        runId="run-42"
      />,
    );

    fireEvent.click(view.getByRole("button", { name: "Ship it" }));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith({
      runId: "run-42",
      toolCallId: "tc-app-1",
      output: { decision: "approved" },
    });
  });
});
