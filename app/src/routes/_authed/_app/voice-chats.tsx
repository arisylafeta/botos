import {
  IconArrowUpRight,
  IconCheck,
  IconChevronLeft,
  IconCopy,
} from "@tabler/icons-react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { IconWaveform } from "@/components/icons/waveform";
import { PageEmpty } from "@/components/layout/page-shell";
import {
  SidebarToggle,
  useSidebarToggleVisible,
} from "@/components/layout/sidebar-toggle";
import { SearchField } from "@/components/liquid";
import { copyText } from "@/components/settings/linked-accounts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import {
  formatVoiceDuration,
  type VoiceSessionArchiveEntry,
  voiceSessionsArchiveQueryOptions,
} from "@/lib/voice/archive";

/**
 * Voice chats: every call the person has had with their Bots, newest first, as a two-pane
 * workspace — the call log on the left, the selected call's summary and transcript on the right.
 *
 * The selected call lives in the URL as `?session=<id>`, so a call's card in a conversation links
 * straight to it, and picking a call here is shareable and survives a reload. On a phone the two
 * panes become a drill-in: the log, then the call, with a back button in the top bar.
 */
export const Route = createFileRoute("/_authed/_app/voice-chats")({
  validateSearch: z.object({ session: z.string().optional() }),
  component: VoiceChatsPage,
});

type Call = VoiceSessionArchiveEntry;

/* ───────────────────────── helpers ───────────────────────── */

function nameOf(call: Call): string {
  return call.botName ?? call.channelTitle ?? "Voice chat";
}

function speakerOf(call: Call, role: string): string {
  return role === "user" ? "You" : (call.botName ?? "Bot");
}

function turnsLabel(count: number): string {
  return `${count} ${count === 1 ? "turn" : "turns"}`;
}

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

function longWhen(iso: string): string {
  const at = new Date(iso);
  const sameYear = at.getFullYear() === new Date().getFullYear();
  return at.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

function transcriptText(call: Call): string {
  return call.transcript
    .map((turn) => `${speakerOf(call, turn.role)}: ${turn.text}`)
    .join("\n\n");
}

function matches(call: Call, needle: string): boolean {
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
function snippetOf(call: Call, needle: string): string | null {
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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Wraps every case-insensitive occurrence of `query` in a quiet accent `<mark>`. */
function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const parts = text.split(new RegExp(`(${escapeRegExp(query)})`, "gi"));
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <mark
            className="rounded-[3px] bg-[color-mix(in_oklch,var(--ring)_24%,transparent)] text-inherit"
            // biome-ignore lint/suspicious/noArrayIndexKey: split parts are positional and stable.
            key={index}
          >
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** Copies, toasts, and remembers which thing was just copied for a moment so its icon can tick. */
function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback(async (key: string, text: string, what: string) => {
    const ok = await copyText(text, navigator.clipboard);
    toast.add(
      ok
        ? { title: `${what} copied`, type: "success" }
        : {
            title: `Couldn't copy the ${what.toLowerCase()}`,
            description:
              "Your browser didn't allow it. Select the text instead.",
            type: "error",
          },
    );
    if (!ok) return;
    clearTimeout(timer.current);
    setCopied(key);
    timer.current = setTimeout(() => setCopied(null), 1600);
  }, []);
  return { copied, copy };
}

function CallAvatar({ call, size }: { call: Call; size: 28 | 36 }) {
  if (call.botAvatarSeed)
    return (
      <BotOSAvatar
        className="shrink-0"
        name={nameOf(call)}
        seed={call.botAvatarSeed}
        size={size}
      />
    );
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-full bg-foreground/[0.06] text-muted-foreground"
      style={{ width: size, height: size }}
    >
      <IconWaveform className={size === 36 ? "size-[18px]" : "size-3.5"} />
    </span>
  );
}

const SECTION_LABEL =
  "font-medium text-[10.5px] text-muted-foreground/70 uppercase leading-4 tracking-[0.06em]";

/* ───────────────────────── page ───────────────────────── */

function VoiceChatsPage() {
  const { session: target } = Route.useSearch();
  const navigate = Route.useNavigate();
  const isMobile = useIsMobile();
  const showToggle = useSidebarToggleVisible();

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
    const seen = new Map<string, Call>();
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

  // A linked call older than the first page: keep reading until it turns up or the list ends.
  const targetLoaded = !target || calls.some((call) => call.id === target);
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = archive;
  useEffect(() => {
    if (!targetLoaded && hasNextPage && !isFetchingNextPage)
      void fetchNextPage();
  }, [targetLoaded, hasNextPage, isFetchingNextPage, fetchNextPage]);

  /*
   * The selected call: the one in the URL if it's loaded (even if a filter hides it from the log,
   * so a linked call always opens), else — on a desktop, where the inspector is always on screen —
   * the newest visible call. On a phone nothing is selected until a call is tapped.
   */
  const selected =
    (target ? calls.find((call) => call.id === target) : undefined) ??
    (isMobile || target ? undefined : shown[0]);
  const drilledIn = isMobile && !!target;

  const select = useCallback(
    (id: string) =>
      void navigate({ search: { session: id }, replace: !isMobile }),
    [navigate, isMobile],
  );
  const back = () => void navigate({ search: {} });

  const ready = !archive.isPending && !archive.isError && calls.length > 0;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* ── Top bar ── */}
      <header className="sticky top-0 z-10 flex h-[52px] shrink-0 items-center justify-between gap-3 border-foreground/[0.06] border-b bg-background/80 px-4 backdrop-blur-xl md:px-6">
        <div className="flex min-w-0 items-center gap-2">
          {drilledIn ? (
            <Button
              className="-ml-2 text-muted-foreground hover:text-foreground"
              onClick={back}
              size="sm"
              variant="ghost"
            >
              <IconChevronLeft data-icon="inline-start" />
              All calls
            </Button>
          ) : (
            <>
              {showToggle ? <SidebarToggle /> : null}
              <h1 className="truncate font-semibold text-[15px] tracking-[-0.015em]">
                Voice chats
              </h1>
              {ready ? (
                <span className="shrink-0 rounded-full bg-foreground/[0.06] px-1.5 py-0.5 font-medium text-[10.5px] text-muted-foreground tabular-nums leading-none">
                  {calls.length}
                  {hasNextPage ? "+" : ""}
                </span>
              ) : null}
            </>
          )}
        </div>
        {ready ? (
          <div className="hidden min-w-0 items-center gap-2 md:flex">
            <BotFilter
              active={activeBot}
              bots={bots}
              className="max-w-[min(32vw,360px)]"
              onChange={setBotFilter}
            />
            <SearchField
              aria-label="Search calls and transcripts"
              className="w-56 shrink-0 sm:w-64"
              onValueChange={setSearch}
              placeholder="Search calls & transcripts…"
              value={search}
            />
          </div>
        ) : null}
      </header>

      {/* ── Body ── */}
      {archive.isPending ? (
        <WorkspaceSkeleton />
      ) : archive.isError ? (
        <CenteredEmpty>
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
        </CenteredEmpty>
      ) : calls.length === 0 ? (
        <CenteredEmpty>
          <PageEmpty icon={IconWaveform} title="No voice chats yet">
            Start a call from any conversation. When it ends, its summary and
            transcript are saved here.
          </PageEmpty>
        </CenteredEmpty>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <aside
            aria-label="Call log"
            className={cn(
              "flex w-full shrink-0 flex-col overflow-y-auto overscroll-contain border-foreground/[0.06] md:w-[340px] md:border-r lg:w-[380px]",
              drilledIn && "hidden md:flex",
            )}
          >
            {/* On a phone the search and filter live at the top of the log, not the bar. */}
            <div className="flex flex-col gap-2 px-3 pt-3 md:hidden">
              <SearchField
                aria-label="Search calls and transcripts"
                onValueChange={setSearch}
                placeholder="Search calls & transcripts…"
                value={search}
              />
              <BotFilter
                active={activeBot}
                bots={bots}
                onChange={setBotFilter}
              />
            </div>
            <CallLog
              calls={shown}
              needle={needle}
              onSelect={select}
              selectedId={selected?.id}
            />
            {shown.length === 0 ? (
              <PageEmpty inline>
                {query ? <>No calls match “{query}”.</> : "No calls here."}
                {hasNextPage
                  ? " Older calls aren't searched until loaded."
                  : ""}
              </PageEmpty>
            ) : null}
            {hasNextPage ? (
              <div className="flex justify-center px-3 pt-1 pb-5 max-md:pb-[calc(env(safe-area-inset-bottom,0px)+6.5rem)]">
                <Button
                  disabled={isFetchingNextPage}
                  onClick={() => void fetchNextPage()}
                  size="sm"
                  variant="secondary"
                >
                  {isFetchingNextPage ? "Loading…" : "Load older calls"}
                </Button>
              </div>
            ) : (
              <div className="h-4 shrink-0 max-md:h-[calc(env(safe-area-inset-bottom,0px)+6.5rem)]" />
            )}
          </aside>

          <main
            aria-label="Call details"
            className={cn(
              "min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-background",
              drilledIn ? "flex" : "hidden md:flex",
            )}
            key={selected?.id ?? "none"}
          >
            {selected ? (
              <CallInspector call={selected} query={query} />
            ) : target && !targetLoaded ? (
              <InspectorSkeleton />
            ) : (
              <CenteredEmpty>
                <PageEmpty icon={IconWaveform} title="No call selected">
                  {target
                    ? "That call isn't in your archive anymore."
                    : "Pick a call from the log to read its summary and transcript."}
                </PageEmpty>
              </CenteredEmpty>
            )}
          </main>
        </div>
      )}
    </div>
  );
}

function CenteredEmpty({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-start justify-center overflow-y-auto px-4 pt-10 md:pt-20">
      <div className="w-full max-w-md">{children}</div>
    </div>
  );
}

/* ───────────────────────── bot filter ───────────────────────── */

function BotFilter({
  bots,
  active,
  onChange,
  className,
}: {
  bots: Call[];
  active: string | null;
  onChange: (botId: string | null) => void;
  className?: string;
}) {
  if (bots.length < 2) return null;
  const pill =
    "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 font-medium text-[12px] outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)";
  const tone = (on: boolean) =>
    on
      ? "bg-sidebar-accent text-foreground dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.06)]"
      : "text-muted-foreground hover:bg-surface-hover hover:text-foreground";
  return (
    <fieldset
      aria-label="Filter by Bot"
      className={cn(
        "-mx-1 flex min-w-0 items-center gap-1 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
    >
      <button
        aria-pressed={active === null}
        className={cn(pill, tone(active === null))}
        onClick={() => onChange(null)}
        type="button"
      >
        All
      </button>
      {bots.map((call) => {
        const on = active === call.botId;
        const name = call.botName ?? "Bot";
        return (
          <button
            aria-pressed={on}
            className={cn(pill, "pl-1", tone(on))}
            key={call.botId}
            onClick={() => onChange(on ? null : call.botId)}
            title={name}
            type="button"
          >
            {call.botAvatarSeed ? (
              <BotOSAvatar name={name} seed={call.botAvatarSeed} size={20} />
            ) : (
              <span className="flex size-5 items-center justify-center rounded-full bg-foreground/[0.06]">
                <IconWaveform className="size-3" />
              </span>
            )}
            <span className="max-w-[9rem] truncate">{name}</span>
          </button>
        );
      })}
    </fieldset>
  );
}

/* ───────────────────────── call log ───────────────────────── */

function CallLog({
  calls,
  needle,
  selectedId,
  onSelect,
}: {
  calls: Call[];
  needle: string;
  selectedId: string | undefined;
  onSelect: (id: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => {
    const today = startOfDay(new Date());
    const byBucket = new Map<Bucket, Call[]>();
    for (const call of calls) {
      const bucket = bucketOf(call.startedAt, today);
      byBucket.set(bucket, [...(byBucket.get(bucket) ?? []), call]);
    }
    return BUCKETS.flatMap((bucket) => {
      const rows = byBucket.get(bucket);
      return rows ? [{ bucket, rows }] : [];
    });
  }, [calls]);

  // Bring the selected row into view when it changes, e.g. arriving from a conversation's link.
  useEffect(() => {
    if (!selectedId) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-session="${CSS.escape(selectedId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  // ArrowUp / ArrowDown walk the log and open the call under focus; Home / End jump to the ends.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const rows = [
      ...(list.current?.querySelectorAll<HTMLButtonElement>("[data-session]") ??
        []),
    ];
    if (rows.length === 0) return;
    event.preventDefault();
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? rows.length - 1
          : Math.min(
              rows.length - 1,
              Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)),
            );
    const row = rows[next];
    row?.focus();
    if (row?.dataset.session) onSelect(row.dataset.session);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrow-key navigation delegated across row buttons.
    <div
      className="flex flex-col gap-3 px-2 pt-2 pb-2 md:pt-3"
      onKeyDown={onKeyDown}
      ref={list}
    >
      {groups.map(({ bucket, rows }) => (
        <section aria-label={bucket} key={bucket}>
          <h2 className={cn(SECTION_LABEL, "px-2.5 pt-1 pb-1.5")}>{bucket}</h2>
          <ul className="flex flex-col gap-px">
            {rows.map((call) => (
              <li key={call.id}>
                <CallRow
                  bucket={bucket}
                  call={call}
                  needle={needle}
                  onSelect={onSelect}
                  selected={call.id === selectedId}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function CallRow({
  call,
  bucket,
  needle,
  selected,
  onSelect,
}: {
  call: Call;
  bucket: Bucket;
  needle: string;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const name = nameOf(call);
  const snippet = snippetOf(call, needle);
  return (
    <button
      aria-current={selected ? "true" : undefined}
      className={cn(
        "flex w-full items-start gap-2.5 rounded-[10px] px-2.5 py-2.5 text-left outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
        selected
          ? "bg-sidebar-accent dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.06)]"
          : "hover:bg-surface-hover active:bg-surface-pressed",
      )}
      data-session={call.id}
      onClick={() => onSelect(call.id)}
      type="button"
    >
      <span className="pt-px">
        <CallAvatar call={call} size={28} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span
            className="min-w-0 flex-1 truncate font-medium text-[13px] leading-[18px]"
            title={name}
          >
            {name}
          </span>
          <span className="shrink-0 rounded-full bg-foreground/[0.06] px-1.5 py-0.5 text-[10.5px] text-muted-foreground tabular-nums leading-none">
            <span className="sr-only">Duration </span>
            {formatVoiceDuration(call.durationSeconds)}
          </span>
        </span>
        <span
          className={cn(
            "mt-0.5 truncate text-[11.5px] leading-4",
            snippet ? "text-muted-foreground" : "text-muted-foreground/60",
          )}
        >
          {snippet ? <Highlight query={needle} text={snippet} /> : "No summary"}
        </span>
        <span className="mt-1 text-[10.5px] text-muted-foreground/65 tabular-nums leading-[14px]">
          <time dateTime={call.startedAt}>
            {shortWhen(call.startedAt, bucket)}
          </time>{" "}
          · {turnsLabel(call.transcript.length)}
        </span>
      </span>
    </button>
  );
}

/* ───────────────────────── inspector ───────────────────────── */

function CallInspector({ call, query }: { call: Call; query: string }) {
  const { copied, copy } = useCopy();
  const name = nameOf(call);
  const channelNote =
    call.channelTitle && call.channelTitle !== name ? call.channelTitle : null;
  const actionClass = "text-muted-foreground hover:text-foreground";
  const tick = (key: string) =>
    copied === key ? <IconCheck data-icon="inline-start" /> : null;

  return (
    <article className="liquid-fade-in mx-auto flex w-full max-w-[760px] flex-col px-4 pt-5 pb-[calc(env(safe-area-inset-bottom,0px)+6.5rem)] md:px-8 md:pt-7 md:pb-16">
      {/* Header */}
      <header className="flex items-start gap-3">
        <CallAvatar call={call} size={36} />
        <div className="min-w-0 flex-1">
          <h2
            className="truncate font-semibold text-[17px] leading-[22px] tracking-[-0.02em]"
            title={name}
          >
            {name}
          </h2>
          <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px] text-muted-foreground leading-[18px]">
            <time className="tabular-nums" dateTime={call.startedAt}>
              {longWhen(call.startedAt)}
            </time>
            <span aria-hidden>·</span>
            <span className="tabular-nums">
              <span className="sr-only">Duration </span>
              {formatVoiceDuration(call.durationSeconds)}
            </span>
            <span aria-hidden>·</span>
            <span className="tabular-nums">
              {turnsLabel(call.transcript.length)}
            </span>
            {channelNote ? (
              <>
                <span aria-hidden>·</span>
                <span
                  className="min-w-0 max-w-[16rem] truncate"
                  title={channelNote}
                >
                  {channelNote}
                </span>
              </>
            ) : null}
          </p>
        </div>
      </header>

      <div className="mt-3.5 flex flex-wrap items-center gap-1.5 md:pl-12">
        <Button
          className={actionClass}
          onClick={() =>
            void copy("transcript", transcriptText(call), "Transcript")
          }
          size="xs"
          variant="outline"
        >
          {tick("transcript") ?? <IconCopy data-icon="inline-start" />}
          {copied === "transcript" ? "Copied" : "Copy transcript"}
        </Button>
        {call.summary ? (
          <Button
            className={actionClass}
            onClick={() => void copy("summary", call.summary ?? "", "Summary")}
            size="xs"
            variant="outline"
          >
            {tick("summary") ?? <IconCopy data-icon="inline-start" />}
            {copied === "summary" ? "Copied" : "Copy summary"}
          </Button>
        ) : null}
        <Link
          className={cn(
            buttonVariants({ variant: "outline", size: "xs" }),
            actionClass,
          )}
          params={{ channelId: call.channelId }}
          to="/channel/$channelId"
        >
          Open chat
          <IconArrowUpRight data-icon="inline-end" />
        </Link>
      </div>

      {/* Summary */}
      <section
        aria-label="Summary"
        className="mt-6 rounded-[12px] border border-foreground/[0.07] bg-card/70 p-4 dark:bg-white/[0.03]"
      >
        <h3 className={SECTION_LABEL}>Summary</h3>
        {call.summary ? (
          <p className="mt-1.5 text-pretty text-[13.5px] leading-[21px]">
            <Highlight query={query} text={call.summary} />
          </p>
        ) : (
          <p className="mt-1.5 text-[13.5px] text-muted-foreground leading-[21px]">
            No summary for this call. The full transcript is below.
          </p>
        )}
      </section>

      {/* Transcript */}
      <section aria-label="Transcript" className="mt-7">
        <h3 className={cn(SECTION_LABEL, "flex items-center gap-1.5")}>
          Transcript
          <span className="text-muted-foreground/55 tabular-nums">
            {call.transcript.length}
          </span>
        </h3>
        {call.transcript.length === 0 ? (
          <p className="mt-3 text-[13px] text-muted-foreground">
            Nothing was said on this call.
          </p>
        ) : (
          <ol className="mt-2 flex flex-col">
            {call.transcript.map((turn, index) => {
              const user = turn.role === "user";
              const speaker = speakerOf(call, turn.role);
              const key = `turn:${turn.id}`;
              return (
                <li
                  className="group/turn -mx-3 rounded-[10px] px-3 py-2.5 transition-colors duration-150 hover:bg-foreground/[0.025]"
                  key={turn.id}
                >
                  <div className="flex h-6 items-center gap-2">
                    <span
                      aria-hidden
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        user ? "bg-muted-foreground/45" : "bg-(--ring)",
                      )}
                    />
                    <span
                      className={cn(
                        "min-w-0 truncate font-medium text-[12px] leading-4",
                        user ? "text-muted-foreground" : "text-foreground",
                      )}
                    >
                      {speaker}
                    </span>
                    <span className="text-[10.5px] text-muted-foreground/55 tabular-nums leading-4">
                      #{index + 1}
                    </span>
                    <Button
                      aria-label={`Copy turn ${index + 1}`}
                      className="ml-auto text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/turn:opacity-100 [@media(hover:none)]:opacity-100"
                      onClick={() =>
                        void copy(key, `${speaker}: ${turn.text}`, "Turn")
                      }
                      size="icon-xs"
                      variant="ghost"
                    >
                      {copied === key ? <IconCheck /> : <IconCopy />}
                    </Button>
                  </div>
                  <p className="mt-0.5 whitespace-pre-wrap text-pretty break-words pl-3.5 text-[13.5px] leading-[21px]">
                    <Highlight query={query} text={turn.text} />
                  </p>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </article>
  );
}

/* ───────────────────────── skeletons ───────────────────────── */

function WorkspaceSkeleton() {
  return (
    <div aria-busy className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex w-full shrink-0 flex-col gap-px border-foreground/[0.06] px-2 pt-3 md:w-[340px] md:border-r lg:w-[380px]">
        <Skeleton className="mx-2.5 mb-2 h-3 w-14" />
        {[0, 1, 2, 3, 4, 5].map((key) => (
          <div
            className="flex h-[74px] items-start gap-2.5 px-2.5 py-2.5"
            key={key}
          >
            <Skeleton className="size-7 rounded-full" />
            <div className="flex flex-1 flex-col gap-1.5 pt-0.5">
              <div className="flex items-center justify-between">
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-4 w-10 rounded-full" />
              </div>
              <Skeleton className="h-3 w-4/5" />
              <Skeleton className="h-2.5 w-20" />
            </div>
          </div>
        ))}
      </div>
      <div className="hidden min-w-0 flex-1 md:flex">
        <InspectorSkeleton />
      </div>
    </div>
  );
}

function InspectorSkeleton() {
  return (
    <div
      aria-busy
      className="mx-auto flex w-full max-w-[760px] flex-col px-4 pt-5 md:px-8 md:pt-7"
    >
      <div className="flex items-start gap-3">
        <Skeleton className="size-9 rounded-full" />
        <div className="flex flex-col gap-2 pt-0.5">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3 w-56" />
        </div>
      </div>
      <div className="mt-3.5 flex gap-1.5 md:pl-12">
        <Skeleton className="h-6 w-32 rounded-full" />
        <Skeleton className="h-6 w-28 rounded-full" />
        <Skeleton className="h-6 w-24 rounded-full" />
      </div>
      <Skeleton className="mt-6 h-[104px] w-full rounded-[12px]" />
      <Skeleton className="mt-7 h-3 w-24" />
      {[0, 1, 2].map((key) => (
        <div className="mt-4 flex flex-col gap-2" key={key}>
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-3/4" />
        </div>
      ))}
    </div>
  );
}
