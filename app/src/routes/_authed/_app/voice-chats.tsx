import { IconChevronRight, IconPlus } from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  Fragment,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import {
  CAPABILITIES_SHELL_CLASS,
  CRISP_CARD_SURFACE,
} from "@/components/connections/liquid-parts";
import { IconWaveform } from "@/components/icons/waveform";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  InfoTip,
  Pill,
  SearchField,
  type SegmentedTabOption,
  SegmentedTabs,
} from "@/components/liquid";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import {
  CallAvatar,
  Highlight,
  longWhen,
  nameOf,
  type VoiceCall,
  VoiceCallDetail,
} from "@/components/voice/voice-call-detail";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { cn } from "@/lib/utils";
import {
  formatVoiceDuration,
  voiceSessionsArchiveQueryOptions,
} from "@/lib/voice/archive";

/**
 * Voice chats: every call the person has had with their Bots, newest first, in a wide
 * master-detail split on desktop and a bottom/side Sheet on smaller viewports.
 *
 * The selected call lives in the URL as `?session=<id>`, so a call's card in a conversation
 * deep-links straight to it, and the selection survives a reload.
 */
export const Route = createFileRoute("/_authed/_app/voice-chats")({
  validateSearch: z.object({ session: z.string().optional() }),
  component: VoiceChatsPage,
});

const DESKTOP_SPLIT_QUERY = "(min-width: 1024px)";

function readIsDesktopSplit(): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return true;
  }
  return window.matchMedia(DESKTOP_SPLIT_QUERY).matches;
}

function useIsDesktopSplit(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(readIsDesktopSplit);
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mql = window.matchMedia(DESKTOP_SPLIT_QUERY);
    const onChange = (event: MediaQueryListEvent) =>
      setIsDesktop(event.matches);
    setIsDesktop(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return isDesktop;
}

/* ───────────────────────── helpers ───────────────────────── */

function startOfDay(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

const DAY = 86_400_000;
const BUCKETS = ["Today", "Yesterday", "This week", "Earlier"] as const;
type Bucket = (typeof BUCKETS)[number];

function bucketOf(iso: string, today: number): Bucket {
  const days = Math.round((today - startOfDay(new Date(iso))) / DAY);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "This week";
  return "Earlier";
}

/** The row's short time: a clock for the last two days, a weekday this week, a date before that. */
function shortWhen(iso: string, bucket: Bucket): string {
  const at = new Date(iso);
  const time: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    minute: "2-digit",
  };
  if (bucket === "Today" || bucket === "Yesterday")
    return at.toLocaleTimeString(undefined, time);
  if (bucket === "This week")
    return at.toLocaleString(undefined, { weekday: "short", ...time });
  const sameYear = at.getFullYear() === new Date().getFullYear();
  return at.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function matches(call: VoiceCall, needle: string): boolean {
  if (!needle) return true;
  return [
    call.botName,
    call.channelTitle,
    call.summary,
    ...call.transcript.map((turn) => turn.text),
  ].some((text) => text?.toLocaleLowerCase().includes(needle));
}

/**
 * The row's second line. While searching, a call that matched only on something said shows the
 * words around the match, so the list explains why each call is in it.
 */
function snippetOf(call: VoiceCall, needle: string): string | null {
  if (needle && !call.summary?.toLocaleLowerCase().includes(needle)) {
    for (const turn of call.transcript) {
      const at = turn.text.toLocaleLowerCase().indexOf(needle);
      if (at < 0) continue;
      const from = Math.max(0, at - 24);
      return `${from > 0 ? "…" : ""}${turn.text.slice(from).trimStart()}`;
    }
  }
  return call.summary ?? null;
}

/* ───────────────────────── page ───────────────────────── */

function VoiceChatsPage() {
  const { session: target } = Route.useSearch();
  const navigate = Route.useNavigate();
  const isDesktop = useIsDesktopSplit();

  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const needle = query.toLocaleLowerCase();
  const [botFilter, setBotFilter] = useState<string | null>(null);

  const archive = useInfiniteQuery(voiceSessionsArchiveQueryOptions());
  const calls = useMemo(
    () => archive.data?.pages.flatMap((page) => page.sessions) ?? [],
    [archive.data],
  );

  // The Bots in the loaded calls, in the order they were last called, for the quick filter.
  const bots = useMemo(() => {
    const seen = new Map<string, VoiceCall>();
    for (const call of calls)
      if (call.botId && !seen.has(call.botId)) seen.set(call.botId, call);
    return [...seen.values()];
  }, [calls]);
  const activeBot =
    botFilter && bots.some((call) => call.botId === botFilter)
      ? botFilter
      : null;

  const shown = useMemo(
    () =>
      calls.filter(
        (call) =>
          (!activeBot || call.botId === activeBot) && matches(call, needle),
      ),
    [calls, activeBot, needle],
  );

  const groups = useMemo(() => {
    const today = startOfDay(new Date());
    const byBucket = new Map<Bucket, VoiceCall[]>();
    for (const call of shown) {
      const bucket = bucketOf(call.startedAt, today);
      byBucket.set(bucket, [...(byBucket.get(bucket) ?? []), call]);
    }
    return BUCKETS.flatMap((bucket) => {
      const rows = byBucket.get(bucket);
      return rows ? [{ bucket, rows }] : [];
    });
  }, [shown]);

  // A linked call older than the first page: keep reading until it turns up or the list ends.
  const targetLoaded = !target || calls.some((call) => call.id === target);
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = archive;
  useEffect(() => {
    if (!targetLoaded && hasNextPage && !isFetchingNextPage)
      void fetchNextPage();
  }, [targetLoaded, hasNextPage, isFetchingNextPage, fetchNextPage]);

  // Resolve the selected call: explicit `?session` if present, otherwise auto-select newest on desktop.
  const selectedCall = useMemo(() => {
    if (target) {
      return calls.find((call) => call.id === target) ?? null;
    }
    if (isDesktop) return shown[0] ?? null;
    return null;
  }, [calls, isDesktop, shown, target]);

  const openedHere = useRef(false);
  const selectCall = useCallback(
    (id: string) => {
      openedHere.current = true;
      void navigate({
        search: { session: id },
        replace: true,
      });
    },
    [navigate],
  );

  const closeMobileSheet = useCallback(() => {
    void navigate({ search: {}, replace: true });
  }, [navigate]);

  const scrolledTo = useRef<string | null>(null);
  useEffect(() => {
    if (!target || !targetLoaded || scrolledTo.current === target) return;
    scrolledTo.current = target;
    if (openedHere.current) {
      openedHere.current = false;
      return;
    }
    document
      .querySelector<HTMLElement>(`[data-session="${CSS.escape(target)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [target, targetLoaded]);

  const ready = !archive.isPending && !archive.isError && calls.length > 0;

  return (
    <PageShell
      action={<NewVoiceChatButton />}
      className={CAPABILITIES_SHELL_CLASS}
      description="Every call with your Bots, newest first. Select one to read its summary, turn cadence, and transcript."
      descriptionAsTooltip
      title="Voice chats"
      width="wide"
    >
      {ready ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <SearchField
              aria-label="Search calls and transcripts"
              className="flex-1"
              onValueChange={setSearch}
              placeholder="Search calls and transcripts"
              value={search}
            />
            <InfoTip align="end" label="Search scope">
              Search filters the calls loaded so far.
              {hasNextPage ? " Older calls aren't searched until loaded." : ""}
            </InfoTip>
          </div>
          <BotFilter active={activeBot} bots={bots} onChange={setBotFilter} />
        </div>
      ) : null}

      {archive.isPending ? (
        <CallsSkeleton />
      ) : archive.isError ? (
        <PageSection>
          <PageEmpty
            action={
              <Button
                onClick={() => void archive.refetch()}
                size="sm"
                variant="secondary"
              >
                Try again
              </Button>
            }
            icon={IconWaveform}
            title="Couldn't load voice chats"
          >
            {archive.error.message}
          </PageEmpty>
        </PageSection>
      ) : calls.length === 0 ? (
        <PageSection>
          <PageEmpty icon={IconWaveform} title="No voice chats yet">
            Start a call from any chat to save its summary and transcript here.
          </PageEmpty>
        </PageSection>
      ) : (
        <div className="mt-6 grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
          {/* Left column: call list */}
          <div className="flex min-w-0 flex-col">
            {groups.map(({ bucket, rows }, groupIndex) => (
              <PageSection
                className={groupIndex === 0 ? "mt-0" : "mt-6"}
                key={bucket}
                title={bucket}
              >
                <PageRows className="[&_[data-session]+[data-slot=separator][data-orientation=horizontal]]:ml-14">
                  {rows.map((call, index) => (
                    <Fragment key={call.id}>
                      {index > 0 ? <Separator /> : null}
                      <CallRow
                        bucket={bucket}
                        call={call}
                        needle={needle}
                        onSelect={selectCall}
                        selected={selectedCall?.id === call.id}
                      />
                    </Fragment>
                  ))}
                </PageRows>
              </PageSection>
            ))}

            {shown.length === 0 ? (
              <PageSection className="mt-0">
                <PageRows>
                  <PageEmpty inline>
                    {query ? <>No calls match “{query}”.</> : "No calls here."}
                  </PageEmpty>
                </PageRows>
              </PageSection>
            ) : null}

            {target && !targetLoaded && !hasNextPage ? (
              <p className="mt-4 px-0.5 text-[12.5px] text-muted-foreground">
                That call isn't in your archive anymore.
              </p>
            ) : null}

            {hasNextPage ? (
              <div className="mt-4 flex justify-center">
                <Button
                  disabled={isFetchingNextPage}
                  onClick={() => void fetchNextPage()}
                  size="sm"
                  variant="secondary"
                >
                  {isFetchingNextPage ? "Loading…" : "Load older calls"}
                </Button>
              </div>
            ) : null}
          </div>

          {/* Right column: persistent detail pane on desktop */}
          <div className="sticky top-6 hidden min-w-0 lg:block">
            {selectedCall ? (
              <VoiceCallDetail call={selectedCall} query={query} />
            ) : (
              <div className={cn(CRISP_CARD_SURFACE, "p-8")}>
                <PageEmpty icon={IconWaveform} inline title="Select a call">
                  Choose a voice chat on the left to inspect its summary and
                  transcript.
                </PageEmpty>
              </div>
            )}
          </div>

          {/* Mobile detail Sheet (<lg) */}
          {!isDesktop ? (
            <Sheet
              onOpenChange={(open) => {
                if (!open) closeMobileSheet();
              }}
              open={Boolean(selectedCall)}
            >
              <SheetContent
                className="gap-0 overflow-hidden p-0 data-[side=right]:w-[calc(100%-1rem)] data-[side=right]:sm:max-w-[512px]"
                side="right"
              >
                <SheetTitle className="sr-only">
                  {selectedCall ? nameOf(selectedCall) : "Voice chat details"}
                </SheetTitle>
                <SheetDescription className="sr-only">
                  Voice call summary, turn cadence, and transcript.
                </SheetDescription>
                {selectedCall ? (
                  <VoiceCallDetail call={selectedCall} inSheet query={query} />
                ) : null}
              </SheetContent>
            </Sheet>
          ) : null}
        </div>
      )}
    </PageShell>
  );
}

/* ───────────────────────── new voice chat CTA ───────────────────────── */

function NewVoiceChatButton() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const { data: agents = [], isPending } = useQuery({
    ...agentListQueryOptions(),
    enabled: open,
  });

  const handlePickBot = useCallback(
    (agentId: string) => {
      setOpen(false);
      void navigate({ to: "/bot", search: { agent: agentId } });
    },
    [navigate],
  );

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button size="sm" type="button" variant="default">
            <IconPlus className="size-3.5" />
            New voice chat
          </Button>
        }
      />
      <PopoverContent align="end" className="w-64 gap-2 p-2.5" side="bottom">
        <PopoverHeader className="px-1.5 pt-0.5">
          <PopoverTitle className="text-[12.5px] text-muted-foreground">
            Choose a Bot to call
          </PopoverTitle>
        </PopoverHeader>
        {isPending ? (
          <div className="flex flex-col gap-1.5 px-1 py-1">
            {[0, 1, 2].map((key) => (
              <div className="flex items-center gap-2.5 py-1" key={key}>
                <Skeleton className="size-6 rounded-full" />
                <Skeleton className="h-3.5 w-28" />
              </div>
            ))}
          </div>
        ) : agents.length === 0 ? (
          <p className="px-1.5 py-2 text-[12.5px] text-muted-foreground">
            No Bots available yet.
          </p>
        ) : (
          <ul
            aria-label="Available Bots"
            className="flex max-h-64 flex-col gap-0.5 overflow-y-auto"
          >
            {agents.map((bot) => (
              <li key={bot.id}>
                <button
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-[13px] outline-none transition-colors duration-150 hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-(--focus-ring)"
                  onClick={() => handlePickBot(bot.id)}
                  type="button"
                >
                  {bot.avatarSeed ? (
                    <BotOSAvatar
                      botId={bot.id}
                      className="shrink-0"
                      name={bot.name}
                      seed={bot.avatarSeed}
                      size={24}
                    />
                  ) : (
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06] text-muted-foreground">
                      <IconWaveform className="size-3.5" />
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {bot.name}
                  </span>
                  <IconChevronRight
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground/60"
                  />
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}

/* ───────────────────────── bot filter ───────────────────────── */

const ALL_BOTS = "__all__";

function BotFilter({
  bots,
  active,
  onChange,
  className,
}: {
  bots: VoiceCall[];
  active: string | null;
  onChange: (botId: string | null) => void;
  className?: string;
}) {
  if (bots.length < 2) return null;

  // Use SegmentedTabs for compact rosters (up to 4 bots + All = 5 tabs).
  if (bots.length <= 4) {
    const options: SegmentedTabOption<string>[] = [
      { value: ALL_BOTS, label: "All" },
      ...bots.flatMap((call) => {
        if (!call.botId) return [];
        const name = call.botName ?? "Bot";
        return [
          {
            value: call.botId,
            label: name,
            icon: call.botAvatarSeed ? (
              <BotOSAvatar
                botId={call.botId}
                name={name}
                seed={call.botAvatarSeed}
                size={16}
              />
            ) : (
              <IconWaveform className="size-3.5" />
            ),
          },
        ];
      }),
    ];

    return (
      <div
        className={cn("flex min-w-0 items-center overflow-x-auto", className)}
      >
        <SegmentedTabs
          aria-label="Filter by Bot"
          onValueChange={(value) => onChange(value === ALL_BOTS ? null : value)}
          options={options}
          size="sm"
          value={active ?? ALL_BOTS}
        />
      </div>
    );
  }

  // Larger rosters: scrollable Pill chips with theme-primary active state.
  return (
    <fieldset
      aria-label="Filter by Bot"
      className={cn(
        "-mx-1 flex min-w-0 items-center gap-1.5 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
    >
      <button
        aria-pressed={active === null}
        className="shrink-0 cursor-pointer rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
        onClick={() => onChange(null)}
        type="button"
      >
        <Pill
          className={cn(
            "h-7 border-0 px-2.5 text-[12px] transition-colors duration-fast ease-out",
            active === null
              ? "bg-primary text-primary-foreground"
              : "bg-foreground/[0.06] text-muted-foreground hover:bg-foreground/[0.10] hover:text-foreground",
          )}
          tone={active === null ? "solid" : "neutral"}
        >
          All
        </Pill>
      </button>
      {bots.map((call) => {
        if (!call.botId) return null;
        const on = active === call.botId;
        const name = call.botName ?? "Bot";
        return (
          <button
            aria-pressed={on}
            className="shrink-0 cursor-pointer rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
            key={call.botId}
            onClick={() => onChange(on ? null : call.botId)}
            title={name}
            type="button"
          >
            <Pill
              className={cn(
                "h-7 border-0 pr-2.5 pl-1 text-[12px] transition-colors duration-fast ease-out",
                on
                  ? "bg-primary text-primary-foreground"
                  : "bg-foreground/[0.06] text-muted-foreground hover:bg-foreground/[0.10] hover:text-foreground",
              )}
              tone={on ? "solid" : "neutral"}
            >
              {call.botAvatarSeed ? (
                <BotOSAvatar
                  botId={call.botId}
                  name={name}
                  seed={call.botAvatarSeed}
                  size={20}
                />
              ) : (
                <span className="flex size-5 items-center justify-center rounded-full bg-foreground/[0.08]">
                  <IconWaveform className="size-3" />
                </span>
              )}
              <span className="max-w-[9rem] truncate">{name}</span>
            </Pill>
          </button>
        );
      })}
    </fieldset>
  );
}

/* ───────────────────────── call row ───────────────────────── */

function CallRow({
  call,
  bucket,
  needle,
  selected,
  onSelect,
}: {
  call: VoiceCall;
  bucket: Bucket;
  needle: string;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const name = nameOf(call);
  const snippet = snippetOf(call, needle);
  return (
    <div
      className="scroll-mt-16 md:scroll-mt-20"
      data-selected={selected ? "" : undefined}
      data-session={call.id}
    >
      <button
        aria-current={selected ? "true" : undefined}
        className={cn(
          "flex min-h-[54px] w-full cursor-pointer items-center gap-3 px-3 py-2 text-left outline-none",
          "transition-colors duration-150 ease-out motion-reduce:transition-none",
          "focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) focus-visible:ring-inset",
          selected
            ? "bg-[color-mix(in_oklab,var(--primary)_10%,transparent)]"
            : "hover:bg-foreground/[0.03] active:bg-foreground/[0.05]",
        )}
        onClick={() => onSelect(call.id)}
        type="button"
      >
        <CallAvatar call={call} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span
              className="min-w-0 truncate font-medium text-[13.5px] leading-[18px] tracking-[-0.005em]"
              title={name}
            >
              {name}
            </span>
            <time
              className="shrink-0 text-[11.5px] text-muted-foreground/75 tabular-nums"
              dateTime={call.startedAt}
              title={longWhen(call.startedAt)}
            >
              {shortWhen(call.startedAt, bucket)}
            </time>
          </span>
          <span
            className={cn(
              "truncate text-[12px] leading-4",
              snippet ? "text-muted-foreground" : "text-muted-foreground/60",
            )}
          >
            {snippet ? (
              <Highlight query={needle} text={snippet} />
            ) : call.summaryStatus === "failed" ? (
              "Summary failed"
            ) : (
              "No summary"
            )}
          </span>
        </span>
        <Pill className="tabular-nums" tone="neutral">
          <span className="sr-only">Duration </span>
          {formatVoiceDuration(call.durationSeconds)}
        </Pill>
        <IconChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground/70 lg:hidden"
        />
      </button>
    </div>
  );
}

/* ───────────────────────── skeleton ───────────────────────── */

function CallsSkeleton() {
  return (
    <div
      aria-busy
      aria-label="Loading voice chats"
      className="mt-6 grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]"
      role="status"
    >
      <div className="flex flex-col gap-3">
        <Skeleton className="h-9 w-full rounded-full" />
        <Skeleton className="mt-3 ml-0.5 h-3 w-14" />
        <PageRows>
          {[0, 1, 2, 3].map((key, index) => (
            <Fragment key={key}>
              {index > 0 ? <Separator /> : null}
              <div className="flex min-h-[54px] items-center gap-3 px-3 py-2">
                <Skeleton className="size-8 rounded-full" />
                <div className="flex flex-1 flex-col gap-1.5">
                  <Skeleton className="h-3.5 w-32" />
                  <Skeleton className="h-3 w-3/4" />
                </div>
                <Skeleton className="h-5 w-10 rounded-full" />
              </div>
            </Fragment>
          ))}
        </PageRows>
      </div>
      <div
        className={cn(CRISP_CARD_SURFACE, "hidden flex-col gap-4 p-5 lg:flex")}
      >
        <div className="flex items-center gap-3">
          <Skeleton className="size-10 rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-52" />
          </div>
        </div>
        <Skeleton className="h-11 w-full rounded-[10px]" />
        <Skeleton className="h-16 w-full rounded-[10px]" />
        <Skeleton className="h-40 w-full rounded-[10px]" />
      </div>
    </div>
  );
}
