import {
  type CapabilityProviderId,
  IMAGE_ASPECT_RATIOS,
  IMAGE_PROVIDER_IDS,
  IMAGE_RESOLUTIONS,
  type ImageAspectRatio,
  type ImageProviderId,
  type ImageResolution,
  MAX_MAX_IMAGES_PER_TURN,
  type MediaProviderStatus,
  type MediaSettingsResponse,
  MIN_MAX_IMAGES_PER_TURN,
  OPENAI_LIVE_VOICES,
  PROVIDER_REGISTRY,
  type ProviderCapability,
} from "@openbot/shared/provider-registry";
import {
  IconCheck,
  IconCircleCheckFilled,
  IconCopy,
  IconExternalLink,
  IconEye,
  IconEyeOff,
  IconKey,
  IconLock,
  IconMessageCircle,
  IconMicrophone,
  IconMinus,
  IconPhoto,
  IconPlugConnected,
  IconPlus,
  IconSparkles,
} from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  InfoTip,
  PrimaryButton,
  type SegmentedTabOption,
  SegmentedTabs,
} from "@/components/liquid";
import { ProviderLogo } from "@/components/settings/provider-logo";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  cancelProviderOAuthSession,
  disconnectProviderOAuthMutationOptions,
  invalidateProviderOAuthQueries,
  openCenteredOAuthPopup,
  pollProviderOAuthSession,
  type RelaySessionSnapshot,
  startProviderOAuth,
  submitProviderOAuthCode,
  subscribeProviderOAuthComplete,
  type WebOAuthProviderId,
  type WebOAuthProviderStatus,
  type WebOAuthStatusResponse,
} from "@/lib/ai-connection/web-oauth";
import { updateMediaSettingsMutationOptions } from "@/lib/media/settings";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

export type AiModelsTab = "providers" | "chat" | "voice" | "image";

const AI_MODELS_TABS: readonly SegmentedTabOption<AiModelsTab>[] = [
  {
    value: "providers",
    label: "Providers",
    icon: (
      <IconPlugConnected
        aria-hidden="true"
        className="max-sm:hidden"
        stroke={1.75}
      />
    ),
  },
  {
    value: "chat",
    label: "Chat",
    icon: (
      <IconMessageCircle
        aria-hidden="true"
        className="max-sm:hidden"
        stroke={1.75}
      />
    ),
  },
  {
    value: "voice",
    label: "Voice",
    icon: (
      <IconMicrophone
        aria-hidden="true"
        className="max-sm:hidden"
        stroke={1.75}
      />
    ),
  },
  {
    value: "image",
    label: "Image",
    icon: (
      <IconPhoto aria-hidden="true" className="max-sm:hidden" stroke={1.75} />
    ),
  },
];

const CAPABILITY_LABELS: Record<ProviderCapability, string> = {
  chat: "Chat",
  voice: "Voice",
  image: "Image",
};

const ASPECT_RATIO_OPTIONS: readonly SegmentedTabOption<ImageAspectRatio>[] =
  IMAGE_ASPECT_RATIOS.map((ratio) => ({ value: ratio, label: ratio }));

const RESOLUTION_OPTIONS: readonly SegmentedTabOption<ImageResolution>[] =
  IMAGE_RESOLUTIONS.map((res) => ({ value: res, label: res }));

const AUTO_PROVIDER = "__auto__";
const DEFAULT_MODEL_VALUE = "__default__";
const CUSTOM_MODEL_VALUE = "__custom__";

const OAUTH_PROVIDER_FOR_CARD: Partial<
  Record<CapabilityProviderId, WebOAuthProviderId>
> = {
  google: "google",
  openrouter: "openrouter",
  "github-copilot": "github-copilot",
  openai: "openai-codex",
  anthropic: "anthropic",
};

const OAUTH_TAB_LABEL: Record<WebOAuthProviderId, string> = {
  google: "Sign in with Google (OAuth)",
  openrouter: "Sign in with OpenRouter (OAuth)",
  "github-copilot": "GitHub Copilot (OAuth)",
  "openai-codex": "ChatGPT Plus/Pro (OAuth)",
  anthropic: "Claude Pro/Max (OAuth)",
};

const OAUTH_BUTTON_LABEL: Record<WebOAuthProviderId, string> = {
  google: "Sign in with Google",
  openrouter: "Sign in with OpenRouter",
  "github-copilot": "Sign in with GitHub Copilot",
  "openai-codex": "Sign in with ChatGPT",
  anthropic: "Sign in with Claude",
};

const OAUTH_CONNECTED_LABEL: Record<WebOAuthProviderId, string> = {
  google: "Connected via Google OAuth",
  openrouter: "Connected via OpenRouter OAuth",
  "github-copilot": "Connected via GitHub Copilot OAuth",
  "openai-codex": "Connected via ChatGPT OAuth",
  anthropic: "Connected via Claude OAuth",
};

function capitalize(word: string): string {
  return word ? `${word.charAt(0).toUpperCase()}${word.slice(1)}` : word;
}

function statusLabel(
  provider: MediaProviderStatus,
  oauth?: WebOAuthProviderStatus,
): string {
  const oauthId = OAUTH_PROVIDER_FOR_CARD[provider.id];
  if (oauth?.connected && oauthId) {
    return oauth.email
      ? `${OAUTH_CONNECTED_LABEL[oauthId]} · ${oauth.email}`
      : OAUTH_CONNECTED_LABEL[oauthId];
  }
  if (provider.source === "oauth") {
    return oauthId ? OAUTH_CONNECTED_LABEL[oauthId] : "Connected via OAuth";
  }
  if (provider.source === "vault") return "Connected via Vault";
  if (provider.source === "env") return "Connected via Env";
  if (provider.connected) return "Configured";
  return "Not connected";
}

/**
 * A provider's connection, said with a 6px dot beside its name rather than a pill of its own: green
 * for a key in the Vault or OAuth, the accent for one from the server's environment, nothing at all
 * when there is none (the row's Connect button already says so). The words stay for screen readers
 * and as the dot's tooltip.
 */
function StatusDot({
  provider,
  oauth,
}: {
  provider: MediaProviderStatus;
  oauth?: WebOAuthProviderStatus;
}) {
  const connected = provider.connected || Boolean(oauth?.connected);
  const label = statusLabel(provider, oauth);
  const dotClass = !connected
    ? null
    : provider.source === "env" && !oauth?.connected
      ? "bg-ring"
      : "bg-emerald-500";
  return (
    <>
      {dotClass ? (
        <span
          aria-hidden="true"
          className={cn("size-1.5 shrink-0 rounded-full", dotClass)}
          title={label}
        />
      ) : null}
      <span className="sr-only">{label}</span>
    </>
  );
}

/** The Vault key action's words, by where the provider's key lives now. */
function keyActionLabel(
  provider: MediaProviderStatus,
  oauth?: WebOAuthProviderStatus,
): string {
  if (oauth?.connected || provider.source === "oauth") return "Manage";
  if (provider.source === "vault") return "Update key";
  if (provider.source === "env") return "Add Vault key";
  return "Connect";
}

/** A row's label with an optional `?` beside it, for the caveat that used to be a paragraph. */
function RowLabel({
  children,
  htmlFor,
  tip,
}: {
  children: ReactNode;
  htmlFor?: string;
  tip?: ReactNode;
}) {
  const className = "font-medium text-[13.5px] text-foreground";
  return (
    <div className="flex min-w-0 items-center gap-1">
      {htmlFor ? (
        <label className={className} htmlFor={htmlFor}>
          {children}
        </label>
      ) : (
        <span className={className}>{children}</span>
      )}
      {tip ? (
        <InfoTip label={`About ${String(children)}`}>{tip}</InfoTip>
      ) : null}
    </div>
  );
}

/**
 * Unified tabbed `AI & Models` Settings view (`Providers` | `Chat` | `Voice` | `Image`).
 *
 * Connects provider API keys once into the encrypted Vault (write-only) and lets admins choose
 * default providers and generation parameters per modality.
 */
export function AiModelsSettings({
  settings,
  chatContent,
  oauthStatus,
  initialTab = "providers",
}: {
  settings: MediaSettingsResponse;
  chatContent?: ReactNode;
  oauthStatus?: WebOAuthStatusResponse | null;
  initialTab?: AiModelsTab;
}) {
  const [tab, setTab] = useState<AiModelsTab>(initialTab);
  const [keyDialogProviderId, setKeyDialogProviderId] =
    useState<CapabilityProviderId | null>(null);

  const providersById = useMemo(
    () =>
      new Map<CapabilityProviderId, MediaProviderStatus>(
        settings.providers.map((p) => [p.id, p]),
      ),
    [settings.providers],
  );

  const keyDialogProvider = keyDialogProviderId
    ? (providersById.get(keyDialogProviderId) ?? null)
    : null;

  const openKeyDialog = (providerId: CapabilityProviderId) => {
    if (providersById.has(providerId)) setKeyDialogProviderId(providerId);
  };

  const oauthForProvider = (
    providerId: CapabilityProviderId,
  ): WebOAuthProviderStatus | undefined => {
    const oauthId = OAUTH_PROVIDER_FOR_CARD[providerId];
    return oauthId ? oauthStatus?.providers[oauthId] : undefined;
  };

  return (
    <PageSection
      description="Connect AI providers once in your encrypted Vault, then choose defaults for Chat, Voice, and Image."
      descriptionAsTooltip
      title="AI & Models"
    >
      <div className="mt-3 flex flex-col gap-3">
        <SegmentedTabs
          aria-label="AI & Models sections"
          className="max-sm:w-full"
          onValueChange={setTab}
          options={AI_MODELS_TABS}
          size="sm"
          value={tab}
        />

        {/*
         * Keyed by tab so each panel arrives with a 140ms fade: opacity only, so nothing under the
         * tabs moves while it settles.
         */}
        <div
          className="flex flex-col gap-3 [animation:liquid-fade-in_var(--dur-fast)_ease-out_both] motion-reduce:animate-none"
          key={tab}
        >
          {tab === "providers" ? (
            <ProvidersTab
              canEdit={settings.canEdit}
              oauthForProvider={oauthForProvider}
              onConnect={openKeyDialog}
              providers={settings.providers}
            />
          ) : null}

          {tab === "chat" ? (
            <ChatTab chatContent={chatContent} providers={settings.providers} />
          ) : null}

          {tab === "voice" ? (
            <VoiceTab
              canEdit={settings.canEdit}
              onAddKey={openKeyDialog}
              providersById={providersById}
              voice={settings.voice}
            />
          ) : null}

          {tab === "image" ? (
            <ImageTab
              canEdit={settings.canEdit}
              image={settings.image}
              onAddKey={openKeyDialog}
              providersById={providersById}
            />
          ) : null}
        </div>
      </div>

      <Dialog
        onOpenChange={(open) => {
          if (!open) setKeyDialogProviderId(null);
        }}
        open={keyDialogProvider !== null}
      >
        {keyDialogProvider ? (
          <ProviderKeyDialog
            key={keyDialogProvider.id}
            oauthProviderId={OAUTH_PROVIDER_FOR_CARD[keyDialogProvider.id]}
            oauthStatus={oauthForProvider(keyDialogProvider.id)}
            onClose={() => setKeyDialogProviderId(null)}
            provider={keyDialogProvider}
          />
        ) : null}
      </Dialog>
    </PageSection>
  );
}

function ProvidersTab({
  providers,
  canEdit,
  oauthForProvider,
  onConnect,
}: {
  providers: MediaProviderStatus[];
  canEdit: boolean;
  oauthForProvider: (
    providerId: CapabilityProviderId,
  ) => WebOAuthProviderStatus | undefined;
  onConnect: (providerId: CapabilityProviderId) => void;
}) {
  return (
    <PageRows>
      {providers.map((provider, index) => {
        const oauth = oauthForProvider(provider.id);
        const oauthId = OAUTH_PROVIDER_FOR_CARD[provider.id];
        const connected = provider.connected || Boolean(oauth?.connected);
        const actionLabel = keyActionLabel(provider, oauth);
        const oauthConnectedLine =
          oauth?.connected && oauthId
            ? oauth.email
              ? `${OAUTH_CONNECTED_LABEL[oauthId]} · ${oauth.email}`
              : OAUTH_CONNECTED_LABEL[oauthId]
            : null;
        return (
          <Fragment key={provider.id}>
            {index > 0 ? <Separator /> : null}
            {/* One row at every width: mark, name and what it does, one action. */}
            <div
              className="flex min-h-[60px] items-center gap-3 px-3.5 py-2.5"
              data-provider-card={provider.id}
            >
              <ProviderLogo
                name={provider.displayName}
                providerId={provider.id}
              />

              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-medium text-[13.5px] text-foreground leading-[18px]">
                    {provider.displayName}
                  </span>
                  <StatusDot oauth={oauth} provider={provider} />
                </div>
                <p className="truncate text-[12px] text-muted-foreground leading-4">
                  {oauthConnectedLine ? (
                    <span>{oauthConnectedLine}</span>
                  ) : (
                    provider.capabilities.map((cap, i) => (
                      <Fragment key={cap}>
                        {i > 0 ? <span aria-hidden="true"> · </span> : null}
                        <span>{CAPABILITY_LABELS[cap]}</span>
                      </Fragment>
                    ))
                  )}
                </p>
              </div>

              {canEdit ? (
                <Button
                  aria-label={
                    connected
                      ? `${actionLabel} for ${provider.displayName}`
                      : `Connect ${provider.displayName}`
                  }
                  className="shrink-0 rounded-full"
                  onClick={() => onConnect(provider.id)}
                  size="xs"
                  type="button"
                  variant={connected ? "outline" : "default"}
                >
                  {actionLabel}
                </Button>
              ) : null}
            </div>
          </Fragment>
        );
      })}
    </PageRows>
  );
}

function ChatTab({
  chatContent,
  providers,
}: {
  chatContent?: ReactNode;
  providers: MediaProviderStatus[];
}) {
  const connectedChat = providers.filter(
    (p) => p.capabilities.includes("chat") && p.connected,
  );
  return (
    <div className="flex flex-col gap-3">
      {chatContent ? (
        <PageRows>{chatContent}</PageRows>
      ) : (
        <PageRows>
          <Item size="sm">
            <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-foreground/[0.05] text-muted-foreground dark:bg-white/[0.07]">
              <IconSparkles
                aria-hidden="true"
                className="size-[18px]"
                stroke={1.75}
              />
            </span>
            <ItemContent>
              <ItemTitle>Chat &amp; Brain models</ItemTitle>
              <ItemDescription>
                {connectedChat.length > 0
                  ? `Ready via ${connectedChat.map((p) => p.displayName).join(", ")}.`
                  : "Connect Anthropic, OpenAI, or Google Gemini in the Providers tab to power your Bots."}
              </ItemDescription>
            </ItemContent>
          </Item>
        </PageRows>
      )}
    </div>
  );
}

function VoiceTab({
  voice,
  providersById,
  canEdit,
  onAddKey,
}: {
  voice: MediaSettingsResponse["voice"];
  providersById: Map<CapabilityProviderId, MediaProviderStatus>;
  canEdit: boolean;
  onAddKey: (providerId: CapabilityProviderId) => void;
}) {
  const update = useMutation(updateMediaSettingsMutationOptions(queryClient));
  const [savedNotice, setSavedNotice] = useState(false);

  const voiceProvider =
    providersById.get(voice.provider) ?? providersById.get("openai");
  const isConnected = Boolean(voiceProvider?.connected);

  const handleVoiceChange = async (nextVoice: string) => {
    setSavedNotice(false);
    try {
      await update.mutateAsync({
        voice: {
          provider: voice.provider,
          model: voice.model,
          voice: nextVoice,
        },
      });
      setSavedNotice(true);
    } catch {
      // Handled via update.error alert below.
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <PageRows>
        <div className="flex min-h-[60px] items-center gap-3 px-3.5 py-2.5">
          <ProviderLogo
            name={voiceProvider?.displayName ?? "OpenAI"}
            providerId={voiceProvider?.id ?? "openai"}
          />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-medium text-[13.5px] text-foreground leading-[18px]">
                {voiceProvider?.displayName ?? "OpenAI"}
              </span>
              {voiceProvider ? <StatusDot provider={voiceProvider} /> : null}
            </div>
            <code className="block truncate font-mono text-[11.5px] text-muted-foreground leading-4">
              {voice.model}
            </code>
          </div>
          {!isConnected && canEdit ? (
            <Button
              className="shrink-0 rounded-full"
              onClick={() => onAddKey("openai")}
              size="xs"
              type="button"
            >
              Add key
            </Button>
          ) : null}
        </div>

        <Separator />

        <div className="flex min-h-[52px] items-center justify-between gap-3 px-3.5 py-2.5">
          <RowLabel
            htmlFor="media-voice-default"
            tip="Individual Bots can override their voice in Bot Profile."
          >
            Default voice
          </RowLabel>
          <div className="flex shrink-0 items-center gap-2">
            {savedNotice ? (
              <span className="inline-flex items-center gap-1 text-[12px] text-emerald-600 dark:text-emerald-400">
                <IconCheck aria-hidden="true" className="size-3.5" />
                Saved
              </span>
            ) : null}
            <Select
              disabled={!canEdit || update.isPending}
              onValueChange={(next) => {
                if (next) void handleVoiceChange(String(next));
              }}
              value={voice.voice}
            >
              <SelectTrigger
                className="min-w-[120px] pr-2.5"
                id="media-voice-default"
                size="sm"
                variant="pill"
              >
                <SelectValue>{capitalize(voice.voice)}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end" alignItemWithTrigger={false}>
                <SelectGroup>
                  {OPENAI_LIVE_VOICES.map((option) => (
                    <SelectItem key={option} value={option}>
                      <span>{capitalize(option)}</span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        </div>
      </PageRows>

      {update.error ? (
        <p className="px-1 text-[12.5px] text-destructive" role="alert">
          {update.error.message}
        </p>
      ) : null}
    </div>
  );
}

function ImageTab({
  image,
  providersById,
  canEdit,
  onAddKey,
}: {
  image: MediaSettingsResponse["image"];
  providersById: Map<CapabilityProviderId, MediaProviderStatus>;
  canEdit: boolean;
  onAddKey: (providerId: CapabilityProviderId) => void;
}) {
  const update = useMutation(updateMediaSettingsMutationOptions(queryClient));

  const [provider, setProvider] = useState<ImageProviderId | null>(
    image.provider,
  );
  const [model, setModel] = useState<string>(image.model ?? "");
  const [useCustomModelInput, setUseCustomModelInput] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<ImageAspectRatio>(
    image.aspectRatio,
  );
  const [resolution, setResolution] = useState<ImageResolution>(
    image.resolution,
  );
  const [maxImagesPerTurn, setMaxImagesPerTurn] = useState<number>(
    image.maxImagesPerTurn,
  );
  const [customBaseUrl, setCustomBaseUrl] = useState<string>(
    image.customBaseUrl ?? "",
  );
  const [savedNotice, setSavedNotice] = useState(false);

  // Keep form aligned when external mutation updates settings (e.g. from another tab).
  useEffect(() => {
    setProvider(image.provider);
    setModel(image.model ?? "");
    setAspectRatio(image.aspectRatio);
    setResolution(image.resolution);
    setMaxImagesPerTurn(image.maxImagesPerTurn);
    setCustomBaseUrl(image.customBaseUrl ?? "");
  }, [image]);

  const effectiveProviderId: ImageProviderId = useMemo(() => {
    if (provider) return provider;
    for (const id of IMAGE_PROVIDER_IDS) {
      if (providersById.get(id)?.connected) return id;
    }
    return "google";
  }, [provider, providersById]);

  const selectedProviderStatus = provider
    ? providersById.get(provider)
    : undefined;
  const anyImageProviderConnected = IMAGE_PROVIDER_IDS.some(
    (id) => providersById.get(id)?.connected,
  );
  const needsKeyProviderId: CapabilityProviderId | null =
    provider &&
    selectedProviderStatus?.requiresApiKey &&
    !selectedProviderStatus.connected
      ? provider
      : !provider && !anyImageProviderConnected
        ? "google"
        : null;

  const curatedModels =
    PROVIDER_REGISTRY[effectiveProviderId].imageModels ?? [];
  const trimmedModel = model.trim();
  const matchesCurated = curatedModels.some((m) => m.id === trimmedModel);
  const showCustomModelField =
    provider === "custom" ||
    useCustomModelInput ||
    (trimmedModel.length > 0 && !matchesCurated);

  const modelSelectValue = showCustomModelField
    ? CUSTOM_MODEL_VALUE
    : trimmedModel || DEFAULT_MODEL_VALUE;

  const dirty =
    provider !== image.provider ||
    (trimmedModel || null) !== image.model ||
    aspectRatio !== image.aspectRatio ||
    resolution !== image.resolution ||
    maxImagesPerTurn !== image.maxImagesPerTurn ||
    (customBaseUrl.trim() || null) !== image.customBaseUrl;

  const handleProviderChange = (nextRaw: string | null) => {
    if (!nextRaw) return;
    setSavedNotice(false);
    update.reset();
    const nextProvider =
      nextRaw === AUTO_PROVIDER ? null : (nextRaw as ImageProviderId);
    setProvider(nextProvider);
    setUseCustomModelInput(nextProvider === "custom");
    if (nextProvider !== provider) {
      setModel("");
    }
  };

  const handleModelSelectChange = (nextRaw: string | null) => {
    if (!nextRaw) return;
    setSavedNotice(false);
    update.reset();
    if (nextRaw === DEFAULT_MODEL_VALUE) {
      setUseCustomModelInput(false);
      setModel("");
    } else if (nextRaw === CUSTOM_MODEL_VALUE) {
      setUseCustomModelInput(true);
    } else {
      setUseCustomModelInput(false);
      setModel(nextRaw);
    }
  };

  const handleSave = async () => {
    setSavedNotice(false);
    try {
      await update.mutateAsync({
        image: {
          provider,
          model: trimmedModel || null,
          aspectRatio,
          resolution,
          maxImagesPerTurn,
          ...(provider === "custom" || image.customBaseUrl
            ? { customBaseUrl: customBaseUrl.trim() || null }
            : {}),
        },
      });
      setSavedNotice(true);
    } catch {
      // Displayed via update.error alert.
    }
  };

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void handleSave();
      }}
    >
      {needsKeyProviderId ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-foreground/[0.08] bg-foreground/[0.03] px-4 py-3 dark:bg-white/[0.04]"
          role="status"
        >
          <p className="text-[12.5px] text-muted-foreground">
            {provider
              ? `${PROVIDER_REGISTRY[needsKeyProviderId].displayName} isn’t connected yet. Add an API key to enable image generation.`
              : "No image provider is connected yet. Add a Google Gemini, xAI, OpenAI, or Fal.ai key to enable image generation."}
          </p>
          {canEdit ? (
            <Button
              className="rounded-full"
              onClick={() => onAddKey(needsKeyProviderId)}
              size="xs"
              type="button"
            >
              <IconKey aria-hidden="true" className="size-3.5" stroke={1.75} />
              Add {PROVIDER_REGISTRY[needsKeyProviderId].displayName} key
            </Button>
          ) : null}
        </div>
      ) : null}

      <PageRows>
        {/* Image Provider */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 py-2.5">
          <RowLabel
            htmlFor="media-image-provider"
            tip="Auto-detect uses the first provider with a connected key."
          >
            Image provider
          </RowLabel>
          <Select
            disabled={!canEdit || update.isPending}
            onValueChange={handleProviderChange}
            value={provider ?? AUTO_PROVIDER}
          >
            <SelectTrigger
              className="min-w-0 pr-2.5 sm:min-w-[180px]"
              id="media-image-provider"
              size="sm"
              variant="pill"
            >
              <SelectValue>
                {provider ? (
                  <>
                    <ProviderLogo
                      name={PROVIDER_REGISTRY[provider].displayName}
                      providerId={provider}
                      size="sm"
                    />
                    <span className="truncate">
                      {PROVIDER_REGISTRY[provider].displayName}
                    </span>
                  </>
                ) : (
                  <span>Auto-detect</span>
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent
              align="end"
              alignItemWithTrigger={false}
              className="w-64"
            >
              <SelectGroup>
                <SelectItem value={AUTO_PROVIDER}>
                  <span>Auto-detect</span>
                </SelectItem>
                {IMAGE_PROVIDER_IDS.map((id) => {
                  const status = providersById.get(id);
                  const entry = PROVIDER_REGISTRY[id];
                  return (
                    <SelectItem key={id} value={id}>
                      <ProviderLogo
                        name={entry.displayName}
                        providerId={id}
                        size="sm"
                      />
                      <span className="truncate">{entry.displayName}</span>
                      <span className="ml-auto pl-2 text-[11px] text-muted-foreground">
                        {status?.connected ? "Connected" : "No key"}
                      </span>
                    </SelectItem>
                  );
                })}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>

        <Separator />

        {/* Image Model */}
        <div className="flex flex-col gap-2.5 px-3.5 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <RowLabel
              htmlFor="media-image-model"
              tip={
                <>
                  Provider default:{" "}
                  <code className="font-mono text-[11.5px]">
                    {PROVIDER_REGISTRY[effectiveProviderId].defaultModels.image}
                  </code>
                </>
              }
            >
              Default model
            </RowLabel>
            <Select
              disabled={!canEdit || update.isPending}
              onValueChange={handleModelSelectChange}
              value={modelSelectValue}
            >
              <SelectTrigger
                className="min-w-0 max-w-[170px] pr-2.5 sm:min-w-[200px] sm:max-w-[260px]"
                id="media-image-model"
                size="sm"
                variant="pill"
              >
                <SelectValue>
                  {modelSelectValue === DEFAULT_MODEL_VALUE
                    ? "Provider default"
                    : modelSelectValue === CUSTOM_MODEL_VALUE
                      ? "Custom model ID"
                      : (curatedModels.find((m) => m.id === modelSelectValue)
                          ?.label ?? modelSelectValue)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent
                align="end"
                alignItemWithTrigger={false}
                className="w-72"
              >
                <SelectGroup>
                  <SelectItem value={DEFAULT_MODEL_VALUE}>
                    <span>Provider default</span>
                  </SelectItem>
                  {curatedModels.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      <span className="truncate">{option.label}</span>
                    </SelectItem>
                  ))}
                  <SelectItem value={CUSTOM_MODEL_VALUE}>
                    <span>Custom model ID…</span>
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>

          {showCustomModelField ? (
            <Field>
              <FieldLabel htmlFor="media-image-custom-model">
                Custom model ID
              </FieldLabel>
              <Input
                autoComplete="off"
                disabled={!canEdit || update.isPending}
                id="media-image-custom-model"
                onChange={(event) => {
                  setSavedNotice(false);
                  update.reset();
                  setModel(event.target.value);
                }}
                placeholder={
                  PROVIDER_REGISTRY[effectiveProviderId].defaultModels.image ??
                  "model-id"
                }
                spellCheck={false}
                value={model}
              />
            </Field>
          ) : null}
        </div>

        {/* Custom Base URL (shown when Custom Endpoint is selected) */}
        {provider === "custom" ? (
          <>
            <Separator />
            <div className="px-3.5 py-2.5">
              <Field>
                <FieldLabel htmlFor="media-image-base-url">
                  Custom endpoint base URL
                </FieldLabel>
                <Input
                  autoComplete="off"
                  disabled={!canEdit || update.isPending}
                  id="media-image-base-url"
                  onChange={(event) => {
                    setSavedNotice(false);
                    update.reset();
                    setCustomBaseUrl(event.target.value);
                  }}
                  placeholder="https://api.example.com/v1"
                  spellCheck={false}
                  value={customBaseUrl}
                />
                <FieldDescription>
                  Any OpenAI-compatible endpoint.
                </FieldDescription>
              </Field>
            </div>
          </>
        ) : null}

        <Separator />

        {/* Default Aspect Ratio */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 py-2.5">
          <RowLabel tip="Bots can override per image.">
            Default aspect ratio
          </RowLabel>
          <SegmentedTabs
            aria-label="Default aspect ratio"
            onValueChange={(next) => {
              if (!canEdit) return;
              setSavedNotice(false);
              setAspectRatio(next);
            }}
            options={ASPECT_RATIO_OPTIONS}
            size="sm"
            value={aspectRatio}
          />
        </div>

        <Separator />

        {/* Default Resolution */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 py-2.5">
          <RowLabel tip="1K is fastest; 2K uses higher quality when supported.">
            Default resolution
          </RowLabel>
          <SegmentedTabs
            aria-label="Default resolution"
            onValueChange={(next) => {
              if (!canEdit) return;
              setSavedNotice(false);
              setResolution(next);
            }}
            options={RESOLUTION_OPTIONS}
            size="sm"
            value={resolution}
          />
        </div>

        <Separator />

        {/* Hard Per-Turn Safety Cap */}
        <div className="flex min-h-[52px] items-center justify-between gap-3 px-3.5 py-2.5">
          <RowLabel
            tip={`A hard cap on images per Bot turn (${MIN_MAX_IMAGES_PER_TURN}–${MAX_MAX_IMAGES_PER_TURN}).`}
          >
            Max images per turn
          </RowLabel>
          <div className="inline-flex shrink-0 items-center gap-2">
            <Button
              aria-label="Decrease max images per turn"
              className="size-8 rounded-full p-0"
              disabled={
                !canEdit ||
                update.isPending ||
                maxImagesPerTurn <= MIN_MAX_IMAGES_PER_TURN
              }
              onClick={() => {
                setSavedNotice(false);
                setMaxImagesPerTurn((n) =>
                  Math.max(MIN_MAX_IMAGES_PER_TURN, n - 1),
                );
              }}
              size="xs"
              type="button"
              variant="outline"
            >
              <IconMinus
                aria-hidden="true"
                className="size-3.5"
                stroke={1.75}
              />
            </Button>
            <output
              aria-label="Max images per turn"
              className="w-7 text-center font-medium text-[14px] tabular-nums"
              data-testid="max-images-per-turn-value"
            >
              {maxImagesPerTurn}
            </output>
            <Button
              aria-label="Increase max images per turn"
              className="size-8 rounded-full p-0"
              disabled={
                !canEdit ||
                update.isPending ||
                maxImagesPerTurn >= MAX_MAX_IMAGES_PER_TURN
              }
              onClick={() => {
                setSavedNotice(false);
                setMaxImagesPerTurn((n) =>
                  Math.min(MAX_MAX_IMAGES_PER_TURN, n + 1),
                );
              }}
              size="xs"
              type="button"
              variant="outline"
            >
              <IconPlus aria-hidden="true" className="size-3.5" stroke={1.75} />
            </Button>
          </div>
        </div>
      </PageRows>

      {update.error ? (
        <p className="px-1 text-[12.5px] text-destructive" role="alert">
          {update.error.message}
        </p>
      ) : null}

      {canEdit ? (
        <div className="flex items-center justify-end gap-3 pt-0.5">
          {savedNotice && !dirty ? (
            <span className="inline-flex items-center gap-1 text-[12.5px] text-emerald-600 dark:text-emerald-400">
              <IconCheck aria-hidden="true" className="size-3.5" />
              Saved
            </span>
          ) : null}
          <PrimaryButton
            disabled={!dirty || update.isPending}
            size="sm"
            type="submit"
          >
            {update.isPending ? "Saving…" : "Save changes"}
          </PrimaryButton>
        </div>
      ) : null}
    </form>
  );
}

type AuthModeTab = "oauth" | "api-key";

function ProviderKeyDialog({
  provider,
  oauthProviderId,
  oauthStatus,
  onClose,
}: {
  provider: MediaProviderStatus;
  oauthProviderId?: WebOAuthProviderId;
  oauthStatus?: WebOAuthProviderStatus;
  onClose: () => void;
}) {
  const update = useMutation(updateMediaSettingsMutationOptions(queryClient));
  const disconnectOAuth = useMutation(
    disconnectProviderOAuthMutationOptions(queryClient),
  );
  const oauthAvailable = Boolean(oauthProviderId && oauthStatus?.available);
  const oauthOnly = provider.id === "github-copilot";
  const defaultTab: AuthModeTab =
    oauthOnly ||
    (oauthAvailable &&
      (oauthStatus?.connected ||
        provider.id === "google" ||
        provider.id === "openrouter"))
      ? "oauth"
      : "api-key";

  const [authTab, setAuthTab] = useState<AuthModeTab>(defaultTab);
  const [apiKey, setApiKey] = useState("");
  const [revealed, setRevealed] = useState(false);

  // OAuth popup & Pi Relay state
  const [oauthBusy, setOAuthBusy] = useState(false);
  const [oauthWaiting, setOAuthWaiting] = useState(false);
  const [oauthError, setOAuthError] = useState<string | null>(null);
  const [relaySession, setRelaySession] = useState<RelaySessionSnapshot | null>(
    null,
  );
  const [manualCode, setManualCode] = useState("");
  const [enterpriseDomain, setEnterpriseDomain] = useState("");
  const [copiedCode, setCopiedCode] = useState(false);
  const activeSessionIdRef = useRef<string | null>(null);

  const capabilitiesList = provider.capabilities
    .map((cap) => CAPABILITY_LABELS[cap])
    .join(", ");

  // Cleanup any in-flight Pi Relay session when dialog closes.
  useEffect(() => {
    return () => {
      const pendingId = activeSessionIdRef.current;
      activeSessionIdRef.current = null;
      if (pendingId) {
        void cancelProviderOAuthSession(pendingId).catch(() => {});
      }
    };
  }, []);

  // Listen for same-origin popup postMessage + BroadcastChannel completion.
  useEffect(() => {
    if (!oauthProviderId || !oauthWaiting) return;
    return subscribeProviderOAuthComplete((event) => {
      if (event.provider !== oauthProviderId) return;
      setOAuthWaiting(false);
      setOAuthBusy(false);
      if (event.status === "connected") {
        setOAuthError(null);
        void invalidateProviderOAuthQueries(queryClient);
      } else {
        setOAuthError(
          event.error ?? "OAuth authorization wasn't completed. Try again.",
        );
      }
    });
  }, [oauthProviderId, oauthWaiting]);

  // Poll Pi Relay device-code session (GitHub Copilot) until connected or failed.
  useEffect(() => {
    if (relaySession?.flow !== "device" || relaySession.status !== "waiting") {
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const timer = setInterval(async () => {
      if (cancelled) return;
      try {
        const next = await pollProviderOAuthSession(
          relaySession.sessionId,
          controller.signal,
        );
        if (cancelled) return;
        setRelaySession(next);
        if (next.status === "connected") {
          activeSessionIdRef.current = null;
          setOAuthWaiting(false);
          setOAuthBusy(false);
          setOAuthError(null);
          void invalidateProviderOAuthQueries(queryClient);
        } else if (next.status === "failed" || next.status === "canceled") {
          activeSessionIdRef.current = null;
          setOAuthWaiting(false);
          setOAuthBusy(false);
          setOAuthError(next.error ?? "OAuth sign-in did not complete.");
        }
      } catch {
        // Keep polling while transient error settles.
      }
    }, 2_000);

    return () => {
      cancelled = true;
      controller.abort();
      clearInterval(timer);
    };
  }, [relaySession]);

  const handleStartOAuth = async () => {
    if (!oauthProviderId || oauthBusy) return;
    setOAuthError(null);
    setOAuthBusy(true);
    try {
      const started = await startProviderOAuth(oauthProviderId, {
        ...(oauthProviderId === "github-copilot" && enterpriseDomain.trim()
          ? { enterpriseDomain: enterpriseDomain.trim() }
          : {}),
      });
      if (started.flow === "redirect") {
        setOAuthWaiting(true);
        setOAuthBusy(false);
        openCenteredOAuthPopup(started.authorizationUrl, 540, 680);
      } else {
        activeSessionIdRef.current = started.sessionId;
        setRelaySession({
          sessionId: started.sessionId,
          provider: oauthProviderId as
            | "github-copilot"
            | "openai-codex"
            | "anthropic",
          flow: started.flow,
          status: "waiting",
          authorizationUrl: started.authorizationUrl,
          instructions: started.instructions,
          userCode: started.userCode,
        });
        setOAuthWaiting(true);
        setOAuthBusy(false);
        if (started.flow === "manual-code") {
          openCenteredOAuthPopup(started.authorizationUrl, 540, 680);
        }
      }
    } catch (error) {
      setOAuthBusy(false);
      setOAuthWaiting(false);
      setOAuthError(
        error instanceof Error
          ? error.message
          : "Couldn't start OAuth sign-in.",
      );
    }
  };

  const handleSubmitManualCode = async () => {
    if (!relaySession || !manualCode.trim() || oauthBusy) return;
    setOAuthError(null);
    setOAuthBusy(true);
    try {
      const result = await submitProviderOAuthCode(
        relaySession.sessionId,
        manualCode.trim(),
      );
      setRelaySession(result);
      setOAuthBusy(false);
      if (result.status === "connected") {
        activeSessionIdRef.current = null;
        setOAuthWaiting(false);
        setManualCode("");
        void invalidateProviderOAuthQueries(queryClient);
      } else if (result.status === "failed") {
        activeSessionIdRef.current = null;
        setOAuthWaiting(false);
        setOAuthError(result.error ?? "Couldn't complete OAuth sign-in.");
      }
    } catch (error) {
      setOAuthBusy(false);
      setOAuthError(
        error instanceof Error
          ? error.message
          : "Couldn't complete OAuth sign-in.",
      );
    }
  };

  const handleCancelOAuth = async () => {
    const pendingId = activeSessionIdRef.current;
    activeSessionIdRef.current = null;
    setRelaySession(null);
    setOAuthWaiting(false);
    setOAuthBusy(false);
    setManualCode("");
    if (pendingId) {
      await cancelProviderOAuthSession(pendingId).catch(() => {});
    }
  };

  const handleDisconnectOAuth = async () => {
    if (!oauthProviderId || disconnectOAuth.isPending) return;
    setOAuthError(null);
    try {
      await disconnectOAuth.mutateAsync(oauthProviderId);
      setRelaySession(null);
      setOAuthWaiting(false);
    } catch (error) {
      setOAuthError(
        error instanceof Error ? error.message : "Couldn't disconnect OAuth.",
      );
    }
  };

  const handleSubmit = async () => {
    const trimmed = apiKey.trim();
    if (!trimmed || update.isPending) return;
    try {
      await update.mutateAsync({
        providerKey: {
          provider: provider.id,
          apiKey: trimmed,
        },
      });
      setApiKey("");
      setRevealed(false);
      onClose();
    } catch {
      // Displayed via update.error alert.
    }
  };

  const authModeOptions: readonly SegmentedTabOption<AuthModeTab>[] =
    oauthProviderId
      ? [
          { value: "oauth", label: OAUTH_TAB_LABEL[oauthProviderId] },
          { value: "api-key", label: "API Key" },
        ]
      : [];

  const isOAuthConnected =
    Boolean(oauthStatus?.connected) || relaySession?.status === "connected";
  const connectedEmail = oauthStatus?.email;

  return (
    <DialogContent>
      <form
        className="contents"
        onSubmit={(event) => {
          event.preventDefault();
          if (authTab === "api-key" && !oauthOnly) {
            void handleSubmit();
          }
        }}
      >
        <DialogHeader>
          <div className="flex items-center gap-3">
            <ProviderLogo
              name={provider.displayName}
              providerId={provider.id}
            />
            <div className="min-w-0">
              <DialogTitle>
                {isOAuthConnected
                  ? `Manage ${provider.displayName}`
                  : provider.source === "vault"
                    ? `Update ${provider.displayName} key`
                    : `Connect ${provider.displayName}`}
              </DialogTitle>
              <DialogDescription>
                Unlocks {capabilitiesList} across your workspace.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <DialogBody className="mt-4 flex flex-col gap-4">
          {oauthAvailable && !oauthOnly ? (
            <SegmentedTabs
              aria-label="Authentication method"
              className="w-full"
              onValueChange={(next) => {
                setOAuthError(null);
                if (update.error) update.reset();
                setAuthTab(next);
              }}
              options={authModeOptions}
              size="sm"
              value={authTab}
            />
          ) : null}

          {oauthProviderId &&
          (oauthOnly || (oauthAvailable && authTab === "oauth")) ? (
            <div className="flex flex-col gap-3">
              {isOAuthConnected ? (
                <div className="flex flex-col gap-3">
                  <div
                    className="flex items-center justify-between gap-3 rounded-[14px] border border-foreground/[0.08] bg-foreground/[0.03] px-3.5 py-3 dark:bg-white/[0.04]"
                    role="status"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <IconCircleCheckFilled
                        aria-hidden="true"
                        className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                      />
                      <span className="truncate font-medium text-[13.5px] text-foreground">
                        {connectedEmail
                          ? `${OAUTH_CONNECTED_LABEL[oauthProviderId]} · ${connectedEmail}`
                          : OAUTH_CONNECTED_LABEL[oauthProviderId]}
                      </span>
                    </div>
                  </div>

                  <p className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
                    <IconLock
                      aria-hidden="true"
                      className="size-3.5 shrink-0"
                      stroke={1.75}
                    />
                    OAuth tokens are encrypted in your Vault and refreshed
                    automatically.
                  </p>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      className="rounded-full text-destructive hover:text-destructive"
                      disabled={disconnectOAuth.isPending || oauthBusy}
                      onClick={() => void handleDisconnectOAuth()}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {disconnectOAuth.isPending
                        ? "Disconnecting…"
                        : "Disconnect"}
                    </Button>
                    <Button
                      className="rounded-full"
                      disabled={disconnectOAuth.isPending || oauthBusy}
                      onClick={() => void handleStartOAuth()}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      Reconnect
                    </Button>
                  </div>
                </div>
              ) : relaySession && relaySession.status === "waiting" ? (
                <div className="flex flex-col gap-3">
                  {relaySession.userCode ? (
                    <div className="flex items-center justify-between gap-2 rounded-[14px] border border-foreground/[0.08] bg-foreground/[0.03] px-3.5 py-3 dark:bg-white/[0.04]">
                      <div className="min-w-0">
                        <p className="text-[12px] text-muted-foreground">
                          One-time device code
                        </p>
                        <p className="font-mono font-semibold text-base tracking-wider text-foreground">
                          {relaySession.userCode}
                        </p>
                      </div>
                      <Button
                        className="rounded-full"
                        onClick={() => {
                          if (!relaySession.userCode) return;
                          void navigator.clipboard
                            ?.writeText(relaySession.userCode)
                            .then(() => {
                              setCopiedCode(true);
                              setTimeout(() => setCopiedCode(false), 2000);
                            })
                            .catch(() => {});
                        }}
                        size="xs"
                        type="button"
                        variant="outline"
                      >
                        <IconCopy
                          aria-hidden="true"
                          className="size-3.5"
                          stroke={1.75}
                        />
                        {copiedCode ? "Copied" : "Copy code"}
                      </Button>
                    </div>
                  ) : null}

                  {relaySession.authorizationUrl ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        className="rounded-full"
                        onClick={() => {
                          if (relaySession.authorizationUrl) {
                            openCenteredOAuthPopup(
                              relaySession.authorizationUrl,
                              540,
                              680,
                            );
                          }
                        }}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        Open sign-in page
                        <IconExternalLink
                          aria-hidden="true"
                          className="size-3.5"
                          stroke={1.75}
                        />
                      </Button>
                    </div>
                  ) : null}

                  {relaySession.flow === "manual-code" ? (
                    <Field>
                      <FieldLabel htmlFor="provider-oauth-manual-code">
                        Redirect URL or authorization code
                      </FieldLabel>
                      <div className="flex gap-2">
                        <Input
                          autoComplete="off"
                          disabled={oauthBusy}
                          id="provider-oauth-manual-code"
                          onChange={(event) => {
                            setOAuthError(null);
                            setManualCode(event.target.value);
                          }}
                          placeholder="Paste the redirect URL from your browser"
                          spellCheck={false}
                          value={manualCode}
                        />
                        <PrimaryButton
                          disabled={!manualCode.trim() || oauthBusy}
                          onClick={() => void handleSubmitManualCode()}
                          size="sm"
                          type="button"
                        >
                          {oauthBusy ? "Finishing…" : "Finish"}
                        </PrimaryButton>
                      </div>
                      <FieldDescription>
                        After approving sign-in, copy the browser URL (even if
                        localhost says it can&apos;t connect) and paste it here.
                      </FieldDescription>
                    </Field>
                  ) : (
                    <p className="text-[12.5px] text-muted-foreground">
                      {relaySession.progress ??
                        "Waiting for approval in GitHub…"}
                    </p>
                  )}

                  <div>
                    <Button
                      className="rounded-full"
                      onClick={() => void handleCancelOAuth()}
                      size="xs"
                      type="button"
                      variant="ghost"
                    >
                      Cancel sign-in
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <p className="text-[13px] text-muted-foreground leading-relaxed">
                    {oauthProviderId === "google"
                      ? "Sign in with Google to authorize Gemini API access. Tokens are stored encrypted in your Vault and refreshed automatically."
                      : oauthProviderId === "openrouter"
                        ? "Sign in with OpenRouter to mint an encrypted API key automatically via PKCE."
                        : oauthProviderId === "github-copilot"
                          ? "Sign in with your GitHub Copilot account using a one-time device code."
                          : oauthProviderId === "openai-codex"
                            ? "Sign in with your ChatGPT Plus or Pro subscription and paste the final redirect URL."
                            : "Sign in with your Claude Pro or Max subscription and paste the final redirect URL."}
                  </p>

                  {oauthProviderId === "github-copilot" ? (
                    <Field>
                      <FieldLabel htmlFor="copilot-enterprise-domain">
                        GitHub Enterprise domain (optional)
                      </FieldLabel>
                      <Input
                        autoComplete="off"
                        disabled={oauthBusy}
                        id="copilot-enterprise-domain"
                        onChange={(event) =>
                          setEnterpriseDomain(event.target.value)
                        }
                        placeholder="Leave blank for github.com"
                        spellCheck={false}
                        value={enterpriseDomain}
                      />
                    </Field>
                  ) : null}

                  {oauthWaiting ? (
                    <div className="flex items-center gap-3">
                      <span className="text-[13px] text-muted-foreground">
                        Waiting for authorization in the popup window…
                      </span>
                      <Button
                        className="rounded-full"
                        onClick={() => void handleCancelOAuth()}
                        size="xs"
                        type="button"
                        variant="ghost"
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <div>
                      <PrimaryButton
                        disabled={oauthBusy || !oauthAvailable}
                        onClick={() => void handleStartOAuth()}
                        size="sm"
                        type="button"
                      >
                        {oauthBusy
                          ? "Starting…"
                          : OAUTH_BUTTON_LABEL[oauthProviderId]}
                      </PrimaryButton>
                    </div>
                  )}
                </div>
              )}

              {oauthError ? (
                <p className="text-destructive text-sm" role="alert">
                  {oauthError}
                </p>
              ) : null}
            </div>
          ) : (
            <>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="provider-vault-api-key">
                    {provider.displayName} API key
                  </FieldLabel>
                  <div className="relative flex items-center">
                    <Input
                      aria-label={`${provider.displayName} API key`}
                      autoComplete="off"
                      autoFocus
                      className="pr-10 font-mono text-sm"
                      disabled={update.isPending}
                      id="provider-vault-api-key"
                      onChange={(event) => {
                        if (update.error) update.reset();
                        setApiKey(event.target.value);
                      }}
                      placeholder={`Paste your ${provider.displayName} API key`}
                      spellCheck={false}
                      type={revealed ? "text" : "password"}
                      value={apiKey}
                    />
                    <button
                      aria-label={revealed ? "Hide key" : "Show key"}
                      aria-pressed={revealed}
                      className="absolute right-1.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors liquid-press hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:opacity-50"
                      disabled={update.isPending}
                      onClick={() => setRevealed((prev) => !prev)}
                      type="button"
                    >
                      {revealed ? (
                        <IconEyeOff
                          aria-hidden="true"
                          className="size-4"
                          stroke={1.75}
                        />
                      ) : (
                        <IconEye
                          aria-hidden="true"
                          className="size-4"
                          stroke={1.75}
                        />
                      )}
                    </button>
                  </div>
                  <FieldDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1">
                      <IconLock
                        aria-hidden="true"
                        className="size-3.5"
                        stroke={1.75}
                      />
                      Stored encrypted in Vault. Never displayed again.
                    </span>
                    {provider.keyUrl ? (
                      <a
                        className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4 hover:opacity-80"
                        href={provider.keyUrl}
                        rel="noreferrer"
                        target="_blank"
                      >
                        {provider.keyLabel ?? "Get an API key"}
                        <IconExternalLink
                          aria-hidden="true"
                          className="size-3"
                          stroke={1.75}
                        />
                      </a>
                    ) : null}
                  </FieldDescription>
                </Field>
              </FieldGroup>

              {update.error ? (
                <p className="text-destructive text-sm" role="alert">
                  {update.error.message}
                </p>
              ) : null}
            </>
          )}
        </DialogBody>

        <DialogFooter className="mt-4">
          <Button
            className="rounded-full"
            disabled={update.isPending}
            onClick={onClose}
            size="sm"
            type="button"
            variant="ghost"
          >
            {authTab === "oauth" || oauthOnly ? "Done" : "Cancel"}
          </Button>
          {!oauthOnly && authTab === "api-key" ? (
            <PrimaryButton
              disabled={!apiKey.trim() || update.isPending}
              size="sm"
              type="submit"
            >
              {update.isPending ? "Saving…" : "Save to Vault"}
            </PrimaryButton>
          ) : null}
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
