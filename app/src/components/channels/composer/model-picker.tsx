import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import {
  PI_KEY_PROVIDER_IDS,
  PI_KEY_PROVIDER_REGISTRY,
} from "@openbot/shared/provider-registry";
import {
  IconBrain,
  IconChevronDown,
  IconChevronRight,
  IconCube,
  IconSearch,
} from "@tabler/icons-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useRef,
} from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import { Shimmer } from "@/components/liquid";
import { ProviderLogo } from "@/components/settings/provider-logo";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
} from "@/components/ui/combobox";
import { InputGroupAddon } from "@/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { markFor } from "@/lib/marks";
import {
  effortLabel,
  type ModelPick,
  shownEffort,
  switchModel,
  thinks,
} from "@/lib/models/effort";
import type { ModelCatalogue, ModelOption } from "@/lib/models/queries";
import { cn } from "@/lib/utils";

/** The composer's message box around `inside`, if it is in one. */
function messageBox(inside: HTMLElement | null): HTMLElement | null {
  return (
    inside
      ?.closest('[data-slot="composer"]')
      ?.querySelector<HTMLElement>(
        '[data-slot="composer-input"] [role="textbox"]',
      ) ?? null
  );
}

/**
 * The composer's inline pills: quiet text on the toolbar until hovered or open, so they sit beside
 * the attach and send controls without becoming a second row of buttons.
 */
const PILL =
  "inline-flex h-7 min-w-0 shrink items-center gap-1.5 rounded-full px-2.5 font-medium text-[12px] text-muted-foreground outline-none transition-colors duration-150 ease-out select-none touch-manipulation [-webkit-tap-highlight-color:transparent] motion-reduce:transition-none [&_svg]:pointer-events-none [&_svg]:shrink-0";
/**
 * 28px to look at, 40px to touch: under 768px a pill gains an invisible band of touch above and
 * below, so the composer's row keeps its height and a thumb still lands. Not to the sides, where
 * it would overlap the pill next to it.
 */
const PILL_HIT =
  "relative max-md:after:absolute max-md:after:-inset-y-1.5 max-md:after:inset-x-0 max-md:after:content-['']";
const PILL_INTERACTIVE =
  "liquid-press cursor-pointer hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) data-[popup-open]:bg-foreground/[0.06] data-[popup-open]:text-foreground disabled:pointer-events-none disabled:opacity-50";

const MENU_ROW =
  "flex w-full cursor-pointer select-none touch-manipulation items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left outline-none transition-colors [-webkit-tap-highlight-color:transparent] hover:bg-foreground/[0.06] focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) data-[popup-open]:bg-foreground/[0.06] disabled:pointer-events-none disabled:opacity-50";

type ModelPickerLayout = "inline" | "menu";

type ModelPickerContextValue = {
  layout: ModelPickerLayout;
  onPicked?: () => void;
};

const ModelPickerLayoutContext = createContext<ModelPickerContextValue>({
  layout: "inline",
});

/** Renders any nested {@link ModelPicker} as stacked full-width menu rows (for the mobile `+` menu). */
export function ModelPickerMenuProvider({
  children,
  onPicked,
}: {
  children: ReactNode;
  onPicked?: () => void;
}) {
  const value = useMemo<ModelPickerContextValue>(
    () => ({ layout: "menu", onPicked }),
    [onPicked],
  );
  return (
    <ModelPickerLayoutContext.Provider value={value}>
      {children}
    </ModelPickerLayoutContext.Provider>
  );
}

/**
 * The word beside OpenBot's own model: quiet text at the row's end, in one style on every row, so
 * it reads on the highlighted row too. The row's own right padding keeps it clear of the check.
 */
function DefaultTag() {
  return (
    <span className="ml-auto shrink-0 pl-2 text-muted-foreground text-xs">
      Default
    </span>
  );
}

/**
 * A model's mark, or a plain model icon where its maker has none vendored (a gateway's own alias,
 * such as `fast`), so no row starts with an empty gap. The icon is the app's, never a stand-in
 * drawn for somebody's brand; see `shared/marks/README.md`.
 */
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

/**
 * The model a conversation's Bot answers on, and how hard it thinks, picked in the composer.
 *
 * TWO INLINE PILLS, each a quiet label that names what it holds: the model (its mark and name), and
 * beside it, for a model that thinks, the effort. A name of any length truncates inside its pill
 * rather than crowding the send and dictation controls.
 *
 * THE MODEL PILL opens a searchable list, because a provider's own list runs to dozens, newest
 * first as the server sends it, with OpenBot's own model marked. Picking closes it, as a menu closes,
 * and puts the person back in the message box: a popup that once stayed open after a pick caught the
 * next click, meant for the message box, on another model.
 *
 * THE EFFORT PILL opens a small segmented bar, weakest on the left, filled up to the effort in use.
 * Arrow keys step through it, and it stays open while they do, so the person can feel out the level;
 * Esc or a click outside closes it. The level marked as the model's default saves none, so the
 * default follows the model and the provider rather than being pinned.
 *
 * With one model and nothing to pick, the model shows as a quiet label that does nothing. While the
 * catalogue or the pick is still on its way (`loading`), a quiet placeholder of the pill's own size
 * holds its slot in the toolbar, so nothing shifts when it arrives; once they are in and there is
 * nothing to show (or the Bot takes no pick, and the caller says it is not loading), it renders
 * nothing.
 */
export function ModelPicker({
  catalogue,
  value,
  onChange,
  disabled,
  saving,
  loading = false,
  className,
}: {
  catalogue: ModelCatalogue | undefined;
  value: ModelPick | undefined;
  onChange: (pick: ModelPick) => void;
  disabled?: boolean;
  /** A pick is being saved: the picker shows it and holds still until the save settles. */
  saving?: boolean;
  /** The catalogue or the pick is still on its way: hold the pill's room with a placeholder. */
  loading?: boolean;
  className?: string;
}) {
  const { layout, onPicked } = useContext(ModelPickerLayoutContext);
  if (!catalogue || !value)
    return loading ? <ModelPickerPlaceholder className={className} /> : null;
  const selected =
    catalogue.models.find((model) => model.id === value.model) ??
    catalogue.models.find((model) => model.id === catalogue.default);
  if (!selected) return null;
  if (!catalogue.choosable || catalogue.models.length < 2) {
    if (layout === "menu") {
      return (
        <div
          className={cn(
            "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left",
            className,
          )}
          data-slot="composer-model"
          title={selected.label}
        >
          <ModelMark model={selected} />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-[11px] text-muted-foreground leading-tight">
              Model
            </span>
            <span className="truncate font-medium text-[13px] text-foreground leading-snug">
              {selected.label}
            </span>
          </div>
        </div>
      );
    }
    return (
      <span
        className={cn(PILL, "max-w-[140px] sm:max-w-[12rem]", className)}
        data-slot="composer-model"
        title={selected.label}
      >
        <ModelMark model={selected} />
        <span className="sr-only">Model: </span>
        <span className="min-w-0 truncate">{selected.label}</span>
      </span>
    );
  }
  const effort = value.model === selected.id ? value.effort : null;
  /*
   * While a pick saves, a new one waits for it rather than racing it to the server; the pills stay
   * as they are instead of dimming for the moment a save takes.
   */
  const pick = (next: ModelPick) => {
    if (!saving) onChange(next);
  };
  return (
    <div
      className={cn(
        layout === "menu"
          ? "flex w-full flex-col gap-0.5"
          : "flex min-w-0 items-center gap-0.5",
        className,
      )}
      data-slot="composer-model-controls"
    >
      <ModelPill
        catalogue={catalogue}
        disabled={disabled}
        effort={effort}
        layout={layout}
        onChange={pick}
        onPicked={onPicked}
        selected={selected}
      />
      {thinks(selected) ? (
        <EffortPill
          disabled={disabled}
          effort={effort}
          layout={layout}
          onChange={pick}
          onPicked={onPicked}
          selected={selected}
        />
      ) : null}
    </div>
  );
}

/** The model pill's room while it loads: the pill's height and a typical label's width. */
function ModelPickerPlaceholder({ className }: { className?: string }) {
  return (
    <Shimmer
      className={cn("inline-block", className)}
      data-slot="composer-model-placeholder"
      h={28}
      round
      w={124}
    />
  );
}

const PROVIDER_FALLBACK_LABELS: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  google: "Google Gemini",
  openai: "OpenAI",
  "openai-codex": "ChatGPT",
  "github-copilot": "GitHub Copilot",
  xai: "xAI",
  ollama: "Ollama",
  ...Object.fromEntries(
    PI_KEY_PROVIDER_IDS.map((id) => [
      id,
      PI_KEY_PROVIDER_REGISTRY[id].displayName,
    ]),
  ),
};

const PROVIDER_DOMAINS: Readonly<Record<string, string>> = {
  "github-copilot": "github.com",
  ollama: "ollama.com",
  ...Object.fromEntries(
    PI_KEY_PROVIDER_IDS.map((id) => [id, PI_KEY_PROVIDER_REGISTRY[id].domain]),
  ),
};

type ProviderModelGroup = {
  value: string;
  providerId: string;
  label: string;
  domain?: string;
  items: ModelOption[];
};

/**
 * Groups models by canonical provider with the active/default provider's section first,
 * followed by every other connected provider in the order supplied by the server.
 */
function groupModelsByProvider(
  catalogue: ModelCatalogue,
): ProviderModelGroup[] {
  const defaultOption = catalogue.models.find(
    (model) => model.id === catalogue.default,
  );
  const primaryProviderId = defaultOption?.provider ?? catalogue.provider;
  const byProvider = new Map<string, ProviderModelGroup>();

  for (const model of catalogue.models) {
    const providerId = model.provider ?? catalogue.provider;
    const existing = byProvider.get(providerId);
    if (existing) {
      existing.items.push(model);
      continue;
    }
    const label =
      model.providerLabel ?? PROVIDER_FALLBACK_LABELS[providerId] ?? providerId;
    const domain = PROVIDER_DOMAINS[providerId];
    byProvider.set(providerId, {
      value: providerId,
      providerId,
      label,
      ...(domain ? { domain } : {}),
      items: [model],
    });
  }

  const ordered: ProviderModelGroup[] = [];
  const primaryGroup = byProvider.get(primaryProviderId);
  if (primaryGroup) {
    ordered.push(primaryGroup);
  }
  for (const [key, group] of byProvider) {
    if (key !== primaryProviderId) ordered.push(group);
  }
  return ordered;
}

function ModelPill({
  catalogue,
  selected,
  effort,
  layout,
  onChange,
  onPicked,
  disabled,
}: {
  catalogue: ModelCatalogue;
  selected: ModelOption;
  effort: string | null;
  layout: ModelPickerLayout;
  onChange: (pick: ModelPick) => void;
  onPicked?: () => void;
  disabled?: boolean;
}) {
  const { contains } = ComboboxPrimitive.useFilter();
  const trigger = useRef<HTMLButtonElement>(null);
  /** A model was just picked: the close it asks for puts focus in the message box. */
  const picked = useRef(false);
  const groups = useMemo(() => groupModelsByProvider(catalogue), [catalogue]);

  return (
    <Combobox<ModelOption>
      disabled={disabled}
      filter={(model, typed) =>
        contains(model.label, typed) ||
        contains(model.id, typed) ||
        (model.providerLabel ? contains(model.providerLabel, typed) : false) ||
        (model.provider ? contains(model.provider, typed) : false)
      }
      isItemEqualToValue={(a, b) => a.id === b.id}
      items={groups}
      itemToStringLabel={(model) => model.label}
      onValueChange={(model) => {
        if (!model) return;
        picked.current = true;
        if (model.id !== selected.id)
          onChange(switchModel({ model: selected.id, effort }, model));
        if (layout === "menu") onPicked?.();
      }}
      value={selected}
    >
      <ComboboxPrimitive.Trigger
        aria-label={`Model: ${selected.label}`}
        className={
          layout === "menu"
            ? MENU_ROW
            : cn(
                PILL,
                PILL_INTERACTIVE,
                PILL_HIT,
                // A phone's row also holds attach, dictation and send: the pill gives way, not them.
                "max-w-[140px] sm:max-w-none",
              )
        }
        data-slot="composer-model"
        nativeButton
        ref={trigger}
        title={selected.label}
        type="button"
      >
        {layout === "menu" ? (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <ModelMark model={selected} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-[11px] text-muted-foreground leading-tight">
                  Model
                </span>
                <span className="truncate font-medium text-[13px] text-foreground leading-snug">
                  {selected.label}
                </span>
              </div>
            </div>
            <IconChevronRight
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
          </>
        ) : (
          <>
            <ModelMark model={selected} />
            <span className="min-w-0 truncate sm:max-w-[10rem]">
              {selected.label}
            </span>
            <IconChevronDown aria-hidden className="size-3 opacity-60" />
          </>
        )}
      </ComboboxPrimitive.Trigger>
      <ComboboxContent
        align="start"
        className="flex w-72 min-w-0 flex-col"
        // After a pick, the message box, where the person goes next; otherwise back to the trigger.
        finalFocus={() => {
          const toMessage = picked.current;
          picked.current = false;
          if (toMessage && layout === "menu") return false;
          return (toMessage && messageBox(trigger.current)) || true;
        }}
        side="top"
        sideOffset={8}
      >
        <ComboboxInput
          aria-label="Search models"
          placeholder="Search models"
          showTrigger={false}
        >
          <InputGroupAddon align="inline-start">
            <IconSearch aria-hidden className="size-3.5" />
          </InputGroupAddon>
        </ComboboxInput>
        <ComboboxEmpty>No models match.</ComboboxEmpty>
        <ComboboxList
          aria-label="Models"
          className="max-h-[min(22rem,calc(var(--available-height)-3.5rem))]"
        >
          {(group: ProviderModelGroup, index: number) => (
            <ComboboxGroup
              className={index > 0 ? "mt-1.5" : undefined}
              data-provider-section={group.providerId}
              items={group.items}
              key={group.value}
            >
              <ComboboxLabel
                className={cn(
                  "flex items-center gap-1.5 px-2 pb-1 font-medium text-[11px] text-muted-foreground",
                  index > 0 ? "pt-1.5" : "pt-1",
                )}
              >
                <ProviderLogo
                  className="size-3.5"
                  domain={group.domain}
                  name={group.label}
                  providerId={group.providerId}
                  size="sm"
                />
                <span className="truncate">{group.label}</span>
              </ComboboxLabel>
              <ComboboxCollection>
                {(model: ModelOption) => (
                  <ComboboxItem key={model.id} value={model}>
                    <ModelMark model={model} />
                    <span className="min-w-0 truncate">{model.label}</span>
                    {model.id === catalogue.default ? <DefaultTag /> : null}
                  </ComboboxItem>
                )}
              </ComboboxCollection>
            </ComboboxGroup>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

function EffortPill({
  selected,
  effort,
  layout,
  onChange,
  onPicked,
  disabled,
}: {
  selected: ModelOption;
  effort: string | null;
  layout: ModelPickerLayout;
  onChange: (pick: ModelPick) => void;
  onPicked?: () => void;
  disabled?: boolean;
}) {
  const levels = selected.efforts ?? [];
  /** The effort the model will run at, chosen or its own; null when nothing says which. */
  const running = shownEffort(selected, effort) ?? null;
  const index = running ? levels.indexOf(running) : -1;
  const label = running ? effortLabel(running) : "Default";
  const group = useRef<HTMLDivElement>(null);
  const picked = useRef(false);

  /** Saves a level; the model's own default saves none, so it follows the model. */
  const pick = (level: string | null) => {
    const next = level === selected.defaultEffort ? null : level;
    if (next !== effort) {
      onChange({ model: selected.id, effort: next });
    }
    if (layout === "menu") {
      picked.current = true;
      onPicked?.();
    }
  };

  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Thinking: ${label}`}
        className={
          layout === "menu"
            ? MENU_ROW
            : cn(
                PILL,
                PILL_INTERACTIVE,
                PILL_HIT,
                // On a phone the brain alone, in a round target of its own.
                "shrink-0 max-sm:w-7 max-sm:justify-center max-sm:px-0",
              )
        }
        data-slot="composer-effort"
        disabled={disabled}
        type="button"
      >
        {layout === "menu" ? (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <IconBrain
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-[11px] text-muted-foreground leading-tight">
                  Thinking
                </span>
                <span className="truncate font-medium text-[13px] text-foreground leading-snug">
                  {label}
                </span>
              </div>
            </div>
            <IconChevronRight
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
          </>
        ) : (
          <>
            <IconBrain aria-hidden className="size-3.5" />
            {/* On a phone the brain alone; the level is in its name and one tap away. */}
            <span className="hidden whitespace-nowrap sm:inline">{label}</span>
            <IconChevronDown
              aria-hidden
              className="hidden size-3 opacity-60 sm:block"
            />
          </>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-56 gap-2.5 rounded-[12px] p-2"
        finalFocus={() => {
          const wasPicked = picked.current;
          picked.current = false;
          return !(wasPicked && layout === "menu");
        }}
        // The level in use, as a radio group takes focus; the first when nothing says which.
        initialFocus={() =>
          group.current?.querySelector<HTMLElement>(
            '[role="radio"][aria-checked="true"]',
          ) ??
          group.current?.querySelector<HTMLElement>('[role="radio"]') ??
          true
        }
        side="top"
        sideOffset={8}
      >
        <div className="flex h-6 items-center justify-between gap-2 px-1">
          <PopoverTitle className="text-[13px]">Thinking</PopoverTitle>
          {selected.defaultEffort === undefined && effort !== null ? (
            // Nothing says which level is the model's default, so it gets its own way back to it.
            <Button
              className="text-muted-foreground"
              onClick={() => pick(null)}
              size="xs"
              variant="ghost"
            >
              Use default
            </Button>
          ) : (
            <span className="text-[12px] text-muted-foreground">{label}</span>
          )}
        </div>
        {/*
         * Base UI's radio group: one tab stop, arrows step through the levels and pick as they go,
         * and a screen reader hears "Thinking effort" with each level by name.
         */}
        <RadioGroup
          aria-label="Thinking effort"
          className="grid gap-1 px-1"
          onValueChange={(level) => pick(level as string)}
          ref={group}
          style={{
            gridTemplateColumns: `repeat(${levels.length}, minmax(0, 1fr))`,
          }}
          value={running ?? ""}
        >
          {levels.map((level, position) => (
            <Radio.Root
              aria-label={
                level === selected.defaultEffort
                  ? `${effortLabel(level)} (default)`
                  : effortLabel(level)
              }
              className="group flex h-6 cursor-default items-center rounded-[6px] outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
              key={level}
              title={effortLabel(level)}
              value={level}
            >
              <span
                className={cn(
                  "h-1.5 w-full rounded-full transition-colors duration-150 ease-out motion-reduce:transition-none",
                  index >= 0 && position <= index
                    ? "bg-foreground/75"
                    : "bg-foreground/10 group-hover:bg-foreground/20",
                )}
              />
            </Radio.Root>
          ))}
        </RadioGroup>
        <div
          aria-hidden
          className="flex justify-between px-1 text-[11px] text-muted-foreground"
        >
          <span>{effortLabel(levels[0] ?? "")}</span>
          <span>{effortLabel(levels.at(-1) ?? "")}</span>
        </div>
      </PopoverContent>
    </Popover>
  );
}
