import type { Message } from "@openbot/shared/ag-ui-types";
import { readToolName } from "@openbot/shared/tool-name";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import {
  stripTrailingEllipsis,
  ThinkingIndicator,
} from "@/components/channels/thinking-indicator";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";
import { cn } from "@/lib/utils";

export type BotWorkingStatus = "thinking" | "working" | "tool";

export type BotWorkingStep = {
  status: BotWorkingStatus;
  label: string;
};

/** What the composer says while a Bot has the turn: a correction typed now steers it. */
export const STEER_PLACEHOLDER = "Steer the agent…";

const THINKING: BotWorkingStep = { status: "thinking", label: "Thinking" };

/**
 * What the Bot is doing right now, read off the end of the conversation.
 *
 * - The person spoke last, or nothing is drawn yet: the model has not answered → Thinking.
 * - The Bot's last message asked for a step that has no answer yet → that step, in its running words.
 * - A step's answer came back last: the model is reading it → Working on the next step.
 * - The Bot is writing words → Writing a reply.
 */
export function workingStepOf(messages: readonly Message[]): BotWorkingStep {
  const last = messages.at(-1);
  if (!last) return THINKING;
  if (last.role === "tool")
    return { status: "working", label: "Working on the next step" };
  if (last.role !== "assistant") return THINKING;
  const call = last.toolCalls?.at(-1);
  if (call)
    return {
      status: "tool",
      label: stripTrailingEllipsis(
        readToolName(call.function.name, true).label,
      ),
    };
  const content = typeof last.content === "string" ? last.content.trim() : "";
  return content
    ? { status: "working", label: "Writing a reply" }
    : { status: "working", label: "Working on the next step" };
}

export type BotWorkingStripProps = {
  avatarSeed: string;
  botId?: string;
  avatarDesign?: BotAvatarDesign | null;
  name: string;
  status: BotWorkingStatus;
  label: string;
  /** Keep the words for screen readers only: the avatar alone says the Bot is busy. */
  hideLabel?: boolean;
  className?: string;
};

/**
 * One calm line above the composer (and inline on live voice turns) while a Bot has the turn: its
 * own dancing working avatar beside a shimmering status label —
 * "Searching the web · Bitcoin price".
 */
export function BotWorkingStrip({
  avatarSeed,
  botId,
  avatarDesign,
  name,
  label,
  hideLabel = false,
  className,
}: BotWorkingStripProps) {
  const words = stripTrailingEllipsis(label);
  return (
    <div
      aria-live="polite"
      className={cn(
        "flex h-9 min-w-0 items-center gap-2.5 overflow-visible px-2",
        className,
      )}
      data-slot="bot-working-strip"
      role="status"
    >
      <span aria-hidden className="contents">
        <BotOSAvatar
          agentStatus="working"
          avatarDesign={avatarDesign}
          botId={botId}
          seed={avatarSeed}
          size={28}
        />
      </span>
      {hideLabel ? (
        <span className="sr-only">{`${name}: ${words}`}</span>
      ) : (
        <span className="flex min-w-0 items-center">
          <span className="sr-only">{`${name}: `}</span>
          <ThinkingIndicator asStatus={false}>{words}</ThinkingIndicator>
        </span>
      )}
    </div>
  );
}

/**
 * The strip as it comes and goes above the composer. Positioned over the bottom edge of the
 * transcript rather than in the column's flow, so the composer and the conversation never move when
 * a turn starts or ends.
 */
export function BotWorkingStripSlot({
  step,
  avatarSeed,
  botId,
  avatarDesign,
  name,
  scrim = false,
}: {
  step: BotWorkingStep | null;
  avatarSeed: string;
  botId?: string;
  avatarDesign?: BotAvatarDesign | null;
  name: string;
  /** Veil what scrolls behind the strip, for a transcript passing under it. */
  scrim?: boolean;
}) {
  const reduced = useReducedMotion();
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-full">
      <AnimatePresence initial={false}>
        {step ? (
          <motion.div
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: reduced ? 0 : 4 }}
            initial={{ opacity: 0, y: reduced ? 0 : 4 }}
            key="strip"
            transition={{ type: "spring", duration: 0.32, bounce: 0 }}
          >
            <BotWorkingStrip
              avatarDesign={avatarDesign}
              avatarSeed={avatarSeed}
              botId={botId}
              className={
                scrim
                  ? "bg-background/85 backdrop-blur-sm [mask-image:linear-gradient(to_bottom,transparent,black_8px)]"
                  : undefined
              }
              label={step.label}
              name={name}
              status={step.status}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
