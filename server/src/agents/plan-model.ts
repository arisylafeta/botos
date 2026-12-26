import { createHash } from "node:crypto";
import { PLAN_RUN_COMPLETED } from "@openbot/toolkit/turn-types";
import * as Fail from "../desktop-connection-failure";

type M = { role: string; content: string | { type?: string; text?: string }[] };
type O = { prompt: M[]; abortSignal?: AbortSignal; [k: string]: unknown };
type Env = Record<string, string | undefined>;
export type PlanModelConfig = {
  provider: "chatgpt" | "claude";
  endpoint: URL;
  token: string;
};
export { PLAN_RUN_COMPLETED };

const tr = (s?: string) => s?.trim() ?? "";
const die = (m: string): never => {
  throw new Error(m);
};
export function planModelForEnvironment(e: Env): PlanModelConfig | undefined {
  const cl = Boolean(tr(e.CLAUDE_CODE_OAUTH_TOKEN));
  const cg = Boolean(tr(e.CHATGPT_AUTH_FILE));
  if (!cl && !cg) return undefined;
  if (cl && cg) die("Choose one model plan for built-in Bots.");
  const [img, addr] = [tr(e.PICKED_HARNESS_IMAGE), tr(e.PICKED_HARNESS_URL)];
  const [src, rt] = [tr(e.PICKED_HARNESS_SOURCE), tr(e.SUPABOTS_RUNTIME)];
  if (cl && !img && !addr && src !== "byo" && rt.toLowerCase() !== "copilotkit")
    return;
  const h = cl ? "agent-claude-sdk" : "agent-langgraph-agui";
  const re = new RegExp(`(?:^|/)(?:openbot-)?${h}(?::|@|$)`);
  const e1 = `The selected plan requires the installed ${h} harness for built-in Bots.`;
  if (src === "byo" || !re.test(img)) die(e1);
  const token = tr(e.MANAGED_AGENT_TOKEN);
  const e2 =
    "The selected plan's owned harness endpoint and token are missing.";
  if (!addr || !token) die(e2);
  const ep = new URL(addr);
  const e3 =
    "The selected plan's harness must have an HTTP endpoint without URL credentials.";
  if (!/^https?:$/.test(ep.protocol) || ep.username || ep.password) die(e3);
  if (cl) ep.pathname = `${ep.pathname.replace(/\/$/, "")}/model`;
  return { provider: cl ? "claude" : "chatgpt", endpoint: ep, token };
}
export const planMessages = (prompt: M[]) =>
  prompt.map(({ role, content: c }, i) => {
    const s = role === "user" ? "\n\n" : "";
    const v = typeof c === "string" ? c : c.map((p) => p.text ?? "").join(s);
    return { id: `prompt-${i}`, role, content: v };
  });
export class PlanModel {
  private readonly tid: string;
  constructor(
    private readonly cfg: PlanModelConfig,
    private readonly botId: string,
    input: { threadId: string },
    _ft?: ReadonlySet<string>,
    private readonly sig?: AbortSignal,
    private readonly choice?: { model: string; reasoningEffort?: string },
  ) {
    const k = JSON.stringify([botId, input.threadId]);
    this.tid = createHash("sha256").update(k).digest("hex");
  }
  async doGenerate(o: O) {
    const msgs = planMessages(o.prompt);
    const suf = this.cfg.provider === "claude" ? "" : `-${crypto.randomUUID()}`;
    const d = "Built-in Bot instructions";
    const context = msgs.flatMap((m) =>
      m.role === "system" ? [{ description: d, value: m.content }] : [],
    );
    const fp: Record<string, unknown> = { openbotModelOnly: true };
    fp.openbotBotId = this.botId;
    if (this.choice) fp.openbotModel = this.choice;
    const body = JSON.stringify({
      threadId: this.tid + suf,
      runId: crypto.randomUUID(),
      messages: msgs.filter((m) => m.role !== "system"),
      tools: [],
      context,
      state: null,
      forwardedProps: fp,
    });
    const headers = new Headers({ "content-type": "application/json" });
    headers.set("accept", "text/event-stream");
    headers.set("x-openbot-agent-token", this.cfg.token);
    const signal = o.abortSignal ?? this.sig;
    const init: RequestInit = { method: "POST", redirect: "error" };
    const res = await fetch(this.cfg.endpoint.href, {
      ...init,
      signal,
      headers,
      body,
    });
    if (!res.ok) die(`Plan harness returned HTTP ${res.status}.`);
    let [text, done] = ["", false];
    for (const f of (await res.text()).split(/\r?\n\r?\n/)) {
      const ls = f.split(/\r?\n/).filter((l) => l.startsWith("data:"));
      const raw = ls.map((l) => l.slice(5).trim()).join("\n");
      if (!raw || raw === "[DONE]") continue;
      const ev = JSON.parse(raw) as Record<string, unknown>;
      if (ev.type === "TEXT_MESSAGE_CONTENT") text += String(ev.delta ?? "");
      else if (ev.type === "RUN_ERROR") {
        const err = new Error(String(ev.message ?? "Plan run error."));
        if (typeof ev.code === "string") Object.assign(err, { code: ev.code });
        if (ev.code === "OPENBOT_MODEL_AUTH_REQUIRED") {
          err.name = "OpenBotModelAuthenticationError";
          const code = "provider_authentication_failed" as const;
          Fail.recordDesktopConnectionFailure({ connection: "model", code });
        }
        throw err;
      } else if (ev.type === "RUN_FINISHED") {
        Fail.clearDesktopConnectionFailure("model");
        done = true;
        break;
      }
    }
    if (!done)
      die("The plan harness disconnected before completing its response.");
    return { content: text ? [{ type: "text", text }] : [] };
  }
}
