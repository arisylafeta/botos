import type {
  BrowserApiState,
  BrowserOpenResponse,
  RealBrowserOpenResponse,
} from "@openbot/shared/openbot-browser";
import { IconChevronRight } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import {
  InlineNotice,
  PrimaryAction,
  useDelayed,
} from "@/components/connections/liquid-parts";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { ShimmerBar } from "@/components/liquid";
import { buttonVariants } from "@/components/ui/button";
import { openBrowserMutationOptions } from "@/lib/browser/mutations";
import {
  BROWSER_POLL_MS,
  browserStateQueryOptions,
} from "@/lib/browser/queries";
import { ClientError } from "@/lib/client";
import { recorderKeys } from "@/lib/recorder/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { TEACH_A_BOT } from "./browser-nav-item";
import { OpeningBrowser, ScreenBrowser } from "./browser-screen";
import { TeachSteps } from "./teach-steps";
import { recordingOnItsWay, YourRecordings } from "./your-recordings";

const TITLE = TEACH_A_BOT;
const DESCRIPTION =
  "Show your Bots how to do a task. Press Record, name the task, and do it once in the browser.";

/**
 * The way from what was taught to what it became: the skills a Bot learned from recordings are on Skills,
 * with automatic learning and sharing. A link there, so this page stays the place to teach and the settings stay there.
 */
function LearnedLink() {
  return (
    // A link, drawn as the quiet button it behaves like.
    <Link
      className={cn(
        buttonVariants({ size: "sm", variant: "ghost" }),
        "-mr-2 shrink-0",
      )}
      to="/skills"
    >
      See what your Bots learned
      <IconChevronRight aria-hidden="true" />
    </Link>
  );
}

/**
 * What Teach a Bot is for, above the browser it is done in: the page's title and the whole of how, in one sentence.
 * The page's own title, as every page has one; the browser below it is the tool, not the page.
 */
function TeachHeading() {
  return (
    // The same type as `PageHeader`, so this page's title is every page's title.
    <header className="flex flex-col gap-2">
      <h1 className="text-balance font-semibold text-xl leading-tight tracking-[-0.018em] md:text-2xl">
        {TITLE}
      </h1>
      <p className="max-w-[60ch] text-pretty text-muted-foreground text-sm leading-relaxed">
        {DESCRIPTION}
      </p>
    </header>
  );
}

/**
 * The Browser page: the signed-in person's own browser, opened when they arrive, and Record and Stop for it.
 *
 * Its state is read every second while the page is open, as the computer's control state is, because what changes
 * (the tabs, a recording's actions) changes in the browser rather than here.
 */
export function BrowserPage() {
  const state = useQuery({
    ...browserStateQueryOptions({ poll: true }),
    /*
     * A server that answered no (one with no browser endpoint answers 404) will answer the same a
     * second later: the page says so at once, and stops asking every second. A server that broke
     * is asked once more, and then every second as before.
     */
    retry: (failures, error) => !refused(error) && failures < 1,
    refetchInterval: (query) =>
      refused(query.state.error) ? false : BROWSER_POLL_MS,
  });
  // A recording that stops, here or in the browser, is a new row or a final state in the list beneath.
  const phase = state.data?.recorder?.phase;
  const before = useRef(phase);
  useEffect(() => {
    const was = before.current;
    before.current = phase;
    if ((was === "recording" || was === "stopping") && phase === "idle")
      queryClient.invalidateQueries({ queryKey: recorderKeys.recordings() });
  }, [phase]);
  // A stopped recording still on its way, or kept in the browser to be sent again, lands later: a new row then.
  const waiting = recordingOnItsWay(state.data?.recorder?.lastStopped);
  const wasWaiting = useRef(waiting);
  useEffect(() => {
    const was = wasWaiting.current;
    wasWaiting.current = waiting;
    if (was && !waiting)
      queryClient.invalidateQueries({ queryKey: recorderKeys.recordings() });
  }, [waiting]);
  // While the browser's state is first read, which is quick, the page can't know whether its browser opens in the page
  // or as a window on the desktop. So only what every one of them has: the title, and the list's shape in shimmer, which
  // waits 150ms itself, so a quick answer never flashes it.
  if (state.isPending) return <ReadingBrowser />;
  // Branched on the data rather than the error: a poll that fails after the page has opened keeps the browser on
  // screen, where tearing it down would open it all over again.
  if (state.data === undefined) {
    // A server with no browser endpoint at all (it answers 404) has no browser to offer: said as
    // the same note a server that turned it off gives, with nothing to try again.
    if (state.error instanceof ClientError && state.error.status === 404) {
      return <NoBrowser />;
    }
    return (
      <PageShell description={DESCRIPTION} title={TITLE}>
        <InlineNotice
          onRetry={() => void state.refetch()}
          retrying={state.isFetching}
        >
          Couldn't load your browser. Try again.
        </InlineNotice>
        <YourRecordings action={<LearnedLink />} />
      </PageShell>
    );
  }
  if (!state.data.available) {
    // Why, where the server can say: its Bots share one computer, say, which is no place for a browser of the person's.
    return <NoBrowser note={state.data.note} />;
  }
  return <OpenedBrowser state={state.data} />;
}

/** This deployment runs no browser for the person, and says why where the server can. */
function NoBrowser({ note }: { note?: string | null }) {
  return (
    <PageShell description={DESCRIPTION} title={TITLE}>
      {/* A fact about this deployment, not a list with nothing in it: said as a note. */}
      <InlineNotice tone="info">
        {note ??
          "Supabots isn't set up to run a browser for you. Ask an admin."}
      </InlineNotice>
      <YourRecordings action={<LearnedLink />} />
    </PageShell>
  );
}

/** The server said no (a 4xx): asking again will get the same answer. */
function refused(error: unknown): boolean {
  return error instanceof ClientError && error.status < 500;
}

/**
 * The page while its browser's state is first read: the title and description at once, as every
 * outcome has them, then the shape of what comes under them in glass. One card where the browser
 * or its notice goes, and the list's rows. The bars wait 150ms, so a quick answer never flashes
 * them.
 */
function ReadingBrowser() {
  const shown = useDelayed();
  return (
    <PageShell description={DESCRIPTION} title={TITLE}>
      <div
        aria-busy="true"
        aria-label="Loading Teach a Bot"
        className={cn(
          "transition-opacity duration-fast ease-out",
          shown ? "opacity-100" : "opacity-0",
        )}
        role="status"
      >
        <div
          aria-hidden="true"
          className="liquid-card flex flex-col gap-2.5 rounded-card p-4"
        >
          <ShimmerBar className="h-3.5 w-48 max-w-full" />
          <ShimmerBar className="h-2.5 w-4/5 max-w-md" />
        </div>
        <PageSection title="Your recordings">
          <div aria-hidden="true">
            <LoadingRows label="Loading your recordings" rows={2} />
          </div>
        </PageSection>
      </div>
    </PageShell>
  );
}

/**
 * Shows the browser the way the server says it shows. A window on the person's desktop (`native`) opens when they press
 * Open, so arriving here opens nothing. A browser in the page is the page itself, so it opens once on arrival.
 */
function OpenedBrowser({ state }: { state: BrowserApiState }) {
  const native = state.shows === "native";
  // The Recorder's "See it on Teach a Bot" link (`?recordings`) is to the list, so it opens no browser on arrival.
  const recordingsOnly = "recordings" in useSearch({ strict: false });
  const open = useMutation(openBrowserMutationOptions(queryClient));
  // Its own mutation, so bringing the browser forward never blanks the page while it is asked.
  const reopen = useMutation(openBrowserMutationOptions(queryClient));
  // Once per arrival. A ref, not the mutation's state, because a development build runs this effect twice.
  const asked = useRef(false);
  const { mutate } = open;
  useEffect(() => {
    if (native || recordingsOnly || asked.current) return;
    asked.current = true;
    mutate();
  }, [mutate, native, recordingsOnly]);

  // A window on the person's desktop opens with Start recording, from the page itself.
  if (native) return <NativeBrowser state={state} />;
  const opened: BrowserOpenResponse | RealBrowserOpenResponse | undefined =
    reopen.data ?? open.data;
  if (!opened) {
    // A browser that is there and not answering says so while it is asked to open, rather than leaving the page empty.
    const said = state.problem ?? open.error?.message;
    if (!recordingsOnly)
      // Opening: the page as it will be, its browser saying it is opening (`OpeningBrowser`), or why it has not.
      return (
        <OpeningBrowser
          heading={<TeachHeading />}
          onRetry={open.error ? () => open.mutate() : undefined}
          problem={said}
        >
          <YourRecordings
            action={<LearnedLink />}
            variant="pane"
            waiting={recordingOnItsWay(state.recorder?.lastStopped)}
          />
        </OpeningBrowser>
      );
    // The Recorder's link to the list opens no browser on arrival: the list, and Open browser to open one.
    return (
      <PageShell
        // The page's one verb here: the list is what the link was to, and the browser is a press away.
        action={
          recordingsOnly && !said ? (
            <PrimaryAction onClick={() => open.mutate()}>
              Open browser
            </PrimaryAction>
          ) : undefined
        }
        description={DESCRIPTION}
        title={TITLE}
      >
        {said ? (
          <InlineNotice
            onRetry={open.error ? () => open.mutate() : undefined}
            retrying={open.isPending}
          >
            {said}
          </InlineNotice>
        ) : null}
        <YourRecordings
          action={<LearnedLink />}
          waiting={recordingOnItsWay(state.recorder?.lastStopped)}
        />
      </PageShell>
    );
  }
  // The person's own everyday browser has no screen here: it is a window on their desktop.
  if ("window" in opened && opened.window === "screen") {
    // ScreenBrowser is deliberately not a PageShell (the browser takes the pane). The page's title goes above the
    // browser and the list under it, in the one column the browser sets the width of.
    return (
      <ScreenBrowser
        computerId={opened.computerId}
        heading={<TeachHeading />}
        state={state}
        reopen={() => reopen.mutate()}
        reopening={reopen.isPending}
      >
        <YourRecordings
          action={<LearnedLink />}
          variant="pane"
          waiting={recordingOnItsWay(state.recorder?.lastStopped)}
        />
      </ScreenBrowser>
    );
  }
  // Only an older server says nothing of where its browser shows, and it may answer with a window after all.
  return <NativeBrowser state={state} />;
}

/**
 * THE PERSON'S BROWSER AS A WINDOW ON THEIR DESKTOP (a host-side computer of people's browsers, as scripts/start.sh
 * runs one): their own Chrome, or Edge, in a profile of its own. The page walks the person through it in three steps (`TeachSteps`): what it does, naming the task, and opening
 * the browser already recording. They stop in the browser, from the Recorder's mark at the top of each page, which asks
 * whether to save the recording, or here with Stop, which saves it.
 */
function NativeBrowser({ state }: { state: BrowserApiState }) {
  return (
    <PageShell description={DESCRIPTION} title={TITLE}>
      <TeachSteps state={state} />
      <YourRecordings
        action={<LearnedLink />}
        waiting={recordingOnItsWay(state.recorder?.lastStopped)}
      />
    </PageShell>
  );
}
