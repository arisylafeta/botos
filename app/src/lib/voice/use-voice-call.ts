import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { queryClient } from "@/query-client";
import { saveVoiceSession } from "./archive";
import { voiceSupported } from "./connection";
import { connectLiveVoice, fetchLiveVoiceConfig } from "./live";
import { LiveVoiceWidgetSession, type VoiceCallSession } from "./live-session";
import { voiceCallOwner } from "./outbox";
import type { VoiceState } from "./session";

const INERT_VOICE_STATE: VoiceState = {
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

const noop = () => {};

const INERT_VOICE_SESSION: VoiceCallSession = {
  getSnapshot: () => INERT_VOICE_STATE,
  subscribe: () => noop,
  start: async () => {},
  end: noop,
  mute: noop,
};

export function useVoiceCall(options: {
  channelId: string;
  botId?: string;
  disabled: boolean;
  askAgent(request: string, signal: AbortSignal): Promise<string>;
  context(): string | Promise<string>;
  anchorMessageId(): string | null;
}) {
  const callbacks = useRef(options);
  const ownerId = useRef(voiceCallOwner());
  callbacks.current = options;
  const { data: liveConfig } = useQuery(
    {
      queryKey: ["voice", "live", "config"] as const,
      queryFn: ({ signal }) => fetchLiveVoiceConfig(signal),
      staleTime: 30_000,
    },
    queryClient,
  );
  const liveBotId = liveConfig?.enabled === true ? options.botId : undefined;
  const available = Boolean(liveBotId);

  const session: VoiceCallSession = useMemo(() => {
    if (!liveBotId) return INERT_VOICE_SESSION;
    return new LiveVoiceWidgetSession({
      channelId: options.channelId,
      botId: liveBotId,
      connect: connectLiveVoice,
      anchorMessageId: () => callbacks.current.anchorMessageId(),
      onEnd: (call) => saveVoiceSession(call, ownerId.current),
    });
  }, [options.channelId, liveBotId]);

  const state = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  const [minimized, setMinimized] = useState(false);
  useEffect(() => {
    if (options.disabled || !available) session.end();
    window.addEventListener("pagehide", session.end);
    return () => {
      window.removeEventListener("pagehide", session.end);
      session.end();
    };
  }, [options.disabled, available, session]);
  const active = state.phase === "connecting" || state.phase === "connected";
  return {
    session,
    state,
    minimized,
    setMinimized,
    active,
    available,
    supported: voiceSupported(),
    open() {
      setMinimized(false);
      if (!active) void session.start();
    },
  };
}
