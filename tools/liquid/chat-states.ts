// biome-ignore-all lint/suspicious/noExplicitAny: preview-only dev tooling around Playwright and untyped API JSON
/**
 * Screenshots of the conversation states that only a model produces: a streaming answer, a tool
 * call still running, and a step waiting for the person's approval. The preview has no model, so
 * the run is faked IN THE BROWSER ONLY and nothing reaches the server's runtime:
 *
 *   bun tools/liquid/chat-states.ts --base http://127.0.0.1:4419 \
 *     --out /root/liquid-ui-work/screens/int-fix/chat/states \
 *     [--states streaming,tool,approval] [--viewports desktop,mobile] [--themes light,dark]
 *
 * How the fake works (read from @ag-ui/client and components/channels/channel-chat.tsx):
 * - The runtime runs in Intelligence mode (@copilotkit/core's realtime agent): sending POSTs
 *   `/api/copilotkit/agent/<agentId>/run` with the AG-UI RunAgentInput and gets JSON join
 *   credentials back (`joinToken`, `realtime.clientUrl`, `realtime.topic`); the browser then joins
 *   that Phoenix channel and receives the run's AG-UI events as `ag_ui_event` pushes. Here the POST
 *   is fulfilled with credentials naming a fake socket that `routeWebSocket` answers itself (never
 *   connected anywhere), and the events are hand-written. `streaming` and `tool` never send
 *   TEXT_MESSAGE_END / TOOL_CALL_END / RUN_FINISHED, so the turn stays in flight for the shot.
 * - `approval` is what a gated server tool looks like: the call starts and ends with no result, the
 *   run finishes, and the approvals inbox (`GET /api/approvals`) holds a pending request for that
 *   tool call id, which `InlineApproval` draws in its place. The inbox answer is the server's own
 *   with one fake pending request added; the thread re-read after the run gets the fake turn added
 *   too, as the runtime would have stored it.
 * - The side effects of a send (`/busy`, `/activity`) are answered 204 here, so the seeded
 *   conversation is never changed. Nothing is clicked after the send.
 *
 * Loopback bases only: this script fakes runs and must never be pointed at a real deployment.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  CHROME,
  chromium,
  ensureSignedIn,
  parseArgs,
  pool,
  VIEWPORTS,
} from "./lib.ts";

type Page = any;

const { flags } = parseArgs(process.argv.slice(2));
const base = String(flags.base ?? "http://127.0.0.1:4419").replace(/\/$/, "");
const host = new URL(base).hostname;
if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) {
  console.error(
    `refusing ${base}: chat-states fakes runs and only talks to a loopback preview`,
  );
  process.exit(2);
}
const out = String(
  flags.out ?? "/root/liquid-ui-work/screens/int-fix/chat/states",
);
const list = (v: unknown, d: string) =>
  String(typeof v === "string" ? v : d)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const STATES = list(flags.states, "streaming,tool,approval");
const viewports = list(flags.viewports, "desktop,mobile");
const themes = list(flags.themes, "light,dark");
const CONC = Math.min(2, Number(flags.concurrency ?? 2) || 1);
const PROMPT = "What does Northwind charge for its team plan now?";

/** The AG-UI events each state streams, and whether the stream is left open. */
type Script = {
  events: Record<string, unknown>[];
  hold: boolean;
  /** Messages the runtime would have stored for the turn (approval: the run ends). */
  stored?: Record<string, unknown>[];
  /** Set once every event has been pushed. */
  played?: boolean;
};

function script(state: string): Script {
  const msg = "fake-assistant-1";
  const text = (delta: string) => ({
    type: "TEXT_MESSAGE_CONTENT",
    messageId: msg,
    delta,
  });
  if (state === "streaming")
    return {
      hold: true,
      events: [
        { type: "TEXT_MESSAGE_START", messageId: msg, role: "assistant" },
        text("Northwind moved its team plan to **$29 per seat** in November, "),
        text("up from $27, with a three-seat minimum. Annual billing still "),
        text("takes 15% off, so a five-person team pays about $1,480 a year. "),
        text("Compared with ours, that is"),
      ],
    };
  if (state === "tool")
    return {
      hold: true,
      events: [
        { type: "TEXT_MESSAGE_START", messageId: msg, role: "assistant" },
        text("Let me check their pricing page."),
        { type: "TEXT_MESSAGE_END", messageId: msg },
        {
          type: "TOOL_CALL_START",
          toolCallId: "fake_search_1",
          toolCallName: "web_search",
          parentMessageId: msg,
        },
        {
          type: "TOOL_CALL_ARGS",
          toolCallId: "fake_search_1",
          delta: '{"query":"Northwind team plan price per seat"}',
        },
      ],
    };
  const args = {
    to: "pricing@northwind.example",
    subject: "Team plan pricing question",
  };
  return {
    hold: false,
    events: [
      { type: "TEXT_MESSAGE_START", messageId: msg, role: "assistant" },
      text("Their page doesn't say. I'll ask their sales team directly."),
      { type: "TEXT_MESSAGE_END", messageId: msg },
      {
        type: "TOOL_CALL_START",
        toolCallId: "fake_mail_1",
        toolCallName: "send_email",
        parentMessageId: msg,
      },
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: "fake_mail_1",
        delta: JSON.stringify(args),
      },
      { type: "TOOL_CALL_END", toolCallId: "fake_mail_1" },
      { type: "RUN_FINISHED" },
    ],
    stored: [
      {
        id: msg,
        role: "assistant",
        content: "Their page doesn't say. I'll ask their sales team directly.",
        toolCalls: [
          {
            id: "fake_mail_1",
            name: "send_email",
            args: JSON.stringify(args),
          },
        ],
      },
    ],
  };
}

/** The fake realtime endpoint the run's join credentials name. Routed, never connected to. */
const REALTIME = "ws://127.0.0.1:4419/fake-realtime/socket";

/**
 * Plays the Phoenix side of the run: answers the join and the heartbeats, then pushes the script
 * as `ag_ui_event` messages, one every 120ms. Phoenix's JSON v2 frames are
 * `[join_ref, ref, topic, event, payload]`.
 */
function playRealtime(ws: any, s: Script, ids: () => Record<string, string>) {
  ws.onMessage(async (raw: string) => {
    const [joinRef, ref, topic, event] = JSON.parse(raw);
    const reply = (status = "ok") =>
      ws.send(
        JSON.stringify([
          joinRef,
          ref,
          topic,
          "phx_reply",
          { status, response: {} },
        ]),
      );
    if (topic === "phoenix" && event === "heartbeat") return reply();
    if (event === "phx_leave") return reply();
    if (event !== "phx_join") return;
    reply();
    const run = ids();
    const events = [{ type: "RUN_STARTED", ...run }, ...s.events].map((e) =>
      e.type === "RUN_FINISHED" ? { ...e, ...run } : e,
    );
    for (const e of events) {
      await new Promise((r) => setTimeout(r, 120));
      ws.send(JSON.stringify([joinRef, null, topic, "ag_ui_event", e]));
    }
    s.played = true;
  });
}

/** The seeded one-to-one conversation the fake turns are appended to (by its summary, never id). */
async function pickConversation() {
  const res = await fetch(`${base}/api/channels`);
  const json: any = await res.json();
  const channels: any[] = json.channels ?? json;
  const one = channels.filter((c) => (c.agentIds ?? []).length === 1);
  const c =
    one.find((x) => x.summary === "Competitor pricing scan") ?? one[0] ?? null;
  if (!c) throw new Error("no one-to-one conversation in the preview");
  return c;
}

await ensureSignedIn(base);
const conversation = await pickConversation();
mkdirSync(out, { recursive: true });

const jobs: { state: string; vp: string; theme: string }[] = [];
for (const state of STATES)
  for (const vp of viewports)
    for (const theme of themes) jobs.push({ state, vp, theme });

const browser = await chromium.launch({ executablePath: CHROME });
const report: Record<string, unknown>[] = [];
try {
  await pool(jobs, CONC, async ({ state, vp, theme }) => {
    const ctx = await browser.newContext({
      viewport: VIEWPORTS[vp],
      deviceScaleFactor: 1,
      colorScheme: theme,
      reducedMotion: "reduce",
      hasTouch: vp === "mobile",
    });
    const file = `${state}--${vp}--${theme}.png`;
    const errors: string[] = [];
    try {
      await ctx.addInitScript((t: string) => {
        try {
          localStorage.setItem("openbot-theme", t);
        } catch {}
      }, theme);
      const play = script(state);
      const run = { threadId: "", runId: "", user: null as any };
      // The run: join credentials for a realtime socket that only this script answers.
      await ctx.route(/\/api\/copilotkit\/agent\/[^/]+\/run$/, (r: any) => {
        if (r.request().method() !== "POST") return r.continue();
        const body = r.request().postDataJSON() ?? {};
        run.threadId = body.threadId;
        run.runId = body.runId;
        run.user =
          [...(body.messages ?? [])]
            .reverse()
            .find((m: any) => m.role === "user") ?? null;
        return r.fulfill({
          json: {
            threadId: run.threadId,
            runId: run.runId,
            joinToken: "fake-join-token",
            realtime: { clientUrl: REALTIME, topic: `thread:${run.threadId}` },
          },
        });
      });
      await ctx.routeWebSocket(/\/fake-realtime\//, (ws: any) =>
        playRealtime(ws, play, () => ({
          threadId: run.threadId,
          runId: run.runId,
        })),
      );
      // The thread re-read after a finished run: the turn as the runtime would have stored it.
      if (play.stored)
        await ctx.route(
          /\/api\/copilotkit\/threads\/[^/]+\/messages/,
          async (r: any) => {
            const res = await r.fetch();
            const json = await res.json();
            if (play.played && run.user)
              json.messages = [
                ...(json.messages ?? []),
                {
                  id: run.user.id,
                  role: "user",
                  content:
                    typeof run.user.content === "string"
                      ? run.user.content
                      : (run.user.content ?? [])
                          .map((p: any) => p.text ?? "")
                          .join(""),
                },
                ...(play.stored ?? []),
              ];
            return r.fulfill({ response: res, json });
          },
        );
      // A send's bookkeeping, answered here so the seeded conversation is never changed.
      await ctx.route(/\/api\/channels\/[^/]+\/(busy|activity)$/, (r: any) =>
        r.request().method() === "POST"
          ? r.fulfill({ status: 204 })
          : r.continue(),
      );
      if (state === "approval")
        await ctx.route(/\/api\/approvals(\?.*)?$/, async (r: any) => {
          if (r.request().method() !== "GET") return r.abort();
          const res = await r.fetch();
          const json = await res.json();
          json.requests = [
            {
              id: "fake-approval-1",
              ownerUserId: "dev-local-user",
              runId: "fake-run",
              toolCallId: "fake_mail_1",
              actionDigest: "fake-approval-1",
              status: "pending",
              decision: null,
              result: null,
              createdAt: new Date().toISOString(),
              decidedAt: null,
              consumedAt: null,
              completedAt: null,
              action: {
                botId: conversation.agentIds[0],
                toolRef: "gmail/send_email",
                effect: "send",
                scope: "gmail",
                threadId: conversation.threadId,
                toolCallId: "fake_mail_1",
                args: {
                  to: "pricing@northwind.example",
                  subject: "Team plan pricing question",
                },
              },
            },
            ...(json.requests ?? []),
          ];
          return r.fulfill({ response: res, json });
        });
      const page = await ctx.newPage();
      page.on(
        "console",
        (m: Page) => m.type() === "error" && errors.push(m.text()),
      );
      page.on("pageerror", (e: Error) =>
        errors.push(`pageerror: ${e.message}`),
      );
      await page.goto(`${base}/channel/${conversation.id}`);
      const box = page.getByRole("textbox", { name: /message/i }).first();
      await box.waitFor({ state: "visible", timeout: 30000 });
      await page.waitForTimeout(2500);
      await box.click();
      await page.keyboard.type(PROMPT);
      await page
        .getByRole("button", { name: /^(send|queue) message$/i })
        .first()
        .click();
      const deadline = Date.now() + 20000;
      while (!play.played && Date.now() < deadline)
        await page.waitForTimeout(200);
      if (!play.played) throw new Error("the fake run was never joined");
      if (state === "approval")
        await page
          .locator('section[aria-label="Waiting for your approval"]')
          .first()
          .waitFor({ state: "visible", timeout: 20000 });
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(out, file) });
      report.push({ state, vp, theme, file, status: "ok", errors });
      console.log(
        `ok   ${file}${errors.length ? ` (${errors.length} console errors)` : ""}`,
      );
    } catch (e) {
      report.push({ state, vp, theme, file, status: `failed: ${e}`, errors });
      console.log(`FAIL ${file}: ${String(e).split("\n")[0]}`);
    } finally {
      await ctx.close();
    }
  });
} finally {
  await browser.close();
}
await Bun.write(join(out, "_report.json"), JSON.stringify(report, null, 2));
