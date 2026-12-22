import { IconCalendarTime, IconChevronRight } from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  redirect,
  useNavigate,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  Composer,
  type ComposerDraft,
  toAgentOptions,
} from "@/components/channels/composer";
import { heldFileOf } from "@/components/channels/composer/attachments";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { InlineNotice } from "@/components/channels/inline-notice";
import { WorkingNow } from "@/components/channels/working-now";
import { SURFACE_CARD_CLASSES } from "@/components/layout/page-parts";
import { SidebarToggleBar } from "@/components/layout/sidebar-toggle";
import { useMobileTabBarVisible } from "@/components/navigation/mobile-tab-bar";
import { scheduleWords } from "@/components/routines/routine-page";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { defaultAgentProfile } from "@/lib/agents/default-agent";
import {
  type AgentProfile,
  agentListQueryOptions,
  agentQueryOptions,
} from "@/lib/agents/queries";
import { firstConversationGreeting } from "@/lib/auth/greeting";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { whyNoModelChoice } from "@/lib/bot-agents/queries";
import {
  beginPendingStart,
  endPendingStart,
  onFailedStart,
  pendingStartPath,
  stashFailedStart,
  takeFailedStart,
} from "@/lib/channels/pending-start";
import { channelListQueryOptions } from "@/lib/channels/queries";
import {
  CoworkerRoutingRefusedError,
  routeMessage,
} from "@/lib/channels/route";
import { useStartChannel } from "@/lib/channels/start";
import { useAttachmentLimits } from "@/lib/deployment/queries";
import {
  type ConversationModel,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";
import { useDraftModel } from "@/lib/models/run-model";
import { newId } from "@/lib/new-id";
import { takeInvitationLink } from "@/lib/organizations/invitation-link";
import { useAnyBotSkillCommands } from "@/lib/plugins/skill-commands";
import { routineDoes } from "@/lib/routines/merged";
import {
  type RoutineRecord,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/** How many routines Home shows before pointing to the rest. Two rows of two. */
const ROUTINES_SHOWN = 4;

/**
 * Said when the Bot a message went to takes no model pick, so the pick was not saved. The person
 * picked before OpenBot picked the Bot, and a pick that silently does nothing is a surprise. The
 * action opens that Bot's Agents page, where what it runs on is shown.
 */
function sayModelNotUsed(
  bot: AgentProfile,
  why: "own-agent" | "hands-to-agents",
  openAgents: () => void,
) {
  toast.add({
    id: "home-model-not-used",
    type: "info",
    title:
      why === "hands-to-agents"
        ? `${bot.name} hands work to agents, so it uses the model set on its Agents page.`
        : `${bot.name} runs on its own agent, so it doesn't use the model you picked.`,
    actionProps: { children: "Open Agents", onClick: openAgents },
  });
}

export const Route = createFileRoute("/_authed/_app/")({
  /*
   * `ask`: words to start the box with, as Teach a Bot's Try it hands over a task a Bot just learned. Only put in the
   * box: nothing is sent until the person sends it.
   */
  validateSearch: z.object({ ask: z.string().max(2000).optional() }),
  beforeLoad: () => {
    /*
     * Somebody who opened an invitation's link before signing in lands here once they have, and
     * is handed on to the invitation they came for (lib/organizations/invitation-link.ts).
     */
    const invitationId = takeInvitationLink();
    if (invitationId)
      throw redirect({
        to: "/invitations/$invitationId",
        params: { invitationId },
      });
  },
  component: RouteComponent,
});

function RouteComponent() {
  const { data: user } = useQuery(currentUserQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const {
    data: agents,
    isPending: loading,
    isError: failed,
    isFetching: refetchingAgents,
    refetch: refetchAgents,
  } = useQuery(agentListQueryOptions());
  const attachmentLimits = useAttachmentLimits();
  // On a phone the tab bar opens the sidebar, so the toggle's band would be 48px of nothing.
  const tabBar = useMobileTabBarVisible();
  const { start, startChosen, pending } = useStartChannel();
  const router = useRouter();
  const navigate = useNavigate();
  // A start that failed behind its placeholder comes back here: its words in the box, its reason
  // under it, the way a failed send always left them. Taken on mount, and again whenever one fails
  // while this page is open (somebody who came back here before it failed is looking at it).
  const [restored, setRestored] = useState(takeFailedStart);
  // Read once, as the box reads its words once: the words a link handed over (`ask`).
  const ask = useSearch({ strict: false }).ask;
  const [asked] = useState(ask);
  const [restores, setRestores] = useState(0);
  const [error, setError] = useState<string | null>(restored?.error ?? null);
  /*
   * Whether the person has typed in the box since it was last filled. A start that fails while they
   * are writing something else does not overwrite it: it stays stashed, for the next home page.
   */
  const typed = useRef(false);
  useEffect(
    () =>
      onFailedStart(() => {
        if (typed.current) return;
        const failed = takeFailedStart();
        if (!failed) return;
        setRestored(failed);
        setRestores((count) => count + 1);
        setError(failed.error);
      }),
    [],
  );

  /** Default recipient when the composer draft has no mention. */
  /*
   * Every skill any of the person's Bots offers. The Bot is not known until it is chosen with `@` or
   * routed to after sending, so the menu offers them all and sending picks a Bot that has the one
   * used. Without this the box fell back to a placeholder command no Bot has.
   */
  const { commands: skillCommands } = useAnyBotSkillCommands(
    agents?.map((agent) => agent.id) ?? [],
  );
  const fallback = defaultAgentProfile(
    agents,
    agents?.find((agent) => agent.visibility === "public"),
  );
  /*
   * The model and thinking effort to run on, picked before OpenBot has picked the Bot. It starts on
   * the catalogue's default and is saved with the conversation the Bot answers in, before the first
   * message runs, as `/channel/new` saves it.
   */
  const models = useQuery(modelCatalogueQueryOptions());
  const draftModel = useDraftModel(models.data);

  /**
   * The pick to save with a new conversation with `agentId`, and the line to say once it has started
   * when that Bot takes no pick (`whyNoModelChoice`). Nothing to save, and nothing to say, while the
   * pick is the default. A Bot that could not be read takes the pick, as the hook reads it.
   */
  const pickFor = async (
    agentId: string,
  ): Promise<{ pick: ConversationModel | null; notUsed?: () => void }> => {
    const pick = draftModel.requested;
    if (!pick) return { pick: null };
    const bot =
      agents?.find((agent) => agent.id === agentId) ??
      (await queryClient
        .fetchQuery(agentQueryOptions(agentId))
        .catch(() => undefined));
    const why = bot ? await whyNoModelChoice(queryClient, bot) : null;
    if (!bot || !why) return { pick };
    return {
      pick: null,
      notUsed: () =>
        sayModelNotUsed(bot, why, () => {
          void router.navigate({
            params: { agentId: bot.id },
            to: "/bots/$agentId/agents",
          });
        }),
    };
  };

  /**
   * Pick the Bot and make the channel behind the placeholder `pendingId`.
   *
   * A channel is pinned to one coworker for the life of its thread, so the coworker is chosen now,
   * before it is created. An `@` is an explicit choice and is honoured as-is. With no `@`, the
   * message is routed to the coworker it is for; if that routing cannot run, it falls back to the
   * same default the composer used to always use.
   *
   * Runs on after this page has unmounted, which is the point. A failure goes back to the home
   * composer with the words and the reason, and the person is taken there only if they are still
   * looking at the placeholder; otherwise the next home page they open shows it.
   */
  const startBehind = async (pendingId: string, draft: ComposerDraft) => {
    // A `/` skill stays at the start of the words, where the server finds it and gives the Bot its
    // instructions, only if the Bot holds it (server/src/plugins/picked-skill.ts).
    try {
      if (draft.agentId) {
        // Recorded and started as one sequence, shared with `/channel/new`: the person already
        // decided, and the trail has to say so wherever they decided it.
        const { pick, notUsed } = await pickFor(draft.agentId);
        await startChosen(
          draft.agentId,
          draft.text,
          pick,
          pendingId,
          draft.attachments,
        );
        notUsed?.();
        return;
      }
      let agentId: string | undefined;
      try {
        agentId = (await routeMessage(draft.text, undefined, draft.commandIds))
          .agentId;
      } catch (caught) {
        if (
          draft.commandIds.length ||
          caught instanceof CoworkerRoutingRefusedError
        )
          throw caught;
        agentId = fallback?.id;
      }
      if (!agentId)
        throw new Error(
          "There's no Bot to send this to. Try again in a moment.",
        );
      const { pick, notUsed } = await pickFor(agentId);
      await start(agentId, draft.text, pick, pendingId, draft.attachments);
      notUsed?.();
    } catch (caught) {
      stashFailedStart({
        text: draft.text,
        error:
          caught instanceof Error
            ? caught.message
            : "Couldn't start the conversation. Try again.",
        files: draft.attachments
          .map(heldFileOf)
          .filter((file) => file !== undefined),
      });
      if (router.state.location.pathname === pendingStartPath(pendingId))
        await navigate({ replace: true, to: "/" });
    } finally {
      endPendingStart(pendingId);
    }
  };

  return (
    <>
      {tabBar ? null : <SidebarToggleBar />}
      {/*
       * Centred in the panel, held optically above the middle by a larger bottom padding. On a
       * phone that padding also clears the floating tab bar and the home indicator, so the block
       * sits centred in the room the bar leaves rather than leaving a void above it. `safe`: a
       * block taller than the screen starts at the top and scrolls, never clipped above it. It is
       * its own scroller below 768px because `main` clips: on a short phone the Bots under the
       * composer were cut off behind the tab bar with no way to reach them.
       */}
      <div className="chat-hero liquid-enter relative isolate flex w-full flex-1 flex-col items-center justify-center-safe max-md:min-h-0 max-md:overflow-x-hidden max-md:overflow-y-auto max-md:overscroll-y-contain px-4 pt-8 pb-[calc(env(safe-area-inset-bottom,0px)+7.5rem)] md:justify-center md:px-8 md:pt-0 md:pb-16">
        {/*
         * The wash: the one place in the app with colour behind the content, so the frosted box
         * and the glass Bot tiles have something to bend. Under everything in this block (the
         * block isolates, the wash is at the back of it) and clipped to it.
         */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
        >
          <div className="chat-aurora liquid-fade-in" />
        </div>
        {/* No product-name label above the greeting: the sidebar already names the product, and a
            second heading over the first made the page open on a word that says nothing. */}
        <h1 className="text-balance text-center font-semibold text-xl leading-tight tracking-[-0.018em] md:text-2xl">
          {firstConversationGreeting(
            user,
            channels.isSuccess && channels.data.length === 0,
          )}
        </h1>
        <div
          className="mt-6 flex w-full flex-col items-center md:mt-8"
          onKeyDownCapture={() => {
            typed.current = true;
          }}
          onPasteCapture={() => {
            typed.current = true;
          }}
        >
          <StarterSuggestions
            bot={fallback}
            // Above the centred composer: its room is held while the roster is read, so the box
            // does not drop under the person's cursor when the chips arrive.
            botPending={loading}
            holdRoom
            disabled={pending}
            onSelect={async (message) => {
              if (!fallback) return;
              const { pick, notUsed } = await pickFor(fallback.id);
              await startChosen(fallback.id, message, pick);
              notUsed?.();
            }}
          />
          <Composer
            agents={toAgentOptions(agents)}
            commands={skillCommands}
            className="w-full max-w-2xl"
            disabled={!fallback}
            // The box reads its words once, when it mounts; a start that fails while this page is
            // open is a new box with them in it.
            key={restores}
            // Files wait in the box until the message has a conversation to go to; see `start`.
            holdsFilesUntilSent
            attachmentLimits={attachmentLimits}
            modelPicker={
              <ModelPicker
                catalogue={models.data}
                disabled={!fallback}
                loading={models.isPending}
                onChange={draftModel.choose}
                value={draftModel.value}
              />
            }
            {...(restored
              ? {
                  initialValue: restored.text,
                  ...(restored.files ? { initialFiles: restored.files } : {}),
                }
              : asked
                ? { initialValue: asked, autoFocus: true }
                : {})}
            onSubmit={async (draft) => {
              // The conversation opens NOW, as a placeholder showing the message, and the Bot is
              // picked and the channel made behind it; see `pending-start.ts`. Waiting here for
              // both is what kept send looking dead for seconds.
              setError(null);
              const pendingId = newId();
              beginPendingStart(pendingId, {
                text: draft.text,
                agentId: draft.agentId,
              });
              await navigate({
                params: { startId: pendingId },
                to: "/start/$startId",
              });
              void startBehind(pendingId, draft);
            }}
          />
          <p className="mt-3 min-h-5 w-full max-w-2xl text-center text-muted-foreground text-xs max-sm:text-sm">
            {fallback ? (
              // Said out loud: a message that silently reaches somebody you did not choose is the
              // kind of surprise that costs trust the first time it happens.
              <>
                Supabots picks the right Bot. Type{" "}
                <kbd className="liquid-inset rounded-xs px-1 py-0.5 font-mono text-foreground/80">
                  @
                </kbd>{" "}
                to choose one.
              </>
            ) : null}
          </p>
          {error ? (
            <InlineNotice className="mt-3 w-full max-w-2xl">
              {error}
            </InlineNotice>
          ) : failed && agents === undefined ? (
            // The composer above is `disabled={!fallback}`, and a failed query does not by
            // itself mean `fallback` is undefined: TanStack Query keeps its last good `data`
            // across a failed background refetch, and `!fallback` alone is also true of a query
            // that loaded successfully and genuinely returned zero agents — a case where nobody
            // failed to load anything. `agents === undefined` is the one condition that is only
            // true when the query has never once returned successfully, so this alert can only
            // ever claim a load failure while that is actually what happened.
            <InlineNotice
              className="mt-3 w-full max-w-2xl"
              onRetry={() => void refetchAgents()}
              retrying={refetchingAgents}
            >
              Couldn't load your Bots, so there's no one to send this to.
            </InlineNotice>
          ) : null}
        </div>
        {/*
         * The person's routines, when they have any: a quiet strip under the box. It hangs from a
         * zero-height anchor, so the box stays centred whether there are none, four, or the read
         * is still on its way, and the boot frame's composer lands where this one draws.
         */}
        <div className="relative h-0 w-full max-w-2xl">
          <HomeRoutines />
        </div>
      </div>
      {/* A Bot already working somewhere, and the way to it. Nothing while every Bot is idle. */}
      <WorkingNow aboveTabBar={tabBar} channels={channels.data} />
    </>
  );
}

/**
 * Up to four of the person's running routines (paused ones and ones whose conversation is gone stay
 * on the Routines page), each a compact card that opens its own page. Nothing at all with none:
 * Home stays the greeting and the box. The Bots are a click away in the sidebar already.
 */
function HomeRoutines() {
  const { data } = useQuery(routinesQueryOptions());
  const active =
    data?.routines.filter(
      (routine) => routine.enabled && !routine.conversation.gone,
    ) ?? [];
  if (active.length === 0) return null;
  return (
    <section
      aria-labelledby="home-routines-heading"
      className="liquid-fade-in absolute inset-x-0 top-0 mt-6 pb-4 max-md:pb-[calc(env(safe-area-inset-bottom,0px)+6.5rem)] md:mt-8"
    >
      <div className="flex min-h-8 items-center justify-between gap-4">
        <h2
          className="font-medium text-muted-foreground text-sm"
          id="home-routines-heading"
        >
          Routines
        </h2>
        <Button
          className="-mr-2 text-muted-foreground hover:text-foreground"
          render={<Link to="/routines" />}
          size="sm"
          variant="ghost"
        >
          All routines
          <IconChevronRight data-icon="inline-end" />
        </Button>
      </div>
      <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {active.slice(0, ROUTINES_SHOWN).map((routine) => (
          <li className="min-w-0" key={routine.id}>
            <HomeRoutine routine={routine} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What a routine is doing right now, when that is worth a word; else its schedule says enough. */
function routineState(routine: RoutineRecord): string | null {
  const outcome = routine.lastRun?.status;
  if (routine.lastRun && outcome === null) return "Running";
  if (outcome === "failed") return "Last run failed";
  return null;
}

function HomeRoutine({ routine }: { routine: RoutineRecord }) {
  const title = routine.title ?? routineDoes(routine);
  const state = routineState(routine);
  return (
    <Link
      className={cn(
        SURFACE_CARD_CLASSES.interactive,
        "flex min-h-12 w-full min-w-0 items-center gap-2.5 px-3 py-2 text-left",
      )}
      params={{ routineId: routine.id }}
      to="/routines/schedules/$routineId"
    >
      <IconCalendarTime
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground"
        stroke={1.75}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium text-sm" title={title}>
          {title}
        </span>
        <span className="truncate text-muted-foreground text-xs max-sm:text-sm">
          {scheduleWords(routine)}
          {state ? (
            <span
              className={cn(
                state === "Running" ? "text-foreground" : "text-destructive",
              )}
            >
              {" · "}
              {state}
            </span>
          ) : null}
        </span>
      </span>
    </Link>
  );
}
