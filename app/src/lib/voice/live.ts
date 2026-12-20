import { tryClient } from "@/lib/client";

export type LiveVoiceState =
  | "IDLE"
  | "LISTENING"
  | "THINKING"
  | "PARTIAL"
  | "INTERRUPTED"
  | "ERROR";

export type LiveTranscriptEntry = {
  seq: number;
  role: "user" | "assistant";
  text: string;
};

export type LiveVoiceEvent =
  | {
      kind: "state";
      state: LiveVoiceState;
      message?: string;
      terminal?: boolean;
    }
  | {
      kind: "commentary";
      text: string;
      final: boolean;
      delegationId: string;
    }
  | {
      kind: "tool";
      toolName: string;
      delegationId: string;
    }
  | {
      kind: "transcript";
      entry: LiveTranscriptEntry;
    }
  | {
      kind: "delegation_start";
      delegationId: string;
      userText: string;
    }
  | {
      kind: "thinking";
      delegationId: string;
    }
  | {
      kind: "brain_delta";
      delegationId: string;
      delta: string;
    }
  | {
      kind: "tool_end";
      toolName: string;
      delegationId: string;
      error?: boolean;
    }
  | {
      kind: "delegation_done";
      delegationId: string;
      status: "done" | "error";
    }
  /** The delegation's exchange is in the thread now: read it again to show its cards mid-call. */
  | {
      kind: "thread_persisted";
      delegationId: string;
      generation: number;
    };

export type LiveVoiceConfig = {
  enabled: boolean;
  model?: string;
  brainModel?: string;
};

export type ConnectLiveVoiceOptions = {
  botId: string;
  signal?: AbortSignal;
  onEvent: (event: LiveVoiceEvent) => void;
  onMicLevel?: (level: number) => void;
  onOutput?: (stream: MediaStream) => void;
  onError?: (error: Error) => void;
};

export type LiveVoiceSessionHandle = {
  callId: string;
  stream?: MediaStream;
  mute: (muted: boolean) => void;
  close: () => void;
};

const ICE_GATHERING_TIMEOUT_MS = 2_000;

export async function fetchLiveVoiceConfig(
  signal?: AbortSignal,
): Promise<LiveVoiceConfig> {
  const response = await tryClient("/api/voice/live/config", {
    method: "GET",
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    return { enabled: false };
  }
  const data = (await response.json().catch(() => null)) as {
    enabled?: unknown;
    model?: unknown;
    brainModel?: unknown;
  } | null;
  if (data?.enabled !== true) {
    return { enabled: false };
  }
  return {
    enabled: true,
    ...(typeof data.model === "string" ? { model: data.model } : {}),
    ...(typeof data.brainModel === "string"
      ? { brainModel: data.brainModel }
      : {}),
  };
}

async function readErrorMessage(
  response: Response,
  fallback: string,
): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: unknown;
    detail?: unknown;
  } | null;
  if (typeof body?.error === "string" && body.error.trim().length > 0) {
    return body.error;
  }
  if (typeof body?.detail === "string" && body.detail.trim().length > 0) {
    return body.detail;
  }
  return fallback;
}

async function waitForIceGathering(
  peer: RTCPeerConnection,
  signal?: AbortSignal,
): Promise<void> {
  if (peer.iceGatheringState === "complete") return;
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", onStateChange);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const onStateChange = () => {
      if (peer.iceGatheringState === "complete") finish();
    };
    const timer = setTimeout(finish, ICE_GATHERING_TIMEOUT_MS);
    peer.addEventListener("icegatheringstatechange", onStateChange);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

const LIVE_VOICE_STATES = new Set<LiveVoiceState>([
  "IDLE",
  "LISTENING",
  "THINKING",
  "PARTIAL",
  "INTERRUPTED",
  "ERROR",
]);

export function parseSseData(block: string): LiveVoiceEvent | null {
  const dataLines: string[] = [];
  for (const rawLine of block.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith(":")) continue;
    if (rawLine.startsWith("data:")) {
      dataLines.push(rawLine.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  try {
    const parsed = JSON.parse(dataLines.join("\n")) as unknown;
    if (!parsed || typeof parsed !== "object" || !("kind" in parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    switch (record.kind) {
      case "state": {
        if (
          typeof record.state !== "string" ||
          !LIVE_VOICE_STATES.has(record.state as LiveVoiceState)
        ) {
          return null;
        }
        return {
          kind: "state",
          state: record.state as LiveVoiceState,
          ...(typeof record.message === "string"
            ? { message: record.message }
            : {}),
          ...(typeof record.terminal === "boolean"
            ? { terminal: record.terminal }
            : {}),
        };
      }
      case "commentary": {
        if (
          typeof record.text !== "string" ||
          typeof record.final !== "boolean" ||
          typeof record.delegationId !== "string"
        ) {
          return null;
        }
        return {
          kind: "commentary",
          text: record.text,
          final: record.final,
          delegationId: record.delegationId,
        };
      }
      case "tool": {
        if (
          typeof record.toolName !== "string" ||
          !record.toolName.trim() ||
          typeof record.delegationId !== "string"
        ) {
          return null;
        }
        return {
          kind: "tool",
          toolName: record.toolName,
          delegationId: record.delegationId,
        };
      }
      case "transcript": {
        if (!record.entry || typeof record.entry !== "object") {
          return null;
        }
        const entry = record.entry as Record<string, unknown>;
        if (
          typeof entry.seq !== "number" ||
          !Number.isInteger(entry.seq) ||
          entry.seq < 1 ||
          (entry.role !== "user" && entry.role !== "assistant") ||
          typeof entry.text !== "string"
        ) {
          return null;
        }
        return {
          kind: "transcript",
          entry: {
            seq: entry.seq,
            role: entry.role,
            text: entry.text,
          },
        };
      }
      case "delegation_start": {
        if (
          typeof record.delegationId !== "string" ||
          typeof record.userText !== "string"
        ) {
          return null;
        }
        return {
          kind: "delegation_start",
          delegationId: record.delegationId,
          userText: record.userText,
        };
      }
      case "thinking": {
        if (typeof record.delegationId !== "string") return null;
        return { kind: "thinking", delegationId: record.delegationId };
      }
      case "brain_delta": {
        if (
          typeof record.delegationId !== "string" ||
          typeof record.delta !== "string"
        ) {
          return null;
        }
        return {
          kind: "brain_delta",
          delegationId: record.delegationId,
          delta: record.delta,
        };
      }
      case "tool_end": {
        if (
          typeof record.toolName !== "string" ||
          typeof record.delegationId !== "string"
        ) {
          return null;
        }
        return {
          kind: "tool_end",
          toolName: record.toolName,
          delegationId: record.delegationId,
          ...(record.error === true ? { error: true } : {}),
        };
      }
      case "delegation_done": {
        if (
          typeof record.delegationId !== "string" ||
          (record.status !== "done" && record.status !== "error")
        ) {
          return null;
        }
        return {
          kind: "delegation_done",
          delegationId: record.delegationId,
          status: record.status,
        };
      }
      case "thread_persisted": {
        if (
          typeof record.delegationId !== "string" ||
          typeof record.generation !== "number" ||
          !Number.isInteger(record.generation)
        ) {
          return null;
        }
        return {
          kind: "thread_persisted",
          delegationId: record.delegationId,
          generation: record.generation,
        };
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export async function connectLiveVoice(
  options: ConnectLiveVoiceOptions,
): Promise<LiveVoiceSessionHandle> {
  if (typeof RTCPeerConnection === "undefined") {
    throw new Error("This browser does not support WebRTC voice calls.");
  }
  options.signal?.throwIfAborted();

  let stream: MediaStream | undefined;
  let peer: RTCPeerConnection | undefined;
  let audio: HTMLAudioElement | undefined;
  let audioContext: AudioContext | undefined;
  let meterRaf: number | undefined;
  let muted = false;
  let closed = false;
  let callId: string | undefined;
  let deleteSent = false;
  const sseAbort = new AbortController();

  const sendTeardownDelete = () => {
    if (!callId || deleteSent) return;
    deleteSent = true;
    const targetCallId = callId;
    void tryClient(
      `/api/voice/live/calls/${encodeURIComponent(targetCallId)}`,
      {
        method: "DELETE",
        keepalive: true,
        headers: { "x-openbot-voice": "1" },
      },
    ).catch(() => {});
  };

  const onPageHide = () => {
    sendTeardownDelete();
  };

  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("pagehide", onPageHide);
    options.signal?.removeEventListener("abort", onAbort);
    sseAbort.abort();
    sendTeardownDelete();
    if (meterRaf !== undefined) {
      cancelAnimationFrame(meterRaf);
      meterRaf = undefined;
    }
    if (audioContext) {
      void audioContext.close().catch(() => {});
      audioContext = undefined;
    }
    peer?.close();
    for (const track of stream?.getTracks() ?? []) track.stop();
    if (audio) {
      audio.pause();
      audio.srcObject = null;
    }
    options.onMicLevel?.(0);
  };

  const fail = (message: string) => {
    if (closed) return;
    close();
    options.onError?.(new Error(message));
  };

  const onAbort = () => close();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (closed || options.signal?.aborted) {
      for (const track of stream.getTracks()) track.stop();
      throw new DOMException("Call ended", "AbortError");
    }

    if (options.onMicLevel && typeof AudioContext !== "undefined") {
      try {
        audioContext = new AudioContext();
        const source = audioContext.createMediaStreamSource(stream);
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const samples = new Uint8Array(analyser.fftSize);
        const tick = () => {
          if (closed) return;
          if (muted) {
            options.onMicLevel?.(0);
          } else {
            analyser.getByteTimeDomainData(samples);
            let sumSq = 0;
            for (const sample of samples) {
              const normalized = (sample - 128) / 128;
              sumSq += normalized * normalized;
            }
            const rms = Math.sqrt(sumSq / samples.length);
            options.onMicLevel?.(Math.min(1, rms * 4));
          }
          meterRaf = requestAnimationFrame(tick);
        };
        meterRaf = requestAnimationFrame(tick);
      } catch {
        // Audio meter is purely visual; never block the voice call.
      }
    }

    peer = new RTCPeerConnection();
    audio = new Audio();
    audio.autoplay = true;
    const player = audio;

    peer.ontrack = ({ track, streams }) => {
      if (closed) return;
      const output = streams[0] ?? new MediaStream([track]);
      player.srcObject = output;
      options.onOutput?.(output);
      void player
        .play()
        .catch(() =>
          fail(
            "Audio playback was blocked. Allow sound in your browser, then call again.",
          ),
        );
    };

    peer.onconnectionstatechange = () => {
      if (
        peer?.connectionState === "failed" ||
        peer?.connectionState === "disconnected"
      ) {
        fail("The voice connection was lost. Tap call to reconnect.");
      }
    };

    for (const track of stream.getAudioTracks()) {
      peer.addTrack(track, stream);
      track.onended = () =>
        fail("The microphone disconnected. Check it and call again.");
    }

    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    await waitForIceGathering(peer, options.signal);

    if (closed || options.signal?.aborted) {
      throw new DOMException("Call ended", "AbortError");
    }

    const localSdp = peer.localDescription?.sdp ?? offer.sdp;
    if (!localSdp) {
      throw new Error("Could not prepare audio offer. Please try again.");
    }

    const callResponse = await tryClient("/api/voice/live/calls", {
      method: "POST",
      headers: { "x-openbot-voice": "1" },
      body: { botId: options.botId, sdp: localSdp },
      ...(options.signal ? { signal: options.signal } : {}),
    });

    if (!callResponse.ok) {
      throw new Error(
        await readErrorMessage(
          callResponse,
          "Could not connect the voice call. Please try again.",
        ),
      );
    }

    const answer = (await callResponse.json().catch(() => null)) as {
      transport?: unknown;
      sdp?: unknown;
      callId?: unknown;
    } | null;

    if (
      answer?.transport !== "webrtc" ||
      typeof answer.sdp !== "string" ||
      typeof answer.callId !== "string" ||
      !answer.callId.trim()
    ) {
      throw new Error(
        "The voice service returned an invalid connection. Please try again.",
      );
    }

    callId = answer.callId;
    window.addEventListener("pagehide", onPageHide);

    if (closed || options.signal?.aborted) {
      throw new DOMException("Call ended", "AbortError");
    }

    await peer.setRemoteDescription({ type: "answer", sdp: answer.sdp });

    const activeCallId = callId;
    void (async () => {
      try {
        const eventsResponse = await tryClient(
          `/api/voice/live/events?callId=${encodeURIComponent(activeCallId)}`,
          {
            method: "GET",
            headers: { Accept: "text/event-stream" },
            signal: sseAbort.signal,
          },
        );
        if (!eventsResponse.ok || !eventsResponse.body) {
          if (!closed) {
            fail(
              await readErrorMessage(
                eventsResponse,
                "Lost the live voice event stream.",
              ),
            );
          }
          return;
        }
        const reader = eventsResponse.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
          while (!closed) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() ?? "";
            for (const block of blocks) {
              const event = parseSseData(block);
              if (!event) continue;
              options.onEvent(event);
              if (event.kind === "state" && event.terminal) {
                close();
                return;
              }
            }
          }
          if (!closed && !sseAbort.signal.aborted) {
            fail("The live voice stream ended unexpectedly.");
          }
        } finally {
          reader.releaseLock();
        }
      } catch (err) {
        if (closed || sseAbort.signal.aborted) return;
        fail(
          err instanceof Error
            ? err.message
            : "The live voice stream ended unexpectedly.",
        );
      }
    })();

    const microphone = stream;
    return {
      callId: activeCallId,
      stream: microphone,
      mute(nextMuted: boolean) {
        muted = nextMuted;
        for (const track of microphone.getAudioTracks()) {
          track.enabled = !nextMuted;
        }
        if (nextMuted) options.onMicLevel?.(0);
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
