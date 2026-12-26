/**
 * Offline `faux` demo LLM provider for strict 0-env loopback dev mode.
 *
 * Registered ONLY when `config.loopbackDev?.demoLlmFallback` is true (i.e. 127.0.0.1/::1
 * loopback dev with no provider API key configured). Never activated in production, team,
 * public-URL, or non-loopback deployments.
 */
import {
  type FauxProviderRegistration,
  fauxAssistantMessage,
  fauxText,
  registerFauxProvider,
} from "@mariozechner/pi-ai";

export const FAUX_DEMO_API = "faux-demo";
export const FAUX_DEMO_PROVIDER = "faux";
export const FAUX_DEMO_MODEL_ID = "faux-demo-1";

export interface FauxDemoProviderHandle {
  readonly api: string;
  readonly provider: string;
  readonly modelId: string;
  readonly registration: FauxProviderRegistration;
  unregister(): void;
}

function demoReplyText(promptSnippet: string): string {
  const cleaned = promptSnippet.trim().slice(0, 160);
  const intro = cleaned
    ? `[Loopback Demo LLM] Received: "${cleaned}".`
    : "[Loopback Demo LLM] Hello from SupaBots 0-env loopback dev mode!";
  return [
    intro,
    "No live LLM API key is configured, so the offline faux demo provider is answering.",
    "Add OPENAI_API_KEY, ANTHROPIC_API_KEY, or GEMINI_API_KEY (or connect a provider in Settings -> Providers) for real model responses.",
  ].join("\n\n");
}

function extractLastUserText(
  messages: ReadonlyArray<{ role?: string; content?: unknown }>,
): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role !== "user") continue;
    if (typeof msg.content === "string") return msg.content;
    if (Array.isArray(msg.content)) {
      return msg.content
        .flatMap((part) =>
          part &&
          typeof part === "object" &&
          "type" in part &&
          part.type === "text" &&
          "text" in part &&
          typeof part.text === "string"
            ? [part.text]
            : [],
        )
        .join(" ");
    }
  }
  return "";
}

/**
 * Registers a self-replenishing offline `faux` Pi API provider for 0-env loopback dev.
 */
export function registerFauxDemoProvider(): FauxDemoProviderHandle {
  const registration = registerFauxProvider({
    api: FAUX_DEMO_API,
    provider: FAUX_DEMO_PROVIDER,
    models: [
      {
        id: FAUX_DEMO_MODEL_ID,
        name: "SupaBots Loopback Demo (faux)",
        reasoning: false,
        input: ["text", "image"],
      },
    ],
  });

  const enqueueNext = () => {
    registration.appendResponses([
      (context) => {
        enqueueNext();
        const snippet = extractLastUserText(context.messages);
        return fauxAssistantMessage([fauxText(demoReplyText(snippet))]);
      },
    ]);
  };
  enqueueNext();

  return {
    api: FAUX_DEMO_API,
    provider: FAUX_DEMO_PROVIDER,
    modelId: FAUX_DEMO_MODEL_ID,
    registration,
    unregister() {
      registration.unregister();
    },
  };
}
