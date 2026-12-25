import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { BotBrowserApiState } from "@openbot/shared/bot-browser";
import {
  IconAlertTriangle,
  IconArrowsMaximize,
  IconBrowser,
  IconDeviceDesktop,
  IconLock,
  IconMoon,
  IconWorld,
  IconX,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useFittedWidth } from "@/components/browser/fitted-window";
import { GlassIconButton, ShimmerBar } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  botBrowserKeys,
  botBrowserStateQueryOptions,
} from "@/lib/bot-browser/queries";
import { botsReason, supplySecret } from "@/lib/computers/control";
import {
  type ComputerState,
  computerStatusQueryOptions,
} from "@/lib/computers/queries";
import {
  readPageFrame,
  readScreenshot,
  type Screenshot,
  startComputer,
} from "@/lib/computers/screen";
import { useComputerControl } from "@/lib/computers/use-control";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { ChannelAvatar } from "../channels/avatar";
import { BotBrowserBar, BotRecordPanel, BotRecordToolbar } from "./bot-browser";
import { ComputerControlButton } from "./computer-controls";
import { LiveScreen, type LiveScreenHandle } from "./live-screen";
import { useElementVisible, usePageVisible } from "./preview-visibility";

/** Explicit blank-browser URLs use placeholder artwork; missing URL fields are treated as real pages. */
function isBlankBrowser(shot: Screenshot): boolean {
  if (shot.url === undefined) return false;
  const url = shot.url.trim();
  return url === "" || url === "about:blank";
}

/** The part of a URL worth putting on screen; the whole thing is rarely readable at this size. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** An address as an address bar draws it: the site, the rest of the address after it, and whether it is secure. */
function addressParts(
  url: string,
): { host: string; rest: string; secure: boolean } | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return null;
    const rest = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
    return {
      host: parsed.host,
      rest,
      secure: parsed.protocol === "https:",
    };
  } catch {
    return null;
  }
}

/**
 * What each finished turn opened, and the frame it ended on, kept outside any component.
 *
 * MODULE SCOPE, BECAUSE THE TILE DOES NOT SURVIVE. A transcript re-renders freely and remounts the
 * tiles in it, and anything held in component state goes with it: the fresh mount has no page yet,
 * behaves for one render like a live turn, and reaches for the live screen. Keyed on the tool call,
 * which is the identity of the turn rather than of the component drawing it.
 *
 * Bounded, because a long conversation is a lot of screenshots. Oldest out first, and a turn whose
 * frame has been dropped falls back to naming its page.
 */
type RememberedTurn = {
  page?: { url?: string; title?: string };
  frame?: { base64: string; url: string };
  /** Whether the server has already been asked, so a turn with no frame is not asked again. */
  asked?: boolean;
};
const REMEMBERED_TURNS = new Map<string, RememberedTurn>();
const MAX_REMEMBERED_TURNS = 40;

function rememberTurn(toolCallId: string, patch: RememberedTurn): void {
  const existing = REMEMBERED_TURNS.get(toolCallId) ?? {};
  /*
   * A FRAME IS WRITTEN ONCE, which is what the server's own insert says and what this has to agree
   * with. Letting a later write win is exactly what went wrong: the tile restored the right frame and
   * then replaced it, one render later, with a screenshot of whatever the Bot had open by then.
   */
  const merged: RememberedTurn = { ...existing, ...patch };
  if (existing.frame) merged.frame = existing.frame;
  REMEMBERED_TURNS.delete(toolCallId);
  REMEMBERED_TURNS.set(toolCallId, merged);
  while (REMEMBERED_TURNS.size > MAX_REMEMBERED_TURNS) {
    const oldest = REMEMBERED_TURNS.keys().next().value;
    if (oldest === undefined) break;
    REMEMBERED_TURNS.delete(oldest);
  }
}

/** Default browser viewport ratio, reserved before the first screenshot arrives. */
const DEFAULT_ASPECT_RATIO = 1280 / 800;

/** Minimum readable inline screen size. */
const DEFAULT_MIN_WIDTH = 320;
const DEFAULT_MIN_HEIGHT = 200;

/** Preload without failing the poll loop when a frame cannot be decoded early. */
async function preloadFrame(base64: string): Promise<void> {
  try {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
  } catch {
    // Let the visible image element handle decode failures.
  }
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * How long a computer may go without a frame before that is worth telling anybody.
 *
 * GENEROUS ON PURPOSE. A first start pulls an image, schedules a pod and launches a browser, and a
 * minute is ordinary. The panel used to call the first frameless poll a problem, so every cold start
 * opened on "Can't show the screen right now… ask an admin", in front of a person whose computer was
 * doing exactly what it should. Past the server's own wait for a cold start, with room to spare.
 */
const STARTUP_GRACE_MS = 150_000;

/** How often a computer that has not drawn a frame yet is asked where it is. */
const STATUS_POLL_MS = 2_000;

/** Identical frames in a row that mean the page has stopped changing. */
const SETTLED_FRAMES = 3;

/** Hard cap for post-action polling on pages that never settle. */
const SETTLE_TIMEOUT_MS = 30_000;

/** Short confirmation window after a secret is sent to the page. */
const SECRET_CONFIRM_MS = 6_000;

/**
 * What the frame says when there is no picture in it.
 *
 * Shared by the card and the full-size view because it is the same fact at either size, and because
 * the full-size view is now reachable with nothing to draw: the wheel lives down there, so a person
 * whose Bot is looking at a blank browser — or whose screen cannot be read at all — has to be able
 * to open it and be told why it is empty, rather than find a disabled frame and no way in.
 */
function NothingToSee({
  problem,
  blankBrowser,
  settled,
  page,
  waiting,
  owner = "the Bot's",
  minimal = false,
}: {
  problem: string | null;
  blankBrowser: boolean;
  /**
   * Why there is no picture yet, when the reason is ordinary.
   *
   * `starting` is a computer on its way up, which on a first start takes about a minute; `asleep` is
   * one that is off and starts on the Bot's next action. Neither is a problem and neither is drawn as
   * one. A problem is only what is left after a generous wait, or a computer the server says it
   * cannot reach.
   */
  waiting?: "starting" | "asleep" | undefined;
  /** Whose computer, possessive and lower case: "Sales's", or "the Bot's" without a name. */
  owner?: string;
  /** Whether this is a turn that has finished, rather than the browser as it is now. */
  settled?: boolean;
  /** The page that turn opened, named when there is no picture of it. */
  page?: { url?: string; title?: string } | undefined;
  /** Whisper-quiet empty state for the Artifact Pane browser and its maximized window. */
  minimal?: boolean;
}) {
  return (
    <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground text-xs">
      {settled ? (
        page?.url ? (
          <>
            <IconBrowser
              aria-hidden="true"
              className="size-5 text-muted-foreground/60"
              stroke={1.5}
            />
            <span className="font-medium text-foreground text-sm">
              {page.title || "A page"}
            </span>
            <span className="break-all font-mono text-[11.5px]">
              {hostOf(page.url)}
            </span>
          </>
        ) : null
      ) : problem ? (
        minimal ? (
          <>
            <IconAlertTriangle
              aria-hidden="true"
              className="size-5 text-destructive/80"
              stroke={1.6}
            />
            <span className="max-w-xs text-pretty text-foreground/80">
              {problem}
            </span>
          </>
        ) : (
          <>
            <span className="flex size-9 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <IconAlertTriangle
                aria-hidden="true"
                className="size-4.5"
                stroke={1.75}
              />
            </span>
            <span className="font-medium text-foreground text-sm">
              Can't show the screen right now
            </span>
            <span className="max-w-xs text-pretty text-foreground/80">
              {problem}
            </span>
            <span className="max-w-xs text-pretty">
              The Bot may still be working. If this keeps happening, ask an
              admin to check its Computer.
            </span>
          </>
        )
      ) : waiting === "starting" ? (
        minimal ? (
          <>
            <IconWorld
              aria-hidden="true"
              className="size-5 text-muted-foreground/50"
              stroke={1.5}
            />
            <ShimmerBar h={6} round w="72px" />
            <span role="status">Starting browser…</span>
          </>
        ) : (
          <>
            <span className="flex size-9 items-center justify-center rounded-full bg-foreground/[0.05] text-muted-foreground">
              <IconDeviceDesktop
                aria-hidden="true"
                className="size-4.5"
                stroke={1.6}
              />
            </span>
            <ShimmerBar h={8} round w="96px" />
            <span className="max-w-xs text-pretty" role="status">
              Starting {owner} computer. The first start takes about a minute.
            </span>
          </>
        )
      ) : waiting === "asleep" ? (
        minimal ? (
          <>
            <IconMoon
              aria-hidden="true"
              className="size-5 text-muted-foreground/50"
              stroke={1.5}
            />
            <span role="status">Browser is off</span>
          </>
        ) : (
          <>
            <span className="flex size-9 items-center justify-center rounded-full bg-foreground/[0.05] text-muted-foreground">
              <IconMoon aria-hidden="true" className="size-4.5" stroke={1.6} />
            </span>
            <span className="max-w-xs text-pretty" role="status">
              {capitalise(owner)} computer is off. It starts when the Bot next
              uses it.
            </span>
          </>
        )
      ) : blankBrowser ? (
        <>
          <IconWorld
            aria-hidden="true"
            className="size-5 text-muted-foreground/50"
            stroke={1.5}
          />
          <span>No page open</span>
        </>
      ) : minimal ? (
        <>
          <IconWorld
            aria-hidden="true"
            className="size-5 text-muted-foreground/50"
            stroke={1.5}
          />
          <span>No page open</span>
        </>
      ) : (
        <>
          <span className="flex size-9 items-center justify-center rounded-full bg-foreground/[0.05] text-muted-foreground">
            <IconDeviceDesktop
              aria-hidden="true"
              className="size-4.5"
              stroke={1.6}
            />
          </span>
          <span>Waiting for the Bot's screen…</span>
        </>
      )}
    </span>
  );
}

/**
 * The Bot's browser as a window, in the live full-size view: its bar (tabs, the address, back, forward and reload) over
 * its page, framed as one, the page as large as the space left allows at the browser's own shape. The Browser page
 * draws the person's own browser the same way (`components/browser/browser-screen.tsx`), the page inside the tabs'
 * panel with the address. The window is sized to its page (`useFittedWidth`), centred in the space, so the page fills
 * the window with no blank band under or beside it whatever the window's shape. A turn that is over is a picture rather
 * than a browser, and is drawn as it always was.
 */
function BrowserWindow({
  live,
  botId,
  bar,
  aspectRatio,
  onNavigated,
  toolbarEnd,
  children,
}: {
  live: boolean;
  botId: string;
  /** The Bot's browser as this person sees it; undefined until it first answers, when the page is drawn barless. */
  bar: BotBrowserApiState | undefined;
  /** The page's shape, width over height: the browser behind it has a fixed one. */
  aspectRatio: number;
  /** An address typed in the bar went: the keyboard goes back to the page. */
  onNavigated: () => void;
  /** Optional compact control at the end of the address toolbar (e.g. inline Record popover). */
  toolbarEnd?: ReactNode;
  children: ReactNode;
}) {
  const space = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const width = useFittedWidth(space, frame, aspectRatio, { shown: live });
  if (!live) return children;
  return (
    // Never less than a screen a person can work in: in a short window the card grows past it and the view scrolls.
    // Top-aligned, as the wheel's column beside it is.
    //
    // `basis-0`, a length: the space is what the card has left once the wheel and Record have theirs, in a narrow
    // window too, where they are under it. `flex-1` alone starts from 0%, which in a card as tall as its content is
    // the page's own height at the window's full width: the page took the window and Record was below the fold,
    // where a person scrolling over the Bot's page (which scrolls that page) never found it.
    <div
      ref={space}
      className="flex min-h-80 min-w-0 flex-1 basis-0 items-start justify-center"
    >
      {/* Matches ScreenBrowser's single tonal rounded well (`liquid-inset rounded-float`). */}
      <div
        ref={frame}
        className="liquid-inset flex w-full min-w-0 flex-col rounded-float"
        style={width === undefined ? undefined : { width }}
      >
        <BotBrowserBar
          botId={botId}
          onNavigated={onNavigated}
          state={bar}
          toolbarEnd={toolbarEnd}
        >
          {/* The page is a rounded card 8px inside the window's well, matching ScreenBrowser. */}
          <div className={cn("px-2 pb-2", !bar && "pt-2")}>
            <div className="overflow-hidden rounded-card border border-hairline bg-background">
              {children}
            </div>
          </div>
        </BotBrowserBar>
      </div>
    </div>
  );
}

/**
 * Who has the wheel and Record, in a live full-size view: a column beside the Bot's browser in a wide window, so the
 * page takes the window's height, and under it in a narrow one, where the page takes the height they leave
 * (`BrowserWindow`), so Record is on screen without scrolling. A container, so Record lays itself out by the width
 * it is given here: one column beside the browser, two under it (`BotRecordPanel`). A turn that is over keeps them
 * where they always were.
 */
function WheelColumn({
  live,
  children,
}: {
  live: boolean;
  children: ReactNode;
}) {
  if (!live) return children;
  return (
    <div
      className="@container flex min-w-0 flex-col gap-3 border-sidebar-border/60 bg-sidebar/40 p-3.5 max-lg:border-t lg:min-h-0 lg:w-72 lg:shrink-0 lg:overflow-y-auto lg:border-l"
      data-slot="wheel-column"
    >
      {children}
    </div>
  );
}

type Props = {
  /** Which computer to watch. One shared computer unless each Bot has been given its own. */
  computerId: string;
  /** Off by default so idle Bot screens do not poll indefinitely. */
  active?: boolean;
  intervalMs?: number;
  /** Width divided by height. Overridable for a Bot whose computer is not the default shape. */
  aspectRatio?: number;
  minWidth?: number;
  minHeight?: number;
  /** Whose screen this is, drawn as a small badge over the frame. Absent, no badge is drawn. */
  name?: string;
  /**
   * The page this turn left the browser on, for a turn that has finished.
   *
   * A conversation is a record, and a record must not change its mind. Without this, reopening a
   * conversation made every past turn fetch the screen as it is now, so an answer about Hacker News
   * from an hour ago sat under a picture of whatever the Bot has open today. The frame was live, the
   * caption was not, and the turn read as though it had browsed somewhere it never went.
   */
  page?: { url?: string; title?: string };
  /**
   * Whether the turn this tile belongs to has ended.
   *
   * SEPARATE FROM HAVING A PAGE. A navigation that was refused, failed or stopped ends without one,
   * and a tile that decided history by "do I have a page" left exactly those turns polling the live
   * screen for ever, under an answer that had nothing to do with what was on it.
   */
  finished?: boolean;
  /**
   * The tool call this tile belongs to, which is what a kept frame is filed under.
   *
   * Without it the tile can still name the page; with it, it can show the page. Optional because the
   * side panel is not a turn and has nothing to remember.
   */
  toolCallId?: string;
  /** How long to wait for a first frame before calling it a problem. Shortened by tests. */
  startupGraceMs?: number;
  /** Rendered inside the Artifact Pane's Browser tab (calmer borderless-feeling surface). */
  inPane?: boolean;
};

export function ComputerView({
  computerId,
  active = true,
  intervalMs = 1000,
  aspectRatio = DEFAULT_ASPECT_RATIO,
  minWidth = DEFAULT_MIN_WIDTH,
  minHeight = DEFAULT_MIN_HEIGHT,
  name,
  page,
  finished,
  toolCallId,
  startupGraceMs = STARTUP_GRACE_MS,
  inPane = false,
}: Props) {
  const [shot, setShot] = useState<Screenshot | null>(null);
  /**
   * The last screenshot that was attempted and failed. Held, not shown: see `shownProblem` below.
   */
  const [problem, setProblem] = useState<string | null>(null);
  /** What the last poll said about a computer that is not ready, which it says without waking it. */
  const [polledState, setPolledState] = useState<ComputerState | null>(null);
  /** Set once a computer has gone `startupGraceMs` without a frame. */
  const [stalled, setStalled] = useState(false);
  const [expanded, setExpanded] = useState(false);
  /** The full-size view's live screen, which the bar hands the keyboard back to once an address goes. */
  const screen = useRef<LiveScreenHandle>(null);
  const [streamProblem, setStreamProblem] = useState<string | null>(null);
  /** A dropped live stream being retried on its own. A badge, never the overlay. */
  const [reconnecting, setReconnecting] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  /**
   * A finished turn is history, and history is not polled.
   *
   * While a turn runs, the frames are that turn's own and freeze where it left them, which is right.
   * Reopening the conversation later is the case this guards: the component mounts with no frame,
   * and fetching one would put today's page under yesterday's answer. It shows the page that turn
   * actually left open instead, which is the thing being remembered.
   *
   * `page` is what marks a turn as settled history rather than one still going, so a caller that
   * knows nothing about the page keeps the old behaviour and nothing regresses.
   *
   * DELIBERATELY NOT "AND WE HAVE NO FRAME YET". That is what this said first, and it undid itself:
   * restoring the kept frame set the frame, which made the turn stop counting as history, which
   * restarted the polling this exists to prevent, which replaced the restored picture with the live
   * one. The turn being over is the fact; whether a picture has arrived yet is not.
   */
  if (toolCallId && page?.url) rememberTurn(toolCallId, { page });
  const knownPage =
    page?.url !== undefined
      ? page
      : toolCallId
        ? REMEMBERED_TURNS.get(toolCallId)?.page
        : undefined;
  const keptFrame = toolCallId
    ? (REMEMBERED_TURNS.get(toolCallId)?.frame ?? null)
    : null;
  /** Bumped when a frame arrives, because the store it lands in is not React state. */
  const [, setFrameArrived] = useState(0);

  const settled = !active && (finished || Boolean(knownPage));
  const {
    control,
    busy: changingControl,
    change: changeControl,
    problem: controlProblem,
    refresh: refreshControl,
    someoneElse,
  } = useComputerControl(computerId, !settled);
  /** Held only until it is sent. Never lifted into a URL, a log, or anything that outlives this form. */
  const [secret, setSecret] = useState("");
  const [secretProblem, setSecretProblem] = useState<string | null>(null);
  const [sendingSecret, setSendingSecret] = useState(false);
  const pageVisible = usePageVisible();
  const [previewRef, previewIntersecting] = useElementVisible<HTMLElement>();
  /** The signed-in person holds the wheel. Someone else holding it on a shared Bot is not them driving. */
  const driving =
    control?.holder === "human" && !control.transitioning && !someoneElse;
  /** Read by the polling loop without restarting it on control changes. */
  const drivingRef = useRef(false);
  drivingRef.current = driving;

  /** Secret prompts keep the screen live even though the human does not hold the wheel. */
  const secretPending = Boolean(control?.secretWanted);
  const secretPendingRef = useRef(false);
  secretPendingRef.current = secretPending;
  // A new request is a fresh start: what went wrong with the last one is not news about it.
  const secretAsked = control?.secretId ?? control?.secretWanted;
  useEffect(() => {
    if (secretAsked) setSecretProblem(null);
  }, [secretAsked]);
  // Held in a ref so a slow response cannot overwrite a newer frame after the component moved on.
  const generation = useRef(0);
  /** Force a short watch window after non-Bot actions such as secret entry. */
  const watchUntil = useRef(0);

  const visualVisible = pageVisible && (expanded || previewIntersecting);
  /**
   * The full-size view is showing the live stream, which is the screen as it is, frame by frame.
   *
   * The screenshot poll stops then. It went on underneath, once a second: a full-size PNG taken in the
   * same browser the person was driving, and a re-render of this whole view, which showed as a hitch
   * every second and a caret that blinked out. Worked out the same way `showLiveScreen` is below.
   */
  const liveStreamOpen =
    expanded &&
    !settled &&
    (driving || (shot !== null && !isBlankBrowser(shot)));
  const polling = visualVisible && !liveStreamOpen;

  /*
   * The frame this turn's page was showing, fetched once and then kept.
   *
   * A READ, AND ONLY A READ. The tile used to capture the frame itself once the turn went inactive,
   * and it kept filing the wrong picture: a reopened turn and one that has just finished look
   * identical from in here, the same computer is driven by other conversations between the two, and
   * a resumed computer starts blank. The frame is now taken on the server the moment the navigation
   * succeeds, which is the one moment the screen is certainly showing the page that was asked for,
   * so there is nothing left here to race.
   */
  useEffect(() => {
    if (!toolCallId || !settled) return;
    const remembered = REMEMBERED_TURNS.get(toolCallId);
    /*
     * Asked once per turn, answer or not. Without remembering the empty answer, every turn from
     * before this shipped refetched nothing on every remount, which on a long transcript is one
     * pointless request per turn per scroll.
     */
    if (remembered?.frame || remembered?.asked) return;
    let current = true;

    void (async () => {
      const stored = await readPageFrame(computerId, toolCallId);
      if (!current) return;
      rememberTurn(toolCallId, {
        asked: true,
        ...(stored ? { frame: { base64: stored.frame, url: stored.url } } : {}),
      });
      if (stored) setFrameArrived((n) => n + 1);
    })();

    return () => {
      current = false;
    };
  }, [computerId, toolCallId, settled]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `secretPending` intentionally restarts settled polling.
  useEffect(() => {
    if (settled) return;
    if (!polling) return;
    const mine = ++generation.current;
    let timer: ReturnType<typeof setTimeout>;
    // Consecutive identical frames observed during post-action settling.
    let unchanged = 0;
    let lastFrame = "";
    const graceStartedAt = Date.now();

    /** Continue while active, human-driven, secret-pending, or not yet visually settled. */
    const shouldContinue = () => {
      if (active) return true;
      if (drivingRef.current) return true;
      if (secretPendingRef.current) return true;
      if (Date.now() < watchUntil.current) return true;
      if (Date.now() - graceStartedAt > SETTLE_TIMEOUT_MS) return false;
      return unchanged < SETTLED_FRAMES;
    };

    // Always fetch at least one frame; only repeated refreshes are conditional.
    const tick = async () => {
      try {
        const { frame, error, notReady } = await readScreenshot(computerId);
        if (generation.current !== mine) return;

        if (notReady) {
          /*
           * Asleep or starting, said by the server without waking the computer. Not a problem:
           * nothing has failed, so the last failure (if any) is no longer the news.
           */
          setPolledState(notReady.state);
          setProblem(null);
          /*
           * A frame from before the computer went to sleep is not what it shows now, and keeping it
           * would also keep the live stream mounted, which reconnects to a computer nobody woke.
           */
          setShot(null);
        } else if (!frame) {
          setProblem(error ?? "The screen isn't available right now.");
          /*
           * The state is unknown again, not whatever the last not-ready answer said. A stale
           * "absent" would keep calling a computer that is failing "off", and an off computer is
           * never timed out, so the failure would never be shown. Cleared, the status read resumes.
           */
          setPolledState(null);
        } else {
          // Exact byte comparison is the settling signal.
          unchanged = frame.base64 === lastFrame ? unchanged + 1 : 0;
          lastFrame = frame.base64;
          // Decode before swapping to avoid blanking the visible image during data URL changes.
          await preloadFrame(frame.base64);
          if (generation.current !== mine) return;
          setShot(frame);
          setProblem(null);
          setPolledState(null);
        }
      } finally {
        if (generation.current === mine && shouldContinue()) {
          timer = setTimeout(tick, intervalMs);
        }
      }
    };

    void tick();
    return () => {
      generation.current++;
      clearTimeout(timer);
    };
  }, [computerId, active, intervalMs, secretPending, settled, polling]);

  /*
   * Where the computer is in its life, until there is a picture to show.
   *
   * The status route never wakes a computer, so this is safe to poll while one is starting. It is
   * what the panel knows before its first screenshot has come back, and the only word on a computer
   * the server cannot reach. Once a frame arrives the frame is the answer and this stops asking, and
   * so it does while the screenshot poll is itself reporting the state, which it does every second.
   * A failed status read is "not known yet", never a problem in itself.
   */
  const status = useQuery({
    ...computerStatusQueryOptions(computerId),
    enabled: !settled && visualVisible && shot === null && polledState === null,
    refetchInterval: STATUS_POLL_MS,
    retry: false,
  });
  /**
   * The fresher of the two answers: the poll that just ran, else the status read. A state a newer
   * server sends that this app doesn't know is none of the ones below: the screen waits for a frame.
   */
  const computerState: string | undefined = polledState ?? status.data?.state;
  /*
   * OPENING THE SCREEN STARTS A COMPUTER THAT IS OFF. Once, for the state the screen was opened on.
   *
   * Nothing this view reads starts a computer, so one that was off stayed off however long a person
   * looked at it, and the only way to see the Bot's browser was to ask the Bot to do something. A
   * person opening the screen is asking to see the computer, so the server is told, and starts it.
   *
   * Only the screen beside a conversation, which a person opens: a card in a turn is drawn by
   * scrolling past it, and its computer is started by the Bot's action. And only for what the screen
   * found when it opened. A computer that goes off later, in front of a person who left the screen
   * open, stays off: nobody opened anything, and starting it again would keep every computer with a
   * screen left open running for ever.
   */
  const openedOn = useRef<string | null>(null);
  const [startAsked, setStartAsked] = useState(false);
  // A picture is a computer that is up, whatever the state reads have or have not said yet.
  const hasFrame = shot !== null;
  useEffect(() => {
    if (toolCallId || settled || !visualVisible) return;
    if (!computerState && !hasFrame) return;
    if (openedOn.current === computerId) return;
    openedOn.current = computerId;
    if (computerState !== "absent") return;
    /*
     * "Starting" only once the server says it is. Until then, and for a server that has no such
     * call or refuses it, the screen says what it always said: the computer is off.
     */
    void startComputer(computerId).then((state) => {
      if (state === "starting" || state === "ready") setStartAsked(true);
    });
  }, [computerId, computerState, hasFrame, settled, toolCallId, visualVisible]);
  useEffect(() => {
    // Up, or on its way: what the server says is the news again, and a later "off" is one.
    if (computerState && computerState !== "absent") setStartAsked(false);
  }, [computerState]);
  /**
   * Off, and staying off until the Bot uses it. In a turn, an absent computer is one the Bot's action
   * is about to start, and one this screen has just asked for is on its way.
   */
  const asleep = computerState === "absent" && !toolCallId && !startAsked;
  /** Waiting for a first frame, for a reason that can end. A computer that is off waits for the Bot. */
  const waitingForFrame = !settled && visualVisible && shot === null && !asleep;

  useEffect(() => {
    if (!waitingForFrame) {
      setStalled(false);
      return;
    }
    const timer = setTimeout(() => setStalled(true), startupGraceMs);
    return () => clearTimeout(timer);
  }, [waitingForFrame, startupGraceMs]);

  /*
   * Input forwarding lives in LiveScreen on the socket. The full-size view is a Base UI dialog, so
   * it closes on Escape, keeps Tab inside itself and makes the page behind it inert. A screen being
   * driven takes Tab as a key for the Bot's browser and lets Escape through, which takes the
   * keyboard off it on the way out.
   */
  const opener = useRef<HTMLElement | null>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const openExpanded = () => {
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setExpanded(true);
  };
  /** Back to what opened it, or to the picture that opens it when that has gone. */
  const focusAfterClose = () =>
    opener.current?.isConnected
      ? opener.current
      : expandButton.current?.isConnected
        ? expandButton.current
        : true;

  /*
   * The Bot's browser as the person working in it sees it: the bar above the screen and Record under it. Read only
   * while the screen is open full size and live, every second, as the screen itself is watched; a finished turn is a
   * record and has neither.
   */
  const botBrowser = useQuery({
    ...botBrowserStateQueryOptions(computerId),
    enabled: expanded && !settled,
  });
  /*
   * Read again the moment the wheel changes hands, rather than up to a second later: the bar and Record go live, or
   * still, with the button the person just pressed.
   */
  const holder = control ? `${control.holder}:${control.heldBy ?? ""}` : null;
  useEffect(() => {
    if (holder === null) return;
    void queryClient.invalidateQueries({
      queryKey: botBrowserKeys.state(computerId),
    });
  }, [computerId, holder]);
  /** Whether the full-size view draws the Bot's browser's bar over the screen. A turn that is over has none. */
  const barState = settled ? undefined : botBrowser.data;

  // Always render the card frame; help/secret controls live below the conditional picture.
  /*
   * A finished turn is never "blank": it opened a page, and that is what it shows or names. Only a
   * live browser can be sitting on about:blank.
   */
  const blankBrowser = !settled && shot ? isBlankBrowser(shot) : false;

  const owner = name ? `${name}'s` : "the Bot's";
  /**
   * The problem worth showing, which is not the same as the last one that happened.
   *
   * A computer the server says it cannot reach is a problem at once. Anything else that failed is
   * shown only once the wait has run past what a start can take, because before then a failed
   * screenshot is far more often a browser still launching than a broken computer.
   */
  const shownProblem =
    computerState === "unreachable"
      ? `${capitalise(owner)} computer can't be reached right now.`
      : stalled
        ? (problem ?? "It's taking longer than usual to start.")
        : null;
  /**
   * The calm sentence, when there is no picture and nothing wrong.
   *
   * A ready computer that has simply not sent its first frame yet keeps the plain "Waiting for the
   * Bot's screen…", and so does one whose state is not known yet: saying "Starting" over a computer
   * that is already running would be the panel inventing a delay. A failed screenshot from a computer
   * that is not known to be ready is read as one still coming up.
   */
  const waiting: "starting" | "asleep" | undefined = asleep
    ? "asleep"
    : computerState === "starting" ||
        computerState === "absent" ||
        (problem !== null && computerState !== "ready")
      ? "starting"
      : undefined;

  /*
   * Sized from the ratio, never from the payload, so the frame is identical while a screen is
   * loading, once it arrives, and while the browser has nothing open. A blank browser used to
   * collapse to a strip of text; that made the panel change shape the moment a page opened, and a
   * surface whose whole job is showing a screen kept surprising the layout around it.
   */
  const frameStyle = { aspectRatio, minWidth, minHeight };
  /**
   * What this tile draws: the kept frame for a turn that is over, the live one while it runs.
   *
   * A finished turn never draws `shot`. It may hold one, caught in the render between mounting and
   * its result arriving, and that frame is of whatever the Bot has open now rather than of this turn.
   */
  const drawn = settled
    ? keptFrame
    : shot
      ? { base64: shot.base64, url: shot.url ?? "" }
      : null;
  /** Whether there is a page to draw. A blank browser and an unreadable screen are both "no". */
  const showScreen = drawn !== null && !blankBrowser;
  /**
   * Whether the full-size view has a stream worth opening.
   *
   * Nothing to draw, and it says so in the same words the card does — but somebody holding the wheel
   * gets the live socket whatever is on it, because once a person is driving the stream is the truth
   * about the page and a placeholder over it would be the view arguing with them.
   */
  const showLiveScreen = !settled && (showScreen || driving);
  /**
   * Whether the wheel in somebody's hands is the wheel THIS tile is showing.
   *
   * A person can take control mid-navigation, and the turn then settles under them. `driving` stays
   * true, because it is true: they are driving the browser. It is just not the browser in this
   * picture any more. Left ungated, the frozen tile asserted "You have control" over a page from an
   * hour ago, with the hand-back footer already gone and the backdrop refusing to close because it
   * believed somebody was driving it.
   */
  const wheelHere = driving && !settled;
  /** What the Bot asked for the wheel for, when it asked. Never the person's own take. */
  const reason = botsReason(control);

  const polledScreen = showScreen ? (
    <img
      src={`data:image/png;base64,${drawn.base64}`}
      alt="What the Bot is looking at"
      // Keep unexpected screenshot dimensions inside the reserved frame.
      className="absolute inset-0 h-full w-full object-contain opacity-100 transition-opacity duration-slow ease-out starting:opacity-0"
    />
  ) : null;

  /** Where the browser in the picture is, by host: the page drawn now, or the page a finished turn left it on. */
  const pageUrl = showScreen
    ? drawn?.url
    : settled
      ? knownPage?.url
      : undefined;
  const address = pageUrl ? addressParts(pageUrl) : null;

  /*
   * A TURN THAT IS OVER AND OPENED NO PAGE DRAWS NOTHING.
   *
   * The frame is reserved at the screen's shape so that a page still loading does not move the
   * conversation around it, and that is still what a running turn gets. A turn refused by a boundary,
   * stopped or failed has no page coming, and its reserved frame was a grey box the width of the
   * conversation between the Bot's sentence and its answer, saying only "This turn did not open a
   * page." The answer says what happened; the navigation's own line says it was tried (computer-tools).
   */
  const nothingOpened = settled && !knownPage?.url && keptFrame === null;
  if (nothingOpened) return null;

  return (
    <>
      {/* A container, so the status over the picture can be compact in the narrow side panel (a glimpse) and roomy
          where the card is wide in the conversation. */}
      <figure
        ref={previewRef}
        className={cn(
          "@container overflow-hidden",
          inPane
            ? "liquid-inset flex flex-col rounded-float p-1.5"
            : "rounded-card border border-sidebar-border/80 bg-background shadow-glass-1",
        )}
      >
        {/*
          Minimal browser chrome bar matching ScreenBrowser: compact Bot avatar + rounded-full
          domain/URL pill + subtle live dot + crisp circular maximize icon button.
        */}
        {address || name || !settled ? (
          <div
            className={cn(
              "flex shrink-0 items-center gap-1.5",
              inPane
                ? "h-8 px-1 pb-1.5"
                : "h-9 gap-2 border-sidebar-border/60 border-b bg-card/50 pr-1.5 pl-2",
            )}
          >
            {inPane && address ? (
              <span className="flex shrink-0 items-center">
                <ChannelAvatar participantIds={[computerId]} size={16} />
              </span>
            ) : null}
            {address || name ? (
              <figcaption
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-1.5 rounded-full px-2.5 text-xs",
                  inPane
                    ? "h-7 border border-hairline bg-background/80"
                    : "h-6.5 bg-foreground/[0.05]",
                )}
              >
                {address ? (
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    {address.secure ? (
                      <IconLock
                        aria-hidden="true"
                        className="size-3 shrink-0 text-muted-foreground"
                        stroke={1.75}
                      />
                    ) : (
                      <IconWorld
                        aria-hidden="true"
                        className="size-3 shrink-0 text-muted-foreground"
                        stroke={1.75}
                      />
                    )}
                    <span className="min-w-0 truncate">
                      <span className="font-medium text-foreground">
                        {address.host}
                      </span>
                      <span className="text-muted-foreground">
                        {address.rest}
                      </span>
                    </span>
                  </span>
                ) : (
                  <span className="flex min-w-0 flex-1 items-center gap-1.5 font-medium text-foreground">
                    <ChannelAvatar participantIds={[computerId]} size={14} />
                    <span className="truncate">{name}</span>
                  </span>
                )}
              </figcaption>
            ) : (
              <span className="flex-1" />
            )}
            <div className="flex shrink-0 items-center gap-1">
              {showScreen && !settled ? (
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full bg-ring motion-safe:animate-pulse"
                />
              ) : null}
              <button
                aria-label="Open the Bot's screen full size"
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.07] hover:text-foreground focus-visible:ring-[2px] focus-visible:ring-(--focus-ring)"
                onClick={openExpanded}
                ref={expandButton}
                title="Expand browser"
                type="button"
              >
                <IconArrowsMaximize
                  aria-hidden="true"
                  className="size-3.5"
                  stroke={1.75}
                />
              </button>
            </div>
          </div>
        ) : null}

        {/* Unobstructed full-bleed viewport: rounded card inside the tonal well when inPane. */}
        <div
          className={cn(
            "relative bg-background",
            inPane && "overflow-hidden rounded-card border border-hairline",
          )}
        >
          <button
            aria-label="Preview of the Bot's screen. Click to expand."
            className={cn(
              "relative block w-full cursor-pointer outline-none after:pointer-events-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-(--focus-ring) focus-visible:after:ring-inset",
              inPane ? "bg-background" : "bg-muted/40",
            )}
            onClick={openExpanded}
            style={frameStyle}
            type="button"
          >
            {polledScreen}

            {showScreen ? null : (
              <NothingToSee
                blankBrowser={blankBrowser}
                minimal={inPane}
                owner={owner}
                page={knownPage}
                problem={shownProblem}
                settled={settled}
                waiting={waiting}
              />
            )}
          </button>
        </div>

        {/* Sleek minimal control bar below the viewport. */}
        {!settled && !(driving && !control?.transitioning) ? (
          <div
            className={cn(
              "flex items-center justify-between gap-2",
              inPane
                ? "min-h-9 px-1 pt-1.5"
                : "min-h-10 border-sidebar-border/60 border-t bg-card/40 py-1.5 pr-2 pl-3",
            )}
            data-slot="control-strip"
          >
            <span className="flex min-w-0 items-center gap-2 text-xs">
              {controlProblem ? (
                <IconAlertTriangle
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-destructive"
                  stroke={1.75}
                />
              ) : control && !control.transitioning && !someoneElse ? (
                <span className="hidden shrink-0 @xs:flex">
                  <ChannelAvatar participantIds={[computerId]} size={16} />
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50"
                />
              )}
              <span
                className={cn(
                  "min-w-0",
                  controlProblem
                    ? "line-clamp-2 text-destructive text-xs"
                    : "truncate text-muted-foreground",
                )}
                role={controlProblem ? "alert" : undefined}
                title={controlProblem ?? undefined}
              >
                {controlProblem
                  ? controlProblem
                  : !control
                    ? inPane
                      ? "Connecting…"
                      : "Checking who has control…"
                    : control.transitioning
                      ? "Finishing action…"
                      : someoneElse
                        ? "Someone else has control."
                        : `${name ?? "The Bot"} has control`}
              </span>
            </span>
            <ComputerControlButton
              compact
              computerId={computerId}
              onTakeControl={openExpanded}
              problemElsewhere
            />
          </div>
        ) : null}

        {/* The request reason appears calmly under the viewport when the Bot asks for help. */}
        {!driving && !settled && control?.requested ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-sidebar-border/60 border-t bg-warning/10 px-3 py-2 text-xs">
            <span className="min-w-0 flex-1 text-foreground">
              <strong className="font-medium">The Bot needs you.</strong>{" "}
              {reason}
            </span>
            <button
              className="inline-flex h-6.5 shrink-0 cursor-pointer items-center rounded-full border border-foreground/15 bg-background/80 px-2.5 font-medium text-[11.5px] text-foreground outline-none transition-colors hover:bg-background focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) disabled:opacity-50"
              disabled={changingControl}
              onClick={() => void changeControl?.("cancel")}
              type="button"
            >
              Cancel request
            </button>
          </div>
        ) : null}
        {!settled && control?.transitioning ? (
          <p className="border-sidebar-border/60 border-t px-3 py-2 text-muted-foreground text-xs">
            {someoneElse
              ? "Finishing the Bot's current action…"
              : "Finishing the Bot's current action before giving you control…"}
          </p>
        ) : null}
        {!settled && control?.recoveryRequired ? (
          <p className="border-sidebar-border/60 border-t px-3 py-2 text-xs">
            The Computer stopped while you had control. Take control to check
            the page, then hand it back to the Bot.
          </p>
        ) : !settled && control?.request?.status === "interrupted" ? (
          <p className="border-sidebar-border/60 border-t px-3 py-2 text-muted-foreground text-xs">
            The Computer stopped before anyone took control. The Bot will ask
            again if it still needs you.
          </p>
        ) : null}
        {/*
          Secret values go directly to the page path and are never included in the conversation.
          Audit records that a secret was supplied, not the value.
        */}
        {control?.secretWanted ? (
          <form
            className="border-sidebar-border/60 border-t bg-card/50 p-3 text-xs"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!secret || sendingSecret) return;
              setSendingSecret(true);
              watchUntil.current = Date.now() + SECRET_CONFIRM_MS;
              const result = await supplySecret(computerId, secret);
              setSendingSecret(false);
              // Clear even on failure so plaintext is not left in the DOM.
              setSecret("");
              setSecretProblem(result.ok ? null : (result.error ?? null));
              await refreshControl?.();
            }}
          >
            <label className="block text-foreground" htmlFor="openbot-secret">
              <span className="font-medium">The Bot needs </span>
              <span>{control.secretWanted}</span>
            </label>
            <div className="mt-2 flex items-center gap-2">
              <Input
                autoComplete="off"
                autoCorrect="off"
                className="h-8 min-w-0 flex-1 rounded-full text-xs md:h-8"
                id="openbot-secret"
                onChange={(event) => setSecret(event.target.value)}
                placeholder="Never shown to the Bot"
                spellCheck={false}
                type="password"
                value={secret}
              />
              <Button
                className="h-8 shrink-0 rounded-full px-3 text-xs"
                disabled={!secret || sendingSecret}
                size="sm"
                type="submit"
              >
                {sendingSecret ? "Sending…" : "Send to the page"}
              </Button>
            </div>
            <p className="mt-1.5 text-[11.5px] text-muted-foreground">
              This goes straight to the page. It isn't shown in the
              conversation, and the Bot never sees it.
            </p>
            {secretProblem ? (
              <p className="mt-1 text-destructive text-xs" role="alert">
                {secretProblem}
              </p>
            ) : null}
          </form>
        ) : secretProblem ? (
          <p
            className="border-sidebar-border/60 border-t bg-muted/40 px-3 py-2 text-destructive text-xs"
            role="alert"
          >
            {secretProblem}
          </p>
        ) : null}

        {/* Single quiet takeover bar beneath the viewport while driving (never triplicated). */}
        {!settled && driving && !control?.transitioning ? (
          <div
            className={cn(
              "flex flex-wrap items-center justify-between gap-2",
              inPane
                ? "min-h-9 px-1 pt-1.5"
                : "border-warning/25 border-t bg-warning/10 px-3 py-2",
            )}
          >
            {inPane ? (
              <span className="rounded-full bg-warning/15 px-2.5 py-0.5 font-medium text-warning text-xs">
                You have control
              </span>
            ) : (
              <span className="min-w-0 flex-1 text-xs leading-snug">
                <strong className="font-medium">You have control.</strong> The
                Bot waits until you hand it back. Open the screen to click and
                type.
              </span>
            )}
            <ComputerControlButton
              compact
              computerId={computerId}
              onTakeControl={openExpanded}
            />
          </div>
        ) : null}
      </figure>

      {/*
        Portalled to the body so fixed positioning is measured against the viewport, not containing
        panes. Opened from the Computer drawer on a phone it is a dialog nested in that one, so only
        one of them traps focus at a time, and closing it hands focus back to the drawer.
      */}
      <DialogPrimitive.Root
        open={expanded}
        onOpenChange={(next) => {
          if (!next) setExpanded(false);
        }}
      >
        <DialogPrimitive.Portal>
          {/*
           * Scrolls when the card is taller than the window (a narrow window, with Record under the screen), and the
           * card's auto margins centre it when it is not. Centring with justify-content instead put the card's top out
           * of reach above the window. A live view keeps only a thin margin: the window is for the Bot's browser.
           *
           * Focus starts on Close. A person who opened it to drive gets the keyboard on the screen once it connects
           * (LiveScreen's autoFocus), as before.
           */}
          <DialogPrimitive.Popup
            aria-label="The Bot's screen"
            initialFocus={closeButton}
            finalFocus={focusAfterClose}
            className={`fixed inset-0 z-50 flex flex-col overflow-y-auto outline-none ${settled ? "p-2 sm:p-8" : "p-2 sm:p-4"}`}
          >
            {/*
                Backdrop closes only while read-only, so a click that misses the page while driving
                does not throw the person out of it. A turn that is over is always read-only, whoever
                is holding the live browser. It is a mouse shortcut only: the close button in the
                card is the way out a person can see and reach from the keyboard, as Escape is.
              */}
            <button
              type="button"
              onClick={() => !wheelHere && setExpanded(false)}
              aria-hidden
              tabIndex={-1}
              className={`fixed inset-0 bg-black/80 ${wheelHere ? "cursor-default" : "cursor-zoom-out"}`}
            />
            {/*
                A card holding the screen, with who and the wheel beneath it. A turn that is over is
                only a picture, sized to its width. On a phone it takes the whole width but an 8px
                gutter: capped at 70vw inside the padding it was a thumbnail on a 390px screen.

                A live view fills the window, because the Bot's browser is what it is for: the bar and
                the page take everything but a column beside them for the wheel and Record (under them
                in a narrow window), and the page is as large as that space allows at its own shape, so
                Record is on screen with it. Never less than a screen a person can work in: in a short
                window the card grows past it and the view scrolls, so Record is always reachable.
              */}
            <div
              className={cn(
                "relative m-auto flex w-full min-w-0 shrink-0 flex-col overflow-hidden rounded-float border border-hairline bg-background shadow-glass-3",
                settled
                  ? "p-3 sm:max-w-[70vw] sm:p-4"
                  : "min-h-[calc(100svh-1rem)] sm:min-h-[calc(100svh-2rem)] lg:h-[calc(100svh-2rem)]",
              )}
            >
              {/* Thin minimal browser window top bar */}
              <div
                className={cn(
                  "flex shrink-0 items-center justify-between gap-3",
                  settled
                    ? "mb-2"
                    : "h-11 border-sidebar-border/60 border-b bg-sidebar/60 px-3",
                )}
              >
                <div className="flex min-w-0 items-center gap-2 text-sm">
                  {name ? (
                    <span className="flex shrink-0 items-center gap-1.5 font-medium text-foreground text-xs">
                      <ChannelAvatar participantIds={[computerId]} size={18} />
                      <span>{name}</span>
                    </span>
                  ) : (
                    <span className="font-medium text-foreground text-xs">
                      Browser
                    </span>
                  )}
                  {settled ? null : driving ? (
                    <span className="truncate rounded-full bg-warning/15 px-2 py-0.5 font-medium text-[11px] text-warning">
                      You have control
                    </span>
                  ) : someoneElse ? (
                    <span className="truncate text-muted-foreground text-xs">
                      Someone else has control.
                    </span>
                  ) : control?.requested ? (
                    <span className="truncate rounded-full bg-warning/15 px-2 py-0.5 font-medium text-[11px] text-warning">
                      <strong className="font-semibold">
                        The Bot needs you.
                      </strong>
                      {reason ? ` ${reason}` : null}
                    </span>
                  ) : showScreen ? (
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-ring motion-safe:animate-pulse"
                    />
                  ) : null}
                </div>
                {!settled && !barState && address ? (
                  <div className="hidden h-7 min-w-0 max-w-md flex-1 items-center gap-1.5 rounded-full border border-hairline bg-background/80 px-2.5 text-xs sm:flex">
                    {address.secure ? (
                      <IconLock
                        aria-hidden="true"
                        className="size-3 shrink-0 text-muted-foreground"
                        stroke={1.75}
                      />
                    ) : (
                      <IconWorld
                        aria-hidden="true"
                        className="size-3 shrink-0 text-muted-foreground"
                        stroke={1.75}
                      />
                    )}
                    <span className="min-w-0 truncate">
                      <span className="font-medium text-foreground">
                        {address.host}
                      </span>
                      <span className="text-muted-foreground">
                        {address.rest}
                      </span>
                    </span>
                  </div>
                ) : null}
                <div className="flex shrink-0 items-center gap-2">
                  {settled ? null : (
                    <ComputerControlButton compact computerId={computerId} />
                  )}
                  <GlassIconButton
                    aria-label="Close the Bot's screen"
                    icon={
                      <IconX aria-hidden className="size-4" stroke={1.75} />
                    }
                    onClick={() => setExpanded(false)}
                    ref={closeButton}
                    size="sm"
                    title="Close (Esc)"
                  />
                </div>
              </div>

              <div
                className={cn(
                  "flex min-h-0 flex-1 flex-col",
                  !settled && !inPane && "lg:flex-row",
                )}
              >
                <div
                  className={cn(
                    "flex min-h-0 min-w-0 flex-1 flex-col",
                    !settled && (inPane ? "gap-2 p-2 sm:p-3" : "p-3 sm:p-4"),
                  )}
                >
                  {!settled && inPane && botBrowser.error ? (
                    <p
                      className="flex items-start gap-2 rounded-card bg-destructive/10 px-3 py-2 text-destructive text-xs"
                      role="alert"
                    >
                      <IconAlertTriangle
                        aria-hidden
                        className="mt-0.5 size-4 shrink-0"
                        stroke={1.75}
                      />
                      <span>
                        Couldn't load the Bot's browser. Close this and open it
                        again.
                      </span>
                    </p>
                  ) : null}
                  <BrowserWindow
                    aspectRatio={aspectRatio}
                    bar={barState}
                    botId={computerId}
                    live={!settled}
                    onNavigated={() => screen.current?.focus()}
                    toolbarEnd={
                      inPane && barState ? (
                        <BotRecordToolbar botId={computerId} state={barState} />
                      ) : undefined
                    }
                  >
                    <div
                      className={`relative min-h-0 ${settled ? "max-h-[75vh] overflow-auto rounded-row bg-muted" : "w-full overflow-hidden"} ${showLiveScreen ? "bg-black" : settled ? "" : "bg-background"}`}
                    >
                      {settled && drawn ? (
                        <div
                          className="relative w-full"
                          style={{ aspectRatio }}
                        >
                          <img
                            alt="What this turn had open"
                            className="absolute inset-0 h-full w-full object-contain"
                            src={`data:image/png;base64,${drawn.base64}`}
                          />
                        </div>
                      ) : showLiveScreen ? (
                        <div
                          className="relative w-full"
                          style={{ aspectRatio }}
                        >
                          <LiveScreen
                            autoFocus
                            computerId={computerId}
                            driving={driving}
                            onProblem={setStreamProblem}
                            onReconnecting={setReconnecting}
                            ref={screen}
                            retryKey={retryKey}
                          />
                          {reconnecting && !streamProblem ? (
                            <span
                              className="absolute top-2.5 left-2.5 rounded-full bg-black/75 px-2.5 py-1 font-medium text-white text-xs"
                              role="status"
                            >
                              Reconnecting…
                            </span>
                          ) : null}
                          {streamProblem ? (
                            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/88 p-5 text-center text-muted-foreground text-sm">
                              <span>{streamProblem}</span>
                              <button
                                className="inline-flex h-8 cursor-pointer items-center rounded-full border border-hairline bg-card px-4 font-medium text-foreground text-xs outline-none transition-colors hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
                                onClick={() => {
                                  setStreamProblem(null);
                                  setRetryKey((value) => value + 1);
                                }}
                                type="button"
                              >
                                Retry
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <div
                          className="relative w-full"
                          style={{ aspectRatio }}
                        >
                          <NothingToSee
                            blankBrowser={blankBrowser}
                            minimal={inPane}
                            owner={owner}
                            page={knownPage}
                            problem={shownProblem}
                            settled={settled}
                            waiting={waiting}
                          />
                        </div>
                      )}
                    </div>
                  </BrowserWindow>
                </div>

                {!settled &&
                !inPane &&
                (control?.transitioning ||
                  botBrowser.data ||
                  botBrowser.error) ? (
                  <WheelColumn live={!settled}>
                    {control?.transitioning ? (
                      <p className="text-muted-foreground text-xs">
                        {someoneElse
                          ? "Finishing the current action…"
                          : "Finishing the current action before giving you control…"}
                      </p>
                    ) : null}
                    {driving ? (
                      <p className="text-muted-foreground text-xs">
                        You have control. Click and type on the page.
                        {reason ? ` ${reason}` : null}
                      </p>
                    ) : null}
                    {botBrowser.data ? (
                      <BotRecordPanel
                        botId={computerId}
                        state={botBrowser.data}
                      />
                    ) : botBrowser.error ? (
                      <p
                        className="flex items-start gap-2 text-xs"
                        role="alert"
                      >
                        <IconAlertTriangle
                          aria-hidden
                          className="mt-0.5 size-4 shrink-0 text-destructive"
                          stroke={1.75}
                        />
                        <span>
                          Couldn't load the Bot's browser. Close this and open
                          it again.
                        </span>
                      </p>
                    ) : null}
                  </WheelColumn>
                ) : null}
              </div>
            </div>
          </DialogPrimitive.Popup>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
