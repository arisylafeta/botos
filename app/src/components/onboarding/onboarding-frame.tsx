import {
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
} from "@tabler/icons-react";
import { createContext, type ReactNode, useContext, useState } from "react";
import AgentOrb from "@/components/agents/orb/agent-orb";
import { BrandName } from "@/components/edition/brand-name";
import { GlassButton } from "@/components/liquid-glass";
import { useThemeKey } from "@/components/states";
import { buttonVariants } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { appConfig } from "@/lib/generated/application-config";
import { cn } from "@/lib/utils";

/**
 * The frame every onboarding step sits in: one DOM, laid out two ways by CSS.
 *
 * FROM `lg` UP, TWO HALVES OVER THE WINDOW'S BACKDROP, words and real controls on the left and the
 * picture on the right. The left is the screen's one frosted pane, inset from the window's edge.
 * In it, one line with the product's name and where somebody is ("Step 1 of 3", left out when
 * there is only one step), then the step's heading and sentence, and Back and Continue along the
 * bottom of the pane, Back at its left and Continue at its right, where they sit at the same place
 * on every step however long its words are. On the right, filling the rest of the screen, the
 * step's picture, straight on the backdrop.
 *
 * THE STEP COMES FIRST, AND THE LIST IS ON DEMAND. The whole list of steps used to sit above the
 * heading, nine rows that pushed every step's words 300 to 640 px down a laptop's screen. Where
 * somebody is takes one line now, and pressing it opens the list over the page, where a step
 * already reached can be picked and the ones ahead cannot. Opening it moves nothing, so the step's
 * words and its buttons sit at the same height on every step and fit a 1280 by 700 window.
 *
 * BELOW `lg`, ONE COLUMN, for a phone: a round back chevron at the top left, the steps as dashes
 * across the top, the heading and its picture, and the buttons pinned to the bottom, full width,
 * on a frosted bar that fades out where the step scrolls under. No pane: the step is on the backdrop.
 *
 * The frame owns where things are, never what a step says. Back, the list and the buttons sit in
 * the same place on every step, so moving through onboarding never moves the control somebody is
 * about to press. Back is drawn twice, once for each layout, and only one is ever displayed: each
 * sits where its layout's reading order puts it, so the keyboard meets it where the eye does.
 *
 * AN OPTIONAL STEP HAS A SECOND BUTTON. "Not now" goes beside the primary (under it on a phone, the
 * same size and shape, quiet), and its place is kept when it goes (`reserveSecondary`), so the
 * primary does not move mid-step. A step can also have no primary at all, and then "Not now" is
 * the only way on: it takes the primary's place and is filled like a button, so it never reads as
 * a link. A footnote, where a step has one, sits just above the buttons.
 */
export function OnboardingFrame({
  titles,
  index,
  reached,
  onBack,
  onPick,
  primary,
  secondary,
  reserveSecondary = false,
  footnote,
  notice,
  intro,
  demo,
  demoFirst = false,
}: {
  /** Every step's name, in order. */
  titles: string[];
  /** Zero-based. */
  index: number;
  /** The furthest step reached: every step up to it can be picked from the list. */
  reached: number;
  onBack: () => void;
  onPick: (index: number) => void;
  /** The way forward. Absent on a step whose only way on is the second button. */
  primary?: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
    /** Drawn in the success colour with a check: what the button asked for has happened. */
    done?: boolean;
    /** Waiting on an answer, such as the browser's prompt: a spinner beside the label. */
    pending?: boolean;
    /** Submits this form instead of calling `onClick`. */
    form?: string;
  };
  /** A way past the step, such as Not now. */
  secondary?: { label: string; onClick: () => void };
  /** Keep the second button's place while it has none, so the primary doesn't move. */
  reserveSecondary?: boolean;
  /** A line about the step, just above the buttons. */
  footnote?: ReactNode;
  /** Said just above the buttons, such as a save that failed. */
  notice?: ReactNode;
  /** The heading, its sentence, and anything that belongs with them. */
  intro: ReactNode;
  /** The picture, or the step's own rows. */
  demo?: ReactNode;
  /** Below `lg`, the picture above the heading. */
  demoFirst?: boolean;
}) {
  const total = titles.length;
  const theme = useThemeKey();
  // One height and one shape for both buttons: a 52px capsule across a phone, 40px on a desktop.
  const shape =
    "h-[52px]! w-full rounded-full px-5 text-sm font-semibold lg:h-10! lg:w-auto lg:min-w-32";
  return (
    <div
      className="glass-backdrop grid min-h-svh w-full min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_auto_1fr_auto] text-foreground lg:h-svh lg:grid-cols-[minmax(28rem,36rem)_minmax(0,1fr)] lg:grid-rows-[auto_auto_1fr_auto]"
      data-onboarding-frame=""
    >
      {/*
       * THE ONE FROSTED PANE. On a desktop the words and the real controls sit on a pane of their
       * own, inset from the window's edge, and the picture sits beside it on the window's backdrop:
       * a curved split, in place of the straight rule that used to run down the middle. It is drawn
       * behind the left column's three rows rather than around them, so the header, the words and
       * the buttons stay the frame's own rows. A phone has no pane: the step sits on the backdrop.
       */}
      <div
        aria-hidden
        className="glass-pane pointer-events-none col-start-1 row-span-4 row-start-1 m-2 hidden rounded-panel border lg:block"
        data-onboarding-pane=""
      />

      {/*
       * In OpenBot Desktop on macOS the window's buttons sit over the page's top-left corner, where
       * the one-column layout puts Back (a 1000px window is one column). The desktop marks the page
       * (`data-desktop-titlebar`, macOS only), and draws them about 21–37px down, so the header then
       * starts 48px down, below them, in one column and in two.
       */}
      <header className="sticky top-0 z-10 col-start-1 row-start-1 lg:col-start-1 pt-[env(safe-area-inset-top)] max-lg:in-data-[desktop-titlebar=overlay]:pt-12 lg:in-data-[desktop-titlebar=overlay]:pt-12 lg:relative lg:px-10 lg:pt-10">
        {/* The phone's bar is frosted and fades out downwards, so the step scrolls under it with no rule. */}
        <div
          aria-hidden
          className="liquid-bar pointer-events-none absolute inset-x-0 top-0 -bottom-3 -z-10 [mask-image:linear-gradient(to_bottom,black_calc(100%-1.25rem),transparent)] lg:hidden"
        />
        {/*
         * The phone's chrome. Back is not drawn on the first step, rather than drawn disabled: there
         * is nowhere behind it, and a control that does nothing is one more thing a screen reader
         * stops on.
         */}
        <div className="relative flex h-[68px] items-center justify-center px-[76px] lg:hidden">
          {index > 0 ? (
            <button
              aria-label="Back"
              className="liquid-card liquid-press absolute left-4 grid size-11 place-items-center rounded-full border text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring"
              data-onboarding-back="phone"
              onClick={onBack}
              type="button"
            >
              <IconChevronLeft className="size-5" stroke={1.75} />
            </button>
          ) : null}
          {total > 1 ? <StepDashes index={index} total={total} /> : null}
        </div>
        <div className="hidden lg:flex lg:h-8 lg:items-center lg:justify-between lg:gap-4">
          <div className="text-sm flex items-center gap-2 font-semibold tracking-[-0.01em]">
            <AgentOrb size="24px" />
            <BrandName>{appConfig.brand.productName}</BrandName>
          </div>
          {titles.length > 1 ? (
            <StepMenu
              index={index}
              onPick={onPick}
              reached={reached}
              titles={titles}
            />
          ) : null}
        </div>
      </header>

      <div
        className={cn(
          "relative col-start-1 min-w-0 px-4 lg:col-start-1 lg:row-start-2 lg:px-10 lg:pt-20",
          demoFirst ? "row-start-3" : "row-start-2 pt-2",
        )}
        data-onboarding-intro=""
      >
        {intro}
      </div>

      {/*
       * On a desktop the picture fills its column by stretching, at most a screen tall, rather than
       * being set to the screen's height: a set height spanning every row would hand its height to
       * the empty last row before the step list got its own. No margin there either, which would
       * stop it short of the bottom. It has no fill and no rule of its own: it sits on the window's
       * backdrop, and the pane's curved edge is what parts it from the words.
       */}
      {demo ? (
        <div
          className={cn(
            "relative col-start-1 flex min-w-0 flex-col px-4 lg:sticky lg:top-0 lg:col-start-2 lg:row-span-4 lg:row-start-1 lg:my-0 lg:max-h-svh lg:overflow-y-auto lg:px-10 lg:py-10",
            demoFirst ? "row-start-2 mb-6" : "row-start-3 mt-8 mb-4",
          )}
          data-onboarding-demo=""
        >
          <div className="mx-auto w-full max-w-xl lg:my-auto">{demo}</div>
        </div>
      ) : null}

      {/*
       * On a phone, a step taller than the screen scrolls under the buttons rather than being cut
       * at them: the bar is frosted and fades out upwards, which says there is more, with no rule
       * across the screen. On a desktop they sit at the bottom of the pane, under the row that
       * takes up the space between them and the sentence: Back at its left edge and the way
       * forward at its right, in the same place on every step.
       */}
      <footer className="sticky bottom-0 isolate col-start-1 row-start-5 px-4 pt-3 pb-[max(env(safe-area-inset-bottom),20px)] lg:relative lg:col-start-1 lg:row-start-4 lg:px-10 lg:pt-8 lg:pb-10">
        <div
          aria-hidden
          className="liquid-bar pointer-events-none absolute inset-x-0 -top-6 bottom-0 -z-10 [mask-image:linear-gradient(to_top,black_calc(100%-2rem),transparent)] lg:hidden"
        />
        <div className="mx-auto flex w-full max-w-md flex-col gap-3 lg:mx-0 lg:max-w-none">
          {notice}
          {footnote ? (
            <p
              className="text-sm line-clamp-4 px-2 text-center text-pretty text-muted-foreground lg:text-xs lg:px-0 lg:text-left"
              data-onboarding-footnote=""
            >
              {footnote}
            </p>
          ) : null}
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-end">
            {index > 0 ? (
              <button
                className={cn(
                  buttonVariants({ variant: "ghost", size: "lg" }),
                  "text-sm hidden rounded-full pr-4 pl-2.5 font-medium text-muted-foreground hover:text-foreground lg:order-first lg:mr-auto lg:-ml-2.5 lg:inline-flex",
                )}
                data-onboarding-back="desktop"
                onClick={onBack}
                type="button"
              >
                <IconChevronLeft className="size-4" stroke={1.75} />
                Back
              </button>
            ) : null}
            {primary ? (
              /*
               * The one bold thing on the screen, and the only tinted glass. The glass is drawn
               * once, from the button's own colour, so it is keyed on the theme and on done: either
               * one changing draws it again in its new colour.
               */
              <GlassButton
                aria-busy={primary.pending ? true : undefined}
                className={cn(
                  shape,
                  // Last on a desktop, so the way forward is the rightmost button; first on a phone.
                  "lg:order-last",
                  primary.done
                    ? "bg-success text-primary-foreground"
                    : "bg-primary text-primary-foreground",
                )}
                data-done={primary.done ? "" : undefined}
                data-onboarding-primary=""
                data-pending={primary.pending ? "" : undefined}
                disabled={primary.disabled}
                form={primary.form}
                key={`${theme}-${primary.done ? "done" : "ready"}`}
                material="tinted"
                onClick={primary.form ? undefined : primary.onClick}
                type={primary.form ? "submit" : "button"}
              >
                <span className="inline-flex items-center gap-2">
                  {primary.done ? (
                    <IconCheck className="size-4.5" stroke={2} />
                  ) : null}
                  {primary.pending ? (
                    <span
                      aria-hidden
                      className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
                    />
                  ) : null}
                  {primary.label}
                </span>
              </GlassButton>
            ) : null}
            {secondary ? (
              <button
                className={cn(
                  // Quiet beside a primary; filled like a button where it is the only one.
                  buttonVariants({
                    variant: primary ? "ghost" : "secondary",
                    size: "lg",
                  }),
                  shape,
                  "font-medium",
                  primary &&
                    "text-muted-foreground hover:text-foreground lg:min-w-0",
                )}
                data-onboarding-secondary=""
                onClick={secondary.onClick}
                type="button"
              >
                {secondary.label}
              </button>
            ) : reserveSecondary ? (
              <div
                aria-hidden
                className="h-[52px] lg:hidden"
                data-onboarding-secondary-slot=""
              />
            ) : null}
          </div>
        </div>
      </footer>
    </div>
  );
}

/**
 * Where somebody is, on a desktop: "Step 1 of 3", which opens the list of steps over the page.
 *
 * In the list each step has a mark, done ones ticked and the one on screen filled. A step already
 * reached is a button back to it, and picking one closes the list; one ahead is only its name.
 *
 * SAID, NOT ONLY DRAWN. The marks are pictures and hidden, so what they show is said in words a
 * screen reader reads with the name: "Welcome to OpenBot, done", and "Book a demo, not yet
 * available" for a step ahead. The step on screen is `aria-current="step"`.
 */
function StepMenu({
  titles,
  index,
  reached,
  onPick,
}: {
  titles: string[];
  index: number;
  reached: number;
  onPick: (index: number) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        className="liquid-press text-sm -me-3 inline-flex h-8 items-center gap-2 rounded-full pr-2 pl-3 font-medium text-muted-foreground tabular-nums outline-none transition-colors duration-fast ease-out hover:bg-surface-hover hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring data-popup-open:bg-surface-hover data-popup-open:text-foreground"
        data-onboarding-steps=""
      >
        {/* The same dashes a phone shows, small: where somebody is, at a glance. */}
        <span aria-hidden className="flex items-center gap-1">
          {titles.map((title, at) => (
            <span
              className={cn(
                "h-1 rounded-full transition-colors duration-base ease-out motion-reduce:transition-none",
                at === index
                  ? "w-3 bg-foreground"
                  : at < index
                    ? "w-1 bg-foreground/45"
                    : "w-1 bg-foreground/15",
              )}
              key={title}
            />
          ))}
        </span>
        Step {index + 1} of {titles.length}
        <IconChevronDown aria-hidden className="size-3.5" stroke={1.75} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 gap-1 rounded-card p-1.5">
        <PopoverTitle className="text-xs px-2 pt-1.5 pb-0.5 font-medium text-muted-foreground">
          Steps
        </PopoverTitle>
        <nav aria-label="Onboarding steps">
          <ol className="flex flex-col gap-0.5">
            {titles.map((title, at) => {
              const current = at === index;
              const done = at < index;
              const pickable = !current && at <= reached;
              const body = (
                <>
                  <span
                    aria-hidden
                    className={cn(
                      "text-xs grid size-5 shrink-0 place-items-center rounded-full font-medium tabular-nums",
                      current
                        ? "bg-primary text-primary-foreground"
                        : done
                          ? "bg-foreground/8 text-foreground"
                          : "text-muted-foreground ring-1 ring-inset ring-foreground/15",
                    )}
                  >
                    {done ? (
                      <IconCheck className="size-3" stroke={2.5} />
                    ) : (
                      at + 1
                    )}
                  </span>
                  <span className="min-w-0 truncate">
                    <BrandName>{title}</BrandName>
                  </span>
                  {done ? (
                    <span className="sr-only">, done</span>
                  ) : !current && !pickable ? (
                    <span className="sr-only">, not yet available</span>
                  ) : null}
                </>
              );
              const row =
                "text-sm flex min-h-9 w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left";
              return (
                <li key={title}>
                  {pickable ? (
                    <button
                      className={cn(
                        row,
                        "text-foreground outline-none transition-colors duration-fast ease-out hover:bg-surface-hover active:bg-surface-pressed focus-visible:ring-3 focus-visible:ring-ring",
                      )}
                      data-onboarding-pick={at}
                      onClick={() => {
                        setOpen(false);
                        onPick(at);
                      }}
                      type="button"
                    >
                      {body}
                    </button>
                  ) : (
                    <div
                      aria-current={current ? "step" : undefined}
                      className={cn(
                        row,
                        current
                          ? "bg-surface-selected font-medium text-foreground"
                          : "text-muted-foreground",
                      )}
                    >
                      {body}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Where somebody is, as short dashes with the current one filled, on a phone.
 *
 * A progress bar to assistive technology, read as "Step 3 of 7": the dashes are a picture of that
 * sentence, so they are hidden and the sentence is what is announced.
 */
export function StepDashes({ index, total }: { index: number; total: number }) {
  return (
    <div
      aria-label="Onboarding progress"
      aria-valuemax={total}
      aria-valuemin={1}
      aria-valuenow={index + 1}
      aria-valuetext={`Step ${index + 1} of ${total}`}
      className="flex w-full min-w-0 max-w-56 items-center gap-1.5"
      role="progressbar"
    >
      {Array.from({ length: total }, (_, at) => (
        <span
          aria-hidden
          className={cn(
            "h-1 min-w-0 flex-1 rounded-full transition-colors duration-base ease-out motion-reduce:transition-none",
            at === index
              ? "bg-foreground"
              : at < index
                ? "bg-foreground/45"
                : "bg-foreground/15",
          )}
          data-current={at === index ? "" : undefined}
          // biome-ignore lint/suspicious/noArrayIndexKey: the dashes are positions, fixed in order.
          key={at}
        />
      ))}
    </div>
  );
}

/**
 * The name of the step being drawn, which is also its name in the list of steps. The wizard
 * provides it, so a step's heading and its place in the list can't say two different things.
 */
export const StepTitle = createContext<string | undefined>(undefined);

/**
 * A step's heading and sentence, the way every step draws them: centred on a phone, flush left in
 * the desktop's right pane. `children` is the sentence; `after` is a control that belongs with it.
 * The heading is the step's own title from the list unless `title` says otherwise.
 */
export function StepIntro({
  title: given,
  children,
  after,
}: {
  title?: ReactNode;
  children?: ReactNode;
  after?: ReactNode;
}) {
  const named = useContext(StepTitle);
  const title = given ?? named;
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center text-center lg:mx-0 lg:items-start lg:text-left">
      <h1 className="text-2xl font-semibold leading-tight tracking-[-0.02em] text-balance [overflow-wrap:anywhere] focus:outline-none lg:text-3xl">
        {typeof title === "string" ? <BrandName>{title}</BrandName> : title}
      </h1>
      {children ? (
        <div className="text-base mt-2 flex max-w-[42ch] flex-col gap-2 leading-relaxed text-pretty text-muted-foreground lg:mt-3">
          {children}
        </div>
      ) : null}
      {after ? <div className="mt-8 w-full">{after}</div> : null}
    </div>
  );
}
