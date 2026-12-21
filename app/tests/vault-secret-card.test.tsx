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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  isFoldableToolPart,
  ToolPartRenderer,
} from "../src/components/chat/tool-part-renderer";

const originalFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});
afterAll(() => GlobalRegistrator.unregister());

describe("VaultSecretCard", () => {
  it("keeps vault_request_secret inline (never folded) and renders password-masked input with eye toggle", () => {
    const part = {
      type: "tool-vault_request_secret",
      toolCallId: "tc-vault-1",
      state: "input-available" as const,
      input: {
        keyName: "RESEND_API_KEY",
        label: "Resend API Key",
        provider: "resend",
        description: "Needed to send transactional emails.",
      },
    };
    expect(isFoldableToolPart(part)).toBe(false);

    const view = render(
      <ToolPartRenderer
        onSubmitToolOutput={mock(async () => ({ ok: true as const }))}
        part={part}
        runId="run-1"
      />,
    );

    expect(view.getByText("Resend API Key")).toBeTruthy();
    expect(view.getByText("RESEND_API_KEY")).toBeTruthy();
    expect(view.getByText("Needed to send transactional emails.")).toBeTruthy();
    expect(
      view.getByText("Encrypted in your Vault. Your Bot never sees the value."),
    ).toBeTruthy();

    const input = view.getByLabelText("Resend API Key") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(input.getAttribute("spellcheck")).toBe("false");

    const saveButton = view.getByRole("button", {
      name: "Save to Vault",
    }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);

    const toggle = view.getByRole("button", { name: "Show secret" });
    fireEvent.click(toggle);
    expect(input.type).toBe("text");
    expect(view.getByRole("button", { name: "Hide secret" })).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Hide secret" }));
    expect(input.type).toBe("password");
  });

  it("posts secret to /api/vault/secrets first, clears input, and resumes without the secret value", async () => {
    const calls: string[] = [];
    let postedBody: unknown = null;
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push(`vault:${String(input)}`);
        postedBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            id: "cred-123",
            credentialId: "cred-123",
            keyName: "STRIPE_API_KEY",
            provider: "stripe",
          }),
          {
            status: 201,
            headers: { "content-type": "application/json" },
          },
        );
      },
    ) as unknown as typeof fetch;

    const submit = mock(async () => {
      calls.push("resume");
      return { ok: true as const };
    });

    const view = render(
      <ToolPartRenderer
        onSubmitToolOutput={submit}
        part={{
          type: "tool-vault_request_secret",
          toolCallId: "tc-stripe",
          state: "input-available",
          input: {
            keyName: "STRIPE_API_KEY",
            label: "Stripe API Key",
            provider: "stripe",
            description: "To check billing status.",
          },
        }}
        runId="run-stripe"
      />,
    );

    const input = view.getByLabelText("Stripe API Key") as HTMLInputElement;
    await userEvent.type(input, "sk_live_supersecret_999");
    fireEvent.click(view.getByRole("button", { name: "Save to Vault" }));

    await waitFor(() => {
      expect(submit).toHaveBeenCalledTimes(1);
    });

    expect(calls).toEqual(["vault:/api/vault/secrets", "resume"]);
    expect(postedBody).toEqual({
      keyName: "STRIPE_API_KEY",
      value: "sk_live_supersecret_999",
      provider: "stripe",
      label: "Stripe API Key",
      description: "To check billing status.",
    });
    expect(input.value).toBe("");

    const resumeCall = (
      submit.mock.calls[0] as unknown as [
        { runId: string; toolCallId: string; output: unknown },
      ]
    )[0];
    expect(resumeCall).toEqual({
      runId: "run-stripe",
      toolCallId: "tc-stripe",
      output: {
        saved: true,
        credentialId: "cred-123",
        keyName: "STRIPE_API_KEY",
        note: "Saved securely in Vault. You were not given the secret value and must never ask for it in plain text.",
      },
    });
    expect(JSON.stringify(resumeCall)).not.toContain("sk_live_supersecret_999");
  });

  it("cancels without posting to Vault and resumes with cancelled payload", async () => {
    const fetchSpy = mock(async () => new Response("should not be called"));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const submit = mock(async () => ({ ok: true as const }));
    const view = render(
      <ToolPartRenderer
        onSubmitToolOutput={submit}
        part={{
          type: "tool-vault_request_secret",
          toolCallId: "tc-cancel",
          state: "input-available",
          input: {
            keyName: "TINYFISH_API_KEY",
          },
        }}
        runId="run-cancel"
      />,
    );

    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(submit).toHaveBeenCalledTimes(1);
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(submit).toHaveBeenCalledWith({
      runId: "run-cancel",
      toolCallId: "tc-cancel",
      output: {
        saved: false,
        cancelled: true,
        keyName: "TINYFISH_API_KEY",
      },
    });
  });

  it("shows inline error on Vault failure, does not resume, and lets the user retry", async () => {
    let attempt = 0;
    globalThis.fetch = mock(async () => {
      attempt += 1;
      if (attempt === 1) {
        return new Response(
          JSON.stringify({ error: "Vault is temporarily unavailable." }),
          {
            status: 503,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response(
        JSON.stringify({ id: "cred-retry", credentialId: "cred-retry" }),
        {
          status: 201,
          headers: { "content-type": "application/json" },
        },
      );
    }) as unknown as typeof fetch;

    const submit = mock(async () => ({ ok: true as const }));
    const view = render(
      <ToolPartRenderer
        onSubmitToolOutput={submit}
        part={{
          type: "tool-vault_request_secret",
          toolCallId: "tc-retry",
          state: "input-available",
          input: {
            keyName: "RESEND_API_KEY",
          },
        }}
        runId="run-retry"
      />,
    );

    const input = view.getByLabelText("RESEND_API_KEY") as HTMLInputElement;
    await userEvent.type(input, "re_test_key");
    fireEvent.click(view.getByRole("button", { name: "Save to Vault" }));

    await waitFor(() => {
      expect(view.getByRole("alert").textContent).toContain(
        "Vault is temporarily unavailable.",
      );
    });
    expect(submit).not.toHaveBeenCalled();
    expect(input.value).toBe("re_test_key");

    // Retry succeeds cleanly.
    fireEvent.click(view.getByRole("button", { name: "Save to Vault" }));
    await waitFor(() => {
      expect(submit).toHaveBeenCalledTimes(1);
    });
    expect(input.value).toBe("");
  });

  it("renders settled saved and cancelled confirmation states (reload-safe, never displays secrets)", () => {
    const savedView = render(
      <ToolPartRenderer
        part={{
          type: "tool-vault_request_secret",
          toolCallId: "tc-saved",
          state: "output-available",
          input: { keyName: "RESEND_API_KEY" },
          output: {
            saved: true,
            keyName: "RESEND_API_KEY",
            credentialId: "cred-1",
            secret: "re_must_never_render",
          },
        }}
      />,
    );
    expect(savedView.container.textContent).toContain(
      "Saved RESEND_API_KEY to Vault",
    );
    expect(savedView.container.textContent).not.toContain(
      "re_must_never_render",
    );

    cleanup();

    const cancelledView = render(
      <ToolPartRenderer
        part={{
          type: "tool-vault_request_secret",
          toolCallId: "tc-declined",
          state: "output-available",
          input: { keyName: "STRIPE_API_KEY" },
          output: {
            saved: false,
            cancelled: true,
            keyName: "STRIPE_API_KEY",
          },
        }}
      />,
    );
    expect(cancelledView.container.textContent).toContain(
      "Declined to save STRIPE_API_KEY",
    );
  });
});
