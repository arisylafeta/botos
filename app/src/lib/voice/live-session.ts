import type {
  SaveVoiceSessionInput,
  VoiceTranscriptEntry,
} from "@openbot/shared/voice-session";
import { openingOf } from "./cut";
import type {
  ConnectLiveVoiceOptions,
  LiveTranscriptEntry,
  LiveVoiceEvent,
  LiveVoiceSessionHandle,
} from "./live";
import { applyLiveTurnEvent } from "./live-turns";
import type { VoiceState } from "./session";

export type VoiceCallSession = {
  getSnapshot: () => VoiceState;
  subscribe: (listener: () => void) => () => void;
  start: () => Promise<void>;
  end: () => void;
  mute: () => void;
};

export type ConnectLiveVoiceFn = (
  options: ConnectLiveVoiceOptions,
) => Promise<LiveVoiceSessionHandle>;

const MAX_TRANSCRIPT_ENTRIES = 300;
const CONNECT_TIMEOUT_MS = 30_000;
const MAX_CALL_SECONDS = 15 * 60;

const idle: VoiceState = {
  phase: "idle",
  muted: false,
  listening: false,
  speaking: false,
  working: false,
  seconds: 0,
  transcript: "",
  reply: "",
  threadSyncVersion: 0,
};

/**
 * Adapts `connectLiveVoice` (`gpt-live-1.2` by default) to the `VoiceState` / session interface
 * consumed by the native chat `VoiceCallWidget`.
 */
export class LiveVoiceWidgetSession implements VoiceCallSession {
  private state: VoiceState = idle;
  private listeners = new Set<() => void>();
  private generation = 0;
  private handle?: LiveVoiceSessionHandle;
  private abort?: AbortController;
  private timer?: ReturnType<typeof setInterval>;
  private deadline?: ReturnType<typeof setTimeout>;
  private entries = new Map<number, LiveTranscriptEntry>();
  private call?: {
    id: string;
    startedAt: string;
    anchorMessageId: string | null;
  };

  constructor(
    private deps: {
      channelId: string;
      botId: string;
      connect: ConnectLiveVoiceFn;
      anchorMessageId?(): string | null;
      onEnd?(call: SaveVoiceSessionInput): void;
    },
  ) {}

  getSnapshot = (): VoiceState => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update(patch: Partial<VoiceState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private collectTranscript(): VoiceTranscriptEntry[] {
    return [...this.entries.values()]
      .sort((a, b) => a.seq - b.seq)
      .map((entry) => ({
        id: `live-${entry.seq}`,
        role: entry.role,
        text: entry.text.trim(),
      }))
      .filter((entry) => entry.text.length > 0)
      .slice(-MAX_TRANSCRIPT_ENTRIES);
  }

  end = () => {
    const call = this.call;
    this.call = undefined;
    const transcript = this.collectTranscript();
    this.entries.clear();
    this.generation++;
    clearInterval(this.timer);
    this.timer = undefined;
    clearTimeout(this.deadline);
    this.deadline = undefined;
    this.abort?.abort();
    this.abort = undefined;
    this.handle?.close();
    this.handle = undefined;
    // Monotonic across calls, so a chat that remembers the last version it read never misses one.
    this.state = { ...idle, threadSyncVersion: this.state.threadSyncVersion };
    this.update({});
    if (call && transcript.length > 0) {
      this.deps.onEnd?.({
        ...call,
        channelId: this.deps.channelId,
        endedAt: new Date().toISOString(),
        transcript,
      });
    }
  };

  private fail(message: string) {
    this.end();
    this.update({ phase: "error", error: message });
  }

  start = async () => {
    if (this.state.phase === "connecting" || this.state.phase === "connected") {
      return;
    }
    this.end();
    const generation = this.generation;
    const current = () => generation === this.generation;
    const abort = new AbortController();
    this.abort = abort;
    this.update({ phase: "connecting" });
    this.deadline = setTimeout(() => {
      if (current()) {
        this.fail(
          "The call took too long to connect. Check microphone permission and try again.",
        );
      }
    }, CONNECT_TIMEOUT_MS);

    try {
      const handle = await this.deps.connect({
        botId: this.deps.botId,
        signal: abort.signal,
        onEvent: (event) => {
          if (current()) this.handleEvent(event);
        },
        onOutput: (output) => {
          if (current()) this.update({ output });
        },
        onError: (error) => {
          if (current()) {
            this.fail(error.message || "The voice connection was lost.");
          }
        },
      });
      if (!current()) {
        handle.close();
        return;
      }
      clearTimeout(this.deadline);
      this.deadline = undefined;
      this.handle = handle;
      this.entries.clear();
      this.call = {
        id: handle.callId || crypto.randomUUID(),
        startedAt: new Date().toISOString(),
        anchorMessageId: this.deps.anchorMessageId?.() ?? null,
      };
      this.update({
        phase: "connected",
        listening: true,
        speaking: false,
        working: false,
        stream: handle.stream,
      });
      const started = Date.now();
      this.timer = setInterval(() => {
        if (!current()) return;
        const seconds = Math.floor((Date.now() - started) / 1000);
        if (seconds >= MAX_CALL_SECONDS) {
          this.fail(
            "This call reached its 15-minute limit. You can start a new call.",
          );
          return;
        }
        this.update({ seconds });
      }, 1000);
    } catch (error) {
      if (!current() || abort.signal.aborted) return;
      this.fail(
        error instanceof Error
          ? error.message
          : "Could not start the voice call.",
      );
    }
  };

  retry = () => this.start();

  setMuted = (muted: boolean) => {
    if (!this.handle) return;
    try {
      this.handle.mute(muted);
      this.update({
        muted,
        listening: muted ? false : !this.state.speaking && !this.state.working,
      });
    } catch {
      this.fail("The microphone could not be changed. Please call again.");
    }
  };

  mute = () => {
    this.setMuted(!this.state.muted);
  };

  toggleMute = () => {
    this.mute();
  };

  private handleEvent(event: LiveVoiceEvent) {
    const turns = this.state.liveTurns ?? [];
    const liveTurns = applyLiveTurnEvent(turns, event);
    if (liveTurns !== turns) this.update({ liveTurns });
    switch (event.kind) {
      case "thread_persisted": {
        this.update({
          threadSyncVersion: (this.state.threadSyncVersion ?? 0) + 1,
        });
        return;
      }
      case "transcript": {
        this.entries.set(event.entry.seq, event.entry);
        if (event.entry.role === "user") {
          this.update({ transcript: openingOf(event.entry.text, 4000) });
        } else {
          this.update({ reply: openingOf(event.entry.text, 4000) });
        }
        return;
      }
      case "commentary": {
        this.update({
          reply: openingOf(event.text, 4000),
          speaking: !event.final ? true : this.state.speaking,
          working: !event.final ? false : this.state.working,
        });
        return;
      }
      case "tool": {
        this.update({ working: true, listening: false });
        return;
      }
      case "state": {
        if (event.terminal) {
          if (event.state === "ERROR") {
            this.fail(event.message || "The voice session ended unexpectedly.");
          } else {
            this.end();
          }
          return;
        }
        switch (event.state) {
          case "LISTENING":
          case "INTERRUPTED":
            this.update({
              listening: !this.state.muted,
              speaking: false,
              working: false,
            });
            return;
          case "THINKING":
            this.update({
              listening: false,
              speaking: false,
              working: true,
            });
            return;
          case "PARTIAL":
            this.update({
              listening: false,
              speaking: true,
              working: false,
            });
            return;
          case "IDLE":
            this.update({
              listening: false,
              speaking: false,
              working: false,
            });
            return;
          case "ERROR":
            this.update({
              speaking: false,
              working: false,
              listening: !this.state.muted,
            });
            return;
        }
        return;
      }
    }
  }
}
