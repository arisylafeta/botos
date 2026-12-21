import { IconChevronRight } from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  redirect,
  useNavigate,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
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
import { ShimmerBar } from "@/components/liquid";
import { useMobileTabBarVisible } from "@/components/navigation/mobile-tab-bar";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { defaultAgentProfile } from "@/lib/agents/default-agent";
import {
  type AgentProfile,
  agentListQueryOptions,
  agentQueryOptions,
  isSharedWithYou,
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
import {
  deploymentCapabilitiesQueryOptions,
  useAttachmentLimits,
} from "@/lib/deployment/queries";
import { editionOf } from "@/lib/edition-guard";
import {
  type ConversationModel,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";
import { useDraftModel } from "@/lib/models/run-model";
import { newId } from "@/lib/new-id";
import { takeInvitationLink } from "@/lib/organizations/invitation-link";
import { useAnyBotSkillCommands } from "@/lib/plugins/skill-commands";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/** How many Bots the home page shows before pointing to the rest. Two rows of two. */
const EXPLORE_SHOWN = 4;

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
  // The edition decides whether there is an Explore section at all, so it is read before the page draws and the
  // composer never moves when it arrives.
  beforeLoad: async ({ context }) => {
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
    await editionOf(context.queryClient);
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
  const explore = agents?.filter(isSharedWithYou);
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const attachmentLimits = useAttachmentLimits();
  /*
   * The personal edition has nobody to share a Bot with. Its Explore lists the Bots included with
   * OpenBot, and when there are none it shows nothing: "Nobody has shared a Bot with you yet" was
   * not true of it. A Bots list that fails to load is said under the composer already.
   */
  const personal = capabilities.data?.edition === "personal";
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
         * Up to four Bots, two to a row, as compact cards that fill the column. A teaser under the
         * composer, not the place to browse: more than four would push the composer up every time
         * somebody shared another Bot, so the rest are one "All Bots" away. Every state below
         * reserves the same two rows, so the composer above it does not move when the list settles.
         */}
        <div className="mt-8 w-full max-w-2xl md:mt-10">
          {loading || capabilities.isPending ? (
            personal ? null : (
              <ExploreSection>
                <ul
                  aria-label="Loading Bots"
                  className={EXPLORE_GRID}
                  role="status"
                >
                  {EXPLORE_PLACEHOLDERS.map((id) => (
                    <li
                      aria-hidden="true"
                      className="liquid-card flex min-h-16 items-center gap-3 rounded-card px-3 py-2.5"
                      key={id}
                    >
                      <ShimmerBar h={32} round w={32} />
                      <span className="flex min-w-0 flex-1 flex-col gap-2">
                        <ShimmerBar h={10} w="40%" />
                        <ShimmerBar h={8} w="80%" />
                      </span>
                    </li>
                  ))}
                </ul>
              </ExploreSection>
            )
          ) : explore?.length ? (
            // Wins over `failed`: a failed background refetch does not clear TanStack Query's
            // cached `data`, so a stale list here beats an error card claiming there is
            // nothing to explore, which would be false while this list is still populated.
            <ExploreSection
              action={
                explore.length > EXPLORE_SHOWN ? (
                  <Button
                    className="-mr-2 text-muted-foreground hover:text-foreground"
                    render={<Link to="/bots" />}
                    size="sm"
                    variant="ghost"
                  >
                    All Bots
                    <IconChevronRight data-icon="inline-end" />
                  </Button>
                ) : null
              }
            >
              <ul className={cn(EXPLORE_GRID, "liquid-fade-in")}>
                {explore.slice(0, EXPLORE_SHOWN).map((agent) => (
                  <li className="min-w-0" key={agent.id}>
                    <ExploreBot agent={agent} />
                  </li>
                ))}
              </ul>
            </ExploreSection>
          ) : personal ? null : failed && agents === undefined ? (
            // `agents === undefined` narrows this to "the query has never once returned
            // successfully" — not merely "the last request errored". `?.length` alone can't
            // tell that apart from a slice that loaded and is genuinely empty: TanStack Query
            // never clears `data` on a failed background refetch, so once the query has
            // resolved even one response, `agents` stays defined and `explore`'s emptiness is a
            // fact about that response, not a symptom of the failure. Rendering the error
            // there would say the opposite of what a populated composer beside it (still
            // working off that same, successfully loaded `agents`) proves.
            <ExploreSection>
              <div className="min-h-[140px]">
                <InlineNotice
                  onRetry={() => void refetchAgents()}
                  retrying={refetchingAgents}
                >
                  Couldn't load the Bots shared with you.
                </InlineNotice>
              </div>
            </ExploreSection>
          ) : (
            // Reached both when the query never failed and `explore` is genuinely empty, and
            // when it failed but `agents` is defined — a loaded, empty slice either way. Same
            // plain copy for both: an empty roster is a fact, not an error.
            <ExploreSection>
              <div className="min-h-[140px]">
                <p className="liquid-inset flex h-16 items-center justify-center rounded-card px-4 text-center text-muted-foreground text-sm">
                  Nobody has shared a Bot with you yet.
                </p>
              </div>
            </ExploreSection>
          )}
        </div>
      </div>
      {/* A Bot already working somewhere, and the way to it. Nothing while every Bot is idle. */}
      <WorkingNow channels={channels.data} />
    </>
  );
}

/** Two rows of two: the footprint every state of the Explore section keeps. */
const EXPLORE_GRID =
  "grid min-h-[140px] grid-cols-1 content-start gap-3 sm:grid-cols-2";

const EXPLORE_PLACEHOLDERS = ["first", "second", "third", "fourth"] as const;

/** The Explore heading and whatever state is under it, with the heading at the same height in all. */
function ExploreSection({
  children,
  action,
}: {
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section aria-labelledby="explore-agents-heading">
      <div className="flex min-h-8 flex-row items-center justify-between gap-4">
        <h2
          className="font-semibold text-base tracking-[-0.01em]"
          id="explore-agents-heading"
        >
          Explore Bots
        </h2>
        {action}
      </div>
      {/*
       * The tiles' own wash: the two side fields of colour, behind the tiles and reaching a
       * little past them.
       */}
      <div className="chat-tiles relative isolate mt-3">
        <div aria-hidden="true" className="chat-aurora-tiles liquid-fade-in" />
        {children}
      </div>
    </section>
  );
}

/**
 * One Bot to start a conversation with: its orb, its name on one line and what it is for on up to two.
 *
 * The shared interactive surface (`SURFACE_CARD_CLASSES.interactive`), the one every other list of
 * cards uses, over the wash: a single hairline, so it never reads as a bevelled double outline in light. Not the kit's WebGL glass, and that was measured, not
 * assumed: the kit wakes every piece of its glass on each key press anywhere on the page, and two
 * clear tiles beside the composer took typing from 60 frames a second to under 8 with 26 tasks over
 * 100ms (software renderer; docs/liquid-ui/reviews/B-round-4.md). The whole tile is the link; it
 * lights up under the pointer and gives a little under the press.
 */
function ExploreBot({ agent }: { agent: AgentProfile }) {
  return (
    <Link
      className={cn(
        SURFACE_CARD_CLASSES.interactive,
        "group/tile flex min-h-16 w-full min-w-0 items-center gap-3 px-3 py-2.5 text-left text-sm",
      )}
      search={{ agent: agent.id }}
      to="/channel/new"
    >
      <span aria-hidden="true" className="relative flex shrink-0">
        <AbstractAvatar name={agent.name} seed={agent.avatarSeed} size={32} />
      </span>
      <span className="relative flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium text-sm" title={agent.name}>
          {agent.name}
        </span>
        <span
          className="line-clamp-2 text-muted-foreground text-xs leading-snug max-sm:text-sm"
          title={agent.roleDescription}
        >
          {agent.roleDescription}
        </span>
      </span>
      <IconChevronRight
        aria-hidden
        className="relative -mr-1 size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity duration-fast ease-out group-hover/tile:opacity-100 group-focus-visible/tile:opacity-100 max-sm:hidden"
        stroke={1.75}
      />
    </Link>
  );
}
