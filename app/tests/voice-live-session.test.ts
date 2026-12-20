import { describe, expect, test } from "bun:test";
import type { SaveVoiceSessionInput } from "@openbot/shared/voice-session";
import type {
  ConnectLiveVoiceOptions,
  LiveVoiceEvent,
  LiveVoiceSessionHandle,
} from "../src/lib/voice/live";
import {
  type ConnectLiveVoiceFn,
  LiveVoiceWidgetSession,
} from "../src/lib/voice/live-session";

function setupFixture(options?: {
  failConnectTimes?: number;
  anchorMessageId?: string | null;
}) {
  let remainingFailures = options?.failConnectTimes ?? 0;
  let emitEvent: (event: LiveVoiceEvent) => void = () => {};
  let emitOutput: (stream: MediaStream) => void = () => {};
  let emitError: (error: Error) => void = () => {};
  let connectCount = 0;
  let closedCount = 0;
  let muted = false;
  const connectBotIds: string[] = [];
  const archived: SaveVoiceSessionInput[] = [];
  const micStream = new EventTarget() as MediaStream;
  const botStream = new EventTarget() as MediaStream;

  const connect: ConnectLiveVoiceFn = async (
    connectOpts: ConnectLiveVoiceOptions,
  ): Promise<LiveVoiceSessionHandle> => {
    connectCount++;
    connectBotIds.push(connectOpts.botId);
    if (remainingFailures > 0) {
      remainingFailures--;
      throw new Error("Microphone permission denied.");
    }
    emitEvent = connectOpts.onEvent;
    emitOutput = connectOpts.onOutput ?? (() => {});
    emitError = connectOpts.onError ?? (() => {});
    return {
      callId: `live-call-${connectCount}`,
      stream: micStream,
      mute: (nextMuted: boolean) => {
        muted = nextMuted;
      },
      close: () => {
        closedCount++;
      },
    };
  };

  const session = new LiveVoiceWidgetSession({
    channelId: "channel-42",
    botId: "bot-7",
    connect,
    anchorMessageId: () => options?.anchorMessageId ?? "msg-99",
    onEnd: (call) => {
      archived.push(call);
    },
  });

  return {
    session,
    micStream,
    botStream,
    archived,
    connectBotIds,
    emit: (event: LiveVoiceEvent) => emitEvent(event),
    emitOutput: () => emitOutput(botStream),
    emitError: (message: string) => emitError(new Error(message)),
    connectCount: () => connectCount,
    closedCount: () => closedCount,
    muted: () => muted,
  };
}

describe("LiveVoiceWidgetSession", () => {
  test("transitions idle -> connecting -> connected -> end and wires audio streams", async () => {
    const pending = Promise.withResolvers<LiveVoiceSessionHandle>();
    let closed = 0;
    const micStream = new EventTarget() as MediaStream;
    const outputStream = new EventTarget() as MediaStream;
    let onOutput: ((stream: MediaStream) => void) | undefined;
    const phases: string[] = [];

    const session = new LiveVoiceWidgetSession({
      channelId: "ch-1",
      botId: "bot-1",
      connect: async (opts) => {
        onOutput = opts.onOutput;
        return pending.promise;
      },
    });
    const unsubscribe = session.subscribe(() => {
      phases.push(session.getSnapshot().phase);
    });

    expect(session.getSnapshot().phase).toBe("idle");
    const startPromise = session.start();
    expect(session.getSnapshot().phase).toBe("connecting");

    pending.resolve({
      callId: "call-1",
      stream: micStream,
      mute: () => {},
      close: () => {
        closed++;
      },
    });
    await startPromise;

    expect(session.getSnapshot()).toMatchObject({
      phase: "connected",
      listening: true,
      speaking: false,
      working: false,
      muted: false,
      stream: micStream,
    });

    onOutput?.(outputStream);
    expect(session.getSnapshot().output).toBe(outputStream);

    session.end();
    unsubscribe();
    expect(session.getSnapshot().phase).toBe("idle");
    expect(closed).toBe(1);
    expect(phases).toEqual([
      "idle",
      "connecting",
      "connected",
      "connected",
      "idle",
    ]);
  });

  test("streams the live turn into liveTurns while connected and clears it when the call ends", async () => {
    const fixture = setupFixture();
    await fixture.session.start();
    expect(fixture.session.getSnapshot().liveTurns).toBeUndefined();

    let notified = 0;
    const unsubscribe = fixture.session.subscribe(() => notified++);
    // Small talk feeds the call widget, never the chat.
    fixture.emit({
      kind: "transcript",
      entry: { seq: 0, role: "assistant", text: "Hey, what's up?" },
    });
    fixture.emit({
      kind: "transcript",
      entry: { seq: 1, role: "user", text: "Find flights" },
    });
    expect(fixture.session.getSnapshot()).toMatchObject({
      transcript: "Find flights",
      reply: "Hey, what's up?",
    });
    expect(fixture.session.getSnapshot().liveTurns).toBeUndefined();
    fixture.emit({
      kind: "delegation_start",
      delegationId: "del-1",
      userText: "Find flights",
    });
    fixture.emit({
      kind: "tool",
      toolName: "web_search",
      delegationId: "del-1",
    });
    expect(fixture.session.getSnapshot().liveTurns).toMatchObject([
      {
        userText: "Find flights",
        phase: "THINKING",
        activity: "Using web search…",
      },
    ]);

    fixture.emit({
      kind: "brain_delta",
      delegationId: "del-1",
      delta: "Two options.",
    });
    expect(fixture.session.getSnapshot().liveTurns?.[0]).toMatchObject({
      phase: "PARTIAL",
      text: "Two options.",
    });

    // An event that changes no turn does not notify for liveTurns.
    const before = notified;
    fixture.emit({ kind: "thinking", delegationId: "stale" });
    expect(notified).toBe(before);
    unsubscribe();

    fixture.session.end();
    expect(fixture.session.getSnapshot().liveTurns).toBeUndefined();
    expect(fixture.archived).toHaveLength(1);
  });

  test("counts thread_persisted into a monotonic threadSyncVersion", async () => {
    const fixture = setupFixture();
    expect(fixture.session.getSnapshot().threadSyncVersion).toBe(0);
    await fixture.session.start();
    expect(fixture.session.getSnapshot().threadSyncVersion).toBe(0);

    let notified = 0;
    const unsubscribe = fixture.session.subscribe(() => notified++);
    fixture.emit({
      kind: "delegation_start",
      delegationId: "del-1",
      userText: "Show my pipeline",
    });
    const turnsBefore = fixture.session.getSnapshot().liveTurns;
    const before = notified;
    fixture.emit({
      kind: "thread_persisted",
      delegationId: "del-1",
      generation: 1,
    });
    expect(notified).toBe(before + 1);
    expect(fixture.session.getSnapshot().threadSyncVersion).toBe(1);
    // The live turn itself is untouched: the stored message replaces it via visibleLiveTurns.
    expect(fixture.session.getSnapshot().liveTurns).toBe(turnsBefore);

    fixture.emit({
      kind: "thread_persisted",
      delegationId: "del-2",
      generation: 2,
    });
    expect(fixture.session.getSnapshot().threadSyncVersion).toBe(2);
    unsubscribe();

    // Ending the call keeps the count, so a later call's first sync is still a change.
    fixture.session.end();
    expect(fixture.session.getSnapshot()).toMatchObject({
      phase: "idle",
      threadSyncVersion: 2,
    });
    await fixture.session.start();
    fixture.emit({
      kind: "thread_persisted",
      delegationId: "del-3",
      generation: 1,
    });
    expect(fixture.session.getSnapshot().threadSyncVersion).toBe(3);
    fixture.session.end();
  });

  test("maps live voice states, commentary, and tool events", async () => {
    const fixture = setupFixture();
    try {
      await fixture.session.start();
      expect(fixture.connectBotIds).toEqual(["bot-7"]);

      fixture.emit({ kind: "state", state: "THINKING" });
      expect(fixture.session.getSnapshot()).toMatchObject({
        phase: "connected",
        working: true,
        listening: false,
        speaking: false,
      });

      fixture.emit({
        kind: "tool",
        toolName: "web_search",
        delegationId: "del-1",
      });
      expect(fixture.session.getSnapshot().working).toBe(true);

      fixture.emit({
        kind: "commentary",
        text: "Checking the calendar now",
        final: false,
        delegationId: "del-1",
      });
      expect(fixture.session.getSnapshot()).toMatchObject({
        speaking: true,
        working: false,
        reply: "Checking the calendar now",
      });

      fixture.emit({ kind: "state", state: "PARTIAL" });
      expect(fixture.session.getSnapshot()).toMatchObject({
        speaking: true,
        listening: false,
        working: false,
      });

      fixture.emit({ kind: "state", state: "INTERRUPTED" });
      expect(fixture.session.getSnapshot()).toMatchObject({
        speaking: false,
        listening: true,
        working: false,
      });

      fixture.emit({ kind: "state", state: "LISTENING" });
      expect(fixture.session.getSnapshot()).toMatchObject({
        speaking: false,
        listening: true,
        working: false,
      });
    } finally {
      fixture.session.end();
    }
  });

  test("toggles mute cleanly without ending the call", async () => {
    const fixture = setupFixture();
    try {
      await fixture.session.start();
      fixture.session.mute();
      expect(fixture.muted()).toBe(true);
      expect(fixture.session.getSnapshot()).toMatchObject({
        phase: "connected",
        muted: true,
        listening: false,
      });

      // Bot state updates while muted keep listening false.
      fixture.emit({ kind: "state", state: "LISTENING" });
      expect(fixture.session.getSnapshot().listening).toBe(false);

      fixture.session.setMuted(false);
      expect(fixture.muted()).toBe(false);
      expect(fixture.session.getSnapshot()).toMatchObject({
        phase: "connected",
        muted: false,
        listening: true,
      });
      expect(fixture.closedCount()).toBe(0);
    } finally {
      fixture.session.end();
    }
  });

  test("captures live transcripts by seq and archives them on end", async () => {
    const fixture = setupFixture({ anchorMessageId: "anchor-1" });
    await fixture.session.start();

    fixture.emit({
      kind: "transcript",
      entry: { seq: 1, role: "user", text: "Hello there" },
    });
    fixture.emit({
      kind: "transcript",
      entry: { seq: 2, role: "assistant", text: "Hi! How can I" },
    });
    fixture.emit({
      kind: "transcript",
      entry: { seq: 2, role: "assistant", text: "Hi! How can I help today?" },
    });

    expect(fixture.session.getSnapshot()).toMatchObject({
      transcript: "Hello there",
      reply: "Hi! How can I help today?",
    });

    fixture.session.end();
    expect(fixture.archived).toHaveLength(1);
    expect(fixture.archived[0]).toMatchObject({
      id: "live-call-1",
      channelId: "channel-42",
      anchorMessageId: "anchor-1",
      transcript: [
        { id: "live-1", role: "user", text: "Hello there" },
        { id: "live-2", role: "assistant", text: "Hi! How can I help today?" },
      ],
    });
  });

  test("skips archive save when ended with no transcript entries", async () => {
    const fixture = setupFixture();
    await fixture.session.start();
    fixture.session.end();
    expect(fixture.archived).toHaveLength(0);
  });

  test("handles connect failure, terminal ERROR, non-terminal ERROR, and retry recovery", async () => {
    const fixture = setupFixture({ failConnectTimes: 1 });
    try {
      await fixture.session.start();
      expect(fixture.session.getSnapshot()).toMatchObject({
        phase: "error",
        error: "Microphone permission denied.",
      });

      // Retry recovers into a connected session.
      await fixture.session.retry();
      expect(fixture.session.getSnapshot().phase).toBe("connected");
      expect(fixture.connectCount()).toBe(2);

      // Non-terminal ERROR keeps the session connected.
      fixture.emit({
        kind: "state",
        state: "ERROR",
        message: "Transient tool timeout",
        terminal: false,
      });
      expect(fixture.session.getSnapshot().phase).toBe("connected");

      // Terminal ERROR moves to error phase and closes handle.
      fixture.emit({
        kind: "state",
        state: "ERROR",
        message: "Upstream voice provider disconnected.",
        terminal: true,
      });
      expect(fixture.session.getSnapshot()).toMatchObject({
        phase: "error",
        error: "Upstream voice provider disconnected.",
      });
      expect(fixture.closedCount()).toBe(1);

      // Retry works again after terminal ERROR.
      await fixture.session.retry();
      expect(fixture.session.getSnapshot().phase).toBe("connected");
      expect(fixture.connectCount()).toBe(3);
    } finally {
      fixture.session.end();
    }
  });
});
