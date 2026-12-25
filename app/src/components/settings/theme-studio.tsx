import {
  IconColorSwatch,
  IconCopy,
  IconDownload,
  IconEyeOff,
  IconPencil,
  IconPlus,
  IconTrash,
  IconUpload,
  IconWaveSine,
} from "@tabler/icons-react";
import {
  type ChangeEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";
import { GlassSwitch, SegmentedTabs, useConfirm } from "@/components/liquid";
import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogCancel,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { saveBackdrop } from "@/lib/settings/backdrop";
import {
  alpineDither,
  BUILT_IN_THEME_PACKS,
  DEFAULT_PREVIEW,
} from "@/lib/themes/built-in";
import {
  type BuilderBase,
  baseFromTokens,
  deriveTokenSet,
} from "@/lib/themes/derive";
import {
  BACKDROP_ENGINES,
  type BackdropEngine,
  type BotOSThemePack,
  parseThemePackJson,
  serializeThemePack,
  type ThemeTokenSet,
} from "@/lib/themes/schema";
import {
  deleteCustomPack,
  getThemePackState,
  MOTION_LEVELS,
  type MotionLevel,
  resolvePack,
  saveCustomPack,
  setActivePack,
  setCalmChatBackdrop,
  setMotionLevel,
  uniquePackId,
  useThemePackState,
} from "@/lib/themes/store";
import { cn } from "@/lib/utils";
import { useActiveSkin } from "@/skins/registry";

const ENGINE_LABELS: Record<BackdropEngine, string> = {
  none: "No backdrop",
  "alpine-dither": "Alpine dither",
  "sunset-peak": "Sunset peak",
  "amethyst-ridge": "Amethyst ridge",
  "koi-ascii": "Koi pond",
  "ocean-dither": "Ocean swell",
  "pixel-ridge": "Pixel ridge",
  "ios-frost": "iOS frost",
  dither: "Dither",
  "faulty-terminal": "Faulty terminal",
  "dark-veil": "Dark veil",
  ferrofluid: "Ferrofluid",
  "gradient-ascii": "Gradient ASCII",
  "ascii-wave": "ASCII wave",
  "ascii-rain": "ASCII drift",
  "tokyo-leds": "Tokyo LEDs",
};

const MOTION_OPTIONS = MOTION_LEVELS.map((value) => ({
  value,
  label: value === "off" ? "Off" : value === "subtle" ? "Subtle" : "Vivid",
})) satisfies ReadonlyArray<{ value: MotionLevel; label: string }>;

type DialogState =
  | { open: false }
  | {
      open: true;
      draft: BotOSThemePack;
      view: "builder" | "json";
      editingId: string | null;
      jsonText: string;
    };

/**
 * Settings → Appearance → Theme pack. A pack sets the palette for light and dark, the backdrop
 * behind the content panel, and the composer/Bot chrome. "Default" hands the colours back to the
 * standard palette or the classic skin chosen above.
 */
export function ThemePackPicker() {
  const { activePackId, customPacks, motionLevel, calmChatBackdrop } =
    useThemePackState();
  const { dark } = useTheme();
  const mode = dark ? "dark" : "light";
  const skin = useActiveSkin();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [editor, setEditor] = useState<DialogState>({ open: false });
  const active = resolvePack(activePackId, customPacks);

  const openCreate = () => {
    const base = active ?? alpineDither;
    setEditor({
      open: true,
      view: "builder",
      editingId: null,
      jsonText: "",
      draft: {
        ...base,
        id: "my-theme",
        name: "My theme",
        author: "Custom",
        description: "A custom Supabots theme.",
      },
    });
  };

  const openImport = () => {
    setEditor({
      open: true,
      view: "json",
      editingId: null,
      jsonText: "",
      draft: {
        ...alpineDither,
        id: "my-theme",
        name: "My theme",
        author: "Custom",
      },
    });
  };

  const openEdit = (pack: BotOSThemePack) => {
    setEditor({
      open: true,
      view: "builder",
      editingId: pack.id,
      jsonText: serializeThemePack(pack),
      draft: pack,
    });
  };

  const remove = async (pack: BotOSThemePack) => {
    const agreed = await confirm({
      title: `Delete “${pack.name}”?`,
      description: "Export it first if you might want it back.",
      confirmLabel: "Delete Theme",
      tone: "destructive",
    });
    if (agreed) deleteCustomPack(pack.id);
  };

  const chooseDefault = () => {
    setActivePack(null);
    // The old Backdrop picker lived here; clearing it keeps "Default" truly plain.
    saveBackdrop("none");
  };

  return (
    <>
      <Item className="min-h-10 py-2.5" size="sm">
        <ItemMedia className="size-5 bg-transparent text-muted-foreground">
          <IconColorSwatch className="size-4" stroke={1.75} />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Theme pack</ItemTitle>
        </ItemContent>
        {/* Two pills: on a phone they take their own line and may wrap, never clip. */}
        <ItemActions className="flex-wrap max-sm:basis-full max-sm:pl-8">
          <Button onClick={openCreate} size="sm" variant="outline">
            <IconPlus data-icon="inline-start" stroke={1.75} />
            Create
          </Button>
          <Button onClick={openImport} size="sm" variant="outline">
            <IconUpload data-icon="inline-start" stroke={1.75} />
            Import
          </Button>
        </ItemActions>
      </Item>
      <div
        aria-label="Theme pack"
        className="grid grid-cols-2 gap-2 px-3 pb-3 max-[360px]:grid-cols-1 sm:grid-cols-3"
        role="radiogroup"
      >
        <PackCard
          active={!active}
          name={skin.id === "openbot" ? "Default" : skin.name}
          onSelect={chooseDefault}
          preview={DEFAULT_PREVIEW[mode]}
        />
        {BUILT_IN_THEME_PACKS.map((pack) => (
          <PackCard
            active={active?.id === pack.id}
            engine={pack.backdrop.engine}
            key={pack.id}
            name={pack.name}
            onSelect={() => setActivePack(pack.id)}
            preview={pack.tokens[mode]}
          />
        ))}
        {customPacks.map((pack) => (
          <PackCard
            active={active?.id === pack.id}
            engine={pack.backdrop.engine}
            key={pack.id}
            name={pack.name}
            onDelete={() => void remove(pack)}
            onEdit={() => openEdit(pack)}
            onExport={() => downloadPack(pack)}
            onSelect={() => setActivePack(pack.id)}
            preview={pack.tokens[mode]}
          />
        ))}
      </div>
      <Separator />
      <Item className="min-h-10 py-2.5" size="sm">
        <ItemMedia className="size-5 bg-transparent text-muted-foreground">
          <IconWaveSine className="size-4" stroke={1.75} />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Backdrop motion</ItemTitle>
        </ItemContent>
        <ItemActions className="max-sm:basis-full max-sm:pl-8">
          <SegmentedTabs
            aria-label="Backdrop motion"
            onValueChange={setMotionLevel}
            options={MOTION_OPTIONS}
            value={motionLevel}
          />
        </ItemActions>
      </Item>
      <Separator />
      <Item className="min-h-10 py-2.5" size="sm">
        <ItemMedia className="size-5 bg-transparent text-muted-foreground">
          <IconEyeOff className="size-4" stroke={1.75} />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Calm chat backdrop</ItemTitle>
          <ItemDescription>Hide wallpaper inside chats.</ItemDescription>
        </ItemContent>
        <ItemActions>
          <GlassSwitch
            aria-label="Calm chat backdrop"
            checked={calmChatBackdrop}
            onCheckedChange={setCalmChatBackdrop}
          />
        </ItemActions>
      </Item>
      {editor.open ? (
        <ThemePackDialog
          initial={editor}
          onClose={() => setEditor({ open: false })}
        />
      ) : null}
      {confirmDialog}
    </>
  );
}

/* ── Cards ─────────────────────────────────────────────────────────────────────────────────────── */

type Preview = Pick<
  ThemeTokenSet,
  "background" | "sidebar" | "ring" | "foreground"
>;

function PackCard({
  name,
  preview,
  engine,
  active,
  onSelect,
  onEdit,
  onExport,
  onDelete,
}: {
  name: string;
  preview: Preview;
  engine?: BackdropEngine;
  active: boolean;
  onSelect: () => void;
  onEdit?: () => void;
  onExport?: () => void;
  onDelete?: () => void;
}) {
  const custom = Boolean(onEdit || onExport || onDelete);
  return (
    <div className="group/pack relative min-w-0">
      {/* biome-ignore lint/a11y/useSemanticElements: a card-sized radio, as the segmented control's buttons are. */}
      <button
        aria-checked={active}
        className={cn(
          "flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-[12px] border border-border bg-card/[0.97] p-1.5 text-left shadow-xs outline-none transition-[background-color,box-shadow,border-color] duration-150 hover:bg-[color-mix(in_oklab,var(--card)_94%,var(--foreground))] focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
          active && "border-ring/60 ring-2 ring-ring",
        )}
        onClick={onSelect}
        role="radio"
        type="button"
      >
        <Swatch engine={engine} preview={preview} />
        <span className="flex min-w-0 items-center justify-between gap-1 px-1 pb-0.5">
          <span className="truncate font-medium text-[12.5px] text-foreground leading-4">
            {name}
          </span>
          {active ? (
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full"
              style={{ background: preview.ring }}
            />
          ) : null}
        </span>
      </button>
      {custom ? (
        <div className="absolute top-2 right-2 flex gap-0.5 rounded-full border border-border bg-card/[0.97] p-0.5 opacity-0 shadow-xs transition-opacity duration-150 focus-within:opacity-100 group-hover/pack:opacity-100 [@media(hover:none)]:opacity-100">
          <Button
            aria-label={`Edit ${name}`}
            onClick={onEdit}
            size="icon-xs"
            variant="ghost"
          >
            <IconPencil stroke={1.75} />
          </Button>
          <Button
            aria-label={`Export ${name}`}
            onClick={onExport}
            size="icon-xs"
            variant="ghost"
          >
            <IconDownload stroke={1.75} />
          </Button>
          <Button
            aria-label={`Delete ${name}`}
            className="text-destructive"
            onClick={onDelete}
            size="icon-xs"
            variant="ghost"
          >
            <IconTrash stroke={1.75} />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Compact visual preview of the theme palette and generative landscape/backdrop art. */
function Swatch({
  preview,
  engine,
}: {
  preview: Preview;
  engine?: BackdropEngine;
}) {
  return (
    <span
      aria-hidden
      className="relative flex h-12 overflow-hidden rounded-[8px] border border-border"
      style={{ background: preview.background }}
    >
      <SwatchBackdropArt engine={engine} preview={preview} />
      <span
        className="relative z-10 flex w-[28%] flex-col gap-1 border-r border-border/60 p-1.5"
        style={{ background: preview.sidebar }}
      >
        <span
          className="h-1 w-full rounded-full opacity-35"
          style={{ background: preview.foreground }}
        />
        <span
          className="h-1 w-3/4 rounded-full opacity-20"
          style={{ background: preview.foreground }}
        />
        <span
          className="h-1 w-4/5 rounded-full opacity-20"
          style={{ background: preview.foreground }}
        />
      </span>
      <span className="relative z-10 flex flex-1 flex-col justify-center gap-1 px-2">
        <span
          className="h-1 w-3/5 rounded-full opacity-45"
          style={{ background: preview.foreground }}
        />
        <span
          className="h-1 w-2/5 rounded-full opacity-25"
          style={{ background: preview.foreground }}
        />
      </span>
      <span
        className="absolute top-1.5 right-1.5 z-10 size-2 rounded-full"
        style={{ background: preview.ring }}
      />
    </span>
  );
}

/** Mini generative art thumbnail matched to each theme pack's backdrop engine. */
function SwatchBackdropArt({
  preview,
  engine,
}: {
  preview: Preview;
  engine?: BackdropEngine;
}) {
  if (engine === "alpine-dither") {
    return (
      <svg
        className="pointer-events-none absolute inset-0 size-full opacity-40"
        preserveAspectRatio="none"
        viewBox="0 0 120 48"
      >
        <title>Alpine dither preview</title>
        <path
          d="M0 48 L22 24 L40 34 L68 12 L94 30 L120 18 L120 48 Z"
          fill={preview.ring}
        />
        <path
          d="M0 48 L34 32 L58 38 L86 22 L120 36 L120 48 Z"
          fill={preview.foreground}
          fillOpacity="0.45"
        />
      </svg>
    );
  }

  if (engine === "sunset-peak") {
    return (
      <>
        <span
          className="pointer-events-none absolute inset-0 opacity-45"
          style={{
            background: `linear-gradient(180deg, transparent 0%, color-mix(in srgb, ${preview.ring} 75%, transparent) 62%, transparent 100%)`,
          }}
        />
        <svg
          className="pointer-events-none absolute inset-0 size-full opacity-55"
          preserveAspectRatio="none"
          viewBox="0 0 120 48"
        >
          <title>Sunset peak preview</title>
          <circle cx="76" cy="20" fill={preview.ring} fillOpacity="0.7" r="9" />
          <path
            d="M0 48 L30 28 L52 34 L76 14 L100 32 L120 24 L120 48 Z"
            fill="#4338ca"
            fillOpacity="0.78"
          />
          <path
            d="M76 14 L58 36 L76 34 Z"
            fill={preview.ring}
            fillOpacity="0.55"
          />
        </svg>
      </>
    );
  }

  if (engine === "amethyst-ridge") {
    return (
      <>
        <span
          className="pointer-events-none absolute inset-0 opacity-40"
          style={{
            background: `radial-gradient(65% 50% at 72% 18%, ${preview.ring}, transparent 72%)`,
          }}
        />
        <svg
          className="pointer-events-none absolute inset-0 size-full opacity-45"
          preserveAspectRatio="none"
          viewBox="0 0 120 48"
        >
          <title>Amethyst ridge preview</title>
          <path
            d="M28 12 Q62 4 98 15"
            fill="none"
            stroke={preview.ring}
            strokeLinecap="round"
            strokeOpacity="0.7"
            strokeWidth="3"
          />
          <path
            d="M0 48 L26 28 L50 35 L74 15 L98 31 L120 22 L120 48 Z"
            fill={preview.ring}
            fillOpacity="0.72"
          />
          <path
            d="M0 48 L42 36 L68 24 L104 40 L120 34 L120 48 Z"
            fill={preview.foreground}
            fillOpacity="0.32"
          />
        </svg>
      </>
    );
  }

  if (engine === "koi-ascii") {
    return (
      <svg
        className="pointer-events-none absolute inset-0 size-full opacity-55"
        preserveAspectRatio="none"
        viewBox="0 0 120 48"
      >
        <title>Koi pond preview</title>
        <circle
          cx="88"
          cy="18"
          fill="none"
          r="9"
          stroke={preview.ring}
          strokeDasharray="2 2"
          strokeOpacity="0.55"
          strokeWidth="1.2"
        />
        <circle
          cx="88"
          cy="18"
          fill="none"
          r="15"
          stroke={preview.ring}
          strokeDasharray="2 3"
          strokeOpacity="0.3"
          strokeWidth="1"
        />
        <path
          d="M52 34 Q64 26 76 31 Q82 33 86 30"
          fill="none"
          stroke="#fb7185"
          strokeLinecap="round"
          strokeWidth="2.8"
        />
        <path
          d="M72 18 Q80 14 88 18"
          fill="none"
          stroke="#fbbf24"
          strokeLinecap="round"
          strokeWidth="2.2"
        />
      </svg>
    );
  }

  if (engine === "ocean-dither") {
    return (
      <svg
        className="pointer-events-none absolute inset-0 size-full opacity-50"
        preserveAspectRatio="none"
        viewBox="0 0 120 48"
      >
        <title>Ocean swell preview</title>
        <path
          d="M0 24 Q20 18 40 24 T80 24 T120 24 L120 48 L0 48 Z"
          fill={preview.ring}
          fillOpacity="0.4"
        />
        <path
          d="M0 31 Q22 25 44 31 T88 31 T120 31 L120 48 L0 48 Z"
          fill={preview.ring}
          fillOpacity="0.65"
        />
        <path
          d="M0 38 Q18 33 36 38 T72 38 T108 38 T120 38 L120 48 L0 48 Z"
          fill={preview.foreground}
          fillOpacity="0.35"
        />
      </svg>
    );
  }

  if (engine === "pixel-ridge") {
    return (
      <svg
        className="pointer-events-none absolute inset-0 size-full opacity-50"
        preserveAspectRatio="none"
        shapeRendering="crispEdges"
        viewBox="0 0 120 48"
      >
        <title>Pixel ridge preview</title>
        <rect
          fill={preview.foreground}
          height="2"
          opacity="0.6"
          width="2"
          x="48"
          y="9"
        />
        <rect
          fill={preview.ring}
          height="2"
          opacity="0.75"
          width="2"
          x="78"
          y="7"
        />
        <rect
          fill={preview.foreground}
          height="2"
          opacity="0.5"
          width="2"
          x="102"
          y="13"
        />
        <path
          d="M0 48 V36 H20 V30 H32 V24 H44 V30 H60 V22 H72 V16 H84 V22 H96 V28 H120 V48 Z"
          fill={preview.ring}
          fillOpacity="0.6"
        />
        <path
          d="M0 48 V40 H36 V34 H56 V40 H88 V32 H108 V38 H120 V48 Z"
          fill={preview.foreground}
          fillOpacity="0.4"
        />
      </svg>
    );
  }

  if (engine === "ios-frost") {
    return (
      <span
        className="pointer-events-none absolute inset-0 opacity-45"
        style={{
          background: `radial-gradient(60% 70% at 38% 28%, ${preview.ring}, transparent 70%), radial-gradient(55% 65% at 86% 74%, color-mix(in srgb, ${preview.ring} 55%, ${preview.foreground}), transparent 72%)`,
        }}
      />
    );
  }

  if (engine === "dither") {
    return (
      <span
        className="pointer-events-none absolute inset-0 opacity-25"
        style={{
          backgroundImage: `radial-gradient(${preview.ring} 1px, transparent 1px)`,
          backgroundSize: "5px 5px",
        }}
      />
    );
  }

  if (engine === "tokyo-leds") {
    return (
      <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-end gap-1 px-2 opacity-35">
        <span
          className="h-4 w-2 rounded-t-[1px]"
          style={{ background: preview.ring }}
        />
        <span
          className="h-7 w-2.5 rounded-t-[1px]"
          style={{ background: preview.foreground }}
        />
        <span
          className="h-5 w-2 rounded-t-[1px]"
          style={{ background: preview.ring }}
        />
      </span>
    );
  }

  return null;
}

/* ── Create / edit / import dialog ─────────────────────────────────────────────────────────────── */

type OpenDialog = Extract<DialogState, { open: true }>;

function ThemePackDialog({
  initial,
  onClose,
}: {
  initial: OpenDialog;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial.draft);
  const [view, setView] = useState(initial.view);
  const [jsonText, setJsonText] = useState(
    initial.jsonText ||
      (initial.view === "json" ? "" : serializeThemePack(initial.draft)),
  );
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const ids = useId();
  const editing = initial.editingId !== null;

  const switchView = (next: "builder" | "json") => {
    if (next === view) return;
    if (next === "json") {
      setJsonText(serializeThemePack(draft));
      setError(null);
      setView("json");
      return;
    }
    // Back to the builder: what was typed must parse, or the builder would show stale values.
    if (jsonText.trim()) {
      const parsed = parseThemePackJson(jsonText);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      setDraft(parsed.pack);
    }
    setError(null);
    setView("builder");
  };

  const patch = (next: Partial<BotOSThemePack>) =>
    setDraft((d) => ({ ...d, ...next }));

  const patchBackdrop = (next: Partial<BotOSThemePack["backdrop"]>) =>
    setDraft((d) => ({ ...d, backdrop: { ...d.backdrop, ...next } }));

  const setBase = (
    mode: "light" | "dark",
    key: keyof BuilderBase,
    value: string,
  ) =>
    setDraft((d) => {
      const base = { ...baseFromTokens(d.tokens[mode]), [key]: value };
      return {
        ...d,
        tokens: { ...d.tokens, [mode]: deriveTokenSet(base, mode) },
      };
    });

  const save = () => {
    let pack = draft;
    if (view === "json") {
      const parsed = parseThemePackJson(jsonText);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      pack = parsed.pack;
    }
    const { customPacks } = getThemePackState();
    const wanted =
      editing && view === "builder" ? (initial.editingId ?? pack.id) : pack.id;
    const id = uniquePackId(
      view === "builder" && !editing ? pack.name : wanted,
      customPacks,
      initial.editingId ?? undefined,
    );
    try {
      const saved = saveCustomPack({ ...pack, id });
      if (initial.editingId && initial.editingId !== saved.id) {
        deleteCustomPack(initial.editingId);
      }
      setActivePack(saved.id);
      onClose();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Couldn't save that theme.",
      );
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(jsonText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError(
        "Couldn't reach the clipboard. Select the text and copy it instead.",
      );
    }
  };

  const loadFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 32_000) {
      setError("That file is too large to be a theme pack.");
      return;
    }
    const text = await file.text();
    setJsonText(text);
    const parsed = parseThemePackJson(text);
    setError(parsed.ok ? null : parsed.error);
  };

  const title = editing
    ? `Edit “${initial.draft.name}”`
    : initial.view === "json"
      ? "Import theme"
      : "Create theme";

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Share or back up custom Supabots themes as JSON.
          </DialogDescription>
        </DialogHeader>
        <SegmentedTabs
          aria-label="Editor view"
          className="self-start"
          onValueChange={switchView}
          options={[
            { value: "builder", label: "Visual builder" },
            { value: "json", label: "JSON" },
          ]}
          value={view}
        />
        <DialogBody>
          {view === "builder" ? (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-2">
                <MiniPreview label="Dark" tokens={draft.tokens.dark} />
                <MiniPreview label="Light" tokens={draft.tokens.light} />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field id={`${ids}-name`} label="Name">
                  <Input
                    id={`${ids}-name`}
                    maxLength={40}
                    onChange={(e) => patch({ name: e.target.value })}
                    value={draft.name}
                  />
                </Field>
                <Field id={`${ids}-engine`} label="Backdrop">
                  <Select
                    onValueChange={(value) => {
                      const engine = BACKDROP_ENGINES.find((e) => e === value);
                      if (engine) patchBackdrop({ engine });
                    }}
                    value={draft.backdrop.engine}
                  >
                    <SelectTrigger
                      aria-label="Backdrop"
                      className="w-full"
                      id={`${ids}-engine`}
                      variant="pill"
                    >
                      <SelectValue>
                        {ENGINE_LABELS[draft.backdrop.engine]}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger={false}>
                      {BACKDROP_ENGINES.map((engine) => (
                        <SelectItem key={engine} value={engine}>
                          {ENGINE_LABELS[engine]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              <Field id={`${ids}-description`} label="Description">
                <Input
                  id={`${ids}-description`}
                  maxLength={120}
                  onChange={(e) => patch({ description: e.target.value })}
                  value={draft.description}
                />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <RangeField
                  id={`${ids}-intensity`}
                  label="Intensity"
                  max={1}
                  min={0}
                  onChange={(intensity) => patchBackdrop({ intensity })}
                  step={0.05}
                  value={draft.backdrop.intensity}
                />
                <RangeField
                  id={`${ids}-speed`}
                  label="Speed"
                  max={2}
                  min={0.1}
                  onChange={(speed) => patchBackdrop({ speed })}
                  step={0.05}
                  value={draft.backdrop.speed}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {(["dark", "light"] as const).map((mode) => {
                  const base = baseFromTokens(draft.tokens[mode]);
                  return (
                    <fieldset
                      className="flex flex-col gap-2 rounded-[12px] border border-border p-3"
                      key={mode}
                    >
                      <legend className="px-1 font-medium text-[12px] text-muted-foreground">
                        {mode === "dark" ? "Dark mode" : "Light mode"}
                      </legend>
                      <ColorField
                        label="Canvas"
                        onChange={(v) => setBase(mode, "canvas", v)}
                        value={base.canvas}
                      />
                      <ColorField
                        label="Sidebar"
                        onChange={(v) => setBase(mode, "sidebar", v)}
                        value={base.sidebar}
                      />
                      <ColorField
                        label="Accent"
                        onChange={(v) => setBase(mode, "accent", v)}
                        value={base.accent}
                      />
                    </fieldset>
                  );
                })}
              </div>
              <p className="text-[12px] text-muted-foreground text-pretty">
                Text and button colors are derived to keep at least 4.5:1
                contrast. Fine-tune any token in the JSON view.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <Textarea
                aria-label="Theme pack JSON"
                className="max-h-[40svh] min-h-64 font-mono text-[12px] leading-snug [field-sizing:fixed]"
                onChange={(e) => {
                  setJsonText(e.target.value);
                  setError(null);
                }}
                placeholder='{ "$schema": "botos-theme/v1", … }'
                spellCheck={false}
                value={jsonText}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={!jsonText.trim()}
                  onClick={() => void copy()}
                  size="sm"
                  variant="outline"
                >
                  <IconCopy data-icon="inline-start" />
                  {copied ? "Copied" : "Copy"}
                </Button>
                <Button
                  onClick={() => fileRef.current?.click()}
                  size="sm"
                  variant="outline"
                >
                  <IconUpload data-icon="inline-start" />
                  Open .json file
                </Button>
                <Button
                  disabled={!jsonText.trim()}
                  onClick={() => {
                    const parsed = parseThemePackJson(jsonText);
                    if (parsed.ok) downloadPack(parsed.pack);
                    else setError(parsed.error);
                  }}
                  size="sm"
                  variant="outline"
                >
                  <IconDownload data-icon="inline-start" />
                  Export
                </Button>
                <input
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(e) => void loadFile(e)}
                  ref={fileRef}
                  type="file"
                />
              </div>
            </div>
          )}
          {error ? (
            <p className="text-[13px] text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <DialogCancel />
          <Button onClick={save}>{editing ? "Save" : "Save and apply"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  id,
  label,
  children,
}: {
  id: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label
        className="font-medium text-[12px] text-muted-foreground"
        htmlFor={id}
      >
        {label}
      </label>
      {children}
    </div>
  );
}

function RangeField({
  id,
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-baseline justify-between">
        <label
          className="font-medium text-[12px] text-muted-foreground"
          htmlFor={id}
        >
          {label}
        </label>
        <span className="text-[12px] text-muted-foreground tabular-nums">
          {value.toFixed(2)}
        </span>
      </div>
      <input
        className="h-5 w-full cursor-pointer accent-primary"
        id={id}
        max={max}
        min={min}
        onChange={(e) => onChange(Number(e.target.value))}
        step={step}
        type="range"
        value={value}
      />
    </div>
  );
}

function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-2">
      <label className="text-[13px] text-foreground" htmlFor={id}>
        {label}
      </label>
      <span className="flex items-center gap-2">
        <span className="font-mono text-[12px] text-muted-foreground uppercase tabular-nums">
          {value}
        </span>
        <input
          className="size-7 cursor-pointer appearance-none overflow-hidden rounded-full border border-border bg-transparent p-0 [&::-moz-color-swatch]:rounded-full [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border-0"
          id={id}
          onChange={(e) => onChange(e.target.value)}
          type="color"
          value={value}
        />
      </span>
    </div>
  );
}

/** A tiny mock of BotOS in the draft's tokens: sidebar rows, a user pill, a reply, the primary. */
function MiniPreview({
  tokens,
  label,
}: {
  tokens: ThemeTokenSet;
  label: string;
}) {
  return (
    <div
      aria-label={`${label} preview`}
      className="flex h-28 overflow-hidden rounded-[12px] border border-border"
      role="img"
      style={{ background: tokens.background, color: tokens.foreground }}
    >
      <div
        className="flex w-[30%] flex-col gap-1 p-1.5"
        style={{
          background: tokens.sidebar,
          borderRight: `1px solid ${tokens.border}`,
        }}
      >
        <span
          className="rounded-[6px] px-1.5 py-1 text-[10px] leading-none"
          style={{ background: tokens.sidebarAccent }}
        >
          Atlas
        </span>
        <span
          className="px-1.5 py-1 text-[10px] leading-none"
          style={{ color: tokens.mutedForeground }}
        >
          Nova
        </span>
        <span
          className="px-1.5 py-1 text-[10px] leading-none"
          style={{ color: tokens.mutedForeground }}
        >
          Echo
        </span>
      </div>
      <div className="flex flex-1 flex-col justify-between gap-1 p-2">
        <span className="font-medium text-[10px]">{label}</span>
        <span
          className="self-end rounded-full px-2 py-0.5 text-[10px]"
          style={{ background: tokens.card }}
        >
          Draft the plan
        </span>
        <span
          className="text-[10px] leading-tight"
          style={{ color: tokens.mutedForeground }}
        >
          Here's a first pass.
        </span>
        <span
          className="self-start rounded-full px-2 py-0.5 font-medium text-[10px]"
          style={{
            background: tokens.primary,
            color: tokens.primaryForeground,
          }}
        >
          Approve
        </span>
      </div>
    </div>
  );
}

function downloadPack(pack: BotOSThemePack) {
  const blob = new Blob([serializeThemePack(pack)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${pack.id}.botos-theme.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
