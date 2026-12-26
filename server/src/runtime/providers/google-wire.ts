import * as Pi from "@mariozechner/pi-ai";

type R = Record<string, unknown>;
type M = Pi.Model<Pi.Api>;

const G25: Record<string, number[]> = {
  "2.5-pro": [128, 2048, 8192, 32768],
  "2.5-flash-lite": [512, 2048, 8192, 24576],
  "2.5-flash": [128, 2048, 8192, 24576],
};
const NX = /^gemini-(?:[4-9]\b|helium\b|(?:pro|flash(?:-lite)?)-latest\b)/i;
const MC = /^gemini-(?:4\b|pro-latest|flash-latest|3\.8-flash)/i;
const C0 = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

export const mkEmptyGoogleMsg = (m: M): Pi.AssistantMessage => ({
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
});

export const applyGoogleUsage = (
  m: M,
  p: Pi.AssistantMessage,
  u: Record<string, number | undefined>,
) => {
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
};

export function buildGoogleThinkingConfig(m: M, o?: Pi.SimpleStreamOptions) {
  if (!m.reasoning) return undefined;
  const id = m.id;
  const nx = NX.test(id);
  const g3p = /gemini-3(?:\.\d+)?-pro/i.test(id);
  const g4 = /gemma-?4/i.test(id);
  const lvl = g3p || g4 || nx || /gemini-3(?:\.\d+)?-flash/i.test(id);
  if (!o?.reasoning) {
    if (nx) return undefined;
    return lvl
      ? { thinkingLevel: g3p ? "LOW" : "MINIMAL" }
      : { thinkingBudget: 0 };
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

export function buildGoogleGenerateBody(
  m: M,
  ctx: Pi.Context,
  o?: Pi.SimpleStreamOptions,
): R {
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
        if (b.type === "text" && b.text)
          ps.push(sig({ text: b.text }, b.textSignature));
        else if (b.type === "thinking" && b.thinking)
          ps.push(
            sig({ text: b.thinking, thought: true }, b.thinkingSignature),
          );
        else if (b.type === "toolCall") {
          const fc: R = {
            name: b.name,
            args: b.arguments,
            ...(b.id ? { id: b.id } : {}),
          };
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
      const fr: R = {
        name: msg.toolName,
        response: res,
        ...(msg.toolCallId ? { id: msg.toolCallId } : {}),
        ...(ip.length && multi ? { parts: ip } : {}),
      };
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
  const tc = buildGoogleThinkingConfig(m, o);
  if (tc) gc.thinkingConfig = tc;
  const body: R = { contents };
  if (ctx.systemPrompt)
    body.systemInstruction = { parts: [{ text: ctx.systemPrompt }] };
  if (Object.keys(gc).length) body.generationConfig = gc;
  if (ctx.tools?.length) {
    body.tools = [
      {
        functionDeclarations: ctx.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parametersJsonSchema: t.parameters,
        })),
      },
    ];
  }
  return body;
}

export async function consumeGoogleSseStream(
  body: ReadableStream<Uint8Array>,
  onData: (payload: string) => void,
) {
  const rd = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const d: string[] = [];
  const feed = (ln: string) => {
    const t = ln.replace(/\r$/, "");
    if (!t) onData(d.splice(0).join("\n").trim());
    else if (t.startsWith("data:")) d.push(t.slice(5).replace(/^ /, ""));
  };
  try {
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      const rows = (buf + dec.decode(value, { stream: true })).split("\n");
      buf = rows.pop() ?? "";
      for (const r of rows) feed(r);
    }
    feed(buf + dec.decode());
    onData(d.splice(0).join("\n").trim());
  } finally {
    await rd.cancel().catch(() => {});
  }
}
