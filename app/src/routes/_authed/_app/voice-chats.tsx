import {
  IconArrowUpRight,
  IconCheck,
  IconChevronRight,
  IconCopy,
} from "@tabler/icons-react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  Fragment,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { CAPABILITIES_SHELL_CLASS } from "@/components/connections/liquid-parts";
import { IconWaveform } from "@/components/icons/waveform";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SearchField } from "@/components/liquid";
import { copyText } from "@/components/settings/linked-accounts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import {
  formatVoiceDuration,
  type VoiceSessionArchiveEntry,
  voiceSessionsArchiveQueryOptions,
} from "@/lib/voice/archive";

/**
 * Voice chats: every call the person has had with their Bots, newest first, on the same 640px
 * Settings column as every other capability page. Calls are grouped by day (Today, Yesterday, This
 * week, Earlier) into grouped rows; a row opens in place to its summary and transcript.
 *
 * The open call lives in the URL as `?session=<id>`, so a call's card in a conversation links
 * straight to it (opened, and scrolled to), and an open call survives a reload.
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

function CallAvatar({ call }: { call: Call }) {
  if (call.botAvatarSeed)
    return (
      <BotOSAvatar
        botId={call.botId ?? undefined}
        className="shrink-0"
        name={nameOf(call)}
        seed={call.botAvatarSeed}
        size={32}
      />
    );
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06] text-muted-foreground">
      <IconWaveform className="size-4" />
    </span>
  );
}

/* ───────────────────────── page ───────────────────────── */

function VoiceChatsPage() {
  const { session: target } = Route.useSearch();
  const navigate = Route.useNavigate();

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

  const groups = useMemo(() => {
    const today = startOfDay(new Date());
    const byBucket = new Map<Bucket, Call[]>();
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

  /*
   * A call opened here is already on screen, so only a call opened from elsewhere (a conversation's
   * link, a reload) is scrolled to — to the top of the column, so its transcript has the room.
   */
  const openedHere = useRef(false);
  const toggle = useCallback(
    (id: string) => {
      openedHere.current = true;
      void navigate({
        search: target === id ? {} : { session: id },
        replace: true,
      });
    },
    [navigate, target],
  );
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
      ?.scrollIntoView({ block: "start" });
  }, [target, targetLoaded]);

  const ready = !archive.isPending && !archive.isError && calls.length > 0;

  return (
    <PageShell
      className={CAPABILITIES_SHELL_CLASS}
      description="Every call with your Bots, newest first. Open one to read its summary and transcript."
      title="Voice chats"
    >
      {ready ? (
        <div className="flex flex-col gap-2.5">
          <SearchField
            aria-label="Search calls and transcripts"
            onValueChange={setSearch}
            placeholder="Search calls and transcripts"
            value={search}
          />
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
            Start a call from any conversation. When it ends, its summary and
            transcript are saved here.
          </PageEmpty>
        </PageSection>
      ) : (
        <>
          {groups.map(({ bucket, rows }) => (
            <PageSection key={bucket} title={bucket}>
              {/* Hairlines start at the row's text, past the avatar, as Settings' rows with media do. */}
              <PageRows className="[&_[data-session]+[data-slot=separator][data-orientation=horizontal]]:ml-14">
                {rows.map((call, index) => (
                  <Fragment key={call.id}>
                    {index > 0 ? <Separator /> : null}
                    <CallRow
                      bucket={bucket}
                      call={call}
                      needle={needle}
                      onToggle={toggle}
                      open={call.id === target}
                      query={query}
                    />
                  </Fragment>
                ))}
              </PageRows>
            </PageSection>
          ))}
          {shown.length === 0 ? (
            <PageSection>
              <PageRows>
                <PageEmpty inline>
                  {query ? <>No calls match “{query}”.</> : "No calls here."}
                  {hasNextPage
                    ? " Older calls aren't searched until loaded."
                    : ""}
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
            <div className="mt-6 flex justify-center">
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
        </>
      )}
    </PageShell>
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
              <BotOSAvatar
                botId={call.botId ?? undefined}
                name={name}
                seed={call.botAvatarSeed}
                size={20}
              />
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

/* ───────────────────────── call row ───────────────────────── */

/**
 * One call as a grouped row: the Bot's avatar, its name and when, one line of summary (or, while
 * searching, the words around the match), and the duration. Pressed, it opens in place to the
 * summary, the actions and the transcript, indented to the row's text.
 */
function CallRow({
  call,
  bucket,
  needle,
  query,
  open,
  onToggle,
}: {
  call: Call;
  bucket: Bucket;
  needle: string;
  query: string;
  open: boolean;
  onToggle: (id: string) => void;
}) {
  const panel = useId();
  const name = nameOf(call);
  const snippet = snippetOf(call, needle);
  return (
    <div
      className="scroll-mt-16 md:scroll-mt-20"
      data-open={open ? "" : undefined}
      data-session={call.id}
    >
      <button
        aria-controls={panel}
        aria-expanded={open}
        className={cn(
          "flex min-h-[60px] w-full items-center gap-3 px-3 py-2.5 text-left outline-none",
          "transition-colors duration-150 ease-out motion-reduce:transition-none",
          "hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.04] focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) focus-visible:ring-inset active:bg-foreground/[0.05]",
        )}
        onClick={() => onToggle(call.id)}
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
            ) : (
              "No summary"
            )}
          </span>
        </span>
        <span className="shrink-0 rounded-full bg-foreground/[0.06] px-2 py-0.5 font-medium text-[11px] text-muted-foreground tabular-nums leading-4">
          <span className="sr-only">Duration </span>
          {formatVoiceDuration(call.durationSeconds)}
        </span>
        <IconChevronRight
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-muted-foreground/70 transition-transform duration-150 ease-out motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
      </button>
      {open ? <CallDetail call={call} id={panel} query={query} /> : null}
    </div>
  );
}

/** The opened call: summary, its three actions, then the transcript turn by turn. */
function CallDetail({
  call,
  id,
  query,
}: {
  call: Call;
  id: string;
  query: string;
}) {
  const { copied, copy } = useCopy();
  const name = nameOf(call);
  const channelNote =
    call.channelTitle && call.channelTitle !== name ? call.channelTitle : null;
  const pill = "rounded-full text-muted-foreground hover:text-foreground";
  return (
    <section
      aria-label={`${name}, ${longWhen(call.startedAt)}`}
      className="liquid-fade-in px-3 pb-4 sm:pl-14"
      id={id}
    >
      <p className="text-[11.5px] text-muted-foreground/80 tabular-nums leading-4">
        {longWhen(call.startedAt)} · {turnsLabel(call.transcript.length)}
        {channelNote ? ` · ${channelNote}` : ""}
      </p>
      {call.summary ? (
        <p className="mt-2 max-w-[60ch] text-pretty text-[13px] leading-[20px]">
          <Highlight query={query} text={call.summary} />
        </p>
      ) : (
        <p className="mt-2 text-[13px] text-muted-foreground leading-[20px]">
          No summary for this call. The transcript is below.
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <Button
          className={pill}
          onClick={() =>
            void copy("transcript", transcriptText(call), "Transcript")
          }
          size="xs"
          variant="outline"
        >
          {copied === "transcript" ? (
            <IconCheck data-icon="inline-start" />
          ) : (
            <IconCopy data-icon="inline-start" />
          )}
          {copied === "transcript" ? "Copied" : "Copy transcript"}
        </Button>
        {call.summary ? (
          <Button
            className={pill}
            onClick={() => void copy("summary", call.summary ?? "", "Summary")}
            size="xs"
            variant="outline"
          >
            {copied === "summary" ? (
              <IconCheck data-icon="inline-start" />
            ) : (
              <IconCopy data-icon="inline-start" />
            )}
            {copied === "summary" ? "Copied" : "Copy summary"}
          </Button>
        ) : null}
        <Link
          className={cn(
            buttonVariants({ variant: "outline", size: "xs" }),
            pill,
          )}
          params={{ channelId: call.channelId }}
          to="/channel/$channelId"
        >
          Open chat
          <IconArrowUpRight data-icon="inline-end" />
        </Link>
      </div>

      {call.transcript.length === 0 ? (
        <p className="mt-4 text-[13px] text-muted-foreground">
          Nothing was said on this call.
        </p>
      ) : (
        <ol aria-label="Transcript" className="mt-3 flex flex-col">
          {call.transcript.map((turn, index) => {
            const user = turn.role === "user";
            const speaker = speakerOf(call, turn.role);
            const key = `turn:${turn.id}`;
            return (
              <li
                className="group/turn -mx-2 rounded-[10px] px-2 py-2 transition-colors duration-150 hover:bg-foreground/[0.025] motion-reduce:transition-none"
                key={turn.id}
              >
                <div className="flex h-5 items-center gap-2">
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
                <p className="mt-0.5 whitespace-pre-wrap text-pretty break-words pl-3.5 text-[13px] leading-[20px]">
                  <Highlight query={query} text={turn.text} />
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/* ───────────────────────── skeleton ───────────────────────── */

function CallsSkeleton() {
  return (
    <PageSection>
      <div aria-busy aria-label="Loading voice chats" role="status">
        <Skeleton className="h-9 w-full rounded-full" />
        <Skeleton className="mt-9 ml-0.5 h-3 w-14" />
        <PageRows>
          {[0, 1, 2, 3].map((key, index) => (
            <Fragment key={key}>
              {index > 0 ? <Separator /> : null}
              <div className="flex min-h-[60px] items-center gap-3 px-3 py-2.5">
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
    </PageSection>
  );
}
