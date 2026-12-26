import type { StreamFn } from "@mariozechner/pi-agent-core";
import * as Pi from "@mariozechner/pi-ai";
import { defineProvider, z } from "@openbot/toolkit/provider";

type M = Pi.Model<Pi.Api>;
const B = { minimal: 1024, low: 2048, medium: 8192, high: 16384 } as const;
export type BedrockStreamDispatch = (
  m: M,
  c: Pi.Context,
  o: Pi.BedrockOptions,
) => Pi.AssistantMessageEventStream;
export const isBedrockBearerModel = (m: Pick<M, "api">, k?: string | null) =>
  m.api === "bedrock-converse-stream" && Boolean(k?.trim());
const isAd = (s: string) =>
  /(?:opus-4-[67]|sonnet-4-6)/.test(s.toLowerCase().replace(/[\s_.:]+/g, "-"));

export function buildBedrockStreamOptions(
  m: M,
  o: Pi.SimpleStreamOptions | undefined,
  bearerToken: string,
): Pi.BedrockOptions {
  const cap = m.maxTokens > 0 ? Math.min(m.maxTokens, 32_000) : undefined;
  const maxTokens = o?.maxTokens ?? cap;
  const base: Pi.BedrockOptions = { ...o, maxTokens, bearerToken };
  if (!o?.reasoning) return { ...base, reasoning: undefined };
  const nm = m.name ?? "";
  const cl = /anthropic[./]claude/i.test(m.id) || /claude/i.test(nm);
  if (!cl || isAd(m.id) || isAd(nm)) return base;
  const lv = o.reasoning === "xhigh" ? "high" : o.reasoning;
  let bud = o.thinkingBudgets?.[lv] ?? B[lv];
  const raw = (maxTokens ?? 0) + bud;
  const adj = m.maxTokens > 0 ? Math.min(raw, m.maxTokens) : raw;
  if (adj <= bud) bud = Math.max(0, adj - 1024);
  const thinkingBudgets = { ...o.thinkingBudgets, [lv]: bud };
  return { ...base, maxTokens: adj, thinkingBudgets };
}

const defFn: BedrockStreamDispatch = (m, c, o) =>
  Pi.stream(m, c, o as Pi.ProviderStreamOptions);
export const createBedrockBearerStreamFn =
  (tok: string, fn: BedrockStreamDispatch = defFn): StreamFn =>
  (m, c, o) =>
    fn(m, c, buildBedrockStreamOptions(m, o, tok));

let prev: ReturnType<typeof Pi.getApiProvider> | undefined;
export default defineProvider({
  id: "amazon-bedrock",
  label: "Amazon Bedrock",
  api: "bedrock-converse-stream" as const,
  envKeys: ["AWS_BEARER_TOKEN_BEDROCK", "AWS_ACCESS_KEY_ID"],
  configSchema: z
    .object({ bearerToken: z.string().min(1).optional() })
    .strict(),
  createApiProvider(cfg) {
    prev ??= Pi.getApiProvider("bedrock-converse-stream");
    const b = prev;
    if (!b) throw new Error("Bedrock provider is not initialized.");
    return {
      api: "bedrock-converse-stream",
      stream: (m, c, o) => b.stream(m, c, o),
      streamSimple: (m, c, o) => {
        const tok = o?.apiKey?.trim() || cfg.bearerToken?.trim();
        if (!tok) return b.streamSimple(m, c, o);
        return b.stream(m, c, buildBedrockStreamOptions(m, o, tok));
      },
    } as Pi.ApiProvider<"bedrock-converse-stream", Pi.BedrockOptions>;
  },
});
