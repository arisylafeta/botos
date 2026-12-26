export interface ChatPauseToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/**
 * Pause-tool definitions handed to Pi in `runInput.tools` without a server-side `execute` handler.
 * When the model calls one of these, Pi emits `TOOL_CALL_START` / `TOOL_CALL_ARGS` / `TOOL_CALL_END`
 * and stops the turn; `runChannelTurn` marks `channel_runs.status = 'waiting_input'` so the browser
 * can render an interactive card that survives reload and resumes via `submitToolOutputCas`.
 */
export const CHAT_PAUSE_TOOL_DEFS: readonly ChatPauseToolDef[] = [
  {
    name: "askApproval",
    description:
      "Ask the person to approve or decline an action before proceeding, and pause until they answer.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short question or heading." },
        summary: {
          type: "string",
          description: "Context the person needs to decide (markdown allowed).",
        },
        command: {
          type: "string",
          description: "Optional exact command or payload to review.",
        },
        details: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              value: { type: "string" },
            },
            required: ["label", "value"],
          },
        },
        approveLabel: { type: "string" },
        rejectLabel: { type: "string" },
      },
      required: ["title", "summary"],
    },
  },
  {
    name: "askChoice",
    description:
      "Ask the person to choose one option from a short list, and pause until they answer.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "The question being asked." },
        summary: {
          type: "string",
          description: "Any context the person needs to choose.",
        },
        options: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              description: { type: "string" },
            },
            required: ["id", "label"],
          },
        },
      },
      required: ["title", "options"],
    },
  },
  {
    name: "askForm",
    description:
      "Ask the person to fill out a short structured form, and pause until they submit it.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        summary: { type: "string" },
        submitLabel: { type: "string" },
        fields: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              label: { type: "string" },
              type: {
                type: "string",
                enum: ["text", "textarea", "number", "select", "checkbox"],
              },
              placeholder: { type: "string" },
              required: { type: "boolean" },
              options: { type: "array", items: { type: "string" } },
            },
            required: ["name", "label", "type"],
          },
        },
      },
      required: ["title", "fields"],
    },
  },
  {
    name: "computer_request_secret",
    description:
      "Ask the person to enter a secret privately outside the transcript so you never see its value.",
    parameters: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Logical secret reference name." },
        reason: {
          type: "string",
          description: "Why the secret is needed right now.",
        },
        field: {
          type: "string",
          description: "Optional input field label.",
        },
      },
      required: ["reason"],
    },
  },
  {
    name: "computer_request_help",
    description:
      "Ask the person to take over the computer briefly (e.g. for a CAPTCHA or 2FA step) and confirm when done.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string" },
        url: { type: "string" },
      },
      required: ["reason"],
    },
  },
  {
    name: "computer_request_sign_in",
    description:
      "Ask the person to sign in privately to a website so credentials never appear in chat.",
    parameters: {
      type: "object",
      properties: {
        site: { type: "string" },
        reason: { type: "string" },
      },
      required: ["site"],
    },
  },
  {
    name: "vault_request_secret",
    description:
      "Ask the person to privately enter a secret or API key into their encrypted Vault. Pauses until they save or cancel. You will NEVER see the secret value — only whether it was saved and its credentialId. Never ask for secrets or API keys in plain chat or via askForm.",
    parameters: {
      type: "object",
      properties: {
        keyName: {
          type: "string",
          description:
            'Logical Vault key name, e.g. "RESEND_API_KEY", "STRIPE_API_KEY", "TINYFISH_API_KEY".',
        },
        label: {
          type: "string",
          description: 'Optional human-friendly title, e.g. "Resend API Key".',
        },
        provider: {
          type: "string",
          description:
            'Optional service/provider name, e.g. "resend", "stripe", "custom".',
        },
        description: {
          type: "string",
          description: "Optional reason why the Bot needs this key.",
        },
      },
      required: ["keyName"],
    },
  },
  {
    name: "request_app_connect",
    description:
      "Show an in-chat card asking the person to connect, turn on, grant, or request access to a work app and pause the conversation until they finish, request access, or cancel. Call this tool ALONE (never batched with other tool calls in the same step, at most once per turn) and only in direct chat.",
    parameters: {
      type: "object",
      properties: {
        app: {
          type: "string",
          description:
            'The app id, slug, or display name (e.g. "composio-github", "github", "Notion", "Gmail").',
        },
        reason: {
          type: "string",
          description:
            "Short plain-language reason why this app is needed right now.",
        },
      },
      required: ["app", "reason"],
    },
  },
];
