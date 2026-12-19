import {
  IconArrowLeft,
  IconChevronDown,
  IconLayoutSidebarRight,
  IconLoader2,
  IconMicrophone,
  IconMicrophoneOff,
  IconPhone,
  IconPhoneOff,
  IconPresentationOff,
  IconRotateClockwise,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  type AgentStatus,
  avatarFromSeed,
  BotAvatar,
  type ExpressionId,
  type StateId,
} from "botos-avatars";
import { useReducedMotion } from "motion/react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { GlassIconButton, Pill, type PillTone } from "@/components/liquid";
import { useThemeKey } from "@/components/states/use-theme-key";
import { StageCanvas } from "@/components/voice/stage-canvas";
import {
  type StageActivityEntry,
  StageSidebar,
} from "@/components/voice/stage-sidebar";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { cn } from "@/lib/utils";
import {
  connectLiveVoice,
  fetchLiveVoiceConfig,
  type LiveTranscriptEntry,
  type LiveVisualArtifact,
  type LiveVoiceEvent,
  type LiveVoiceSessionHandle,
  type LiveVoiceState,
} from "@/lib/voice/live";

export const Route = createFileRoute("/_authed/lab")({
  component: LabVoicePage,
});

const PARTIAL_BEAT_MS = 600;
const INTERRUPTED_WIDE_MS = 400;
const INTERRUPTED_PILL_MS = 600;
const ERROR_ALERT_MS = 1_200;
const MAX_STAGE_HISTORY = 24;
const MAX_ACTIVITY_ENTRIES = 40;

function formatBrainLabel(brainModel: string | undefined): string {
  if (!brainModel) return "Gemini / Neon";
  const parts = brainModel.split("/");
  const short = parts[parts.length - 1] ?? brainModel;
  return short.length > 26 ? `${short.slice(0, 25)}…` : short;
}

function formatToolLabel(toolName: string): string {
  return `Ran ${toolName.replace(/_/g, " ")}`;
}

type AvatarPresentation = {
  agentStatus?: AgentStatus;
  state?: StateId;
  expression?: ExpressionId;
  follow?: boolean;
  playing?: boolean;
};

type LabStageLayoutProps = {
  /** Reserved for Phase 2B's horizontal scrollable peer-bot preview strip. */
  peerStrip?: ReactNode;
};

function LabVoicePage({ peerStrip }: LabStageLayoutProps = {}) {
  const navigate = useNavigate();
  const theme = useThemeKey();
  const reducedMotion = useReducedMotion();

  const { data: bots = [], isLoading: botsLoading } = useQuery(
    agentListQueryOptions(),
  );
  const { data: liveConfig } = useQuery({
    queryKey: ["voice", "live", "config"] as const,
    queryFn: ({ signal }) => fetchLiveVoiceConfig(signal),
    staleTime: 30_000,
  });

  const [selectedBotId, setSelectedBotId] = useState<string>("");
  const [voiceState, setVoiceState] = useState<LiveVoiceState>("IDLE");
  const [connecting, setConnecting] = useState(false);
  const [muted, setMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [caption, setCaption] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [visualArtifact, setVisualArtifact] =
    useState<LiveVisualArtifact | null>(null);
  const [stageHistory, setStageHistory] = useState<LiveVisualArtifact[]>([]);
  const [activity, setActivity] = useState<StageActivityEntry[]>([]);
  const [transcript, setTranscript] = useState<LiveTranscriptEntry[]>([]);
  const [isPresentingTool, setIsPresentingTool] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(
    () => typeof window !== "undefined" && window.innerWidth >= 1024,
  );
  const [hasUnreadSidebar, setHasUnreadSidebar] = useState(false);

  // Timed sub-beats for the 6 expressive states.
  const [partialBeat, setPartialBeat] = useState(false);
  const [interruptedWide, setInterruptedWide] = useState(false);
  const [steeringPill, setSteeringPill] = useState(false);
  const [errorAlert, setErrorAlert] = useState(false);

  const sessionRef = useRef<LiveVoiceSessionHandle | null>(null);
  const connectAbortRef = useRef<AbortController | null>(null);
  const sidebarOpenRef = useRef(sidebarOpen);
  const transcriptRef = useRef<LiveTranscriptEntry[]>(transcript);
  const callSeqOffsetRef = useRef(0);
  const activitySeqRef = useRef(0);
  const partialTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const interruptWideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const steeringPillTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const errorAlertTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    sidebarOpenRef.current = sidebarOpen;
    if (sidebarOpen) {
      setHasUnreadSidebar(false);
    }
  }, [sidebarOpen]);

  useEffect(() => {
    transcriptRef.current = transcript;
  }, [transcript]);

  const clearBeatTimers = useCallback(() => {
    if (partialTimerRef.current) {
      clearTimeout(partialTimerRef.current);
      partialTimerRef.current = null;
    }
    if (interruptWideTimerRef.current) {
      clearTimeout(interruptWideTimerRef.current);
      interruptWideTimerRef.current = null;
    }
    if (steeringPillTimerRef.current) {
      clearTimeout(steeringPillTimerRef.current);
      steeringPillTimerRef.current = null;
    }
    if (errorAlertTimerRef.current) {
      clearTimeout(errorAlertTimerRef.current);
      errorAlertTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!selectedBotId && bots.length > 0) {
      const firstBot = bots[0];
      if (firstBot) setSelectedBotId(firstBot.id);
    }
  }, [bots, selectedBotId]);

  const selectedBot = useMemo(
    () => bots.find((bot) => bot.id === selectedBotId) ?? bots[0],
    [bots, selectedBotId],
  );

  const derivedAvatar = useMemo(
    () => avatarFromSeed(selectedBot?.avatarSeed ?? "botos-lab"),
    [selectedBot?.avatarSeed],
  );

  const appendActivity = useCallback(
    (entry: Omit<StageActivityEntry, "id" | "timestamp">) => {
      activitySeqRef.current += 1;
      const nextEntry: StageActivityEntry = {
        ...entry,
        id: `act-${activitySeqRef.current}`,
        timestamp: new Date().toISOString(),
      };
      setActivity((prev) =>
        [nextEntry, ...prev].slice(0, MAX_ACTIVITY_ENTRIES),
      );
      if (!sidebarOpenRef.current) {
        setHasUnreadSidebar(true);
      }
    },
    [],
  );

  const triggerPartialBeat = useCallback(() => {
    setPartialBeat(true);
    if (partialTimerRef.current) clearTimeout(partialTimerRef.current);
    partialTimerRef.current = setTimeout(() => {
      partialTimerRef.current = null;
      setPartialBeat(false);
    }, PARTIAL_BEAT_MS);
  }, []);

  const triggerInterruptedBeat = useCallback(() => {
    setInterruptedWide(true);
    setSteeringPill(true);
    if (interruptWideTimerRef.current) {
      clearTimeout(interruptWideTimerRef.current);
    }
    if (steeringPillTimerRef.current) {
      clearTimeout(steeringPillTimerRef.current);
    }
    interruptWideTimerRef.current = setTimeout(() => {
      interruptWideTimerRef.current = null;
      setInterruptedWide(false);
    }, INTERRUPTED_WIDE_MS);
    steeringPillTimerRef.current = setTimeout(() => {
      steeringPillTimerRef.current = null;
      setSteeringPill(false);
    }, INTERRUPTED_PILL_MS);
  }, []);

  const triggerErrorBeat = useCallback((message: string) => {
    setVoiceState("ERROR");
    setErrorMessage(message);
    setErrorAlert(true);
    if (errorAlertTimerRef.current) clearTimeout(errorAlertTimerRef.current);
    errorAlertTimerRef.current = setTimeout(() => {
      errorAlertTimerRef.current = null;
      setErrorAlert(false);
    }, ERROR_ALERT_MS);
  }, []);

  const endCall = useCallback(() => {
    connectAbortRef.current?.abort();
    connectAbortRef.current = null;
    sessionRef.current?.close();
    sessionRef.current = null;
    clearBeatTimers();
    setConnecting(false);
    setMuted(false);
    setMicLevel(0);
    setPartialBeat(false);
    setInterruptedWide(false);
    setSteeringPill(false);
    setErrorAlert(false);
    setErrorMessage(null);
    setIsPresentingTool(false);
    setVoiceState("IDLE");
  }, [clearBeatTimers]);

  useEffect(() => {
    return () => {
      connectAbortRef.current?.abort();
      sessionRef.current?.close();
      clearBeatTimers();
    };
  }, [clearBeatTimers]);

  const handleSidebandEvent = useCallback(
    (event: LiveVoiceEvent) => {
      if (event.kind === "transcript") {
        const shiftedEntry: LiveTranscriptEntry = {
          ...event.entry,
          seq: event.entry.seq + callSeqOffsetRef.current,
        };
        setTranscript((prev) => {
          const idx = prev.findIndex((item) => item.seq === shiftedEntry.seq);
          if (idx !== -1) {
            const existing = prev[idx];
            if (
              existing &&
              existing.text === shiftedEntry.text &&
              existing.role === shiftedEntry.role
            ) {
              return prev;
            }
            const next = [...prev];
            next[idx] = shiftedEntry;
            return next;
          }
          return [...prev, shiftedEntry].sort((a, b) => a.seq - b.seq);
        });
        if (!sidebarOpenRef.current) {
          setHasUnreadSidebar(true);
        }
        return;
      }
      if (event.kind === "visual") {
        setIsPresentingTool(false);
        setVisualArtifact(event.artifact);
        setStageHistory((prev) => {
          const withoutDup = prev.filter(
            (item) => item.id !== event.artifact.id,
          );
          return [event.artifact, ...withoutDup].slice(0, MAX_STAGE_HISTORY);
        });
        if (!sidebarOpenRef.current) {
          setHasUnreadSidebar(true);
        }
        return;
      }
      if (event.kind === "tool") {
        if (event.toolName === "present_on_stage") {
          setIsPresentingTool(true);
        }
        appendActivity({
          kind: "tool",
          label: formatToolLabel(event.toolName),
        });
        return;
      }
      if (event.kind === "commentary") {
        setCaption(event.text);
        if (!event.final) {
          setVoiceState("PARTIAL");
          triggerPartialBeat();
        } else if (event.text.trim()) {
          appendActivity({
            kind: "commentary",
            label: event.text.trim(),
          });
        }
        return;
      }
      if (event.kind === "state") {
        if (event.terminal) {
          sessionRef.current = null;
          setConnecting(false);
          setMuted(false);
          setMicLevel(0);
          setIsPresentingTool(false);
          if (event.state === "ERROR") {
            triggerErrorBeat(
              event.message ?? "The voice session ended unexpectedly.",
            );
          } else {
            setVoiceState("IDLE");
            setErrorMessage(null);
          }
          return;
        }
        if (event.state === "ERROR") {
          setIsPresentingTool(false);
          triggerErrorBeat(
            event.message ?? "Something went wrong while thinking.",
          );
          return;
        }
        if (event.state === "LISTENING" || event.state === "IDLE") {
          setIsPresentingTool(false);
        }
        setErrorMessage(null);
        setVoiceState(event.state);
        if (event.state === "PARTIAL") {
          triggerPartialBeat();
        } else if (event.state === "INTERRUPTED") {
          triggerInterruptedBeat();
        }
      }
    },
    [
      appendActivity,
      triggerErrorBeat,
      triggerInterruptedBeat,
      triggerPartialBeat,
    ],
  );

  const startCall = useCallback(async () => {
    if (!selectedBot || connecting) return;
    sessionRef.current?.close();
    sessionRef.current = null;
    clearBeatTimers();

    const abort = new AbortController();
    connectAbortRef.current = abort;
    callSeqOffsetRef.current = transcriptRef.current.reduce(
      (max, item) => Math.max(max, item.seq),
      0,
    );
    setConnecting(true);
    setMuted(false);
    setCaption("");
    setErrorMessage(null);
    setErrorAlert(false);
    setIsPresentingTool(false);
    setHasUnreadSidebar(false);

    try {
      const handle = await connectLiveVoice({
        botId: selectedBot.id,
        signal: abort.signal,
        onEvent: handleSidebandEvent,
        onMicLevel: setMicLevel,
        onError: (err) => {
          sessionRef.current = null;
          setConnecting(false);
          setMuted(false);
          setMicLevel(0);
          triggerErrorBeat(err.message);
        },
      });
      if (abort.signal.aborted) {
        handle.close();
        return;
      }
      sessionRef.current = handle;
      setConnecting(false);
      setVoiceState((prev) => (prev === "IDLE" ? "LISTENING" : prev));
    } catch (error) {
      if (abort.signal.aborted) return;
      setConnecting(false);
      triggerErrorBeat(
        error instanceof Error
          ? error.message
          : "Could not start the voice call. Please try again.",
      );
    } finally {
      if (connectAbortRef.current === abort) {
        connectAbortRef.current = null;
      }
    }
  }, [
    clearBeatTimers,
    connecting,
    handleSidebandEvent,
    selectedBot,
    triggerErrorBeat,
  ]);

  const toggleMute = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    const next = !muted;
    session.mute(next);
    setMuted(next);
  }, [muted]);

  const handleSelectBot = useCallback(
    (nextBotId: string) => {
      if (nextBotId === selectedBotId) return;
      setSelectedBotId(nextBotId);
      setTranscript([]);
      setVisualArtifact(null);
      setStageHistory([]);
      setActivity([]);
      setCaption("");
      setIsPresentingTool(false);
      callSeqOffsetRef.current = 0;
    },
    [selectedBotId],
  );

  const handleClearTranscript = useCallback(() => {
    setTranscript([]);
    callSeqOffsetRef.current = 0;
  }, []);

  const handleOpenSharedChat = useCallback(() => {
    endCall();
    void navigate({ to: "/" });
  }, [endCall, navigate]);

  const isCallActive =
    connecting ||
    (voiceState !== "IDLE" &&
      voiceState !== "ERROR" &&
      sessionRef.current !== null);

  const avatarPresentation: AvatarPresentation = useMemo(() => {
    switch (voiceState) {
      case "IDLE":
        return {
          agentStatus: "idle",
          expression: "attentif",
          follow: true,
        };
      case "LISTENING":
        return {
          state: "idle",
          expression: "curieux",
          playing: false,
          follow: true,
        };
      case "THINKING":
        return {
          agentStatus: "thinking",
        };
      case "PARTIAL":
        return partialBeat
          ? { state: "notify", playing: false }
          : { agentStatus: "working" };
      case "INTERRUPTED":
        return interruptedWide
          ? { state: "wide", playing: false }
          : { state: "idle", expression: "attentif", playing: false };
      case "ERROR":
        return errorAlert
          ? { state: "alert", playing: false }
          : { state: "idle", expression: "confus", playing: false };
    }
  }, [errorAlert, interruptedWide, partialBeat, voiceState]);

  const statusPill: { label: string; tone: PillTone; shimmer?: boolean } =
    useMemo(() => {
      if (connecting) {
        return { label: "Connecting…", tone: "accent", shimmer: true };
      }
      if (steeringPill) {
        return { label: "Steering…", tone: "accent" };
      }
      switch (voiceState) {
        case "IDLE":
          return liveConfig?.enabled === false
            ? { label: "Live voice unavailable", tone: "neutral" }
            : { label: "Ready", tone: "neutral" };
        case "LISTENING":
          return muted
            ? { label: "Muted", tone: "warning" }
            : { label: "Listening", tone: "success" };
        case "THINKING":
          return { label: "Thinking…", tone: "accent", shimmer: true };
        case "PARTIAL":
          return { label: "Working…", tone: "accent" };
        case "INTERRUPTED":
          return { label: "Listening", tone: "success" };
        case "ERROR":
          return {
            label: errorMessage ?? "Connection interrupted",
            tone: "danger",
          };
      }
    }, [
      connecting,
      errorMessage,
      liveConfig?.enabled,
      muted,
      steeringPill,
      voiceState,
    ]);

  const micScale =
    !reducedMotion && voiceState === "LISTENING" && !muted
      ? 1 + micLevel * 0.06
      : 1;

  const brainBadgeLabel = formatBrainLabel(liveConfig?.brainModel);
  const isBrainActive = voiceState === "THINKING" || voiceState === "PARTIAL";
  const isStageUpdating = isBrainActive || isPresentingTool;
  const canCall =
    Boolean(selectedBot) && liveConfig?.enabled !== false && !botsLoading;

  const sidebarBots = useMemo(
    () => bots.map((bot) => ({ id: bot.id, name: bot.name })),
    [bots],
  );

  return (
    <main className="relative flex h-dvh w-full overflow-hidden bg-background text-foreground">
      {/* Main Conference-Call Column */}
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col px-4 pt-4 pb-5 sm:px-6 sm:pt-5 sm:pb-6",
          !reducedMotion && "transition-[padding] duration-250 ease-out",
          sidebarOpen && "md:pr-[23rem]",
        )}
      >
        {/* Top Floating Pill */}
        <header className="z-10 flex w-full shrink-0 items-center justify-center pb-3">
          <div className="flex max-w-full items-center gap-2 rounded-full border border-border/60 bg-popover/85 px-2 py-1.5 shadow-sm ring-1 ring-white/10 backdrop-blur-xl">
            <GlassIconButton
              aria-label="Back to workspace"
              icon={<IconArrowLeft />}
              onClick={handleOpenSharedChat}
              size="sm"
            />

            <div className="relative flex min-w-0 items-center">
              <select
                aria-label="Choose a Bot"
                className="h-8 max-w-[11rem] appearance-none truncate rounded-full bg-transparent pr-7 pl-3 font-medium text-foreground text-sm outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-70 sm:max-w-[14rem]"
                disabled={isCallActive || botsLoading || bots.length === 0}
                onChange={(event) => handleSelectBot(event.target.value)}
                value={selectedBot?.id ?? ""}
              >
                {bots.length === 0 ? (
                  <option value="">
                    {botsLoading ? "Loading Bots…" : "No Bots"}
                  </option>
                ) : (
                  bots.map((bot) => (
                    <option key={bot.id} value={bot.id}>
                      {bot.name}
                    </option>
                  ))
                )}
              </select>
              <IconChevronDown
                aria-hidden="true"
                className="pointer-events-none absolute right-2 size-3.5 text-muted-foreground"
              />
            </div>
          </div>
        </header>

        {/* Main Stage Area — always visible, zero layout jump */}
        <section
          aria-live="polite"
          className="relative flex min-h-0 flex-1 flex-col items-center justify-center"
        >
          <div className="flex h-full min-h-0 w-full max-w-6xl flex-col gap-4 lg:flex-row lg:items-stretch">
            <StageCanvas
              artifact={visualArtifact}
              botName={selectedBot?.name}
              className="min-h-0 min-w-0 flex-1"
              isUpdating={isStageUpdating}
              theme={theme}
            />

            {/* Side presenter rail: free-floating BotAvatar beside the stage at all times (never covering visuals) */}
            <aside className="flex shrink-0 flex-row items-center justify-center gap-3 px-1 lg:w-44 lg:flex-col lg:justify-center lg:gap-4">
              <div
                className={cn(
                  "shrink-0 transition-transform duration-150 ease-out",
                  !reducedMotion &&
                    voiceState === "THINKING" &&
                    "-translate-y-0.5 animate-pulse",
                )}
                style={{
                  transform:
                    micScale !== 1
                      ? `scale(${micScale.toFixed(3)})`
                      : undefined,
                }}
              >
                <BotAvatar
                  agentStatus={avatarPresentation.agentStatus}
                  aria-label={selectedBot?.name ?? "Bot voice avatar"}
                  color={derivedAvatar.color}
                  darkModeGlasses
                  expression={avatarPresentation.expression}
                  eyewear={derivedAvatar.eyewear}
                  faceStyle={derivedAvatar.faceStyle}
                  finish="liquid-glass"
                  follow={avatarPresentation.follow}
                  playing={avatarPresentation.playing}
                  reducedMotion={Boolean(reducedMotion)}
                  shape={derivedAvatar.shape}
                  size={112}
                  state={avatarPresentation.state}
                  theme={theme}
                  topper={derivedAvatar.topper}
                />
              </div>

              <div className="flex min-w-0 flex-col items-start gap-1.5 lg:items-center">
                <Pill
                  className={cn(
                    "h-6 max-w-full truncate px-2.5 text-xs shadow-sm backdrop-blur-md",
                    statusPill.shimmer && !reducedMotion && "animate-pulse",
                  )}
                  dot
                  tone={statusPill.tone}
                >
                  {statusPill.label}
                </Pill>
                {caption ? (
                  <p className="line-clamp-3 max-w-xs text-muted-foreground text-xs leading-relaxed lg:max-w-full lg:text-center">
                    {caption}
                  </p>
                ) : null}
              </div>
            </aside>
          </div>
        </section>

        {/* Phase 2B reserved slot: horizontal scrollable peer-bot preview strip */}
        {peerStrip ? (
          <div className="shrink-0 pt-3" data-slot="peer-strip">
            {peerStrip}
          </div>
        ) : null}

        {/* Floating Bottom Call Dock */}
        <footer className="z-10 flex shrink-0 items-center justify-center pt-3">
          <div className="flex items-center gap-2.5 rounded-full border border-border/60 bg-popover/85 p-2 shadow-lg ring-1 ring-white/10 backdrop-blur-xl">
            <GlassIconButton
              aria-label={muted ? "Unmute microphone" : "Mute microphone"}
              disabled={!isCallActive || connecting}
              icon={muted ? <IconMicrophoneOff /> : <IconMicrophone />}
              onClick={toggleMute}
              size="md"
              tone={muted ? "danger" : "default"}
            />

            <button
              aria-label={isCallActive ? "End call" : "Start voice call"}
              className={cn(
                "inline-flex size-12 shrink-0 items-center justify-center rounded-full font-medium shadow-sm transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50",
                isCallActive
                  ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  : "bg-primary text-primary-foreground hover:bg-primary/90",
              )}
              disabled={!isCallActive && !canCall}
              onClick={() => {
                if (isCallActive) {
                  endCall();
                } else {
                  void startCall();
                }
              }}
              type="button"
            >
              {connecting ? (
                <IconLoader2 className="size-5 animate-spin" />
              ) : isCallActive ? (
                <IconPhoneOff className="size-5" />
              ) : (
                <IconPhone className="size-5" />
              )}
            </button>

            {visualArtifact ? (
              <GlassIconButton
                aria-label="Clear stage"
                icon={<IconPresentationOff />}
                onClick={() => setVisualArtifact(null)}
                size="md"
              />
            ) : null}

            <div className="relative">
              <GlassIconButton
                aria-expanded={sidebarOpen}
                aria-label={
                  sidebarOpen ? "Close details sidebar" : "Open details sidebar"
                }
                icon={<IconLayoutSidebarRight />}
                onClick={() => setSidebarOpen((prev) => !prev)}
                size="md"
              />
              {hasUnreadSidebar && !sidebarOpen ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0.5 right-0.5 size-2.5 rounded-full bg-ring ring-2 ring-popover"
                />
              ) : null}
            </div>

            {voiceState === "ERROR" ? (
              <GlassIconButton
                aria-label="Retry voice call"
                disabled={!canCall}
                icon={<IconRotateClockwise />}
                onClick={() => void startCall()}
                size="md"
              />
            ) : null}
          </div>
        </footer>
      </div>

      {/* Floating Liquid Glass Right Sidebar */}
      <StageSidebar
        activeArtifactId={visualArtifact?.id ?? null}
        activity={activity}
        botName={selectedBot?.name}
        bots={sidebarBots}
        botsLoading={botsLoading}
        brainModelLabel={brainBadgeLabel}
        isBrainActive={isBrainActive}
        isCallActive={isCallActive}
        muted={muted}
        onClearTranscript={handleClearTranscript}
        onClose={() => setSidebarOpen(false)}
        onOpenSharedChat={handleOpenSharedChat}
        onSelectArtifact={(artifact) => setVisualArtifact(artifact)}
        onSelectBot={handleSelectBot}
        open={sidebarOpen}
        reducedMotion={Boolean(reducedMotion)}
        selectedBotId={selectedBot?.id ?? ""}
        stageHistory={stageHistory}
        transcript={transcript}
        voiceState={voiceState}
      />
    </main>
  );
}
