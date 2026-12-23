import {
  IconLoader2,
  IconMessageCircle,
  IconMicrophone,
  IconMicrophoneOff,
  IconSettings,
  IconX,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { IconWaveform } from "@/components/icons/waveform";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LiveWaveform } from "@/components/ui/live-waveform";
import { useIsMobile } from "@/hooks/use-mobile";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { EASE_OUT, ENTRANCE_SECONDS } from "@/lib/motion";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";
import { cn } from "@/lib/utils";
import type { useVoiceCall } from "@/lib/voice/use-voice-call";
import { queryClient } from "@/query-client";

export function VoiceCallWidget({
  call,
  name,
  avatarSeed,
  botId,
  avatarDesign,
  taskRunning,
}: {
  call: ReturnType<typeof useVoiceCall>;
  name: string;
  avatarSeed: string;
  botId?: string;
  avatarDesign?: BotAvatarDesign | null;
  taskRunning: boolean;
}) {
  const { state, session, minimized, setMinimized } = call;
  const { data: user } = useQuery(currentUserQueryOptions(), queryClient);
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const initials =
    user?.name
      ?.trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") ||
    user?.email.slice(0, 2).toUpperCase() ||
    "?";
  const [captions, setCaptions] = useState(false);
  const reduceMotion = useReducedMotion();
  // Docked at the foot on a phone, so it rises into place there rather than dropping from the top.
  const docked = useIsMobile();
  const hangup = useRef<HTMLButtonElement>(null);
  const visible = state.phase !== "idle";
  useEffect(() => {
    if (visible && !minimized) hangup.current?.focus();
  }, [visible, minimized]);
  if (!visible) return null;
  const connecting = state.phase === "connecting";
  const failed = state.phase === "error";
  const status = failed
    ? "Call unavailable"
    : connecting
      ? "Connecting…"
      : state.speaking
        ? `${name} is speaking`
        : taskRunning || state.working
          ? "Working on your request"
          : state.muted
            ? "Your microphone is muted"
            : state.listening
              ? "Listening to you"
              : "Ready when you are";
  const duration = `${Math.floor(state.seconds / 60)}:${String(state.seconds % 60).padStart(2, "0")}`;
  const transition = {
    duration: reduceMotion ? 0 : ENTRANCE_SECONDS,
    ease: EASE_OUT,
  };
  return (
    <motion.section
      aria-label={`Voice call with ${name}`}
      initial={{
        opacity: reduceMotion ? 1 : 0,
        y: reduceMotion ? 0 : docked ? 8 : -8,
      }}
      animate={{ opacity: 1, y: 0 }}
      transition={transition}
      /*
       * Top-right on a desktop, beside the header. On a phone the top corner is the far end of the
       * screen from the thumb and sits under the status bar, so there it docks at the foot, clear of
       * the home indicator, the width of the screen less a 12px margin either side.
       */
      className="liquid-float absolute z-20 rounded-float p-4 max-md:inset-x-3 max-md:top-auto max-md:bottom-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] max-md:w-auto md:top-4 md:right-4 md:bottom-auto md:left-auto md:w-[min(23rem,calc(100%-2rem))]"
    >
      <div className="mb-3 flex items-center justify-between gap-3 px-1 text-muted-foreground text-xs">
        <span className="truncate" role="status" title={status}>
          {status}
        </span>
        <span
          className="shrink-0 tabular-nums"
          role="timer"
          aria-label="Call duration"
        >
          {duration}
        </span>
      </div>
      {minimized ? (
        <div className="flex items-center gap-3">
          <AbstractAvatar
            avatarDesign={avatarDesign}
            botId={botId}
            name={name}
            seed={avatarSeed}
            size={32}
          />
          <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
          {/* On a phone each control is a 44px thumb target, and mute is a tap away without expanding. */}
          <Button
            aria-label={
              state.muted ? "Unmute your microphone" : "Mute your microphone"
            }
            aria-pressed={state.muted}
            className={cn(
              "rounded-full md:hidden max-md:size-11",
              state.muted && "bg-foreground/15 ring-1 ring-foreground/10",
            )}
            disabled={connecting || failed}
            onClick={session.mute}
            size="icon-sm"
            title={
              state.muted ? "Unmute your microphone" : "Mute your microphone"
            }
            variant="secondary"
          >
            {state.muted ? (
              <IconMicrophoneOff className="size-4 max-md:size-5" />
            ) : (
              <IconMicrophone className="size-4 max-md:size-5" />
            )}
          </Button>
          <Button
            aria-label="Expand voice call"
            title="Expand call"
            variant="ghost"
            size="icon-sm"
            className="rounded-full max-md:size-11"
            onClick={() => setMinimized(false)}
          >
            <IconWaveform className="size-4 max-md:size-5" />
          </Button>
          <Button
            aria-label="End voice call"
            title="End call"
            variant="destructive"
            size="icon-sm"
            className="rounded-full max-md:size-11"
            onClick={session.end}
          >
            <IconX className="size-4 max-md:size-5" />
          </Button>
        </div>
      ) : (
        <>
          <div className="liquid-inset flex h-16 items-center gap-4 rounded-full px-4">
            <div
              title={name}
              className={cn(
                "flex size-[40px] shrink-0 items-center justify-center rounded-full ring-2 ring-transparent ring-offset-2 ring-offset-muted transition-shadow motion-reduce:transition-none",
                state.speaking && "ring-primary/40",
              )}
            >
              <AbstractAvatar
                avatarDesign={avatarDesign}
                botId={botId}
                name={name}
                seed={avatarSeed}
                size={40}
              />
            </div>
            <div className="min-w-0 flex-1">
              {connecting ? (
                <IconLoader2 className="mx-auto size-4 text-muted-foreground motion-safe:animate-spin" />
              ) : (
                <LiveWaveform
                  stream={
                    state.speaking
                      ? state.output
                      : state.muted
                        ? undefined
                        : state.stream
                  }
                  className="w-full text-muted-foreground"
                  height={28}
                />
              )}
            </div>
            <div
              title={state.muted ? "You · microphone muted" : "You"}
              className={cn(
                "relative flex size-[40px] shrink-0 items-center justify-center rounded-full bg-background ring-2 ring-transparent ring-offset-2 ring-offset-muted transition-shadow motion-reduce:transition-none",
                state.listening && !state.muted && "ring-primary/40",
              )}
            >
              {user?.image && user.image !== failedImage ? (
                <img
                  src={user.image}
                  alt="You"
                  className="size-full rounded-full object-cover"
                  onError={() => setFailedImage(user.image ?? null)}
                />
              ) : (
                <span
                  role="img"
                  aria-label={user?.name ? `${user.name} (you)` : "You"}
                  className="text-sm font-medium text-foreground/70"
                >
                  {initials}
                </span>
              )}
              {state.muted && (
                <span className="absolute -bottom-1 -right-1 rounded-full bg-card p-1">
                  <IconMicrophoneOff className="size-2.5" />
                  <span className="sr-only">Your microphone is muted</span>
                </span>
              )}
            </div>
          </div>
          <div className="mt-4 flex items-center justify-between gap-4 px-4">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    aria-label="Call settings"
                    title="Call settings"
                    variant="secondary"
                    size="icon"
                    className="size-12 rounded-full"
                  />
                }
              >
                <IconSettings className="size-5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side={docked ? "top" : "bottom"}
                align="start"
                className="w-48"
              >
                <DropdownMenuCheckboxItem
                  checked={captions}
                  onCheckedChange={setCaptions}
                >
                  Show live captions
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              aria-label="Return to chat"
              title="Return to chat · keep call open"
              variant="secondary"
              size="icon"
              className="size-12 rounded-full"
              onClick={() => setMinimized(true)}
            >
              <IconMessageCircle className="size-5" />
            </Button>
            <Button
              aria-label={
                state.muted ? "Unmute your microphone" : "Mute your microphone"
              }
              aria-pressed={state.muted}
              disabled={connecting || failed}
              title={
                state.muted
                  ? "Unmute your microphone"
                  : "Mute your microphone · you’ll still hear the Bot"
              }
              variant="secondary"
              size="icon"
              className={cn(
                "size-12 rounded-full",
                state.muted && "bg-foreground/15 ring-1 ring-foreground/10",
              )}
              onClick={session.mute}
            >
              {state.muted ? (
                <IconMicrophoneOff className="size-5" />
              ) : (
                <IconMicrophone className="size-5" />
              )}
            </Button>
            <Button
              ref={hangup}
              variant="destructive"
              size="icon"
              className="size-12 rounded-full bg-destructive text-background hover:bg-destructive/85"
              onClick={session.end}
              aria-label="End voice call"
              title="End call"
            >
              <IconX className="size-5" />
            </Button>
          </div>
          <AnimatePresence initial={false}>
            {captions && !failed && (
              <motion.div
                key="captions"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={transition}
                className="overflow-hidden"
              >
                <div className="liquid-inset mt-3 h-16 overflow-y-auto rounded-row p-2 text-muted-foreground text-xs leading-relaxed">
                  {state.reply ||
                    state.transcript ||
                    "Speak when you’re ready. This call is part of this conversation."}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          {failed && (
            <div className="mt-3 text-xs">
              <p className="text-destructive" role="alert">
                {state.error}
              </p>
              <Button
                variant="ghost"
                size="sm"
                className="mt-2"
                onClick={() => void session.start()}
              >
                Try again
              </Button>
            </div>
          )}
        </>
      )}
    </motion.section>
  );
}
