import {
  IMAGE_PROVIDER_IDS,
  type ImageProviderId,
  PROVIDER_REGISTRY,
} from "@openbot/shared/provider-registry";
import {
  IconArrowUpRight,
  IconCube,
  IconMessagePlus,
  IconPencil,
  IconPlus,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import { avatarFromSeed } from "supabots-avatars";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { BotAvatarDesigner } from "@/components/agents/bot-avatar-designer";
import {
  BotAdvancedSection,
  BotCapabilitiesCard,
  BotShareButton,
} from "@/components/agents/bot-sidebar-sections";
import { HarnessMark } from "@/components/agents/harness-mark";
import { BackgroundAgentsSection } from "@/components/background-agents/bot-background-agents-section";
import { InlineError, LIQUID_FOCUS } from "@/components/bots/liquid";
import { AppIcon } from "@/components/connections/app-icon";
import {
  SURFACE_CARD_CLASSES,
  SurfaceCard,
} from "@/components/layout/page-parts";
import { Loading, Pill, ShimmerBar } from "@/components/liquid";
import { SharedAppNotice } from "@/components/plugins/shared-app-notice";
import { NewRoutineDialog } from "@/components/routines/new-routine-dialog";
import { ProviderLogo } from "@/components/settings/provider-logo";
import { BotCardSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { profileUpdateInput } from "@/lib/agents/form";
import {
  type AgentInput,
  updateAgentMutationOptions,
  updateBotAvatarMutationOptions,
} from "@/lib/agents/mutations";
import {
  agentQueryOptions,
  type AgentProfile as Bot,
} from "@/lib/agents/queries";
import { botAppsQueryOptions } from "@/lib/app-access/queries";
import { markFor } from "@/lib/marks";
import { mediaSettingsQueryOptions } from "@/lib/media/settings";
import {
  type ModelOption,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";
import { setRoutineEnabledMutationOptions } from "@/lib/routines/mutations";
import { routinesQueryOptions } from "@/lib/routines/queries";
import {
  type BotAvatarDesign,
  beginBotAvatarSave,
  useBotAvatarStyle,
} from "@/lib/settings/bot-avatars";
import { saveBotModel, useBotModel } from "@/lib/settings/bot-models";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/** Section label: quiet, small, the same everywhere in the panel. */
const LABEL = "font-medium text-[12px] text-muted-foreground";
/** A small tile in a two-column grid: one line, an icon and a name. */
const TILE = "flex min-w-0 items-center gap-2.5 px-3 py-2.5";
/** How many tiles a section shows before it says how many more there are. */
const TILE_LIMIT = 4;

/** The panel's own shape while the Bot loads: same boxes, same heights, so nothing moves. */
function ProfileShimmer({ footer }: { footer?: ReactNode }) {
  return (
    <div className="flex w-full flex-col gap-6 p-6">
      <BotCardSkeleton
        avatarSize={72}
        label="Loading this Bot"
        variant="profile"
      />
      {footer ? <div className="pt-2">{footer}</div> : null}
    </div>
  );
}

/**
 * Who this Bot is and everything you can configure about it, right beside the conversation:
 * identity & Share button, instructions, models, apps, routines, capabilities, and a collapsed
 * Advanced disclosure for notifications, pin, hide, duplicate, reset, and delete.
 */
export function AgentProfile({
  agentId,
  channelId,
  footer,
  onHidden,
  onDuplicated,
  onDeleted,
}: {
  agentId: string;
  /** The open conversation id, used only when a non-manageable Bot offers Delete conversation. */
  channelId?: string;
  /** Optional extra footer content below the Bot sections. */
  footer?: ReactNode;
  onHidden?: () => void;
  onDuplicated?: (copyId: string) => void;
  onDeleted?: () => void;
}) {
  const agent = useQuery(agentQueryOptions(agentId));

  if (agent.isPending) {
    return <ProfileShimmer footer={footer} />;
  }
  if (agent.error || !agent.data) {
    return (
      <div className="flex w-full flex-col gap-5 p-6">
        <InlineError
          className="mt-0"
          onRetry={() => void agent.refetch()}
          retrying={agent.isFetching}
        >
          Couldn't load this Bot.
        </InlineError>
        {footer ? <div className="pt-2">{footer}</div> : null}
      </div>
    );
  }

  const profile = agent.data;

  return (
    <div className="flex w-full flex-col gap-5 p-5">
      <Hero profile={profile} />

      <div className="flex items-center gap-2">
        <BotShareButton profile={profile} />
        <Link
          className={cn(
            LIQUID_FOCUS,
            "inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md bg-foreground/[0.06] px-2.5 font-medium text-[12px] text-foreground transition-colors hover:bg-foreground/[0.10]",
          )}
          search={{ agent: agentId }}
          to="/channel/new"
        >
          <IconMessagePlus className="size-3.5" stroke={1.75} />
          <span>New chat</span>
        </Link>
      </div>

      {profile.canManage ? (
        <SharedAppNotice botId={profile.id} reason="publish" />
      ) : null}

      <InstructionsCard profile={profile} />
      <ModelsCard profile={profile} />
      <AppsSection agentId={agentId} />
      <BackgroundAgentsSection agentId={agentId} />
      <RoutinesSection agentId={agentId} />
      <BotCapabilitiesCard profile={profile} />
      <BotAdvancedSection
        channelId={channelId}
        onDeleted={onDeleted}
        onDuplicated={onDuplicated}
        onHidden={onHidden}
        profile={profile}
      />

      {footer ? <div className="pt-1">{footer}</div> : null}
    </div>
  );
}

/** The Bot's face, name and subtitle. The face opens the avatar designer. */
function Hero({ profile }: { profile: Bot }) {
  const updateAvatar = useMutation(
    updateBotAvatarMutationOptions(queryClient, profile.id),
  );
  const saved = useBotAvatarStyle(
    profile.id,
    profile.avatarSeed,
    profile.avatarDesign,
  );
  const derived = useMemo(
    () => avatarFromSeed(profile.avatarSeed),
    [profile.avatarSeed],
  );
  const design: BotAvatarDesign = saved ?? {
    shape: derived.shape as BotAvatarDesign["shape"],
    color: derived.color as BotAvatarDesign["color"],
    finish: "flat",
    eyewear: derived.eyewear as BotAvatarDesign["eyewear"],
    topper: derived.topper as BotAvatarDesign["topper"],
  };

  const handleAvatarChange = (next: BotAvatarDesign) => {
    // Non-manageable Bots (e.g. system-owned or another user's public Bot) are read-only so
    // browser-only localStorage edits can never diverge from Postgres across devices.
    if (!profile.canManage) {
      return;
    }
    const finish = beginBotAvatarSave(profile.id, next);
    let serverDesign: BotAvatarDesign | null | undefined;
    void updateAvatar
      .mutateAsync({ avatarDesign: next })
      .then((updated) => {
        serverDesign = updated.avatarDesign;
      })
      .catch(() => {
        // Reconcile pending count cleanly in finally; server state remains authoritative.
      })
      .finally(() => {
        finish(serverDesign);
      });
  };

  const updateProfile = useMutation(updateAgentMutationOptions(queryClient));
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [nameDraft, setNameDraft] = useState(profile.name);
  const [titleDraft, setTitleDraft] = useState(profile.title);

  const startIdentityEdit = () => {
    updateProfile.reset();
    setNameDraft(profile.name);
    setTitleDraft(profile.title);
    setEditingIdentity(true);
  };

  const saveIdentity = async () => {
    const nextName = nameDraft.trim();
    const nextTitle = titleDraft.trim();
    if (!nextName) return;
    if (nextName === profile.name && nextTitle === profile.title) {
      setEditingIdentity(false);
      return;
    }
    try {
      await updateProfile.mutateAsync({
        agentId: profile.id,
        input: profileUpdateInput(profile, {
          name: nextName,
          title: nextTitle,
        }),
      });
      setEditingIdentity(false);
    } catch {
      // Error is shown below the inline inputs.
    }
  };

  return (
    <header className="flex flex-col items-center gap-3 text-center">
      {profile.canManage ? (
        <Popover>
          <PopoverTrigger
            aria-label="Customize avatar"
            className={cn(
              LIQUID_FOCUS,
              "group/avatar relative grid size-[72px] shrink-0 place-items-center rounded-full",
              "transition-transform duration-150 ease-out hover:scale-[1.03] active:scale-[0.97] motion-reduce:transition-none motion-reduce:hover:scale-100",
            )}
            type="button"
          >
            <AbstractAvatar
              avatarDesign={profile.avatarDesign}
              botId={profile.id}
              name={profile.name}
              seed={profile.avatarSeed}
              size={72}
            />
            {/* The pencil says it can be pressed; it sits on the popover colour so it reads on any face. */}
            <span
              aria-hidden
              className="absolute right-0.5 bottom-0.5 grid size-5 place-items-center rounded-full bg-popover text-muted-foreground shadow-[0_0_0_1px_color-mix(in_oklch,var(--foreground)_12%,transparent),0_1px_3px_rgb(0_0_0/0.18)] transition-colors group-hover/avatar:text-foreground"
            >
              <IconPencil className="size-2.5" stroke={2.25} />
            </span>
          </PopoverTrigger>
          <PopoverContent
            align="center"
            className="w-[288px] gap-0 rounded-[18px] p-2.5"
            side="bottom"
            sideOffset={10}
          >
            <BotAvatarDesigner
              onChange={handleAvatarChange}
              title={
                <PopoverTitle className="truncate px-1 font-medium text-[12.5px] text-muted-foreground">
                  Avatar
                </PopoverTitle>
              }
              value={design}
            />
          </PopoverContent>
        </Popover>
      ) : (
        <div className="relative grid size-[72px] shrink-0 place-items-center rounded-full">
          <AbstractAvatar
            avatarDesign={profile.avatarDesign}
            botId={profile.id}
            name={profile.name}
            seed={profile.avatarSeed}
            size={72}
          />
        </div>
      )}

      {editingIdentity ? (
        <form
          className="flex w-full flex-col gap-2 text-left"
          onSubmit={(event) => {
            event.preventDefault();
            void saveIdentity();
          }}
        >
          <Input
            aria-label="Bot name"
            autoFocus
            className="h-8 text-center font-medium text-[14px]"
            disabled={updateProfile.isPending}
            onChange={(event) => setNameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setEditingIdentity(false);
            }}
            placeholder="Name"
            value={nameDraft}
          />
          <Input
            aria-label="Bot role or subtitle"
            className="h-8 text-center text-[12.5px]"
            disabled={updateProfile.isPending}
            onChange={(event) => setTitleDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setEditingIdentity(false);
            }}
            placeholder="Short role or subtitle"
            value={titleDraft}
          />
          {updateProfile.error ? (
            <p
              className="text-center text-[12px] text-destructive"
              role="alert"
            >
              {updateProfile.error.message}
            </p>
          ) : null}
          <div className="flex justify-center gap-1.5 pt-0.5">
            <Button
              className="h-7 rounded-md text-[12px]"
              disabled={updateProfile.isPending}
              onClick={() => setEditingIdentity(false)}
              size="xs"
              type="button"
              variant="ghost"
            >
              Cancel
            </Button>
            <button
              className={cn(
                LIQUID_FOCUS,
                "inline-flex h-7 items-center justify-center rounded-md bg-primary px-2.5 font-medium text-[12px] text-primary-foreground transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50",
              )}
              disabled={updateProfile.isPending || !nameDraft.trim()}
              type="submit"
            >
              {updateProfile.isPending ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex w-full flex-col items-center gap-0.5">
          <div className="inline-flex max-w-full items-center justify-center gap-1">
            <h1 className="min-w-0 text-balance break-words font-semibold text-[18px] leading-[24px] tracking-[-0.018em]">
              {profile.name}
            </h1>
            {profile.canManage ? (
              <button
                aria-label="Edit name and subtitle"
                className={cn(
                  LIQUID_FOCUS,
                  "grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground/70 transition-colors hover:bg-foreground/[0.06] hover:text-foreground",
                )}
                onClick={startIdentityEdit}
                type="button"
              >
                <IconPencil className="size-3.5" stroke={1.75} />
              </button>
            ) : null}
          </div>
          {profile.title ? (
            <p className="w-full text-balance text-[13px] text-muted-foreground">
              {profile.title}
            </p>
          ) : null}
        </div>
      )}

      <div className="flex flex-wrap justify-center gap-1.5">
        <Pill>{profile.visibility === "private" ? "Private" : "Public"}</Pill>
        {profile.systemOwned ? <Pill>System owned</Pill> : null}
      </div>
    </header>
  );
}

/** What the Bot does, read in place and edited in place by whoever may manage it. */
function InstructionsCard({ profile }: { profile: Bot }) {
  const update = useMutation(updateAgentMutationOptions(queryClient));
  const [draft, setDraft] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const editing = draft !== null;
  const text = profile.roleDescription.trim();
  // Roughly five lines at the panel's width; past that it clamps and offers the rest.
  const long = text.length > 260 || text.split("\n").length > 5;

  const save = async () => {
    if (draft === null) return;
    const next = draft.trim();
    if (!next || next === text) {
      setDraft(null);
      return;
    }
    try {
      await update.mutateAsync({
        agentId: profile.id,
        input: profileUpdateInput(profile, { roleDescription: next }),
      });
      setDraft(null);
    } catch {
      // The error stays on screen under the field; the draft stays so nothing typed is lost.
    }
  };

  return (
    <section className="flex flex-col gap-2 border-border/50 border-t pt-3.5">
      <div className="flex h-6 items-center justify-between gap-2">
        <h2 className={LABEL}>Instructions</h2>
        {profile.canManage && !editing ? (
          <Button
            className="-mr-2 h-7 rounded-md text-[12px] text-muted-foreground hover:text-foreground"
            onClick={() => {
              update.reset();
              setDraft(profile.roleDescription);
            }}
            size="xs"
            variant="ghost"
          >
            Edit
          </Button>
        ) : null}
      </div>

      {editing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Textarea
            aria-label="Instructions"
            autoFocus
            className="min-h-28 text-[13px] leading-relaxed"
            disabled={update.isPending}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setDraft(null);
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void save();
              }
            }}
            value={draft}
          />
          {update.error ? (
            <p className="text-[12px] text-destructive" role="alert">
              {update.error.message}
            </p>
          ) : null}
          <div className="flex justify-end gap-1.5">
            <Button
              className="h-7 rounded-md text-[12px]"
              disabled={update.isPending}
              onClick={() => setDraft(null)}
              size="xs"
              variant="ghost"
            >
              Cancel
            </Button>
            <button
              className={cn(
                LIQUID_FOCUS,
                "inline-flex h-7 items-center justify-center rounded-md bg-primary px-2.5 font-medium text-[12px] text-primary-foreground transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50",
              )}
              disabled={update.isPending || !draft.trim()}
              type="submit"
            >
              {/*
               * Both words in one cell, the idle one hidden while saving and the other way round,
               * so the button is as wide as "Saving…" throughout and Cancel beside it never moves.
               */}
              <span className="grid">
                <span
                  className={cn(
                    "col-start-1 row-start-1",
                    update.isPending && "invisible",
                  )}
                >
                  Save
                </span>
                <span
                  className={cn(
                    "col-start-1 row-start-1",
                    !update.isPending && "invisible",
                  )}
                >
                  Saving…
                </span>
              </span>
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col items-start gap-1">
          <p
            className={cn(
              "whitespace-pre-wrap text-pretty break-words text-[13px] leading-relaxed",
              long && !expanded && "line-clamp-5",
              !text && "text-muted-foreground",
            )}
          >
            {text || "No instructions yet."}
          </p>
          {long ? (
            <button
              className={cn(
                LIQUID_FOCUS,
                "rounded-sm font-medium text-[12px] text-muted-foreground hover:text-foreground",
              )}
              onClick={() => setExpanded((was) => !was)}
              type="button"
            >
              {expanded ? "Show less" : "Show more"}
            </button>
          ) : null}
        </div>
      )}
    </section>
  );
}

/**
 * Grouped Models card: combines the Bot's chat model and optional image model pin into one
 * compact card so the sidebar stays tight and scannable.
 */
function ModelsCard({ profile }: { profile: Bot }) {
  const catalogue = useQuery({
    ...modelCatalogueQueryOptions(),
    enabled: profile.builtIn,
  }).data;
  const pick = useBotModel(profile.id);
  const media = useQuery(mediaSettingsQueryOptions()).data;
  const update = useMutation(updateAgentMutationOptions(queryClient));

  if (!profile.builtIn) return null;

  const hasChatModel = Boolean(
    catalogue?.choosable && Array.isArray(catalogue.models),
  );
  const current =
    catalogue?.models?.find((option) => option.id === pick?.model) ??
    catalogue?.models?.find((option) => option.id === catalogue.default);

  const pinned = profile as BotWithImagePin;
  const currentValue =
    pinned.imageProvider && pinned.imageModel
      ? `${pinned.imageProvider}::${pinned.imageModel}`
      : pinned.imageProvider
        ? `${pinned.imageProvider}::${PROVIDER_REGISTRY[pinned.imageProvider].defaultModels.image ?? ""}`
        : WORKSPACE_IMAGE_DEFAULT;

  const selectedChoice = BOT_IMAGE_MODEL_CHOICES.find(
    (choice) => choice.value === currentValue,
  );
  const customPinnedLabel =
    !selectedChoice && pinned.imageProvider
      ? `${PROVIDER_REGISTRY[pinned.imageProvider].displayName}${pinned.imageModel ? ` · ${pinned.imageModel}` : ""}`
      : null;

  const workspaceDefaultSummary = media?.image?.provider
    ? PROVIDER_REGISTRY[media.image.provider].displayName
    : "Workspace default";

  const handleSelectImage = (next: string | null) => {
    if (!next || !profile.canManage || update.isPending) return;
    if (next === WORKSPACE_IMAGE_DEFAULT) {
      update.mutate({
        agentId: profile.id,
        input: {
          ...profileUpdateInput(profile, {}),
          imageProvider: null,
          imageModel: null,
        } as AgentInput,
      });
      return;
    }
    const [providerId, ...modelParts] = next.split("::");
    const modelId = modelParts.join("::");
    if (!providerId) return;
    update.mutate({
      agentId: profile.id,
      input: {
        ...profileUpdateInput(profile, {}),
        imageProvider: providerId as ImageProviderId,
        imageModel: modelId || null,
      } as AgentInput,
    });
  };

  return (
    <section className="flex flex-col gap-0.5 border-border/50 border-t pt-3.5">
      {hasChatModel && catalogue ? (
        <div className="flex min-h-8 items-center justify-between gap-3">
          <label className={LABEL} htmlFor="agent-profile-model">
            Model
          </label>
          <Select
            onValueChange={(next) =>
              saveBotModel(profile.id, {
                model: next === catalogue.default ? null : String(next),
                effort: null,
              })
            }
            value={current?.id ?? catalogue.default}
          >
            <SelectTrigger
              className="-mr-2 h-7 min-w-0 max-w-[180px] rounded-md px-2 text-[12px] text-foreground hover:bg-foreground/[0.06]"
              id="agent-profile-model"
              size="sm"
              variant="ghost"
            >
              <SelectValue>
                {current ? (
                  <>
                    <ModelMark model={current} />
                    <span className="truncate">{current.label}</span>
                  </>
                ) : null}
              </SelectValue>
            </SelectTrigger>
            <SelectContent
              align="end"
              alignItemWithTrigger={false}
              className="max-h-80 w-64"
            >
              <SelectGroup>
                {catalogue.models.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    <ModelMark model={option} />
                    <span className="truncate">{option.label}</span>
                    {option.id === catalogue.default ? (
                      <span className="ml-auto pl-2 font-normal text-[11.5px] text-muted-foreground">
                        Default
                      </span>
                    ) : null}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      ) : null}

      <div className="flex flex-col gap-1">
        <div className="flex min-h-8 items-center justify-between gap-3">
          <label className={LABEL} htmlFor="agent-profile-image-model">
            Image model
          </label>
          <Select
            disabled={!profile.canManage || update.isPending}
            onValueChange={handleSelectImage}
            value={
              selectedChoice ? selectedChoice.value : WORKSPACE_IMAGE_DEFAULT
            }
          >
            <SelectTrigger
              className="-mr-2 h-7 min-w-0 max-w-[190px] rounded-md px-2 text-[12px] text-foreground hover:bg-foreground/[0.06]"
              id="agent-profile-image-model"
              size="sm"
              variant="ghost"
            >
              <SelectValue>
                {selectedChoice ? (
                  <>
                    <ProviderLogo
                      name={selectedChoice.providerName}
                      providerId={selectedChoice.provider}
                      size="sm"
                    />
                    <span className="truncate">{selectedChoice.label}</span>
                  </>
                ) : customPinnedLabel ? (
                  <span className="truncate">{customPinnedLabel}</span>
                ) : (
                  <span className="truncate">Workspace default</span>
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent
              align="end"
              alignItemWithTrigger={false}
              className="max-h-80 w-72"
            >
              <SelectGroup>
                <SelectItem value={WORKSPACE_IMAGE_DEFAULT}>
                  <span className="truncate">Use workspace default</span>
                  <span className="ml-auto pl-2 font-normal text-[11.5px] text-muted-foreground">
                    {workspaceDefaultSummary}
                  </span>
                </SelectItem>
                {BOT_IMAGE_MODEL_CHOICES.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>
                    <ProviderLogo
                      name={choice.providerName}
                      providerId={choice.provider}
                      size="sm"
                    />
                    <span className="truncate">{choice.label}</span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
        {update.error ? (
          <p className="text-[12px] text-destructive" role="alert">
            {update.error.message}
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** A model's mark, or a plain cube where its maker has none vendored. */
function ModelMark({ model }: { model: ModelOption }) {
  return markFor(model.vendor) ? (
    <HarnessMark
      className="size-3.5"
      id={model.vendor ?? null}
      name={model.label}
    />
  ) : (
    <IconCube aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  );
}

type BotWithImagePin = Bot & {
  imageProvider?: ImageProviderId | null;
  imageModel?: string | null;
};

const WORKSPACE_IMAGE_DEFAULT = "__workspace_default__";

type ImageModelChoice = {
  value: string;
  provider: ImageProviderId;
  model: string;
  label: string;
  providerName: string;
};

const BOT_IMAGE_MODEL_CHOICES: ImageModelChoice[] = IMAGE_PROVIDER_IDS.flatMap(
  (providerId) => {
    const entry = PROVIDER_REGISTRY[providerId];
    const models = entry.imageModels ?? [];
    return models.map((m) => ({
      value: `${providerId}::${m.id}`,
      provider: providerId,
      model: m.id,
      label: m.label,
      providerName: entry.displayName,
    }));
  },
);

/** A section's label and the one link that manages what's in it. */
function SectionHeader({ title, link }: { title: string; link: ReactNode }) {
  return (
    <div className="flex h-6 items-center justify-between gap-2">
      <h2 className={LABEL}>{title}</h2>
      {link}
    </div>
  );
}

const SECTION_LINK = cn(
  LIQUID_FOCUS,
  "inline-flex items-center gap-0.5 rounded-sm font-medium text-[12px] text-muted-foreground transition-colors hover:text-foreground",
);

/** Slim flat ghost row button for adding/connecting items in a section. */
const GHOST_ACTION_ROW = cn(
  LIQUID_FOCUS,
  "col-span-2 inline-flex h-7 items-center gap-1.5 rounded-md px-2 font-medium text-[12px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground",
);

/** The apps this Bot was given, each as its mark and name. */
function AppsSection({ agentId }: { agentId: string }) {
  const apps = useQuery(botAppsQueryOptions(agentId));
  const granted = (apps.data ?? []).filter(
    (app) => app.granted && app.key !== "routines",
  );
  const shown = granted.slice(0, TILE_LIMIT);
  const more = granted.length - shown.length;

  return (
    <section className="flex flex-col gap-2 border-border/50 border-t pt-3.5">
      <SectionHeader
        link={
          <Link
            className={SECTION_LINK}
            params={{ agentId }}
            to="/bots/$agentId/apps"
          >
            Manage
            <IconArrowUpRight aria-hidden className="size-3" stroke={2} />
          </Link>
        }
        title="Apps"
      />
      {apps.isPending ? (
        <Loading className="grid grid-cols-2 gap-2" label="Loading apps">
          <ShimmerBar h={48} />
          <ShimmerBar h={48} />
        </Loading>
      ) : apps.error ? (
        <InlineError
          className="mt-0"
          onRetry={() => void apps.refetch()}
          retrying={apps.isFetching}
        >
          Couldn't load this Bot's apps.
        </InlineError>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {shown.map((app) => (
            <SurfaceCard className={TILE} key={app.key}>
              <AppIcon
                appKey={app.key}
                logo={app.logo}
                name={app.displayName}
                size="sm"
              />
              <span
                className="min-w-0 truncate font-medium text-[12.5px]"
                title={app.displayName}
              >
                {app.displayName}
              </span>
            </SurfaceCard>
          ))}
          {more > 0 ? (
            <Link
              className={cn(
                SURFACE_CARD_CLASSES.interactive,
                TILE,
                "justify-center text-[12.5px] text-muted-foreground",
                shown.length % 2 === 0 && "col-span-2",
              )}
              params={{ agentId }}
              to="/bots/$agentId/apps"
            >
              <span className="tabular-nums">{more} more</span>
            </Link>
          ) : null}
          {granted.length === 0 ? (
            <Link className={GHOST_ACTION_ROW} to="/connections">
              <IconPlus aria-hidden className="size-3.5" stroke={2} />
              Connect apps
            </Link>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** This Bot's routines: what each is called, when it runs, and whether it's on. */
function RoutinesSection({ agentId }: { agentId: string }) {
  const routines = useQuery(routinesQueryOptions());
  const toggle = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const mine = (routines.data?.routines ?? []).filter(
    (routine) => routine.botId === agentId,
  );
  const shown = mine.slice(0, TILE_LIMIT);
  const more = mine.length - shown.length;
  const [adding, setAdding] = useState(false);

  return (
    <section className="flex flex-col gap-2 border-border/50 border-t pt-3.5">
      <SectionHeader
        link={
          <Link
            className={SECTION_LINK}
            params={{ agentId }}
            to="/bots/$agentId/routines"
          >
            All
            <IconArrowUpRight aria-hidden className="size-3" stroke={2} />
          </Link>
        }
        title="Routines"
      />
      {routines.isPending ? (
        <Loading className="grid grid-cols-2 gap-2" label="Loading routines">
          <ShimmerBar h={64} />
          <ShimmerBar h={64} />
        </Loading>
      ) : routines.error ? (
        <InlineError
          className="mt-0"
          onRetry={() => void routines.refetch()}
          retrying={routines.isFetching}
        >
          Couldn't load routines.
        </InlineError>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {shown.map((routine) => {
            const name = routine.title?.trim() || routine.instruction;
            const pending =
              toggle.isPending && toggle.variables?.id === routine.id;
            const enabled = pending
              ? (toggle.variables?.enabled ?? routine.enabled)
              : routine.enabled;
            return (
              // The name is the link and stretches over the tile; the switch sits above it.
              <SurfaceCard
                className="relative flex min-w-0 flex-col gap-2 p-3 transition-colors hover:bg-card dark:hover:bg-white/[0.06]"
                key={routine.id}
              >
                <Link
                  className={cn(
                    "line-clamp-2 break-words font-medium text-[12.5px] leading-snug outline-none",
                    "after:absolute after:inset-0 after:rounded-[12px] focus-visible:after:ring-[3px] focus-visible:after:ring-(--focus-ring)",
                    !enabled && "text-muted-foreground",
                  )}
                  params={{ routineId: routine.id }}
                  to="/routines/schedules/$routineId"
                >
                  {name}
                </Link>
                <div className="mt-auto flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate text-[11.5px] text-muted-foreground">
                    {routine.schedule}
                  </span>
                  <Switch
                    aria-label={`${enabled ? "Pause" : "Resume"} ${name}`}
                    checked={enabled}
                    className="relative z-10"
                    disabled={pending}
                    onCheckedChange={(next) =>
                      toggle.mutate({ id: routine.id, enabled: next })
                    }
                    size="sm"
                  />
                </div>
              </SurfaceCard>
            );
          })}
          {more > 0 ? (
            <Link
              className={cn(
                SURFACE_CARD_CLASSES.interactive,
                TILE,
                "justify-center text-[12.5px] text-muted-foreground",
              )}
              params={{ agentId }}
              to="/bots/$agentId/routines"
            >
              <span className="tabular-nums">{more} more</span>
            </Link>
          ) : null}
          <button
            className={GHOST_ACTION_ROW}
            onClick={() => setAdding(true)}
            type="button"
          >
            <IconPlus aria-hidden className="size-3.5" stroke={2} />
            Add routine
          </button>
        </div>
      )}
      <NewRoutineDialog
        agentId={agentId}
        onOpenChange={setAdding}
        open={adding}
      />
    </section>
  );
}
