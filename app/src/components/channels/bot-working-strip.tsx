import type { Message } from "@ag-ui/core";
import { readToolName } from "@openbot/shared/tool-name";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { cn } from "@/lib/utils";

export type BotWorkingStatus = "thinking" | "working" | "tool";

export type BotWorkingStep = {
  status: BotWorkingStatus;
  label: string;
};

/** What the composer says while a Bot has the turn: a correction typed now steers it. */
export const STEER_PLACEHOLDER = "Steer the agent…";

const THINKING: BotWorkingStep = { status: "thinking", label: "Thinking…" };

function withEllipsis(label: string): string {
  return label.endsWith("…") ? label : `${label}…`;
}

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
      label: withEllipsis(readToolName(call.function.name, true).label),
    };
  const content = typeof last.content === "string" ? last.content.trim() : "";
  return content
    ? { status: "working", label: "Writing a reply…" }
    : { status: "working", label: "Working on the next step" };
}

export type BotWorkingStripProps = {
  avatarSeed: string;
  name: string;
  status: BotWorkingStatus;
  label: string;
  className?: string;
};

/**
 * One calm line above the composer while a Bot has the turn: its own avatar, animating, beside what
 * it is doing. Only `transform` and `opacity` move; with reduced motion the label only crossfades and
 * the avatar holds still (`botos-avatars` reads the same preference).
 */
export function BotWorkingStrip({
  avatarSeed,
  name,
  status,
  label,
  className,
}: BotWorkingStripProps) {
  const reduced = useReducedMotion();
  return (
    <div
      className={cn("flex h-8 items-center gap-2.5 px-3 pb-1.5", className)}
      data-slot="bot-working-strip"
    >
      <BotOSAvatar
        agentStatus={status === "thinking" ? "thinking" : "working"}
        name={name}
        seed={avatarSeed}
        size={24}
      />
      <span
        aria-live="polite"
        className="relative min-w-0 flex-1 overflow-hidden"
        role="status"
      >
        <AnimatePresence initial={false} mode="wait">
          <motion.span
            animate={{ opacity: 1, y: 0 }}
            className="block truncate text-[13px] text-muted-foreground leading-5"
            exit={{ opacity: 0, y: reduced ? 0 : -3 }}
            initial={{ opacity: 0, y: reduced ? 0 : 3 }}
            key={label}
            transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
          >
            {label}
          </motion.span>
        </AnimatePresence>
      </span>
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
  name,
  scrim = false,
}: {
  step: BotWorkingStep | null;
  avatarSeed: string;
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
              avatarSeed={avatarSeed}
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
