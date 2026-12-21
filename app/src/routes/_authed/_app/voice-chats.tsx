import {
  IconArrowUpRight,
  IconChevronRight,
  IconCopy,
} from "@tabler/icons-react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import { BotOSAvatar } from "@/components/agents/bot-avatar";
import { IconWaveform } from "@/components/icons/waveform";
import { SurfaceCard } from "@/components/layout/page-parts";
import { PageEmpty, PageShell } from "@/components/layout/page-shell";
import { SearchField } from "@/components/liquid";
import { copyText } from "@/components/settings/linked-accounts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import {
  formatVoiceDuration,
  type VoiceSessionArchiveEntry,
  voiceSessionsArchiveQueryOptions,
} from "@/lib/voice/archive";

/**
 * Voice chats: every call the person has had with their Bots, newest first, across conversations.
 *
 * A call's card in a conversation links here with `?session=<id>`, which opens that call and brings
 * it into view.
 */
export const Route = createFileRoute("/_authed/_app/voice-chats")({
  validateSearch: z.object({ session: z.string().optional() }),
  component: VoiceChatsPage,
});

function nameOf(call: VoiceSessionArchiveEntry): string {
  return call.botName ?? call.channelTitle ?? "Voice chat";
}

function whenOf(iso: string): string {
  const at = new Date(iso);
  const sameYear = at.getFullYear() === new Date().getFullYear();
  return at.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

function transcriptText(call: VoiceSessionArchiveEntry): string {
  const bot = call.botName ?? "Bot";
  return call.transcript
    .map((turn) => `${turn.role === "user" ? "You" : bot}: ${turn.text}`)
    .join("\n\n");
}

async function copy(text: string, what: string) {
  const ok = await copyText(text, navigator.clipboard);
  toast.add(
    ok
      ? { title: `${what} copied`, type: "success" }
      : {
          title: `Couldn't copy the ${what.toLowerCase()}`,
          description: "Your browser didn't allow it. Select the text instead.",
          type: "error",
        },
  );
}

function matches(call: VoiceSessionArchiveEntry, query: string): boolean {
  if (!query) return true;
  const needle = query.toLocaleLowerCase();
  return [
    call.botName,
    call.channelTitle,
    call.summary,
    ...call.transcript.map((turn) => turn.text),
  ].some((text) => text?.toLocaleLowerCase().includes(needle));
}

function VoiceChatsPage() {
  const { session: target } = Route.useSearch();
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const archive = useInfiniteQuery(voiceSessionsArchiveQueryOptions());
  const calls = useMemo(
    () => archive.data?.pages.flatMap((page) => page.sessions) ?? [],
    [archive.data],
  );
  const shown = useMemo(
    () => calls.filter((call) => matches(call, query)),
    [calls, query],
  );

  // A linked call older than the first page: keep reading until it turns up or the list ends.
  const targetLoaded = !target || calls.some((call) => call.id === target);
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = archive;
  useEffect(() => {
    if (!targetLoaded && hasNextPage && !isFetchingNextPage)
      void fetchNextPage();
  }, [targetLoaded, hasNextPage, isFetchingNextPage, fetchNextPage]);

  return (
    <PageShell
      description="Every call with your Bots is saved here automatically, with its summary and full transcript. Copy either one anytime."
      title="Voice chats"
    >
      <SearchField
        aria-label="Search voice chats"
        onValueChange={setSearch}
        placeholder="Search by Bot, summary, or what was said"
        value={search}
      />
      <div className="mt-4 flex flex-col gap-3">
        {archive.isPending ? (
          <ArchiveSkeleton />
        ) : archive.isError ? (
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
        ) : calls.length === 0 ? (
          <PageEmpty icon={IconWaveform} title="No voice chats yet">
            Start a call from any conversation. When it ends, its transcript and
            summary appear here.
          </PageEmpty>
        ) : shown.length === 0 ? (
          <PageEmpty inline>
            No voice chats match “{query}”.
            {hasNextPage ? " Older calls aren't searched until loaded." : ""}
          </PageEmpty>
        ) : (
          shown.map((call) => (
            <VoiceChatItem
              call={call}
              key={call.id}
              target={call.id === target}
            />
          ))
        )}
        {hasNextPage && calls.length > 0 ? (
          <div className="mt-2 flex justify-center">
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
    </PageShell>
  );
}

function ArchiveSkeleton() {
  return (
    <>
      {[0, 1, 2].map((key) => (
        <SurfaceCard className="h-[116px] p-4" key={key}>
          <div className="flex items-center gap-3">
            <Skeleton className="size-8 rounded-full" />
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-3.5 w-32" />
              <Skeleton className="h-3 w-24" />
            </div>
          </div>
          <Skeleton className="mt-4 h-3.5 w-4/5" />
        </SurfaceCard>
      ))}
    </>
  );
}

function VoiceChatItem({
  call,
  target,
}: {
  call: VoiceSessionArchiveEntry;
  target: boolean;
}) {
  const [open, setOpen] = useState(target);
  const card = useRef<HTMLDivElement>(null);
  const transcriptId = useId();
  const name = nameOf(call);
  const duration = formatVoiceDuration(call.durationSeconds);

  // Arriving from a conversation's call line: open the call and bring it to the middle of the view.
  useEffect(() => {
    if (!target) return;
    setOpen(true);
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    card.current?.scrollIntoView({
      block: "center",
      behavior: reduce ? "auto" : "smooth",
    });
  }, [target]);

  return (
    <SurfaceCard
      className={cn(
        "scroll-mt-20 p-4 transition-shadow duration-300 ease-out motion-reduce:transition-none",
        target &&
          "ring-[1.5px] ring-[color-mix(in_oklch,var(--ring)_55%,transparent)]",
      )}
      data-session={call.id}
      ref={card}
    >
      <div className="flex items-center gap-3">
        {call.botAvatarSeed ? (
          <BotOSAvatar
            className="shrink-0"
            name={name}
            seed={call.botAvatarSeed}
            size={32}
          />
        ) : (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground/[0.05] text-muted-foreground">
            <IconWaveform className="size-4" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p
            className="truncate font-medium text-[14px] leading-5"
            title={name}
          >
            {name}
          </p>
          <p className="flex min-w-0 text-[12px] text-muted-foreground leading-4">
            <time className="shrink-0 tabular-nums" dateTime={call.startedAt}>
              {whenOf(call.startedAt)}
            </time>
            {call.botName && call.channelTitle ? (
              <span className="min-w-0 truncate" title={call.channelTitle}>
                &nbsp;· {call.channelTitle}
              </span>
            ) : null}
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-foreground/[0.05] px-2 py-0.5 text-[11px] text-muted-foreground tabular-nums leading-4">
          <span className="sr-only">Duration </span>
          {duration}
        </span>
      </div>

      {call.summary ? (
        <p className="mt-3 text-pretty text-[13.5px] leading-5">
          {call.summary}
        </p>
      ) : (
        <p className="mt-3 text-[13px] text-muted-foreground leading-5">
          No summary for this call. The full transcript is below.
        </p>
      )}

      {/* The transcript toggle, then the quiet actions; they wrap under it on a phone. */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <button
          aria-controls={open ? transcriptId : undefined}
          aria-expanded={open}
          className="group -ml-1.5 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-medium text-[12px] text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
          onClick={() => setOpen((was) => !was)}
          type="button"
        >
          <IconChevronRight
            aria-hidden
            className={cn(
              "size-3 transition-transform duration-150 ease-out motion-reduce:transition-none",
              open && "rotate-90",
            )}
            stroke={2}
          />
          {open ? "Hide transcript" : "Show transcript"}
          <span className="font-normal tabular-nums opacity-70">
            · {call.transcript.length}{" "}
            {call.transcript.length === 1 ? "turn" : "turns"}
          </span>
        </button>
        <div className="-mx-1.5 flex flex-wrap items-center gap-0.5">
          <Button
            className="text-muted-foreground hover:text-foreground"
            onClick={() => void copy(transcriptText(call), "Transcript")}
            size="xs"
            variant="ghost"
          >
            <IconCopy />
            Copy transcript
          </Button>
          {call.summary ? (
            <Button
              className="text-muted-foreground hover:text-foreground"
              onClick={() => void copy(call.summary ?? "", "Summary")}
              size="xs"
              variant="ghost"
            >
              Copy summary
            </Button>
          ) : null}
          <Link
            className={buttonVariants({
              variant: "ghost",
              size: "xs",
              className: "text-muted-foreground hover:text-foreground",
            })}
            params={{ channelId: call.channelId }}
            to="/channel/$channelId"
          >
            Open chat
            <IconArrowUpRight data-icon="inline-end" />
          </Link>
        </div>
      </div>

      {open ? (
        <ol
          className="liquid-fade-in mt-2 flex flex-col gap-3.5 rounded-[8px] bg-foreground/[0.03] p-3.5 dark:bg-white/[0.025]"
          id={transcriptId}
        >
          {call.transcript.map((turn) => (
            <li key={turn.id}>
              <p className="mb-0.5 truncate font-medium text-[12px] text-muted-foreground leading-4">
                {turn.role === "user" ? "You" : (call.botName ?? "Bot")}
              </p>
              <p className="whitespace-pre-wrap text-pretty break-words text-[14px] leading-relaxed">
                {turn.text}
              </p>
            </li>
          ))}
        </ol>
      ) : null}
    </SurfaceCard>
  );
}
