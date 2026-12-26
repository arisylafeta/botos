import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  dictationLanguages,
  LiveDictation,
  liveDictationSource,
} from "@/lib/dictation/live";
import {
  recordingSupported,
  startRecording,
  transcribeRecording,
} from "@/lib/dictation/recording";
import {
  type DictationIntent,
  DictationSession,
} from "@/lib/dictation/session";
import { queryClient } from "@/query-client";

/**
 * How this composer dictates:
 * - `recording`: OpenBot has a transcription provider. The composer records, then the server
 *   transcribes. This wins whenever a provider is configured.
 * - `live`: no provider, but this computer or browser recognises speech. Words stream into the box.
 * - null: neither, and there is no microphone button.
 */
export type DictationMode = "recording" | "live" | null;

type ActiveDictationOwner = {
  cancel: () => void;
};

/**
 * Only one dictation surface may own the microphone at a time across the app
 * (e.g. HomeComposer + multiple ActionCards mounted together on /board).
 * Starting a new session preempts and cleanly cancels the previous owner without dispatching.
 */
let activeDictationOwner: ActiveDictationOwner | null = null;

export function useDictation(
  handlers: {
    onTranscript: (text: string, intent: DictationIntent) => void;
    onLiveStart: () => void;
    onLiveText: (text: string) => void;
    /** Called when another surface takes over the microphone and preempts this one. */
    onPreempt?: () => void;
  },
  disabled: boolean,
) {
  const { data, isError } = useQuery(
    { ...deploymentCapabilitiesQueryOptions(), enabled: !disabled },
    queryClient,
  );
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const [source] = useState(() => liveDictationSource());
  const [{ session, live, owner }] = useState(() => {
    const recSession = new DictationSession({
      record: startRecording,
      transcribe: transcribeRecording,
      onTranscript: (text, intent) =>
        handlersRef.current.onTranscript(text, intent),
    });
    const liveSession = new LiveDictation({
      source: () => source,
      languages: () =>
        typeof navigator === "undefined"
          ? dictationLanguages(undefined)
          : dictationLanguages(navigator.language, navigator.languages ?? []),
      onStart: () => handlersRef.current.onLiveStart(),
      onText: (text) => handlersRef.current.onLiveText(text),
    });

    const dictationOwner: ActiveDictationOwner = {
      cancel: () => {
        const recPhase = recSession.getSnapshot().phase;
        const livePhase = liveSession.getSnapshot().phase;
        const holdingRecMic =
          recPhase === "requesting" || recPhase === "recording";
        const holdingLiveMic =
          livePhase === "preparing" ||
          livePhase === "listening" ||
          livePhase === "stopping";
        if (!holdingRecMic && !holdingLiveMic) return;
        handlersRef.current.onPreempt?.();
        if (holdingRecMic) recSession.cancel();
        if (holdingLiveMic) liveSession.release();
      },
    };

    const claimOwner = () => {
      if (activeDictationOwner && activeDictationOwner !== dictationOwner) {
        const previous = activeDictationOwner;
        activeDictationOwner = dictationOwner;
        previous.cancel();
      } else {
        activeDictationOwner = dictationOwner;
      }
    };

    let starting = false;
    const rawRecStart = recSession.start;
    recSession.start = async () => {
      claimOwner();
      starting = true;
      try {
        await rawRecStart();
      } finally {
        starting = false;
      }
    };
    const rawRecCancel = recSession.cancel;
    recSession.cancel = () => {
      rawRecCancel();
      if (
        !starting &&
        activeDictationOwner === dictationOwner &&
        !liveSession.active
      ) {
        activeDictationOwner = null;
      }
    };

    const rawLiveStart = liveSession.start;
    liveSession.start = async () => {
      claimOwner();
      starting = true;
      try {
        await rawLiveStart();
      } finally {
        starting = false;
      }
    };
    const rawLiveRelease = liveSession.release;
    liveSession.release = () => {
      rawLiveRelease();
      if (
        !starting &&
        activeDictationOwner === dictationOwner &&
        recSession.getSnapshot().phase === "idle"
      ) {
        activeDictationOwner = null;
      }
    };

    return { session: recSession, live: liveSession, owner: dictationOwner };
  });
  const state = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  const liveState = useSyncExternalStore(
    live.subscribe,
    live.getSnapshot,
    live.getSnapshot,
  );
  const mode: DictationMode =
    data?.transcription === true
      ? "recording"
      : (data || isError) && source
        ? "live"
        : null;
  useEffect(() => {
    if (disabled || mode !== "recording") session.cancel();
    if (disabled || mode !== "live") live.release();
    return () => {
      session.cancel();
      live.release();
      if (activeDictationOwner === owner) {
        activeDictationOwner = null;
      }
    };
  }, [disabled, mode, session, live, owner]);
  return {
    mode,
    session,
    state,
    available: mode !== null,
    supported: mode === "live" || recordingSupported(),
    /** A recording is under way and has the composer's place: the box is hidden. */
    busy: state.phase !== "idle",
    live: {
      session: live,
      state: liveState,
      /** Listening, about to, or finishing: Enter stops it, and nothing sends. */
      active:
        liveState.phase === "preparing" ||
        liveState.phase === "listening" ||
        liveState.phase === "stopping",
    },
  };
}
