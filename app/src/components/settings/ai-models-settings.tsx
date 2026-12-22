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
import { Fragment, type ReactNode, useEffect, useMemo, useState } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Pill,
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
import { updateMediaSettingsMutationOptions } from "@/lib/media/settings";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

export type AiModelsTab = "providers" | "chat" | "voice" | "image";

const AI_MODELS_TABS: readonly SegmentedTabOption<AiModelsTab>[] = [
  {
    value: "providers",
    label: "Providers",
    icon: <IconPlugConnected aria-hidden="true" stroke={1.75} />,
  },
  {
    value: "chat",
    label: "Chat",
    icon: <IconMessageCircle aria-hidden="true" stroke={1.75} />,
  },
  {
    value: "voice",
    label: "Voice",
    icon: <IconMicrophone aria-hidden="true" stroke={1.75} />,
  },
  {
    value: "image",
    label: "Image",
    icon: <IconPhoto aria-hidden="true" stroke={1.75} />,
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

function capitalize(word: string): string {
  return word ? `${word.charAt(0).toUpperCase()}${word.slice(1)}` : word;
}

function statusLabel(provider: MediaProviderStatus): string {
  if (provider.source === "vault") return "Connected via Vault";
  if (provider.source === "env") return "Connected via Env";
  if (provider.connected) return "Configured";
  return "Not connected";
}

function ConnectionStatusBadge({
  provider,
}: {
  provider: MediaProviderStatus;
}) {
  const label = statusLabel(provider);
  const dotClass =
    provider.source === "vault" ||
    (provider.connected && provider.source === "none")
      ? "bg-emerald-500"
      : provider.source === "env"
        ? "bg-ring"
        : "bg-muted-foreground/45";
  const pillClass = provider.connected
    ? "text-foreground"
    : "text-muted-foreground";

  return (
    <Pill className={cn("gap-1.5 font-medium text-[11.5px]", pillClass)}>
      <span
        aria-hidden="true"
        className={cn("size-1.5 shrink-0 rounded-full", dotClass)}
      />
      <span>{label}</span>
    </Pill>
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
  initialTab = "providers",
}: {
  settings: MediaSettingsResponse;
  chatContent?: ReactNode;
  initialTab?: AiModelsTab;
}) {
  const [tab, setTab] = useState<AiModelsTab>(initialTab);
  const [keyDialogProvider, setKeyDialogProvider] =
    useState<MediaProviderStatus | null>(null);

  const providersById = useMemo(
    () =>
      new Map<CapabilityProviderId, MediaProviderStatus>(
        settings.providers.map((p) => [p.id, p]),
      ),
    [settings.providers],
  );

  const openKeyDialog = (providerId: CapabilityProviderId) => {
    const found = providersById.get(providerId);
    if (found) setKeyDialogProvider(found);
  };

  return (
    <PageSection
      description="Connect AI providers once in your encrypted Vault, then choose defaults for Chat, Voice, and Image."
      title="AI & Models"
    >
      <div className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedTabs
            aria-label="AI & Models sections"
            className="max-sm:w-full"
            onValueChange={setTab}
            options={AI_MODELS_TABS}
            size="sm"
            value={tab}
          />
        </div>

        {tab === "providers" ? (
          <ProvidersTab
            canEdit={settings.canEdit}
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

      <Dialog
        onOpenChange={(open) => {
          if (!open) setKeyDialogProvider(null);
        }}
        open={keyDialogProvider !== null}
      >
        {keyDialogProvider ? (
          <ProviderKeyDialog
            key={keyDialogProvider.id}
            onClose={() => setKeyDialogProvider(null)}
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
  onConnect,
}: {
  providers: MediaProviderStatus[];
  canEdit: boolean;
  onConnect: (providerId: CapabilityProviderId) => void;
}) {
  return (
    <PageRows>
      {providers.map((provider, index) => (
        <Fragment key={provider.id}>
          {index > 0 ? <Separator /> : null}
          <div
            className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:flex-nowrap"
            data-provider-card={provider.id}
          >
            <ProviderLogo
              name={provider.displayName}
              providerId={provider.id}
            />

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium text-[14px] text-foreground leading-snug">
                  {provider.displayName}
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  {provider.capabilities.map((cap) => (
                    <span
                      className="inline-flex h-5 items-center rounded-full bg-foreground/[0.05] px-2 font-medium text-[11px] text-muted-foreground dark:bg-white/[0.07]"
                      key={cap}
                    >
                      {CAPABILITY_LABELS[cap]}
                    </span>
                  ))}
                </div>
              </div>
              <p className="mt-0.5 text-[12.5px] text-muted-foreground leading-relaxed">
                {provider.description}
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2 max-sm:w-full max-sm:justify-between max-sm:pl-12">
              <ConnectionStatusBadge provider={provider} />
              {canEdit ? (
                <Button
                  className="rounded-full"
                  onClick={() => onConnect(provider.id)}
                  size="xs"
                  type="button"
                  variant={provider.connected ? "outline" : "default"}
                >
                  <IconKey
                    aria-hidden="true"
                    className="size-3.5"
                    stroke={1.75}
                  />
                  {provider.source === "vault"
                    ? "Update key"
                    : provider.source === "env"
                      ? "Add Vault key"
                      : "Connect"}
                </Button>
              ) : null}
            </div>
          </div>
        </Fragment>
      ))}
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
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <ProviderLogo
              name={voiceProvider?.displayName ?? "OpenAI"}
              providerId={voiceProvider?.id ?? "openai"}
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-[14px] text-foreground">
                  {voiceProvider?.displayName ?? "OpenAI"}
                </span>
                <code className="rounded-full bg-foreground/[0.05] px-2 py-0.5 font-mono text-[11px] text-muted-foreground dark:bg-white/[0.07]">
                  {voice.model}
                </code>
              </div>
              <p className="mt-0.5 text-[12.5px] text-muted-foreground">
                Real-time bidirectional voice calls for your Bots.
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {voiceProvider ? (
              <ConnectionStatusBadge provider={voiceProvider} />
            ) : null}
            {!isConnected && canEdit ? (
              <Button
                className="rounded-full"
                onClick={() => onAddKey("openai")}
                size="xs"
                type="button"
              >
                <IconKey
                  aria-hidden="true"
                  className="size-3.5"
                  stroke={1.75}
                />
                Add key
              </Button>
            ) : null}
          </div>
        </div>

        <Separator />

        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <label
              className="block font-medium text-[13.5px] text-foreground"
              htmlFor="media-voice-default"
            >
              Default voice
            </label>
            <p className="text-[12px] text-muted-foreground">
              Individual Bots can override their voice in Bot Profile.
            </p>
          </div>
          <div className="flex items-center gap-2">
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
                className="min-w-[140px] pr-2.5"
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
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <label
              className="block font-medium text-[13.5px] text-foreground"
              htmlFor="media-image-provider"
            >
              Image provider
            </label>
            <p className="text-[12px] text-muted-foreground">
              Choose a default provider or auto-detect from connected keys.
            </p>
          </div>
          <Select
            disabled={!canEdit || update.isPending}
            onValueChange={handleProviderChange}
            value={provider ?? AUTO_PROVIDER}
          >
            <SelectTrigger
              className="min-w-[190px] pr-2.5"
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
                  <span>Auto-detect connected</span>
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
                  <span>Auto-detect connected</span>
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
        <div className="flex flex-col gap-2.5 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <label
                className="block font-medium text-[13.5px] text-foreground"
                htmlFor="media-image-model"
              >
                Default model
              </label>
              <p className="text-[12px] text-muted-foreground">
                Provider default:{" "}
                <code className="font-mono text-[11.5px]">
                  {PROVIDER_REGISTRY[effectiveProviderId].defaultModels.image}
                </code>
              </p>
            </div>
            <Select
              disabled={!canEdit || update.isPending}
              onValueChange={handleModelSelectChange}
              value={modelSelectValue}
            >
              <SelectTrigger
                className="min-w-[200px] max-w-[260px] pr-2.5"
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
            <div className="px-4 py-3">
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
                  OpenAI-compatible endpoint URL (OpenRouter, Together,
                  Fireworks, LiteLLM, or a local Flux/ComfyUI proxy).
                </FieldDescription>
              </Field>
            </div>
          </>
        ) : null}

        <Separator />

        {/* Default Aspect Ratio */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <span className="block font-medium text-[13.5px] text-foreground">
              Default aspect ratio
            </span>
            <p className="text-[12px] text-muted-foreground">
              Bots can still override per image when a prompt calls for it.
            </p>
          </div>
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
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <span className="block font-medium text-[13.5px] text-foreground">
              Default resolution
            </span>
            <p className="text-[12px] text-muted-foreground">
              1K is fastest; 2K uses higher quality when supported by the
              provider.
            </p>
          </div>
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
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <span className="block font-medium text-[13.5px] text-foreground">
              Max images per turn
            </span>
            <p className="text-[12px] text-muted-foreground">
              Hard safety cap enforced synchronously per Bot turn (1–8).
            </p>
          </div>
          <div className="inline-flex items-center gap-2">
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

function ProviderKeyDialog({
  provider,
  onClose,
}: {
  provider: MediaProviderStatus;
  onClose: () => void;
}) {
  const update = useMutation(updateMediaSettingsMutationOptions(queryClient));
  const [apiKey, setApiKey] = useState("");
  const [revealed, setRevealed] = useState(false);

  const capabilitiesList = provider.capabilities
    .map((cap) => CAPABILITY_LABELS[cap])
    .join(", ");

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

  return (
    <DialogContent>
      <form
        className="contents"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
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
                {provider.source === "vault"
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
            Cancel
          </Button>
          <PrimaryButton
            disabled={!apiKey.trim() || update.isPending}
            size="sm"
            type="submit"
          >
            {update.isPending ? "Saving…" : "Save to Vault"}
          </PrimaryButton>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
