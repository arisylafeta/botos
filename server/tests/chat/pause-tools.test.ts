import { describe, expect, it } from "bun:test";
import { savedToolCall } from "../../src/approvals/wiring";
import {
  attachmentIdsFromParts,
  CHAT_PAUSE_TOOL_DEFS,
  sanitizeVaultSecretToolOutput,
  toAgUiMessages,
  toThreadMessages,
  VAULT_REQUEST_SECRET_TOOL,
  VAULT_SECRET_SAVED_NOTE,
} from "../../src/chat/pause-tools";
import { type ChannelMessageRecord, PAUSE_TOOLS } from "../../src/chat/types";

describe("toAgUiMessages", () => {
  it("reconstructs assistant toolCalls and tool results for approval_resume", () => {
    const messages: ChannelMessageRecord[] = [
      {
        id: "u1",
        threadId: "t1",
        runId: "r1",
        seq: 1,
        role: "user",
        parts: [{ type: "text", text: "Deploy the release", state: "done" }],
        createdAt: new Date("2026-12-21T00:00:00Z"),
      },
      {
        id: "a1",
        threadId: "t1",
        runId: "r1",
        seq: 2,
        role: "assistant",
        parts: [
          { type: "text", text: "Checking first.", state: "done" },
          {
            type: "tool-askApproval",
            toolCallId: "tc-approve",
            state: "output-available",
            input: { title: "Deploy?", summary: "Ship v2 to prod." },
            output: { decision: "approved" },
          },
        ],
        createdAt: new Date("2026-12-21T00:00:01Z"),
      },
    ];

    const agui = toAgUiMessages(messages);
    expect(agui).toHaveLength(3);
    expect(agui[0]).toEqual({
      id: "u1",
      role: "user",
      content: "Deploy the release",
    });
    expect(agui[1]).toMatchObject({
      id: "a1",
      role: "assistant",
      content: "Checking first.",
      toolCalls: [
        {
          id: "tc-approve",
          type: "function",
          function: {
            name: "askApproval",
          },
        },
      ],
    });
    expect(agui[2]).toEqual({
      id: "a1:tc-approve:result",
      role: "tool",
      toolCallId: "tc-approve",
      content: JSON.stringify({ decision: "approved" }),
    });
  });

  it("omits tool result message while a pause tool is still input-available", () => {
    const messages: ChannelMessageRecord[] = [
      {
        id: "a2",
        threadId: "t1",
        runId: "r2",
        seq: 3,
        role: "assistant",
        parts: [
          {
            type: "tool-askChoice",
            toolCallId: "tc-choice",
            state: "input-available",
            input: { title: "Pick one", options: [{ id: "a", label: "A" }] },
          },
        ],
        createdAt: new Date("2026-12-21T00:00:02Z"),
      },
    ];

    const agui = toAgUiMessages(messages);
    expect(agui).toHaveLength(1);
    expect(agui[0]?.role).toBe("assistant");
  });

  it("forwards AI SDK file parts as AG-UI multimodal content and preserves file-only messages", () => {
    const messages: ChannelMessageRecord[] = [
      {
        id: "u-img",
        threadId: "t1",
        runId: "r1",
        seq: 1,
        role: "user",
        parts: [
          {
            type: "file",
            url: "/api/attachments/11111111-1111-4111-8111-111111111111",
            mediaType: "image/png;charset=utf-8",
            filename: "shot.png",
          },
          { type: "text", text: "What is in this screenshot?", state: "done" },
        ],
        createdAt: new Date("2026-12-21T00:00:00Z"),
      },
      {
        id: "u-doc-only",
        threadId: "t1",
        runId: "r2",
        seq: 2,
        role: "user",
        parts: [
          {
            type: "file",
            url: "/api/attachments/22222222-2222-4222-8222-222222222222",
            mediaType: "text/plain",
            filename: "notes.txt",
          },
        ],
        createdAt: new Date("2026-12-21T00:00:01Z"),
      },
    ];

    const agui = toAgUiMessages(messages);
    expect(agui).toEqual([
      {
        id: "u-img",
        role: "user",
        content: [
          { type: "text", text: "What is in this screenshot?" },
          {
            type: "image",
            source: {
              type: "url",
              value: "/api/attachments/11111111-1111-4111-8111-111111111111",
              mimeType: "image/png",
            },
            metadata: {
              attachmentId: "11111111-1111-4111-8111-111111111111",
              filename: "shot.png",
            },
          },
        ],
      },
      {
        id: "u-doc-only",
        role: "user",
        content: [
          {
            type: "document",
            source: {
              type: "url",
              value: "/api/attachments/22222222-2222-4222-8222-222222222222",
              mimeType: "text/plain",
            },
            metadata: {
              attachmentId: "22222222-2222-4222-8222-222222222222",
              filename: "notes.txt",
            },
          },
        ],
      },
    ]);
  });

  it("extracts deduplicated internal attachment IDs from file parts", () => {
    const id1 = "11111111-1111-4111-8111-111111111111";
    const id2 = "22222222-2222-4222-8222-222222222222";
    expect(
      attachmentIdsFromParts([
        { type: "text", text: "hi" },
        {
          type: "file",
          url: `/api/attachments/${id1}`,
          mediaType: "image/png",
        },
        {
          type: "file",
          url: `/api/attachments/${id1}`,
          mediaType: "image/png",
        },
        {
          type: "file",
          url: "https://example.com/external.png",
          mediaType: "image/png",
        },
        { type: "file", url: `/api/attachments/${id2}`, mediaType: "text/csv" },
      ]),
    ).toEqual([id1, id2]);
  });
});

describe("toThreadMessages", () => {
  it("maps unanswered and answered tool calls for savedToolCall and preserves text for summaries/history", async () => {
    const messages: ChannelMessageRecord[] = [
      {
        id: "u1",
        threadId: "t1",
        runId: "r1",
        seq: 1,
        role: "user",
        parts: [
          { type: "text", text: "Click the submit button", state: "done" },
        ],
        createdAt: new Date("2026-12-21T00:00:00Z"),
      },
      {
        id: "a1",
        threadId: "t1",
        runId: "r1",
        seq: 2,
        role: "assistant",
        parts: [
          { type: "text", text: "Clicking submit now.", state: "done" },
          {
            type: "tool-computer_click",
            toolCallId: "tc-1",
            state: "input-available",
            input: { ref: "f2e7" },
          },
        ],
        createdAt: new Date("2026-12-21T00:00:01Z"),
      },
    ];

    const history = toThreadMessages(messages);
    expect(history.messages).toEqual([
      { id: "u1", role: "user", content: "Click the submit button" },
      {
        id: "a1",
        role: "assistant",
        content: "Clicking submit now.",
        toolCalls: [
          {
            id: "tc-1",
            name: "computer_click",
            args: JSON.stringify({ ref: "f2e7" }),
          },
        ],
      },
    ]);

    const unanswered = await savedToolCall(
      async () => history,
      {
        toolCallId: "tc-1",
        toolName: "computer_click",
        args: { ref: "f2e7" },
      },
      { attempts: 0 },
    );
    expect(unanswered).toEqual({ matches: true, answered: false });

    const answeredHistory = toThreadMessages([
      messages[0]!,
      {
        ...messages[1]!,
        parts: [
          {
            type: "tool-computer_click",
            toolCallId: "tc-1",
            state: "output-available",
            input: { ref: "f2e7" },
            output: { ok: true },
          },
        ],
      },
    ]);
    const answered = await savedToolCall(
      async () => answeredHistory,
      {
        toolCallId: "tc-1",
        toolName: "computer_click",
        args: { ref: "f2e7" },
      },
      { attempts: 0 },
    );
    expect(answered).toEqual({ matches: true, answered: true });
  });
});

describe("vault_request_secret pause tool & zero-leak sanitization", () => {
  it("registers vault_request_secret in PAUSE_TOOLS and CHAT_PAUSE_TOOL_DEFS", () => {
    expect(PAUSE_TOOLS.has(VAULT_REQUEST_SECRET_TOOL)).toBe(true);
    const def = CHAT_PAUSE_TOOL_DEFS.find(
      (tool) => tool.name === VAULT_REQUEST_SECRET_TOOL,
    );
    expect(def).toBeDefined();
    expect(def?.description).toContain("NEVER see the secret value");
    expect(def?.description).toContain("askForm");
    expect(def?.parameters).toMatchObject({
      type: "object",
      required: ["keyName"],
      properties: {
        keyName: { type: "string" },
        label: { type: "string" },
        provider: { type: "string" },
        description: { type: "string" },
      },
    });
  });

  it("strips value/secret/token/password/untrusted note and rejects non-object outputs", () => {
    expect(sanitizeVaultSecretToolOutput("sk_live_raw_secret")).toBeNull();
    expect(sanitizeVaultSecretToolOutput(["sk_live_raw_secret"])).toBeNull();
    expect(sanitizeVaultSecretToolOutput(null)).toBeNull();

    const sanitized = sanitizeVaultSecretToolOutput(
      {
        saved: true,
        keyName: "sk_live_smuggled_via_keyname",
        credentialId: "cred-123",
        value: "sk_live_should_never_persist",
        secret: "sec_should_never_persist",
        token: "tok_should_never_persist",
        password: "pw_should_never_persist",
        note: "leaked sk_live_should_never_persist",
      },
      { keyName: "STRIPE_API_KEY" },
    );
    expect(sanitized).toEqual({
      saved: true,
      keyName: "STRIPE_API_KEY",
      credentialId: "cred-123",
      note: VAULT_SECRET_SAVED_NOTE,
    });
    expect(JSON.stringify(sanitized)).not.toContain("should_never_persist");
    expect(JSON.stringify(sanitized)).not.toContain("smuggled_via_keyname");

    expect(
      sanitizeVaultSecretToolOutput(
        {
          saved: false,
          cancelled: true,
          secret: "never_leak",
        },
        { keyName: "RESEND_API_KEY" },
      ),
    ).toEqual({
      saved: false,
      cancelled: true,
      keyName: "RESEND_API_KEY",
    });
  });

  it("sanitizes vault_request_secret outputs inside toAgUiMessages as defense-in-depth", () => {
    const messages: ChannelMessageRecord[] = [
      {
        id: "a-vault",
        threadId: "t1",
        runId: "r-vault",
        seq: 1,
        role: "assistant",
        parts: [
          {
            type: "tool-vault_request_secret",
            toolCallId: "tc-vault",
            state: "output-available",
            input: { keyName: "RESEND_API_KEY", provider: "resend" },
            output: {
              saved: true,
              keyName: "RESEND_API_KEY",
              credentialId: "cred-99",
              value: "re_super_secret_123",
              secret: "re_super_secret_123",
            },
          },
        ],
        createdAt: new Date("2026-12-21T00:00:00Z"),
      },
    ];

    const agui = toAgUiMessages(messages);
    expect(agui).toHaveLength(2);
    expect(agui[1]).toEqual({
      id: "a-vault:tc-vault:result",
      role: "tool",
      toolCallId: "tc-vault",
      content: JSON.stringify({
        saved: true,
        keyName: "RESEND_API_KEY",
        credentialId: "cred-99",
        note: VAULT_SECRET_SAVED_NOTE,
      }),
    });
    expect(JSON.stringify(agui)).not.toContain("re_super_secret_123");
  });
});
