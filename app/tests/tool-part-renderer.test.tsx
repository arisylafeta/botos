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

  it("renders TerminalBlock for computer_run_command", () => {
    const view = render(
      <ToolPartRenderer
        part={{
          type: "tool-computer_run_command",
          toolCallId: "tc-cmd",
          state: "output-available",
          input: { command: "echo ok" },
          output: { stdout: "ok\n", exitCode: 0 },
        }}
      />,
    );
    expect(view.getByText("echo ok")).toBeTruthy();
    expect(view.getByText("ok")).toBeTruthy();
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
