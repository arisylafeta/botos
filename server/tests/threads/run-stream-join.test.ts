import { afterAll, beforeAll, expect, test } from "bun:test";
import { AG_UI_EVENT } from "../../src/threads/phoenix";
import { auth, boot, frameQueue, type PhoenixFrame } from "./harness";

/**
 * A browser joining a run's stream hears that run, never the thread's earlier runs.
 *
 * What happened (thread 55569917, 20 Dec): a live call stored three voice exchanges in the 1-on-1
 * thread (`appendCompletedExchange`), each a whole run ending in RUN_FINISHED. The person then typed
 * in the same chat. The run went fine on the server, ending on a `showBarChart` call for the browser
 * to draw, but the browser never drew it, never answered it, and never ran again: no
 * TOOL_CALL_RESULT, no follow-up run, nothing on screen. Twice.
 *
 * Why. CopilotKit's `IntelligenceAgent` joins `thread:{id}` for a run with
 * `{ stream_mode: "run", run_id }` and ends that run at the first RUN_FINISHED it hears
 * (`createThreadNotifications`, `completeOnRunFinished` in run mode). The join replayed the WHOLE
 * thread, oldest first, so the first RUN_FINISHED the browser heard was an earlier run's: its run
 * was over before the live one's events arrived, and the browser tool call was never seen.
 */

let lite: Awaited<ReturnType<typeof boot>>;

beforeAll(async () => {
  lite = await boot("runjoin");
});

afterAll(async () => {
  await lite?.close();
});

function connect(url: string, protocols?: string[]): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, protocols);
    const timer = setTimeout(
      () => reject(new Error(`timed out ${url}`)),
      3_000,
    );
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve(ws);
      },
      { once: true },
    );
    ws.addEventListener("error", () => reject(new Error("socket failed")), {
      once: true,
    });
  });
}

function phoenixToken(apiKey: string): string {
  return `base64url.bearer.phx.${Buffer.from(apiKey).toString("base64").replace(/=/g, "")}`;
}

type Payload = { type?: string; runId?: string; toolCallName?: string };

/** The AG-UI events a socket hears on `topic`, until `done` says the stream is over. */
async function heardUntil(
  queue: ReturnType<typeof frameQueue>,
  topic: string,
  done: (event: Payload) => boolean,
): Promise<Payload[]> {
  const heard: Payload[] = [];
  for (;;) {
    const frame: PhoenixFrame = await queue.next(3_000);
    if (frame[2] !== topic || frame[3] !== AG_UI_EVENT) continue;
    const event = frame[4] as Payload;
    heard.push(event);
    if (done(event)) return heard;
  }
}

test("a run's join after a stored voice exchange hears the live run, not the earlier RUN_FINISHED", async () => {
  const threadId = `thread-${crypto.randomUUID()}`;
  const topic = `thread:${threadId}`;
  const headers = auth(lite.apiKey);

  // The live call's exchange, stored as its own run in the 1-on-1 thread.
  await lite.store.appendCompletedExchange({
    threadId,
    userId: "person",
    agentId: "bot",
    userText: "Chart the voice models by price",
    assistantText: "Here's the chart.",
    toolCalls: [
      {
        toolCallId: "call-voice-chart",
        toolCallName: "showBarChart",
        argsJson: JSON.stringify({ title: "Price", points: [] }),
        result: "The bar chart is saved in this conversation.",
      },
    ],
  });

  // The typed message's run: the lock hands the browser its join token.
  const runId = `run-${crypto.randomUUID()}`;
  const locked = await fetch(`${lite.url}/api/threads/${threadId}/lock`, {
    method: "POST",
    headers,
    body: JSON.stringify({ runId, userId: "person", agentId: "bot" }),
  });
  expect(locked.status).toBe(200);
  const { joinToken } = (await locked.json()) as { joinToken: string };

  const runner = await connect(`${lite.wsUrl}/runner/websocket?vsn=2.0.0`, [
    "phoenix",
    phoenixToken(lite.apiKey),
  ]);
  const runnerQueue = frameQueue(runner);
  runner.send(
    JSON.stringify([
      "1",
      "1",
      `ingestion:${runId}`,
      "phx_join",
      { thread_id: threadId, run_id: runId },
    ]),
  );
  expect((await runnerQueue.next())[4]).toMatchObject({ status: "ok" });

  // The browser joins as `IntelligenceAgent.createThreadChannelParams` does for a run.
  const browser = await connect(
    `${lite.wsUrl}/client/websocket?vsn=2.0.0&join_token=${joinToken}`,
  );
  const browserQueue = frameQueue(browser);
  browser.send(
    JSON.stringify([
      "2",
      "2",
      topic,
      "phx_join",
      { stream_mode: "run", run_id: runId },
    ]),
  );
  expect((await browserQueue.next())[4]).toMatchObject({ status: "ok" });

  // The run, as the server's Pi agent streamed it: ending on a call for the browser to draw.
  const at = (seq: number) => ({
    threadId,
    runId,
    metadata: { cpki_event_id: `${runId}-${seq}`, cpki_event_seq: seq },
  });
  const events = [
    { type: "RUN_STARTED", ...at(1) },
    {
      type: "TOOL_CALL_START",
      toolCallId: "call-chat-chart",
      toolCallName: "showBarChart",
      parentMessageId: "msg-chat",
      ...at(2),
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: "call-chat-chart",
      delta: '{"title":"Price","points":[]}',
      ...at(3),
    },
    { type: "TOOL_CALL_END", toolCallId: "call-chat-chart", ...at(4) },
    { type: "RUN_FINISHED", ...at(5) },
  ];
  runner.send(
    JSON.stringify(["1", "2", `ingestion:${runId}`, "events", { events }]),
  );

  // What the browser hears up to the first RUN_FINISHED: all the run it will ever see.
  const heard = await heardUntil(
    browserQueue,
    topic,
    (event) => event.type === "RUN_FINISHED",
  );
  expect(heard.every((event) => event.runId === runId)).toBe(true);
  expect(heard.map((event) => event.type)).toEqual([
    "RUN_STARTED",
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
    "RUN_FINISHED",
  ]);
  expect(heard[1]?.toolCallName).toBe("showBarChart");

  // Opening the conversation (`connect`) still replays the whole thread, the voice exchange included.
  const connected = await fetch(`${lite.url}/api/threads/${threadId}/connect`, {
    method: "POST",
    headers,
    body: JSON.stringify({ userId: "person", agentId: "bot" }),
  });
  const replayToken = (await connected.json()) as { joinToken: string };
  const reader = await connect(
    `${lite.wsUrl}/client/websocket?vsn=2.0.0&join_token=${replayToken.joinToken}`,
  );
  const readerQueue = frameQueue(reader);
  reader.send(
    JSON.stringify([
      "3",
      "3",
      topic,
      "phx_join",
      { stream_mode: "connect", last_seen_event_id: null },
    ]),
  );
  expect((await readerQueue.next())[4]).toMatchObject({ status: "ok" });
  const finishes: string[] = [];
  await heardUntil(readerQueue, topic, (event) => {
    if (event.type === "RUN_FINISHED" && event.runId)
      finishes.push(event.runId);
    return event.type === "RUN_FINISHED" && event.runId === runId;
  });
  expect(finishes).toHaveLength(2);
  expect(finishes[1]).toBe(runId);

  for (const ws of [runner, browser, reader]) ws.close();
});
