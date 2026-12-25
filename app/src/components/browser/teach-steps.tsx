import type { BrowserApiState } from "@openbot/shared/openbot-browser";
import {
  IconArrowLeft,
  IconCheck,
  IconPlayerRecordFilled,
} from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import {
  InlineNotice,
  PrimaryAction,
} from "@/components/connections/liquid-parts";
import { PageRows } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Item, ItemContent, ItemMedia } from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { openBrowserMutationOptions } from "@/lib/browser/mutations";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import {
  LearningNextRow,
  learningNextWords,
  savedToLearning,
  useLearningNext,
  YOUR_SKILLS,
} from "./learning-next";
import { NativeNarrationRow } from "./narration";
import { NarrationChoiceDialog, useNarrationChoice } from "./narration-choice";
import {
  RecordingRow,
  type Stopped,
  StoppedRow,
  useRecording,
} from "./recording";

/** Kept once the person has saved a recording: from then on the page opens on naming the task, past the introduction. */
export const INTRODUCED_KEY = "openbot.teach-a-bot.introduced";

export const OPEN_AND_RECORD = "Open browser and record";

type Step = 1 | 2 | 3;

/** A step's own card on the stage: `PageRows` without its list margin, at the width a name or a recording reads at. */
const STAGE_CARD = "mt-0 w-full max-w-md";

function introduced(): boolean {
  try {
    return localStorage.getItem(INTRODUCED_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberIntroduced() {
  try {
    localStorage.setItem(INTRODUCED_KEY, "1");
  } catch {
    // Storage refused (a private window): the introduction shows again next time, which is harmless.
  }
}

/**
 * Teach a Bot where the person's browser is a window on their desktop (a host-side computer of people's browsers), as three steps on one stage:
 * what it does, naming the task (with narration), and opening the browser already recording. While a recording runs the
 * third step is the recording itself, with Show browser and Stop; once it stops it says what became of it, with Record
 * another, and once it is saved, what Learning does with it next (`SavedStep`). The introduction shows until the person has saved a recording, and Back always reaches it.
 */
export function TeachSteps({ state }: { state: BrowserApiState }) {
  const choice = useNarrationChoice();
  const recording = useRecording(state, choice, {}, { opens: true });
  const show = useMutation(openBrowserMutationOptions(queryClient));
  const live = recording.phase !== "idle";
  const [step, setStep] = useState<Step>(() =>
    live || recording.stopped ? 3 : introduced() ? 2 : 1,
  );

  const saved =
    recording.stopped &&
    !recording.stopped.discarded &&
    !recording.stopped.empty &&
    !recording.stopped.kept;
  useEffect(() => {
    if (saved) rememberIntroduced();
  }, [saved]);

  const error = state.problem ?? (show.error ?? recording.error)?.message;
  const named = !!recording.title.trim();
  // A recording that is running, or one that just ended, is always the third step. Without a name or a result there is
  // nothing for it to show, so it is naming the task again.
  const shown: Step = live
    ? 3
    : step === 3 && !named && !recording.stopped
      ? 2
      : step;

  let body: ReactNode;
  if (shown === 1) {
    body = (
      <Slide
        title="Do it once, and your Bots learn it"
        description="Do a task in your browser as you always would. The Recorder follows each step, and your Bots learn to do it for you."
        action={
          <PrimaryAction onClick={() => setStep(2)} size="md">
            Continue
          </PrimaryAction>
        }
      >
        <RecorderIllustration />
      </Slide>
    );
  } else if (shown === 2) {
    body = (
      <Slide
        title="Name the task"
        description="Say what you're about to do. Your Bots use the name to know when to do it."
        onBack={() => setStep(1)}
        action={
          <PrimaryAction
            disabled={!named}
            form="teach-a-bot-name"
            size="md"
            type="submit"
          >
            Continue
          </PrimaryAction>
        }
      >
        <PageRows className={STAGE_CARD}>
          <Item
            size="sm"
            render={
              <form
                id="teach-a-bot-name"
                aria-label="Name the task"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (named) setStep(3);
                }}
              />
            }
          >
            <ItemMedia variant="icon">
              <IconPlayerRecordFilled className="text-destructive" />
            </ItemMedia>
            <ItemContent>
              <Input
                aria-label="Task name"
                autoFocus
                maxLength={200}
                onChange={(event) => recording.setTitle(event.target.value)}
                placeholder="Like Submit an expense report"
                value={recording.title}
              />
            </ItemContent>
          </Item>
          <Separator />
          <NativeNarrationRow
            voice={state.recorder?.voice}
            choice={choice}
            recording={false}
          />
        </PageRows>
      </Slide>
    );
  } else if (live) {
    body = (
      <Slide
        title="Recording in your browser"
        description="Do the task in your browser. When you're done, press Stop at the top of the tab and save."
      >
        <PageRows className={STAGE_CARD}>
          <RecordingRow
            recording={recording}
            whileRecording={
              <Button
                disabled={show.isPending}
                onClick={() => show.mutate()}
                size="sm"
                variant="ghost"
              >
                Show browser
              </Button>
            }
          />
          <Separator />
          <NativeNarrationRow
            voice={state.recorder?.voice}
            choice={choice}
            recording
          />
        </PageRows>
      </Slide>
    );
  } else if (named) {
    body = (
      <Slide
        title="Do it in your browser"
        description="Recording starts as your browser opens. When you're done, press Stop at the top of the tab and save."
        onBack={() => setStep(2)}
      >
        <div
          className={cn(
            STAGE_CARD,
            "liquid-card flex flex-col items-center gap-4 rounded-card px-4 py-8",
          )}
        >
          <PrimaryAction
            disabled={recording.starting}
            icon={
              <IconPlayerRecordFilled
                aria-hidden="true"
                className="text-destructive"
              />
            }
            iconPosition="start"
            onClick={() => void recording.record()}
            size="md"
          >
            {recording.starting ? "Opening…" : OPEN_AND_RECORD}
          </PrimaryAction>
          <span
            className="max-w-full truncate text-muted-foreground text-xs max-sm:text-sm"
            title={recording.title.trim()}
          >
            “{recording.title.trim()}” · Narration{" "}
            {choice.narration === "on" ? "on" : "off"}
          </span>
        </div>
      </Slide>
    );
  } else if (recording.stopped && savedToLearning(recording.stopped)) {
    body = <SavedStep stopped={recording.stopped} another={() => setStep(2)} />;
  } else if (recording.stopped) {
    const stopped = recording.stopped;
    body = (
      <Slide
        title={stopped.discarded ? "Recording discarded" : "Recording finished"}
        description={
          stopped.discarded
            ? "Nothing more is sent. Record the task again whenever you're ready."
            : "Record another task, or the same one again, to teach your Bots more."
        }
        action={
          <PrimaryAction onClick={() => setStep(2)} size="md">
            Record another
          </PrimaryAction>
        }
      >
        <PageRows className={STAGE_CARD}>
          <StoppedRow stopped={stopped} />
        </PageRows>
      </Slide>
    );
  }

  return (
    <section aria-label="Teach a Bot">
      {/*
       * The stage: one tonal, rounded well with the step in the middle of it. Each step's own thing (the name's field,
       * the recording, what came of it) is a card on the well, so nothing here is a card in a card.
       */}
      <div className="liquid-inset relative flex min-h-[26rem] flex-col overflow-hidden rounded-card">
        <StepDots step={shown} />
        {body}
      </div>
      {error ? <InlineNotice className="mt-3">{error}</InlineNotice> : null}
      <NarrationChoiceDialog {...recording.question} />
    </section>
  );
}

const STEP_NAMES: Record<Step, string> = { 1: "Learn", 2: "Name", 3: "Record" };

/**
 * Where the person is among the three steps: a numbered mark per step, joined by a line, with the step they are on
 * named and the ones behind it ticked. Decorative: each step's heading says what it is.
 */
function StepDots({ step }: { step: Step }) {
  return (
    <div
      aria-hidden="true"
      className="absolute top-3.5 left-1/2 flex -translate-x-1/2 items-center gap-2"
      data-slot="teach-stepper"
    >
      {([1, 2, 3] as const).map((each) => (
        <Fragment key={each}>
          {each > 1 ? (
            <span
              className={cn(
                "h-px w-5 rounded-full transition-colors duration-base ease-out",
                each <= step ? "bg-foreground/50" : "bg-hairline",
              )}
            />
          ) : null}
          <span className="flex items-center gap-1.5">
            <span
              className={cn(
                "flex size-5 items-center justify-center rounded-full font-medium text-xs tabular-nums leading-none transition-colors duration-base ease-out",
                each === step
                  ? "border-transparent bg-primary text-primary-foreground"
                  : each < step
                    ? "bg-[color-mix(in_oklch,var(--foreground)_14%,transparent)] text-foreground"
                    : "bg-[color-mix(in_oklch,var(--foreground)_6%,transparent)] text-muted-foreground",
              )}
            >
              {each < step ? (
                <IconCheck className="size-3" stroke={2.5} />
              ) : (
                each
              )}
            </span>
            <span
              className={cn(
                "font-medium text-xs",
                each === step
                  ? "text-foreground"
                  : "text-muted-foreground max-sm:hidden",
              )}
            >
              {STEP_NAMES[each]}
            </span>
          </span>
        </Fragment>
      ))}
    </div>
  );
}

/**
 * The last step once a recording is saved: what it held, what Learning does with it next (Learn now, then Review or
 * Try it once a skill from it is there), and the way on from here, to the skills on Skills or another
 * recording. A saved recording is not a skill yet, so the step says what turns it into one.
 */
function SavedStep({
  stopped,
  another,
}: {
  stopped: Stopped;
  another: () => void;
}) {
  const learning = useLearningNext(stopped);
  const { heading, sentence } = learningNextWords(learning, stopped.title);
  const learned = learning.next.kind === "learned";
  return (
    <Slide
      title={heading}
      description={sentence}
      action={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" render={<Link to={YOUR_SKILLS} />}>
            See your skills
          </Button>
          {/* Once the skill is learned, Try it (the row above) is the step's bold action, and this steps back. */}
          {learned ? (
            <Button onClick={another} variant="secondary">
              Record another
            </Button>
          ) : (
            <PrimaryAction onClick={another} size="md">
              Record another
            </PrimaryAction>
          )}
        </div>
      }
    >
      <PageRows className={STAGE_CARD}>
        <StoppedRow stopped={stopped} />
        {learning.loaded ? (
          <>
            <Separator />
            <LearningNextRow learning={learning} title={stopped.title} />
          </>
        ) : null}
      </PageRows>
    </Slide>
  );
}

/** One step: what it shows in the middle of the stage, and its heading, sentence and button along the bottom. */
function Slide({
  title,
  description,
  action,
  onBack,
  children,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  onBack?: () => void;
  children: ReactNode;
}) {
  return (
    <>
      {onBack ? (
        <Button
          className="absolute top-2 left-2 z-10"
          onClick={onBack}
          size="sm"
          variant="ghost"
        >
          <IconArrowLeft />
          Back
        </Button>
      ) : null}
      {/* Keyed by the step's title, so each step fades in as it replaces the last. */}
      <div
        className="liquid-fade-in flex flex-1 items-center justify-center px-4 pt-12 pb-4 md:px-6"
        key={title}
      >
        {children}
      </div>
      {/* The buttons go under the words once the two can't share a line without squeezing the sentence. */}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 px-4 pb-4 md:px-6 md:pb-6">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="font-semibold text-base tracking-[-0.01em]">
            {title}
          </h2>
          <p className="mt-1 max-w-[60ch] text-pretty text-muted-foreground text-sm leading-relaxed">
            {description}
          </p>
        </div>
        {action ? (
          <div className="shrink-0 max-sm:w-full [&>*]:max-sm:w-full">
            {action}
          </div>
        ) : null}
      </div>
    </>
  );
}

/**
 * A browser window with the Recorder's mark at the top of its tab, a form being filled in, and the steps the Recorder
 * keeps appearing beside it. Drawn rather than a picture, so it follows the theme. Decorative: the step's sentence says
 * what it shows.
 */
function RecorderIllustration() {
  return (
    <div
      aria-hidden="true"
      className="relative w-full max-w-sm select-none max-sm:pb-16"
    >
      {/* A browser window in the app's own surfaces: a card, its chrome a tonal strip with no rule under it. */}
      <div className="liquid-card overflow-hidden rounded-card">
        <div className="liquid-inset flex items-center gap-1.5 px-3 py-2">
          <span className="size-2 rounded-full bg-muted-foreground/30" />
          <span className="size-2 rounded-full bg-muted-foreground/30" />
          <span className="size-2 rounded-full bg-muted-foreground/30" />
          <span className="ml-2 flex-1 truncate rounded-full bg-card px-2.5 py-0.5 text-muted-foreground text-xs">
            expenses.example.com/new
          </span>
        </div>
        <div className="liquid-inset mx-auto mt-2 flex w-max items-center gap-2 rounded-full py-1 pr-1 pl-2.5 font-medium text-xs">
          <span className="size-1.5 rounded-full bg-destructive motion-safe:animate-pulse" />
          Recording
          <span className="rounded-full bg-card px-2 py-0.5 text-xs">Stop</span>
        </div>
        <div className="space-y-2 px-4 pt-3 pb-4 text-xs">
          <div className="h-1.5 w-2/5 rounded-full bg-muted-foreground/20" />
          <div className="liquid-inset flex justify-between rounded-sm px-2.5 py-1.5">
            <span className="text-muted-foreground">Amount</span>
            <span className="teach-type font-medium tabular-nums">42.50</span>
          </div>
          <div className="liquid-inset flex justify-between rounded-sm px-2.5 py-1.5">
            <span className="text-muted-foreground">Category</span>
            <span className="teach-type teach-delay-1 font-medium">Travel</span>
          </div>
          <span className="inline-block rounded-full bg-primary px-3 py-1 font-medium text-primary-foreground">
            Submit
          </span>
        </div>
      </div>
      {/* The steps the Recorder keeps: beside the window where there is room, under its corner on a phone. */}
      <div className="liquid-card absolute right-2 bottom-0 w-40 space-y-1.5 rounded-[var(--radius-lg)] bg-card p-2.5 text-muted-foreground text-xs shadow-glass-2 sm:top-14 sm:-right-28 sm:bottom-auto">
        {[
          "Opened expenses",
          "Typed Amount",
          "Chose Travel",
          "Clicked Submit",
        ].map((step, index) => (
          <div
            key={step}
            className="teach-step flex items-center gap-1.5"
            style={{ animationDelay: `${0.4 + index * 0.6}s` }}
          >
            <span className="size-1 shrink-0 rounded-full bg-success" />
            {step}
          </div>
        ))}
      </div>
    </div>
  );
}
