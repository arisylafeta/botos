import type { Message } from "@openbot/shared/ag-ui-types";
import { IconPlus } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { AgentProfile } from "@/components/agents/agent-profile";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";
import { ChannelAvatar } from "@/components/channels/avatar";
import { canSend, type Recipient } from "@/components/channels/compose-state";
import {
  type ComposerDraft,
  toAgentOptions,
} from "@/components/channels/composer";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import {
  ConversationHeader,
  ConversationTitle,
} from "@/components/channels/conversation-header";
import { ConversationIntro } from "@/components/channels/conversation-intro";
import { ConversationView } from "@/components/channels/conversation-view";
import { InlineNotice } from "@/components/channels/inline-notice";
import { seedMessage } from "@/components/channels/transcript-messages";
import { DetailPanel } from "@/components/layout/detail-panel";
import { GlassIconButton } from "@/components/liquid";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { agentListQueryOptions, agentQueryOptions } from "@/lib/agents/queries";
import { useBotModelChoice } from "@/lib/bot-agents/queries";
import { useStartChannel } from "@/lib/channels/start";
import { useAttachmentLimits } from "@/lib/deployment/queries";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { useDraftModel } from "@/lib/models/run-model";
import { useSkillCommands } from "@/lib/plugins/skill-commands";
import { searchTextEntry } from "@/lib/search-text";
import { useBotModel } from "@/lib/settings/bot-models";
import { newId } from "../../../../lib/new-id";

/** What the API's `getBot` answers for a Bot this person cannot see. */
const AGENT_NOT_FOUND = "Couldn't find that Bot.";

export const Route = createFileRoute("/_authed/_app/channel/new")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { agent?: string; settings?: boolean } => {
    const raw = search.agent ?? search.agentId;
    const entry = searchTextEntry("agent", raw);
    const settings =
      search.settings === true || search.settings === "true" ? true : undefined;
    return settings ? { ...entry, settings } : entry;
  },
  beforeLoad: ({ location }) => {
    const composition = location.state.newConversation;
    if (!composition) {
      throw redirect({
        replace: true,
        search: location.search,
        state: ownedBy(newId()),
        to: "/channel/new",
      });
    }
    return { composition };
  },
  component: RouteComponent,
});

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** Set by `/channel/new` on its own navigations: which new conversation they belong to. */
    newConversation?: string;
  }
}

/** History state marking a navigation as this page's own. */
function ownedBy(composition: string) {
  return { newConversation: composition };
}

function RouteComponent() {
  const { composition } = Route.useRouteContext();
  return <NewConversation composition={composition} key={composition} />;
}

function NewConversation({ composition }: { composition: string }) {
  const { agent, settings } = Route.useSearch();
  const isSettingsOpen = settings === true;
  const queryClient = useQueryClient();
  const [creatingBot, setCreatingBot] = useState(false);
  const navigate = Route.useNavigate();
  const { startChosen, pending } = useStartChannel();
  const { data: profiles, isError: rosterError } = useQuery(
    agentListQueryOptions(),
  );

  const [error, setError] = useState<string | null>(null);
  // Optimistic seed shown before the first channel record exists.
  const [sent, setSent] = useState<Message | null>(null);

  // Stale or private `?agent=` values are ignored because the roster is permission-filtered.
  const listed = profiles?.find((profile) => profile.id === agent);
  /**
   * Hidden coworkers are omitted from the roster but may still be valid recipients from a profile
   * link, so fetch the URL-selected coworker when it is absent from the visible list.
   */
  const {
    data: fetched,
    isError: detailError,
    error: detailFailure,
    isPending: detailPending,
  } = useQuery({
    ...agentQueryOptions(agent ?? ""),
    enabled: Boolean(agent) && profiles !== undefined && !listed,
    retry: false,
  });

  const needsUrlAgentDetail =
    Boolean(agent) && profiles !== undefined && !listed;
  const waitingForUrlAgent =
    needsUrlAgentDetail && detailPending && !detailError;
  const urlAgentDetailFailed = needsUrlAgentDetail && detailError && !fetched;
  const loadError =
    rosterError && profiles === undefined
      ? "Couldn't load your Bots. Try again in a moment."
      : urlAgentDetailFailed
        ? detailFailure?.message === AGENT_NOT_FOUND
          ? "This Bot isn't available to you. It may be unpublished or not shared with you."
          : "Couldn't load that Bot. Try again in a moment."
        : null;

  // Use the URL-selected Bot when provided, or default to the first available Bot.
  const activeBot = agent
    ? (listed ?? (fetched?.id === agent ? fetched : undefined))
    : profiles?.[0];

  const selected = activeBot ? [activeBot] : [];
  const recipients: Recipient[] = selected.map((profile) => ({
    id: profile.id,
    name: profile.name,
  }));

  const modelChoice = useBotModelChoice(activeBot);
  const takesModel = modelChoice.takes;
  const pickable = Boolean(activeBot) && takesModel;
  const models = useQuery({
    ...modelCatalogueQueryOptions(),
    enabled: pickable,
  });
  const preferredModel = useBotModel(activeBot?.id);
  const draftModel = useDraftModel(
    pickable ? models.data : undefined,
    preferredModel,
  );
  const skillCommands = useSkillCommands(activeBot?.id ?? "");
  const attachmentLimits = useAttachmentLimits();

  const submit = async (draft: ComposerDraft) => {
    const recipient = recipients[0];
    if (
      !recipient ||
      !canSend(recipients, draft.text, draft.attachments.length)
    )
      return;

    setError(null);
    setSent(seedMessage(draft.text, newId()));

    try {
      await startChosen(
        recipient.id,
        draft.text,
        draftModel.requested,
        undefined,
        draft.attachments,
      );
    } catch (caught) {
      // Preserve the unsent draft when channel creation fails.
      setSent(null);
      setError(
        caught instanceof Error
          ? caught.message
          : "Couldn't start the conversation. Try again.",
      );
      throw caught;
    }
  };

  if (profiles === undefined && !rosterError) return null;

  const hasNoBots =
    profiles !== undefined && profiles.length === 0 && !agent && !loadError;

  const toggleSettings = (open: boolean) =>
    void navigate({
      replace: true,
      search: (previous) => ({
        ...previous,
        settings: open ? true : undefined,
      }),
      state: ownedBy(composition),
    });

  return (
    <DetailPanel
      detail={
        activeBot ? (
          <AgentProfile
            agentId={activeBot.id}
            onDeleted={() => void navigate({ to: "/" })}
            onDuplicated={(copyId) =>
              void navigate({
                search: { agent: copyId, settings: true },
                to: "/channel/new",
              })
            }
            onHidden={() => void navigate({ to: "/" })}
          />
        ) : null
      }
      onClose={() => toggleSettings(false)}
      open={isSettingsOpen && activeBot !== undefined}
    >
      <div className="flex h-full flex-col">
        <ConversationHeader
          onPillClick={
            activeBot ? () => toggleSettings(!isSettingsOpen) : undefined
          }
          pillLabel={
            activeBot ? `Open ${activeBot.name} details` : "Open Bot details"
          }
          pillPressed={isSettingsOpen}
        >
          {activeBot ? (
            <>
              <ChannelAvatar participantIds={[activeBot.id]} size={32} />
              <ConversationTitle>{activeBot.name}</ConversationTitle>
            </>
          ) : hasNoBots ? (
            <ConversationTitle className="px-2 text-muted-foreground">
              New conversation
            </ConversationTitle>
          ) : null}
        </ConversationHeader>
        <NewBotSheet
          open={creatingBot}
          onClose={() => setCreatingBot(false)}
          onCreated={(agentId) => {
            setCreatingBot(false);
            void queryClient
              .fetchQuery(agentQueryOptions(agentId))
              .then(() => {
                void navigate({
                  replace: true,
                  search: { agent: agentId },
                  state: ownedBy(composition),
                });
              })
              .catch(() => {
                setError(
                  "Your Bot was created, but could not be selected. Pick it from the sidebar.",
                );
              });
          }}
        />
        {hasNoBots ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
            <GlassIconButton
              aria-label="Create a new Bot"
              className="size-14 text-foreground"
              icon={<IconPlus className="size-6" stroke={1.75} />}
              onClick={() => setCreatingBot(true)}
              size="md"
            />
            <div className="max-w-xs space-y-1">
              <p className="font-medium text-base tracking-[-0.01em]">
                Create your first Bot
              </p>
              <p className="text-pretty text-muted-foreground text-sm leading-relaxed">
                Add a Bot to start a conversation. Once created, you can switch
                between Bots anytime from the sidebar.
              </p>
            </div>
          </div>
        ) : (
          <ConversationView
            agents={toAgentOptions(selected)}
            autoFocus={recipients.length > 0}
            commands={skillCommands}
            holdsFilesUntilSent
            attachmentLimits={attachmentLimits}
            modelPicker={
              <ModelPicker
                catalogue={pickable ? models.data : undefined}
                loading={modelChoice.deciding || (pickable && models.isPending)}
                onChange={draftModel.choose}
                value={draftModel.value}
              />
            }
            disabled={Boolean(loadError) || waitingForUrlAgent || !activeBot}
            {...(activeBot
              ? { intro: <ConversationIntro agent={activeBot} /> }
              : {})}
            messages={sent ? [sent] : []}
            starterSuggestions={
              activeBot && !sent ? (
                <StarterSuggestions
                  bot={activeBot}
                  disabled={pending || Boolean(loadError) || waitingForUrlAgent}
                  onSelect={(text) =>
                    submit({
                      text,
                      commandIds: [],
                      attachments: [],
                      agentId: activeBot.id,
                      isEmpty: false,
                    })
                  }
                />
              ) : undefined
            }
            notice={
              loadError || error ? (
                <InlineNotice className="mb-2">
                  {loadError ?? error}
                </InlineNotice>
              ) : null
            }
            onSubmit={submit}
            pending={pending}
          />
        )}
      </div>
    </DetailPanel>
  );
}
