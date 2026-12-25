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
  type PiProviderKeyStatus,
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
import { FLAT_CARD_SURFACE } from "@/components/layout/page-parts";
import { PageRows } from "@/components/layout/page-shell";
import {
  InfoTip,
  SearchField,
  type SegmentedTabOption,
  SegmentedTabs,
} from "@/components/liquid";
import { ProviderLogo } from "@/components/settings/provider-logo";
import {
  CORE_OAUTH_PROVIDER_MAP,
  OAUTH_CONNECTED_LABEL,
  PI_OAUTH_PROVIDER_MAP,
} from "@/components/settings/provider-oauth-panel";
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
import { connectAiMutationOptions } from "@/lib/ai-connection/mutations";
import {
  authModeBadgeLabel,
  CORE_PROVIDER_AUTH_MODES,
  CORE_PROVIDER_KEYWORDS,
  hasPlaceholderHost,
  matchesProviderSearch,
  PI_ADDITIONAL_PROVIDERS,
  type PiProviderSpec,
  type ProviderAuthMethod,
  visibleAuthModes,
} from "@/lib/ai-connection/pi-providers";
import { hostOf, isEndpointAddress } from "@/lib/ai-connection/providers";
import type {
  WebOAuthProviderStatus,
  WebOAuthStatusResponse,
} from "@/lib/ai-connection/web-oauth";
import {
  deleteProviderKeyMutationOptions,
  saveProviderKeyMutationOptions,
  updateMediaSettingsMutationOptions,
} from "@/lib/media/settings";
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

function capitalize(word: string): string {
  return word ? `${word.charAt(0).toUpperCase()}${word.slice(1)}` : word;
}

function statusLabel(
  provider: MediaProviderStatus,
  oauth?: WebOAuthProviderStatus,
): string {
  const oauthId = CORE_OAUTH_PROVIDER_MAP[provider.id];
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
  initialTab = "providers",
  activeEndpointHost = null,
  canEditConnection = false,
  inDesktop = false,
  oauthStatus = null,
  renderProviderOAuth,
  renderPiProviderOAuth,
}: {
  settings: MediaSettingsResponse;
  chatContent?: ReactNode;
  initialTab?: AiModelsTab;
  /** Active OpenAI-compatible endpoint host from the workspace's AI connection, if any. */
  activeEndpointHost?: string | null;
  /** True when the server supports live `PUT /ai-connection` switching (`connection.editable`). */
  canEditConnection?: boolean;
  /** True when running inside Supabots Desktop with in-place connection switching. */
  inDesktop?: boolean;
  /** Live Web OAuth status from `/api/providers/oauth/status`, used to light up connected badges and strip pills. */
  oauthStatus?: WebOAuthStatusResponse | null;
  /**
   * Optional OAuth sign-in slot for `ProviderKeyDialog` (used by web OAuth flows such as
   * `Sign in with Google` for Gemini without refactoring the dialog).
   */
  renderProviderOAuth?: (
    provider: MediaProviderStatus,
    onClose: () => void,
  ) => ReactNode;
  /** Optional OAuth sign-in slot for Pi providers (e.g. OpenRouter, GitHub Copilot). */
  renderPiProviderOAuth?: (
    provider: PiProviderSpec,
    onClose: () => void,
  ) => ReactNode;
}) {
  const [tab, setTab] = useState<AiModelsTab>(initialTab);
  const [keyDialogProvider, setKeyDialogProvider] =
    useState<MediaProviderStatus | null>(null);
  const [piDialogProvider, setPiDialogProvider] =
    useState<PiProviderSpec | null>(null);

  const oauthEnabled = Boolean(renderProviderOAuth || renderPiProviderOAuth);

  const providersById = useMemo(
    () =>
      new Map<CapabilityProviderId, MediaProviderStatus>(
        settings.providers.map((p) => [p.id, p]),
      ),
    [settings.providers],
  );

  const piStatusById = useMemo(
    () =>
      new Map<string, PiProviderKeyStatus>(
        (settings.piProviders ?? []).map((p) => [p.id, p]),
      ),
    [settings.piProviders],
  );

  const liveKeyDialogProvider = keyDialogProvider
    ? (providersById.get(keyDialogProvider.id) ?? keyDialogProvider)
    : null;

  const openKeyDialog = (providerId: CapabilityProviderId) => {
    const found = providersById.get(providerId);
    if (found) setKeyDialogProvider(found);
  };

  return (
    <>
      <div className="flex flex-col gap-3">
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
              activeEndpointHost={activeEndpointHost}
              canEdit={settings.canEdit}
              canEditConnection={canEditConnection}
              oauthEnabled={oauthEnabled}
              oauthStatus={oauthStatus}
              onConnect={openKeyDialog}
              onConnectPi={setPiDialogProvider}
              piStatusById={piStatusById}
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
          if (!open) setKeyDialogProvider(null);
        }}
        open={liveKeyDialogProvider !== null}
      >
        {liveKeyDialogProvider ? (
          <ProviderKeyDialog
            key={liveKeyDialogProvider.id}
            oauthContent={renderProviderOAuth?.(liveKeyDialogProvider, () =>
              setKeyDialogProvider(null),
            )}
            onClose={() => setKeyDialogProvider(null)}
            provider={liveKeyDialogProvider}
          />
        ) : null}
      </Dialog>

      <Dialog
        onOpenChange={(open) => {
          if (!open) setPiDialogProvider(null);
        }}
        open={piDialogProvider !== null}
      >
        {piDialogProvider ? (
          piDialogProvider.supportsVaultKey ? (
            <PiProviderKeyDialog
              key={piDialogProvider.id}
              oauthContent={renderPiProviderOAuth?.(piDialogProvider, () =>
                setPiDialogProvider(null),
              )}
              onClose={() => setPiDialogProvider(null)}
              provider={piDialogProvider}
              status={piStatusById.get(piDialogProvider.id)}
            />
          ) : piDialogProvider.transport === "openai-compatible" &&
            canEditConnection ? (
            <PiProviderDialog
              inDesktop={inDesktop}
              key={piDialogProvider.id}
              oauthContent={renderPiProviderOAuth?.(piDialogProvider, () =>
                setPiDialogProvider(null),
              )}
              onClose={() => setPiDialogProvider(null)}
              provider={piDialogProvider}
            />
          ) : (
            <PiProviderSetupDialog
              key={piDialogProvider.id}
              oauthContent={renderPiProviderOAuth?.(piDialogProvider, () =>
                setPiDialogProvider(null),
              )}
              onClose={() => setPiDialogProvider(null)}
              provider={piDialogProvider}
            />
          )
        ) : null}
      </Dialog>
    </>
  );
}

const PROVIDER_GRID = "grid grid-cols-1 gap-2.5 sm:grid-cols-2";

const PROVIDER_CARD = cn(
  FLAT_CARD_SURFACE,
  "flex min-h-[72px] min-w-0 items-center gap-3 px-3.5 py-3 transition-colors hover:bg-surface-hover/40",
);

const AUTH_BADGE =
  "inline-flex shrink-0 items-center rounded-md bg-foreground/[0.05] px-1.5 py-0.5 font-medium text-[10.5px] text-muted-foreground leading-none dark:bg-white/[0.07]";

const FLAT_CONTROL_BUTTON = "h-7 rounded-md px-2.5 text-xs";

const FLAT_PRIMARY_BUTTON =
  "h-7 rounded-md border-transparent bg-primary bg-none px-2.5 text-xs text-primary-foreground shadow-none backdrop-blur-none hover:bg-primary/90 disabled:bg-foreground/[0.08] disabled:text-muted-foreground";

const FLAT_SELECT_TRIGGER =
  "h-7 rounded-md border border-border bg-card/[0.97] px-2.5 font-medium text-[12.5px] shadow-none backdrop-blur-none data-[size=sm]:h-7 dark:bg-card/[0.97] dark:shadow-none";

type ProviderAuthFilter = "all" | ProviderAuthMethod;

const PROVIDER_AUTH_FILTERS: readonly {
  value: ProviderAuthFilter;
  label: string;
}[] = [
  { value: "all", label: "All" },
  { value: "oauth", label: "OAuth" },
  { value: "api-key", label: "API Key" },
  { value: "local", label: "Local" },
];

function ProvidersTab({
  providers,
  piStatusById,
  canEdit,
  canEditConnection,
  oauthEnabled,
  oauthStatus,
  activeEndpointHost,
  onConnect,
  onConnectPi,
}: {
  providers: MediaProviderStatus[];
  piStatusById: ReadonlyMap<string, PiProviderKeyStatus>;
  canEdit: boolean;
  canEditConnection: boolean;
  oauthEnabled: boolean;
  oauthStatus: WebOAuthStatusResponse | null;
  activeEndpointHost: string | null;
  onConnect: (providerId: CapabilityProviderId) => void;
  onConnectPi: (spec: PiProviderSpec) => void;
}) {
  const [query, setQuery] = useState("");
  const [authFilter, setAuthFilter] = useState<ProviderAuthFilter>("all");

  const coreOAuthFor = (
    id: CapabilityProviderId,
  ): WebOAuthProviderStatus | undefined => {
    const oauthId = CORE_OAUTH_PROVIDER_MAP[id];
    return oauthId ? oauthStatus?.providers[oauthId] : undefined;
  };

  const piOAuthFor = (id: string): WebOAuthProviderStatus | undefined => {
    const oauthId = PI_OAUTH_PROVIDER_MAP[id];
    return oauthId ? oauthStatus?.providers[oauthId] : undefined;
  };

  const filterOptions = useMemo(
    () =>
      oauthEnabled
        ? PROVIDER_AUTH_FILTERS
        : PROVIDER_AUTH_FILTERS.filter((opt) => opt.value !== "oauth"),
    [oauthEnabled],
  );

  const connectedCore = useMemo(
    () =>
      providers.filter((p) => {
        const oauthId = CORE_OAUTH_PROVIDER_MAP[p.id];
        return (
          p.connected ||
          Boolean(oauthId && oauthStatus?.providers[oauthId]?.connected)
        );
      }),
    [providers, oauthStatus],
  );

  const connectedPiSpecs = useMemo(() => {
    const hostLower = activeEndpointHost?.toLowerCase() ?? null;
    return PI_ADDITIONAL_PROVIDERS.filter((spec) => {
      const isEndpointActive = Boolean(
        hostLower &&
          spec.baseUrl &&
          hostOf(spec.baseUrl)?.toLowerCase() === hostLower,
      );
      const oauthId = PI_OAUTH_PROVIDER_MAP[spec.id];
      const isOAuthConnected = Boolean(
        oauthId && oauthStatus?.providers[oauthId]?.connected,
      );
      const isKeyConnected = Boolean(piStatusById.get(spec.id)?.connected);
      return isEndpointActive || isOAuthConnected || isKeyConnected;
    });
  }, [activeEndpointHost, oauthStatus, piStatusById]);

  const filteredCore = useMemo(
    () =>
      providers.filter((provider) => {
        const modes = visibleAuthModes(
          CORE_PROVIDER_AUTH_MODES[provider.id] ?? ["api-key"],
          oauthEnabled,
        );
        if (authFilter !== "all" && !modes.includes(authFilter)) return false;
        return matchesProviderSearch(query, [
          provider.id,
          provider.displayName,
          ...provider.capabilities,
          ...modes,
          ...(CORE_PROVIDER_KEYWORDS[provider.id] ?? []),
        ]);
      }),
    [providers, query, authFilter, oauthEnabled],
  );

  const filteredPi = useMemo(
    () =>
      PI_ADDITIONAL_PROVIDERS.filter((spec) => {
        const modes = visibleAuthModes(spec.authModes, oauthEnabled);
        if (authFilter !== "all" && !modes.includes(authFilter)) {
          return false;
        }
        return matchesProviderSearch(query, [
          spec.id,
          spec.displayName,
          spec.modelSummary,
          ...spec.capabilities,
          ...spec.keywords,
          ...modes,
        ]);
      }),
    [query, authFilter, oauthEnabled],
  );

  const hasMatches = filteredCore.length > 0 || filteredPi.length > 0;
  const hasConnected = connectedCore.length > 0 || connectedPiSpecs.length > 0;

  return (
    <div className="flex flex-col gap-3.5">
      {hasConnected ? (
        <div
          className="flex flex-wrap items-center gap-1.5"
          data-providers-connected-strip=""
        >
          <span className="mr-0.5 font-medium text-[11.5px] text-muted-foreground">
            Connected
          </span>
          {connectedCore.map((provider) => (
            <button
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border/60 bg-foreground/[0.03] px-2.5 font-medium text-[12px] text-foreground transition-colors hover:bg-surface-hover dark:border-white/[0.08] dark:bg-white/[0.04]"
              disabled={!canEdit}
              key={provider.id}
              onClick={() => onConnect(provider.id)}
              type="button"
            >
              <ProviderLogo
                name={provider.displayName}
                providerId={provider.id}
                size="sm"
              />
              <span>{provider.displayName}</span>
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 rounded-full",
                  provider.source === "env" ? "bg-ring" : "bg-emerald-500",
                )}
              />
            </button>
          ))}
          {connectedPiSpecs.map((spec) => {
            const piStatus = piStatusById.get(spec.id);
            const oauthId = PI_OAUTH_PROVIDER_MAP[spec.id];
            const isOAuthConnected = Boolean(
              oauthId && oauthStatus?.providers[oauthId]?.connected,
            );
            const isEnvOnly =
              !isOAuthConnected &&
              piStatus?.source === "env" &&
              !piStatus.hasVaultKey;
            return (
              <button
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border/60 bg-foreground/[0.03] px-2.5 font-medium text-[12px] text-foreground transition-colors hover:bg-surface-hover dark:border-white/[0.08] dark:bg-white/[0.04]"
                disabled={!canEdit}
                key={spec.id}
                onClick={() => onConnectPi(spec)}
                type="button"
              >
                <ProviderLogo
                  darkMark={spec.darkMark}
                  domain={spec.domain}
                  name={spec.displayName}
                  providerId={spec.id}
                  size="sm"
                  vendoredMarkId={spec.vendoredMarkId}
                />
                <span>{spec.displayName}</span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 rounded-full",
                    isEnvOnly ? "bg-ring" : "bg-emerald-500",
                  )}
                />
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
        <SearchField
          aria-label="Search AI providers"
          className="flex-1"
          clearLabel="Clear provider search"
          onValueChange={setQuery}
          placeholder="Search providers or models (Claude, GPT, OpenCode, DeepSeek…)"
          value={query}
        />
        <fieldset
          aria-label="Filter providers by authentication method"
          className="flex flex-wrap items-center gap-1 border-0 p-0"
        >
          {filterOptions.map((opt) => {
            const active = authFilter === opt.value;
            return (
              <button
                aria-pressed={active}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center rounded-md border px-2.5 font-medium text-[12px] transition-colors",
                  active
                    ? "border-transparent bg-primary text-primary-foreground"
                    : "border-transparent bg-foreground/[0.05] text-muted-foreground hover:bg-foreground/[0.09] hover:text-foreground dark:bg-white/[0.06] dark:hover:bg-white/[0.1]",
                )}
                key={opt.value}
                onClick={() => setAuthFilter(opt.value)}
                type="button"
              >
                {opt.label}
              </button>
            );
          })}
        </fieldset>
      </div>

      {!hasMatches ? (
        <div
          className={cn(
            FLAT_CARD_SURFACE,
            "flex flex-col items-center justify-center gap-2 px-4 py-8 text-center",
          )}
        >
          <p className="font-medium text-[13.5px] text-foreground">
            {query.trim()
              ? `No providers match “${query.trim()}”`
              : "No providers match this filter"}
          </p>
          <p className="text-[12px] text-muted-foreground">
            Try a provider name, capability, or model family like Claude, GPT,
            OpenCode, DeepSeek, or Ollama.
          </p>
          <Button
            className={cn("mt-1", FLAT_CONTROL_BUTTON)}
            onClick={() => {
              setQuery("");
              setAuthFilter("all");
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            Clear search
          </Button>
        </div>
      ) : null}

      {filteredCore.length > 0 ? (
        <div className={PROVIDER_GRID} data-providers-grid="core">
          {filteredCore.map((provider) => {
            const authModes = CORE_PROVIDER_AUTH_MODES[provider.id] ?? [
              "api-key",
            ];
            const oauth = coreOAuthFor(provider.id);
            const isConnected = provider.connected || Boolean(oauth?.connected);
            const actionLabel = keyActionLabel(provider, oauth);
            const oauthLine = oauth?.connected
              ? oauth.email
                ? `OAuth · ${oauth.email}`
                : "OAuth"
              : null;
            return (
              <div
                className={PROVIDER_CARD}
                data-provider-card={provider.id}
                key={provider.id}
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
                  <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
                    <p className="truncate text-[12px] text-muted-foreground leading-4">
                      {oauthLine ? (
                        <span>{oauthLine}</span>
                      ) : (
                        provider.capabilities.map((cap, i) => (
                          <Fragment key={cap}>
                            {i > 0 ? <span aria-hidden="true"> · </span> : null}
                            <span>{CAPABILITY_LABELS[cap]}</span>
                          </Fragment>
                        ))
                      )}
                    </p>
                    {!isConnected ? (
                      <span className={AUTH_BADGE}>
                        {authModeBadgeLabel(authModes, oauthEnabled)}
                      </span>
                    ) : null}
                  </div>
                </div>

                {canEdit ? (
                  <Button
                    aria-label={
                      isConnected
                        ? `${actionLabel} for ${provider.displayName}`
                        : `Connect ${provider.displayName}`
                    }
                    className={cn(
                      "shrink-0",
                      isConnected ? FLAT_CONTROL_BUTTON : FLAT_PRIMARY_BUTTON,
                    )}
                    onClick={() => onConnect(provider.id)}
                    size="xs"
                    type="button"
                    variant={isConnected ? "outline" : "default"}
                  >
                    {actionLabel}
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {filteredPi.length > 0 ? (
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between px-0.5">
            <h3 className="font-medium text-[12px] text-muted-foreground tracking-[0.01em]">
              More Pi Providers
            </h3>
            <span className="text-[11.5px] text-muted-foreground tabular-nums">
              {filteredPi.length}
            </span>
          </div>
          <div className={PROVIDER_GRID} data-providers-grid="pi">
            {filteredPi.map((spec) => {
              const specHost = spec.baseUrl ? hostOf(spec.baseUrl) : null;
              const isEndpointActive = Boolean(
                activeEndpointHost &&
                  specHost &&
                  activeEndpointHost.toLowerCase() === specHost.toLowerCase(),
              );
              const piOAuth = piOAuthFor(spec.id);
              const piStatus = piStatusById.get(spec.id);
              const isOAuthConnected =
                Boolean(piOAuth?.connected) || piStatus?.source === "oauth";
              const isVaultConnected = Boolean(
                piStatus?.hasVaultKey || piStatus?.source === "vault",
              );
              const isEnvOnly =
                !isOAuthConnected &&
                !isVaultConnected &&
                !isEndpointActive &&
                piStatus?.source === "env";
              const isActive =
                isEndpointActive ||
                isOAuthConnected ||
                Boolean(piStatus?.connected);
              const canSwitchDirect =
                spec.transport === "openai-compatible" && canEditConnection;
              const hasOAuthAction = Boolean(
                oauthEnabled && spec.authModes.includes("oauth"),
              );
              const canConfigureInUi =
                spec.supportsVaultKey || canSwitchDirect || hasOAuthAction;
              const actionText = isOAuthConnected
                ? "Manage"
                : isVaultConnected
                  ? "Update key"
                  : isEnvOnly && spec.supportsVaultKey
                    ? "Add Vault key"
                    : isEndpointActive
                      ? "Configure"
                      : canConfigureInUi
                        ? "Connect"
                        : "Setup";
              const statusTitle = isOAuthConnected
                ? "Connected via OAuth"
                : isVaultConnected
                  ? "Connected via Vault"
                  : isEnvOnly
                    ? "Connected via Env"
                    : isEndpointActive
                      ? "Active endpoint"
                      : "Not connected";
              return (
                <div
                  className={PROVIDER_CARD}
                  data-pi-provider-card={spec.id}
                  key={spec.id}
                >
                  <ProviderLogo
                    darkMark={spec.darkMark}
                    domain={spec.domain}
                    name={spec.displayName}
                    providerId={spec.id}
                    vendoredMarkId={spec.vendoredMarkId}
                  />

                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium text-[13.5px] text-foreground leading-[18px]">
                        {spec.displayName}
                      </span>
                      {isActive ? (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            isEnvOnly ? "bg-ring" : "bg-emerald-500",
                          )}
                          title={statusTitle}
                        />
                      ) : null}
                      <span className="sr-only">{statusTitle}</span>
                    </div>
                    <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
                      <p className="truncate text-[12px] text-muted-foreground leading-4">
                        {isOAuthConnected
                          ? piOAuth?.email
                            ? `OAuth · ${piOAuth.email}`
                            : "OAuth"
                          : spec.modelSummary}
                      </p>
                      {!isActive ? (
                        <span className={AUTH_BADGE}>
                          {canConfigureInUi
                            ? authModeBadgeLabel(spec.authModes, oauthEnabled)
                            : spec.authModes.includes("local")
                              ? "Local"
                              : "Via env"}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {canEdit ? (
                    <Button
                      aria-label={
                        isActive
                          ? `${actionText} for ${spec.displayName}`
                          : `${actionText} ${spec.displayName}`
                      }
                      className={cn(
                        "shrink-0",
                        isActive || !canConfigureInUi
                          ? FLAT_CONTROL_BUTTON
                          : FLAT_PRIMARY_BUTTON,
                      )}
                      onClick={() => onConnectPi(spec)}
                      size="xs"
                      type="button"
                      variant={
                        isActive || !canConfigureInUi ? "outline" : "default"
                      }
                    >
                      {actionText}
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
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
              className={cn("shrink-0", FLAT_PRIMARY_BUTTON)}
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
                className={cn("min-w-[120px]", FLAT_SELECT_TRIGGER)}
                id="media-voice-default"
                size="sm"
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
          className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-foreground/[0.08] bg-foreground/[0.03] px-3.5 py-2.5 dark:bg-white/[0.04]"
          role="status"
        >
          <p className="text-[12.5px] text-muted-foreground">
            {provider
              ? `${PROVIDER_REGISTRY[needsKeyProviderId].displayName} isn’t connected yet. Add an API key to enable image generation.`
              : "No image provider is connected yet. Add a Google Gemini, xAI, OpenAI, or Fal.ai key to enable image generation."}
          </p>
          {canEdit ? (
            <Button
              className={FLAT_PRIMARY_BUTTON}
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
              className={cn("min-w-0 sm:min-w-[180px]", FLAT_SELECT_TRIGGER)}
              id="media-image-provider"
              size="sm"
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
                className={cn(
                  "min-w-0 max-w-[170px] sm:min-w-[200px] sm:max-w-[260px]",
                  FLAT_SELECT_TRIGGER,
                )}
                id="media-image-model"
                size="sm"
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
              className="size-7 rounded-md p-0"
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
              className="size-7 rounded-md p-0"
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
          <Button
            className={FLAT_PRIMARY_BUTTON}
            disabled={!dirty || update.isPending}
            size="xs"
            type="submit"
          >
            {update.isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

function KeyStatusBanner({
  hasVaultKey,
  hasEnvKey,
  envVar,
}: {
  hasVaultKey: boolean;
  hasEnvKey: boolean;
  envVar?: string;
}) {
  if (!hasVaultKey && !hasEnvKey) return null;
  return (
    <div
      className="flex items-center gap-2 rounded-[10px] border border-border/70 bg-foreground/[0.03] px-3 py-2 text-[12.5px] text-muted-foreground dark:border-white/[0.08] dark:bg-white/[0.04]"
      data-slot="provider-key-status"
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-2 shrink-0 rounded-full",
          hasVaultKey ? "bg-emerald-500" : "bg-ring",
        )}
      />
      <span className="min-w-0 flex-1 text-foreground">
        {hasVaultKey ? (
          <>
            Saved in encrypted Vault
            {hasEnvKey && envVar ? (
              <span className="text-muted-foreground">
                {" "}
                · overrides{" "}
                <code className="font-mono text-[11.5px]">{envVar}</code>
              </span>
            ) : null}
          </>
        ) : (
          <>
            Active via server environment
            {envVar ? (
              <>
                {" "}
                (<code className="font-mono text-[11.5px]">{envVar}</code>)
              </>
            ) : null}
            <span className="text-muted-foreground">
              . Save a Vault key below to override.
            </span>
          </>
        )}
      </span>
    </div>
  );
}

function ProviderKeyDialog({
  provider,
  oauthContent,
  onClose,
}: {
  provider: MediaProviderStatus;
  /** Optional OAuth sign-in section (e.g. Sign in with Google for Gemini). */
  oauthContent?: ReactNode;
  onClose: () => void;
}) {
  const update = useMutation(updateMediaSettingsMutationOptions(queryClient));
  const remove = useMutation(deleteProviderKeyMutationOptions(queryClient));
  const [apiKey, setApiKey] = useState("");
  const [revealed, setRevealed] = useState(false);

  const hasVaultKey = provider.hasVaultKey ?? provider.source === "vault";
  const hasEnvKey = provider.hasEnvKey ?? provider.source === "env";
  const envVar = PROVIDER_REGISTRY[provider.id].envVars.apiKey?.[0];
  const isBusy = update.isPending || remove.isPending;
  const error = update.error ?? remove.error;

  const capabilitiesList = provider.capabilities
    .map((cap) => CAPABILITY_LABELS[cap])
    .join(", ");

  const handleSubmit = async () => {
    const trimmed = apiKey.trim();
    if (!trimmed || isBusy) return;
    if (remove.error) remove.reset();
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
      // Displayed via error alert.
    }
  };

  const handleRemove = async () => {
    if (!hasVaultKey || isBusy) return;
    if (update.error) update.reset();
    try {
      await remove.mutateAsync({ provider: provider.id });
      setApiKey("");
      setRevealed(false);
      onClose();
    } catch {
      // Displayed via error alert.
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
                {hasVaultKey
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
          {oauthContent ? (
            <>
              <div data-slot="provider-oauth-slot">{oauthContent}</div>
              <div className="flex items-center gap-3">
                <Separator className="flex-1" />
                <span className="text-[11.5px] text-muted-foreground">
                  or paste an API key
                </span>
                <Separator className="flex-1" />
              </div>
            </>
          ) : null}

          <KeyStatusBanner
            envVar={envVar}
            hasEnvKey={hasEnvKey}
            hasVaultKey={hasVaultKey}
          />

          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="provider-vault-api-key">
                {provider.displayName} API key
              </FieldLabel>
              <div className="relative flex items-center">
                <Input
                  aria-label={`${provider.displayName} API key`}
                  autoComplete="off"
                  autoFocus={!oauthContent}
                  className="pr-10 font-mono text-sm"
                  disabled={isBusy}
                  id="provider-vault-api-key"
                  onChange={(event) => {
                    if (update.error) update.reset();
                    if (remove.error) remove.reset();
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
                  className="absolute right-1.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:opacity-50"
                  disabled={isBusy}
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

          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error.message}
            </p>
          ) : null}
        </DialogBody>

        <DialogFooter className="mt-4">
          {hasVaultKey ? (
            <Button
              className={cn("mr-auto", FLAT_CONTROL_BUTTON)}
              disabled={isBusy}
              onClick={() => void handleRemove()}
              size="xs"
              type="button"
              variant="destructive"
            >
              {remove.isPending ? "Removing…" : "Remove key"}
            </Button>
          ) : null}
          <Button
            className={FLAT_CONTROL_BUTTON}
            disabled={isBusy}
            onClick={onClose}
            size="xs"
            type="button"
            variant="ghost"
          >
            Cancel
          </Button>
          <Button
            className={FLAT_PRIMARY_BUTTON}
            disabled={!apiKey.trim() || isBusy}
            size="xs"
            type="submit"
          >
            {update.isPending
              ? "Saving…"
              : hasVaultKey
                ? "Update key"
                : "Save to Vault"}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

/**
 * In-UI Vault API key setup dialog for every key-first Pi provider (OpenCode, OpenCode Go,
 * OpenRouter, Groq, DeepSeek, Mistral, Fireworks, Cerebras, Together, MiniMax, Moonshot,
 * Kimi Coding, Z.AI, Hugging Face, Vercel AI Gateway, Amazon Bedrock, Azure OpenAI, Xiaomi).
 *
 * Saves and removes keys write-only via `/api/providers/keys/:provider`, preserving server
 * environment fallback when no Vault key is saved.
 */
function PiProviderKeyDialog({
  provider,
  status,
  oauthContent,
  onClose,
}: {
  provider: PiProviderSpec;
  status?: PiProviderKeyStatus;
  oauthContent?: ReactNode;
  onClose: () => void;
}) {
  const save = useMutation(saveProviderKeyMutationOptions(queryClient));
  const remove = useMutation(deleteProviderKeyMutationOptions(queryClient));
  const [apiKey, setApiKey] = useState("");
  const [revealed, setRevealed] = useState(false);

  const hasVaultKey = Boolean(
    status?.hasVaultKey || status?.source === "vault",
  );
  const hasEnvKey = Boolean(status?.hasEnvKey || status?.source === "env");
  const envVar = status?.envVar || provider.envVar;
  const isBusy = save.isPending || remove.isPending;
  const error = save.error ?? remove.error;

  const handleSubmit = async () => {
    const trimmed = apiKey.trim();
    if (!trimmed || isBusy) return;
    if (remove.error) remove.reset();
    try {
      await save.mutateAsync({
        provider: provider.id,
        apiKey: trimmed,
      });
      setApiKey("");
      setRevealed(false);
      onClose();
    } catch {
      // Displayed via error alert.
    }
  };

  const handleRemove = async () => {
    if (!hasVaultKey || isBusy) return;
    if (save.error) save.reset();
    try {
      await remove.mutateAsync({ provider: provider.id });
      setApiKey("");
      setRevealed(false);
      onClose();
    } catch {
      // Displayed via error alert.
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
              darkMark={provider.darkMark}
              domain={provider.domain}
              name={provider.displayName}
              providerId={provider.id}
              vendoredMarkId={provider.vendoredMarkId}
            />
            <div className="min-w-0">
              <DialogTitle>
                {hasVaultKey
                  ? `Update ${provider.displayName} key`
                  : `Connect ${provider.displayName}`}
              </DialogTitle>
              <DialogDescription>{provider.modelSummary}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <DialogBody className="mt-4 flex flex-col gap-4">
          {oauthContent ? (
            <>
              <div data-slot="provider-oauth-slot">{oauthContent}</div>
              <div className="flex items-center gap-3">
                <Separator className="flex-1" />
                <span className="text-[11.5px] text-muted-foreground">
                  or paste an API key
                </span>
                <Separator className="flex-1" />
              </div>
            </>
          ) : null}

          <KeyStatusBanner
            envVar={envVar}
            hasEnvKey={hasEnvKey}
            hasVaultKey={hasVaultKey}
          />

          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="pi-provider-vault-api-key">
                {provider.displayName} API key
              </FieldLabel>
              <div className="relative flex items-center">
                <Input
                  aria-label={`${provider.displayName} API key`}
                  autoComplete="off"
                  autoFocus={!oauthContent}
                  className="pr-10 font-mono text-sm"
                  disabled={isBusy}
                  id="pi-provider-vault-api-key"
                  onChange={(event) => {
                    if (save.error) save.reset();
                    if (remove.error) remove.reset();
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
                  className="absolute right-1.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:opacity-50"
                  disabled={isBusy}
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
              {!hasVaultKey && !hasEnvKey && envVar ? (
                <p className="text-[12px] text-muted-foreground">
                  Or set{" "}
                  <code className="font-mono text-[11.5px] text-foreground/85">
                    {envVar}
                  </code>{" "}
                  in your server environment.
                </p>
              ) : null}
            </Field>
          </FieldGroup>

          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error.message}
            </p>
          ) : null}
        </DialogBody>

        <DialogFooter className="mt-4">
          {hasVaultKey ? (
            <Button
              className={cn("mr-auto", FLAT_CONTROL_BUTTON)}
              disabled={isBusy}
              onClick={() => void handleRemove()}
              size="xs"
              type="button"
              variant="destructive"
            >
              {remove.isPending ? "Removing…" : "Remove key"}
            </Button>
          ) : null}
          <Button
            className={FLAT_CONTROL_BUTTON}
            disabled={isBusy}
            onClick={onClose}
            size="xs"
            type="button"
            variant="ghost"
          >
            Cancel
          </Button>
          <Button
            className={FLAT_PRIMARY_BUTTON}
            disabled={!apiKey.trim() || isBusy}
            size="xs"
            type="submit"
          >
            {save.isPending
              ? "Saving…"
              : hasVaultKey
                ? "Update key"
                : "Save to Vault"}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

function PiProviderDialog({
  provider,
  inDesktop,
  oauthContent,
  onClose,
}: {
  provider: PiProviderSpec;
  inDesktop: boolean;
  oauthContent?: ReactNode;
  onClose: () => void;
}) {
  const connect = useMutation(connectAiMutationOptions(queryClient));
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? "");
  const [model, setModel] = useState(provider.defaultModel ?? "");
  const [apiKey, setApiKey] = useState("");
  const [revealed, setRevealed] = useState(false);

  const validUrl = isEndpointAddress(baseUrl) && !hasPlaceholderHost(baseUrl);
  const canSubmit =
    validUrl &&
    model.trim().length > 0 &&
    (!provider.requiresApiKey || apiKey.trim().length > 0) &&
    !connect.isPending;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    try {
      await connect.mutateAsync({
        desktop: inDesktop,
        input: {
          provider: "openai-compatible",
          login: "endpoint",
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        },
      });
      setApiKey("");
      setRevealed(false);
      onClose();
    } catch {
      // Displayed via connect.error alert.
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
              darkMark={provider.darkMark}
              domain={provider.domain}
              name={provider.displayName}
              providerId={provider.id}
              vendoredMarkId={provider.vendoredMarkId}
            />
            <div className="min-w-0">
              <DialogTitle>Switch to {provider.displayName}</DialogTitle>
              <DialogDescription>
                Replaces the workspace’s active AI connection for all Bots (
                {provider.modelSummary}).
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <DialogBody className="mt-4 flex flex-col gap-4">
          {oauthContent ? (
            <>
              <div data-slot="provider-oauth-slot">{oauthContent}</div>
              <div className="flex items-center gap-3">
                <Separator className="flex-1" />
                <span className="text-[11.5px] text-muted-foreground">
                  or configure an API key
                </span>
                <Separator className="flex-1" />
              </div>
            </>
          ) : null}

          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="pi-provider-api-key">
                {provider.displayName} API key
                {!provider.requiresApiKey ? " (optional)" : ""}
              </FieldLabel>
              <div className="relative flex items-center">
                <Input
                  aria-label={`${provider.displayName} API key`}
                  autoComplete="off"
                  autoFocus={provider.requiresApiKey && !oauthContent}
                  className="pr-10 font-mono text-sm"
                  disabled={connect.isPending}
                  id="pi-provider-api-key"
                  onChange={(event) => {
                    if (connect.error) connect.reset();
                    setApiKey(event.target.value);
                  }}
                  placeholder={
                    provider.requiresApiKey
                      ? `Paste your ${provider.displayName} API key`
                      : "Optional for local endpoints"
                  }
                  spellCheck={false}
                  type={revealed ? "text" : "password"}
                  value={apiKey}
                />
                <button
                  aria-label={revealed ? "Hide key" : "Show key"}
                  aria-pressed={revealed}
                  className="absolute right-1.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) disabled:opacity-50"
                  disabled={connect.isPending}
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
              {provider.keyUrl ? (
                <FieldDescription className="flex justify-end">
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
                </FieldDescription>
              ) : null}
            </Field>

            <Field>
              <FieldLabel htmlFor="pi-provider-base-url">
                Endpoint base URL
              </FieldLabel>
              <Input
                aria-label="Endpoint base URL"
                autoComplete="off"
                className="font-mono text-sm"
                disabled={connect.isPending}
                id="pi-provider-base-url"
                onChange={(event) => {
                  if (connect.error) connect.reset();
                  setBaseUrl(event.target.value);
                }}
                spellCheck={false}
                type="url"
                value={baseUrl}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="pi-provider-model">Default model</FieldLabel>
              <Input
                aria-label="Default model"
                autoComplete="off"
                className="font-mono text-sm"
                disabled={connect.isPending}
                id="pi-provider-model"
                onChange={(event) => {
                  if (connect.error) connect.reset();
                  setModel(event.target.value);
                }}
                spellCheck={false}
                type="text"
                value={model}
              />
            </Field>
          </FieldGroup>

          {connect.error ? (
            <p className="text-destructive text-sm" role="alert">
              {connect.error.message}
            </p>
          ) : null}
        </DialogBody>

        <DialogFooter className="mt-4">
          <Button
            className={FLAT_CONTROL_BUTTON}
            disabled={connect.isPending}
            onClick={onClose}
            size="xs"
            type="button"
            variant="ghost"
          >
            Cancel
          </Button>
          <Button
            className={FLAT_PRIMARY_BUTTON}
            disabled={!canSubmit}
            size="xs"
            type="submit"
          >
            {connect.isPending
              ? "Switching…"
              : `Switch to ${provider.displayName}`}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

/**
 * Honest setup guide dialog for Pi runtime providers when `PUT /ai-connection` is not editable
 * on this deployment or when the provider uses a native Pi transport (e.g. OpenCode, Bedrock,
 * GitHub Copilot, Azure OpenAI). Never submits a broken `501` request.
 */
function PiProviderSetupDialog({
  provider,
  oauthContent,
  onClose,
}: {
  provider: PiProviderSpec;
  oauthContent?: ReactNode;
  onClose: () => void;
}) {
  return (
    <DialogContent>
      <DialogHeader>
        <div className="flex items-center gap-3">
          <ProviderLogo
            darkMark={provider.darkMark}
            domain={provider.domain}
            name={provider.displayName}
            providerId={provider.id}
            vendoredMarkId={provider.vendoredMarkId}
          />
          <div className="min-w-0">
            <DialogTitle>{provider.displayName} setup</DialogTitle>
            <DialogDescription>{provider.modelSummary}</DialogDescription>
          </div>
        </div>
      </DialogHeader>

      <DialogBody className="mt-4 flex flex-col gap-3.5">
        {oauthContent ? (
          <div data-slot="provider-oauth-slot">{oauthContent}</div>
        ) : null}

        <div className="rounded-xl border border-border/60 bg-foreground/[0.03] p-3 text-[13px] text-muted-foreground dark:border-white/[0.08] dark:bg-white/[0.04]">
          <p className="text-foreground">
            Configured via server environment for the Pi runtime:
          </p>
          <code className="mt-2 block rounded-md bg-background/80 px-2.5 py-1.5 font-mono text-[12px] text-foreground">
            {provider.envVar}=...
          </code>
          {provider.baseUrl ? (
            <p className="mt-2 text-[12px] text-muted-foreground">
              Endpoint:{" "}
              <code className="font-mono text-foreground">
                {provider.baseUrl}
              </code>
            </p>
          ) : null}
        </div>

        {provider.keyUrl ? (
          <div className="flex justify-end">
            <a
              className="inline-flex items-center gap-1 font-medium text-[12.5px] text-foreground underline underline-offset-4 hover:opacity-80"
              href={provider.keyUrl}
              rel="noreferrer"
              target="_blank"
            >
              {provider.keyLabel ?? `Open ${provider.displayName}`}
              <IconExternalLink
                aria-hidden="true"
                className="size-3"
                stroke={1.75}
              />
            </a>
          </div>
        ) : null}
      </DialogBody>

      <DialogFooter className="mt-4">
        <Button
          className={FLAT_CONTROL_BUTTON}
          onClick={onClose}
          size="xs"
          type="button"
          variant="outline"
        >
          Done
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
