import { PI_KEY_PROVIDER_REGISTRY } from "@openbot/shared/provider-registry";
import type { Edition } from "../edition";
import type { BrokerProvider } from "../plugins/access";
import type { PiProviderId } from "../runtime/provider-auth";

export type RuntimeEntitlementResponse =
  | {
      status: "ready";
      entitlement: {
        active: boolean;
        planCode?: string;
        source?: string;
      };
    }
  | {
      status: string;
      code?: string;
      error?: { code?: string; message?: string; retryable?: boolean };
    };

const entitlementWarning = (
  _response: RuntimeEntitlementResponse,
): { status: string; code?: string } | null => null;

const DOCS = "https://github.com/CopilotKit/openbot/blob/main/docs";
const QUICK_START = "https://github.com/CopilotKit/openbot#quick-start";

export type SetupRowId =
  | "intelligence"
  | "model"
  | "computer"
  | "apps"
  | "chat";

export type SetupFix =
  | {
      kind: "env";
      names: string[];
      docsUrl: string;
      page?: { label: string; path: string };
    }
  | { kind: "page"; label: string; path: string; docsUrl?: string };

export type SetupStatus = "ready" | "needs_setup" | "not_checked";

export type SetupRow = {
  id: SetupRowId;
  scope: "deployment";
  title: string;
  required: boolean;
  status: SetupStatus;
  ready: boolean;
  detail: string;
  fix: SetupFix | null;
};

export type SetupChecklist = {
  audience: "admin" | "member";
  rows: SetupRow[];
};

export type IntelligenceFact =
  | { state: "ready" }
  | { state: "refused"; advice: string }
  | { state: "unreachable" };

export type ModelVerdict =
  | "available"
  | "refused_key"
  | "refused_model"
  | "not_checked"
  | "cannot_check";

export type SetupFacts = {
  intelligence: IntelligenceFact;
  model: {
    provider: PiProviderId;
    source: "plan" | "credential" | "environment" | null;
    verdict: ModelVerdict;
    model: string;
  };
  computer: boolean;
  computerStatus?: SetupStatus;
  apps: { configured: boolean; provider: BrokerProvider };
  chat: boolean;
};

export const KEY_NAME: Record<PiProviderId, string> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GEMINI_API_KEY",
  "openai-codex": "OPENAI_CODEX_OAUTH_TOKEN",
  "github-copilot": "GITHUB_COPILOT_OAUTH_TOKEN",
  openrouter: "OPENROUTER_API_KEY",
  opencode: "OPENCODE_API_KEY",
  "opencode-go": "OPENCODE_GO_API_KEY",
  xai: "XAI_API_KEY",
  groq: PI_KEY_PROVIDER_REGISTRY.groq.envVars[0] ?? "GROQ_API_KEY",
  deepseek: PI_KEY_PROVIDER_REGISTRY.deepseek.envVars[0] ?? "DEEPSEEK_API_KEY",
  mistral: PI_KEY_PROVIDER_REGISTRY.mistral.envVars[0] ?? "MISTRAL_API_KEY",
  fireworks:
    PI_KEY_PROVIDER_REGISTRY.fireworks.envVars[0] ?? "FIREWORKS_API_KEY",
  cerebras: PI_KEY_PROVIDER_REGISTRY.cerebras.envVars[0] ?? "CEREBRAS_API_KEY",
  together: PI_KEY_PROVIDER_REGISTRY.together.envVars[0] ?? "TOGETHER_API_KEY",
  minimax: PI_KEY_PROVIDER_REGISTRY.minimax.envVars[0] ?? "MINIMAX_API_KEY",
  moonshotai:
    PI_KEY_PROVIDER_REGISTRY.moonshotai.envVars[0] ?? "MOONSHOT_API_KEY",
  "kimi-coding":
    PI_KEY_PROVIDER_REGISTRY["kimi-coding"].envVars[0] ?? "KIMI_API_KEY",
  zai: PI_KEY_PROVIDER_REGISTRY.zai.envVars[0] ?? "ZAI_API_KEY",
  huggingface: PI_KEY_PROVIDER_REGISTRY.huggingface.envVars[0] ?? "HF_TOKEN",
  "vercel-ai-gateway":
    PI_KEY_PROVIDER_REGISTRY["vercel-ai-gateway"].envVars[0] ??
    "AI_GATEWAY_API_KEY",
  "amazon-bedrock":
    PI_KEY_PROVIDER_REGISTRY["amazon-bedrock"].envVars[0] ??
    "AWS_BEARER_TOKEN_BEDROCK",
  "azure-openai-responses":
    PI_KEY_PROVIDER_REGISTRY["azure-openai-responses"].envVars[0] ??
    "AZURE_OPENAI_API_KEY",
  xiaomi: PI_KEY_PROVIDER_REGISTRY.xiaomi.envVars[0] ?? "XIAOMI_API_KEY",
  ollama: "OLLAMA_BASE_URL",
};

const PROVIDER_NAME: Record<PiProviderId, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  "openai-codex": "ChatGPT",
  "github-copilot": "GitHub Copilot",
  openrouter: PI_KEY_PROVIDER_REGISTRY.openrouter.displayName,
  opencode: PI_KEY_PROVIDER_REGISTRY.opencode.displayName,
  "opencode-go": PI_KEY_PROVIDER_REGISTRY["opencode-go"].displayName,
  xai: "xAI",
  groq: PI_KEY_PROVIDER_REGISTRY.groq.displayName,
  deepseek: PI_KEY_PROVIDER_REGISTRY.deepseek.displayName,
  mistral: PI_KEY_PROVIDER_REGISTRY.mistral.displayName,
  fireworks: PI_KEY_PROVIDER_REGISTRY.fireworks.displayName,
  cerebras: PI_KEY_PROVIDER_REGISTRY.cerebras.displayName,
  together: PI_KEY_PROVIDER_REGISTRY.together.displayName,
  minimax: PI_KEY_PROVIDER_REGISTRY.minimax.displayName,
  moonshotai: PI_KEY_PROVIDER_REGISTRY.moonshotai.displayName,
  "kimi-coding": PI_KEY_PROVIDER_REGISTRY["kimi-coding"].displayName,
  zai: PI_KEY_PROVIDER_REGISTRY.zai.displayName,
  huggingface: PI_KEY_PROVIDER_REGISTRY.huggingface.displayName,
  "vercel-ai-gateway":
    PI_KEY_PROVIDER_REGISTRY["vercel-ai-gateway"].displayName,
  "amazon-bedrock": PI_KEY_PROVIDER_REGISTRY["amazon-bedrock"].displayName,
  "azure-openai-responses":
    PI_KEY_PROVIDER_REGISTRY["azure-openai-responses"].displayName,
  xiaomi: PI_KEY_PROVIDER_REGISTRY.xiaomi.displayName,
  ollama: "Ollama",
};

const BROKER = {
  composio: { key: "COMPOSIO_API_KEY", docs: `${DOCS}/plugins/composio.md` },
  arcade: { key: "ARCADE_API_KEY", docs: `${DOCS}/plugins/arcade.md` },
} as const;

const MEMBER_NOT_CHECKED = "It's set up but hasn't been checked yet.";

const INTELLIGENCE_VARIABLES = [
  "INTELLIGENCE_API_URL",
  "INTELLIGENCE_GATEWAY_WS_URL",
  "INTELLIGENCE_API_KEY",
];

function intelligenceRow(
  fact: IntelligenceFact,
  product: string,
  personal: boolean,
) {
  const readyDetail = personal
    ? "Keeps your conversations and skills."
    : `Keeps your conversations and what ${product} remembers.`;
  if (fact.state === "ready")
    return {
      status: "ready" as const,
      readyDetail,
      gapDetail: "",
      fix: null,
    };
  if (fact.state === "refused")
    return {
      status: "needs_setup" as const,
      readyDetail,
      gapDetail: fact.advice,
      fix: null,
    };
  return {
    status: "needs_setup" as const,
    readyDetail,
    gapDetail: `${product} couldn't reach its backend. Check its address and key.`,
    fix: {
      kind: "env" as const,
      names: INTELLIGENCE_VARIABLES,
      docsUrl: QUICK_START,
    },
  };
}

function computerRow(status: SetupStatus, personal: boolean) {
  const readyDetail = "Bots can browse the web and work with files.";
  if (status === "not_checked")
    return {
      status,
      readyDetail,
      gapDetail: "It's set up. A computer starts when a Bot first needs one.",
      fix: personal
        ? {
            kind: "page" as const,
            label: "Computer",
            path: "/settings/computer",
          }
        : {
            kind: "page" as const,
            label: "Computers",
            path: "/admin/computers",
          },
    };
  return {
    status,
    readyDetail,
    gapDetail: "Without it, Bots can't browse the web or work with files.",
    fix: {
      kind: "env" as const,
      names: ["AGENT_COMPUTER_URL", "COMPUTER_TOKEN"],
      docsUrl: `${DOCS}/configuration.md#computer-and-supervisor`,
    },
  };
}

function modelRow(
  model: SetupFacts["model"],
  product: string,
  personal: boolean,
) {
  const provider = PROVIDER_NAME[model.provider];
  const fix: SetupFix = {
    kind: "env",
    names: [KEY_NAME[model.provider]],
    docsUrl: QUICK_START,
    page: personal
      ? { label: "Vault", path: "/settings/vault/new" }
      : { label: "Vault", path: "/admin/credentials/new" },
  };
  const readyDetail = `Lets ${product} answer you.`;
  if (model.source === null)
    return {
      status: "needs_setup" as const,
      readyDetail,
      gapDetail: `Without a model key, ${product} can't answer.`,
      fix,
    };
  if (model.source === "plan")
    return { status: "ready" as const, readyDetail, gapDetail: "", fix };
  switch (model.verdict) {
    case "available":
      return { status: "ready" as const, readyDetail, gapDetail: "", fix };
    case "refused_key":
      return {
        status: "needs_setup" as const,
        readyDetail,
        gapDetail: `${provider} refused the model key, so ${product} can't answer.`,
        fix,
      };
    case "refused_model":
      return {
        status: "needs_setup" as const,
        readyDetail,
        gapDetail: `The model key can't use ${model.model}, so ${product} can't answer.`,
        fix,
      };
    case "cannot_check":
      return {
        status: "not_checked" as const,
        readyDetail,
        gapDetail: `The key is set. ${product} can't check a custom endpoint.`,
        fix: null,
      };
    case "not_checked":
      return {
        status: "not_checked" as const,
        readyDetail,
        gapDetail: `The key is set but hasn't been checked. Check again to ask ${provider}.`,
        fix: null,
      };
  }
}

/** The rows for one reader. Pure, so every branch can be pinned without a server. */
export function setupRows(
  facts: SetupFacts,
  options: {
    productName: string;
    audience: "admin" | "member";
    edition?: Edition;
  },
): SetupRow[] {
  const { productName: product, audience } = options;
  const admin = audience === "admin";
  const personal = options.edition === "personal";

  const deployment = (row: {
    id: SetupRowId;
    title: string;
    required: boolean;
    status: SetupStatus;
    readyDetail: string;
    gapDetail: string;
    fix: SetupFix | null;
  }): SetupRow => ({
    id: row.id,
    scope: "deployment",
    title: row.title,
    required: row.required,
    status: row.status,
    ready: row.status === "ready",
    detail:
      row.status === "ready"
        ? row.readyDetail
        : admin
          ? row.gapDetail
          : row.status === "not_checked"
            ? MEMBER_NOT_CHECKED
            : "Your admin sets this up.",
    fix: row.status === "ready" || !admin ? null : row.fix,
  });

  const broker = BROKER[facts.apps.provider];
  const rows = [
    deployment({
      id: "intelligence",
      title: "Backend",
      required: true,
      ...intelligenceRow(facts.intelligence, product, personal),
    }),
    deployment({
      id: "model",
      title: "AI model",
      required: true,
      ...modelRow(facts.model, product, personal),
    }),
    deployment({
      id: "computer",
      title: "Bot computer",
      required: false,
      ...computerRow(
        facts.computer
          ? (facts.computerStatus ?? "not_checked")
          : "needs_setup",
        personal,
      ),
    }),
    deployment({
      id: "apps",
      title: "More apps",
      required: false,
      status: facts.apps.configured ? "ready" : "needs_setup",
      readyDetail: personal
        ? `You can connect more apps than the ones ${product} comes with.`
        : "People can connect more apps than the ones an admin adds.",
      gapDetail: personal
        ? `Without it, you can connect only the apps ${product} comes with.`
        : "Without it, people can connect only the apps an admin adds.",
      fix: { kind: "env", names: [broker.key], docsUrl: broker.docs },
    }),
    deployment({
      id: "chat",
      title: "Slack and Teams",
      required: false,
      status: facts.chat ? "ready" : "needs_setup",
      readyDetail: `People can talk to ${product} in Slack and Microsoft Teams.`,
      gapDetail: `Without it, people can talk to ${product} only here.`,
      fix: {
        kind: "env",
        names: ["OPENTAG_SHARED_SECRET", "OPENTAG_URL"],
        docsUrl: `${DOCS}/configuration.md#slack-and-microsoft-teams-opentag-pairing`,
      },
    }),
  ];
  return options.edition === "personal"
    ? rows.filter((row) => row.id !== "chat")
    : rows;
}

export function intelligenceFact(
  answer: RuntimeEntitlementResponse | Error,
  edition?: Edition,
): IntelligenceFact {
  if (answer instanceof Error) return { state: "unreachable" };
  const warning = entitlementWarning(answer);
  return warning
    ? { state: "refused", advice: entitlementAdvice(warning, edition) }
    : { state: "ready" };
}

/** Admin advice for a refused backend status check. */
export function entitlementAdvice(
  warning: { status: string; code?: string },
  edition?: Edition,
): string {
  switch (warning.code) {
    case "RUNTIME_ENTITLEMENTS_SELF_HOSTED_MISCONFIGURED":
      return "The backend configuration is invalid. Check your deployment backend settings.";
    case "RUNTIME_ENTITLEMENTS_SELF_HOSTED_EXPIRED":
      return "The backend configuration has expired. Refresh your deployment backend settings.";
    case "RUNTIME_ENTITLEMENTS_MANAGED_UNAVAILABLE":
      return "The backend couldn't confirm this deployment's status. Check again in a few minutes.";
  }
  if (warning.status === "inactive")
    return edition === "personal"
      ? "The backend reports this deployment is not active."
      : "The backend reports this deployment is not active. Memory stays off until it is.";
  return "The backend didn't confirm this deployment's status. Check again in a few minutes.";
}
