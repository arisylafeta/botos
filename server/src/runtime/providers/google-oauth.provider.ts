import type { StreamFn } from "@mariozechner/pi-agent-core";
import * as Pi from "@mariozechner/pi-ai";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { defineProvider, z } from "@openbot/toolkit/provider";
import {
  applyGoogleUsage,
  buildGoogleGenerateBody,
  consumeGoogleSseStream,
  mkEmptyGoogleMsg,
} from "./google-wire";

export type ResolveFreshGoogleOAuthHeaderFn = () => Promise<{
  accessToken: string;
  quotaProject?: string;
} | null>;
type R = Record<string, unknown>;
type M = Pi.Model<Pi.Api>;

const resMap = new WeakMap<object, ResolveFreshGoogleOAuthHeaderFn>();
let seq = 0;

export function attachGoogleOAuthTokenResolver(
  m: M,
  fn: ResolveFreshGoogleOAuthHeaderFn,
) {
  resMap.set(m, fn);
}
export function isGoogleOAuthBearerModel(m: M, k?: string) {
  const a = m.headers?.Authorization ?? m.headers?.authorization;
  return (
    m.api === "google-generative-ai" &&
    !k?.trim() &&
    typeof a === "string" &&
    a.startsWith("Bearer ")
  );
}

export const createGoogleOAuthStreamFn =
  (rf?: ResolveFreshGoogleOAuthHeaderFn): StreamFn =>
  (m, ctx, o) => {
    const out = Pi.createAssistantMessageEventStream();
    const p = mkEmptyGoogleMsg(m);
    const ev = (type: string, x?: R) =>
      out.push({ type, ...x, partial: p } as Pi.AssistantMessageEvent);
    let cur: Pi.TextContent | Pi.ThinkingContent | null = null;
    let fin: string | undefined;
    const close = () => {
      if (!cur) return;
      const content = cur.type === "text" ? cur.text : cur.thinking;
      ev(cur.type === "text" ? "text_end" : "thinking_end", {
        contentIndex: p.content.length - 1,
        content,
      });
      cur = null;
    };
    const chunk = (s: string) => {
      if (!s || s === "[DONE]") return;
      const c = JSON.parse(s) as R;
      const er = c.error as { message?: string } | undefined;
      if (er)
        throw new Error(
          sanitizeRunError(er.message || "Gemini error").slice(0, 300),
        );
      const pf = c.promptFeedback as
        | { blockReason?: string; blockReasonMessage?: string }
        | undefined;
      if (pf?.blockReason) {
        const bm = sanitizeRunError(pf.blockReasonMessage || "").slice(0, 200);
        throw new Error(`Gemini blocked (${pf.blockReason}): ${bm}`);
      }
      if (typeof c.responseId === "string" && !p.responseId)
        p.responseId = c.responseId;
      const cand = (
        c.candidates as
          | Array<{ content?: { parts?: R[] }; finishReason?: string }>
          | undefined
      )?.[0];
      for (const pt of cand?.content?.parts ?? []) {
        const ts =
          typeof pt.thoughtSignature === "string"
            ? pt.thoughtSignature
            : undefined;
        if (typeof pt.text === "string") {
          const th = pt.thought === true;
          const k = th ? "thinking" : "text";
          if (cur?.type !== k) {
            close();
            cur = th
              ? { type: "thinking", thinking: "" }
              : { type: "text", text: "" };
            ev(`${k}_start`, { contentIndex: p.content.push(cur) - 1 });
          }
          if (cur.type === "thinking") cur.thinking += pt.text;
          else cur.text += pt.text;
          if (ts)
            Object.assign(
              cur,
              th ? { thinkingSignature: ts } : { textSignature: ts },
            );
          ev(`${k}_delta`, {
            contentIndex: p.content.length - 1,
            delta: pt.text,
          });
        }
        const fc = pt.functionCall as
          | { name?: string; args?: R; id?: string }
          | undefined;
        if (fc) {
          close();
          const seen = p.content.some(
            (b) => b.type === "toolCall" && b.id === fc.id,
          );
          const id =
            fc.id && !seen ? fc.id : `${fc.name}_${Date.now()}_${++seq}`;
          const tc: Pi.ToolCall = {
            type: "toolCall",
            id,
            name: fc.name || "",
            arguments: fc.args ?? {},
            ...(ts ? { thoughtSignature: ts } : {}),
          };
          const ci = p.content.push(tc) - 1;
          ev("toolcall_start", { contentIndex: ci });
          ev("toolcall_delta", {
            contentIndex: ci,
            delta: JSON.stringify(tc.arguments),
          });
          ev("toolcall_end", { contentIndex: ci, toolCall: tc });
        }
      }
      if (cand?.finishReason) {
        fin = cand.finishReason;
        const r =
          fin === "STOP" ? "stop" : fin === "MAX_TOKENS" ? "length" : "error";
        p.stopReason = p.content.some((b) => b.type === "toolCall")
          ? "toolUse"
          : r;
      }
      const u = c.usageMetadata as
        | Record<string, number | undefined>
        | undefined;
      if (u) applyGoogleUsage(m, p, u);
    };
    (async () => {
      try {
        const base = (
          m.baseUrl || "https://generativelanguage.googleapis.com/v1beta"
        ).replace(/\/+$/, "");
        const mid = encodeURIComponent(m.id.replace(/^models\//, ""));
        const h = new Headers({
          "content-type": "application/json",
          accept: "text/event-stream",
        });
        for (const s of [m.headers, o?.headers])
          for (const [k, v] of Object.entries(s ?? {}))
            if (k.toLowerCase() !== "x-goog-api-key") h.set(k, v);
        const fr = await (rf ?? resMap.get(m))?.();
        if (fr?.accessToken) h.set("Authorization", `Bearer ${fr.accessToken}`);
        if (fr?.quotaProject) h.set("x-goog-user-project", fr.quotaProject);
        const raw = buildGoogleGenerateBody(m, ctx, o);
        const body = JSON.stringify((await o?.onPayload?.(raw, m)) ?? raw);
        const res = await fetch(
          `${base}/models/${mid}:streamGenerateContent?alt=sse`,
          {
            method: "POST",
            headers: h,
            body,
            signal: o?.signal,
          },
        );
        if (!res.ok) {
          const t = sanitizeRunError(await res.text().catch(() => "")).slice(
            0,
            300,
          );
          throw new Error(`Gemini OAuth failed (HTTP ${res.status}): ${t}`);
        }
        if (!res.body) throw new Error("Gemini returned an empty stream.");
        ev("start");
        await consumeGoogleSseStream(res.body, chunk);
        close();
        if (o?.signal?.aborted) throw new Error("Request was aborted");
        if (!fin && !p.content.some((b) => b.type === "toolCall"))
          throw new Error("Gemini stream ended unexpectedly.");
        if (p.stopReason === "aborted" || p.stopReason === "error")
          throw new Error(`Gemini stopped unexpectedly (${fin ?? "error"}).`);
        out.push({ type: "done", reason: p.stopReason, message: p });
        out.end();
      } catch (e) {
        p.stopReason = o?.signal?.aborted ? "aborted" : "error";
        p.errorMessage = sanitizeRunError(
          e instanceof Error ? e.message : String(e),
        );
        out.push({ type: "error", reason: p.stopReason, error: p });
        out.end();
      }
    })();
    return out;
  };
export const streamGoogleOAuth: StreamFn = createGoogleOAuthStreamFn();
let baseG: ReturnType<typeof Pi.getApiProvider> | undefined;

export default defineProvider({
  id: "google-oauth",
  label: "Google Gemini OAuth",
  api: "google-generative-ai" as const,
  envKeys: ["GOOGLE_OAUTH_TOKEN", "GEMINI_OAUTH_TOKEN"],
  allowedBaseUrls: ["https://generativelanguage.googleapis.com"],
  configSchema: z.object({}).strict(),
  createApiProvider() {
    baseG ??= Pi.getApiProvider("google-generative-ai");
    const b = baseG;
    const run =
      (k: "stream" | "streamSimple") =>
      (
        m: Pi.Model<"google-generative-ai">,
        c: Pi.Context,
        o?: Pi.SimpleStreamOptions,
      ) => {
        if (isGoogleOAuthBearerModel(m, o?.apiKey))
          return streamGoogleOAuth(m, c, o);
        if (!b) throw new Error("Google provider not initialized.");
        return b[k](m, c, o);
      };
    return {
      api: "google-generative-ai",
      stream: run("stream"),
      streamSimple: run("streamSimple"),
    } as Pi.ApiProvider<"google-generative-ai">;
  },
});
