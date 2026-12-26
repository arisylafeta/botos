import type { StreamFn } from "@mariozechner/pi-agent-core";
import * as Pi from "@mariozechner/pi-ai";
import { sanitizeRunError } from "@openbot/shared/run-error";
import { defineProvider, z } from "@openbot/toolkit/provider";

export type ResolveFreshGoogleOAuthHeaderFn = () => Promise<{
  accessToken: string;
  quotaProject?: string;
} | null>;
type R = Record<string, unknown>;
type M = Pi.Model<Pi.Api>;

const resMap = new WeakMap<object, ResolveFreshGoogleOAuthHeaderFn>();
const G25: Record<string, number[]> = {
  "2.5-pro": [128, 2048, 8192, 32768],
  "2.5-flash-lite": [512, 2048, 8192, 24576],
  "2.5-flash": [128, 2048, 8192, 24576],
};
const NX = /^gemini-(?:[4-9]\b|helium\b|(?:pro|flash(?:-lite)?)-latest\b)/i;
const MC = /^gemini-(?:4\b|pro-latest|flash-latest|3\.8-flash)/i;
const C0 = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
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

function thinkingCfg(m: M, o?: Pi.SimpleStreamOptions) {
  if (!m.reasoning) return undefined;
  const id = m.id;
  const nx = NX.test(id);
  const g3p = /gemini-3(?:\.\d+)?-pro/i.test(id);
  const g4 = /gemma-?4/i.test(id);
  const lvl = g3p || g4 || nx || /gemini-3(?:\.\d+)?-flash/i.test(id);
  if (!o?.reasoning) {
    if (nx) return undefined;
    if (!lvl) return { thinkingBudget: 0 };
    return { thinkingLevel: g3p ? "LOW" : "MINIMAL" };
  }
  const c = Pi.clampThinkingLevel(m, o.reasoning);
  const e = c === "xhigh" || c === "off" ? "high" : c;
  if (!lvl) {
    const k = Object.keys(G25).find((x) => id.includes(x));
    const idx = ["minimal", "low", "medium", "high"].indexOf(e);
    const b = o.thinkingBudgets?.[e] ?? (k ? G25[k]?.[idx] : -1) ?? -1;
    return { includeThoughts: true, thinkingBudget: b };
  }
  const lo = e === "minimal" || e === "low";
  let lv = e === "minimal" && MC.test(id) ? "LOW" : e.toUpperCase();
  if (g3p) lv = lo ? "LOW" : "HIGH";
  else if (g4) lv = lo ? "MINIMAL" : "HIGH";
  return { includeThoughts: true, thinkingLevel: lv };
}

function buildBody(m: M, ctx: Pi.Context, o?: Pi.SimpleStreamOptions): R {
  const contents: Array<{ role: string; parts: R[] }> = [];
  const maj = /^gemini(?:-live)?-(\d+)/i.exec(m.id)?.[1];
  const multi = !maj || Number(maj) >= 3;
  const img = (i: Pi.ImageContent) => ({
    inlineData: { mimeType: i.mimeType, data: i.data },
  });
  const sig = (p: R, s?: string) => (s ? { ...p, thoughtSignature: s } : p);
  for (const msg of ctx.messages) {
    if (msg.role === "user") {
      const ps: R[] = [];
      if (typeof msg.content === "string") {
        if (msg.content) ps.push({ text: msg.content });
      } else {
        for (const i of msg.content) {
          if (i.type === "text" && i.text) ps.push({ text: i.text });
          else if (i.type === "image") ps.push(img(i));
        }
      }
      if (ps.length) contents.push({ role: "user", parts: ps });
    } else if (msg.role === "assistant") {
      const ps: R[] = [];
      for (const b of msg.content) {
        if (b.type === "text" && b.text) {
          ps.push(sig({ text: b.text }, b.textSignature));
        } else if (b.type === "thinking" && b.thinking) {
          ps.push(
            sig({ text: b.thinking, thought: true }, b.thinkingSignature),
          );
        } else if (b.type === "toolCall") {
          const fc: R = { name: b.name, args: b.arguments };
          if (b.id) fc.id = b.id;
          ps.push(sig({ functionCall: fc }, b.thoughtSignature));
        }
      }
      if (ps.length) contents.push({ role: "model", parts: ps });
    } else {
      const tx: string[] = [];
      const ip: R[] = [];
      for (const i of msg.content) {
        if (i.type === "text") tx.push(i.text);
        else if (i.type === "image" && m.input.includes("image"))
          ip.push(img(i));
      }
      const v = tx.join("\n") || (ip.length ? "(see attached image)" : "");
      const res = msg.isError ? { error: v || "Tool failed" } : { output: v };
      const fr: R = { name: msg.toolName, response: res };
      if (msg.toolCallId) fr.id = msg.toolCallId;
      if (ip.length && multi) fr.parts = ip;
      const pv = contents.at(-1);
      if (pv?.role === "user" && "functionResponse" in (pv.parts[0] ?? {}))
        pv.parts.push({ functionResponse: fr });
      else contents.push({ role: "user", parts: [{ functionResponse: fr }] });
      if (ip.length && !multi)
        contents.push({
          role: "user",
          parts: [{ text: "Tool image:" }, ...ip],
        });
    }
  }
  const gc: R = {};
  if (o?.temperature !== undefined) gc.temperature = o.temperature;
  if (o?.maxTokens !== undefined) gc.maxOutputTokens = o.maxTokens;
  const tc = thinkingCfg(m, o);
  if (tc) gc.thinkingConfig = tc;
  const body: R = { contents };
  if (ctx.systemPrompt)
    body.systemInstruction = { parts: [{ text: ctx.systemPrompt }] };
  if (Object.keys(gc).length) body.generationConfig = gc;
  if (ctx.tools?.length) {
    const fns = ctx.tools.map((t) => ({
      name: t.name,
      description: t.description,
      parametersJsonSchema: t.parameters,
    }));
    body.tools = [{ functionDeclarations: fns }];
  }
  return body;
}

export const createGoogleOAuthStreamFn =
  (rf?: ResolveFreshGoogleOAuthHeaderFn): StreamFn =>
  (m, ctx, o) => {
    const out = Pi.createAssistantMessageEventStream();
    const p: Pi.AssistantMessage = {
      role: "assistant",
      content: [],
      api: "google-generative-ai",
      provider: m.provider,
      model: m.id,
      stopReason: "stop",
      timestamp: Date.now(),
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { ...C0 },
      },
    };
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
          };
          if (ts) tc.thoughtSignature = ts;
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
      if (u) {
        const cr = u.cachedContentTokenCount || 0;
        p.usage = {
          input: (u.promptTokenCount || 0) - cr,
          output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0),
          cacheRead: cr,
          cacheWrite: 0,
          totalTokens: u.totalTokenCount || 0,
          cost: { ...C0 },
        };
        Pi.calculateCost(m, p.usage);
      }
    };
    (async () => {
      let rd: ReadableStreamDefaultReader<Uint8Array> | undefined;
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
        const raw = buildBody(m, ctx, o);
        const body = JSON.stringify((await o?.onPayload?.(raw, m)) ?? raw);
        const url = `${base}/models/${mid}:streamGenerateContent?alt=sse`;
        const res = await fetch(url, {
          method: "POST",
          headers: h,
          body,
          signal: o?.signal,
        });
        if (!res.ok) {
          const t = sanitizeRunError(await res.text().catch(() => "")).slice(
            0,
            300,
          );
          throw new Error(`Gemini OAuth failed (HTTP ${res.status}): ${t}`);
        }
        if (!res.body) throw new Error("Gemini returned an empty stream.");
        ev("start");
        rd = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        const d: string[] = [];
        const feed = (ln: string) => {
          const t = ln.replace(/\r$/, "");
          if (!t) chunk(d.splice(0).join("\n").trim());
          else if (t.startsWith("data:")) d.push(t.slice(5).replace(/^ /, ""));
        };
        for (;;) {
          const { done, value } = await rd.read();
          if (done) break;
          const rows = (buf + dec.decode(value, { stream: true })).split("\n");
          buf = rows.pop() ?? "";
          for (const r of rows) feed(r);
        }
        feed(buf + dec.decode());
        chunk(d.splice(0).join("\n").trim());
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
      } finally {
        await rd?.cancel().catch(() => {});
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
