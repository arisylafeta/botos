import { IconDice5 } from "@tabler/icons-react";
import { type ReactNode, useState } from "react";
import { BotAvatar } from "supabots-avatars";
import { GlassIconButton, SegmentedTabs } from "@/components/liquid";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";
import { cn } from "@/lib/utils";

/** Fourteen shapes, drawn as a 7×2 grid: the six originals first, then the newer silhouettes. */
const SHAPES: ReadonlyArray<{ id: BotAvatarDesign["shape"]; label: string }> = [
  { id: "squircle", label: "Squircle" },
  { id: "dome", label: "Dome" },
  { id: "hexagon", label: "Hexagon" },
  { id: "diamond", label: "Diamond" },
  { id: "cloud", label: "Cloud" },
  { id: "circle", label: "Circle" },
  { id: "galet", label: "Pebble" },
  { id: "triangle", label: "Triangle" },
  { id: "goutte", label: "Droplet" },
  { id: "capsule", label: "Pill" },
  { id: "star", label: "Star" },
  { id: "clover", label: "Clover" },
  { id: "x-mark", label: "X" },
  { id: "candle", label: "Candle" },
];

const COLORS: ReadonlyArray<{
  id: BotAvatarDesign["color"];
  label: string;
  hex: string;
}> = [
  { id: "cream", label: "Cream", hex: "#FAF6EA" },
  { id: "mint", label: "Mint", hex: "#A8F0D1" },
  { id: "apricot", label: "Apricot", hex: "#FFC9A3" },
  { id: "lilac", label: "Lilac", hex: "#D7C2FF" },
  { id: "sky", label: "Sky", hex: "#B4C8FF" },
  { id: "butter", label: "Butter", hex: "#FFE89E" },
  { id: "coral", label: "Coral", hex: "#FFAD99" },
  { id: "ink", label: "Ink", hex: "#181A24" },
  { id: "bull", label: "Bull", hex: "#22C55E" },
  { id: "bear", label: "Bear", hex: "#EF4444" },
  { id: "cobalt", label: "Cobalt", hex: "#3B82F6" },
  { id: "amber", label: "Amber", hex: "#F59E0B" },
  { id: "magenta", label: "Magenta", hex: "#EC4899" },
  { id: "violet", label: "Violet", hex: "#8B5CF6" },
  { id: "teal", label: "Teal", hex: "#14B8A6" },
  { id: "slate", label: "Slate", hex: "#475569" },
];

const FINISHES: ReadonlyArray<{
  id: BotAvatarDesign["finish"];
  label: string;
}> = [
  { id: "matte-3d", label: "3D" },
  { id: "flat", label: "Flat" },
];

const EYEWEAR: ReadonlyArray<{
  id: BotAvatarDesign["eyewear"];
  label: string;
}> = [
  { id: "none", label: "None" },
  { id: "shades", label: "Shades" },
  { id: "round-glasses", label: "Round" },
  { id: "square-glasses", label: "Square" },
  { id: "visor", label: "Visor" },
  { id: "dollar-glasses", label: "Dollar" },
];

const TOPPERS: ReadonlyArray<{
  id: BotAvatarDesign["topper"];
  label: string;
}> = [
  { id: "none", label: "None" },
  { id: "beanie", label: "Beanie" },
  { id: "crown", label: "Crown" },
  { id: "halo", label: "Halo" },
  { id: "sprout", label: "Sprout" },
  { id: "headphones", label: "Phones" },
  { id: "tuft", label: "Tuft" },
  { id: "antenna", label: "Antenna" },
];

type Tab = "character" | "style";

const TABS = [
  { value: "character", label: "Character" },
  { value: "style", label: "Style" },
] as const;

/** Focus ring + reduced-motion guard shared by every choice in the picker. */
const CHOICE =
  "group/tile relative cursor-pointer select-none outline-none transition-[background-color,box-shadow] duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) motion-reduce:transition-none";
/** Chosen: a soft tonal halo with a hairline ring that holds its edge in light and dark. */
const CHOICE_ACTIVE =
  "bg-foreground/[0.07] shadow-[inset_0_0_0_1.5px_color-mix(in_oklch,var(--foreground)_26%,transparent)] dark:bg-white/[0.08] dark:shadow-[inset_0_0_0_1.5px_rgb(255_255_255/0.28)]";
/** At rest there is no tile at all, only a faint wash on hover. */
const CHOICE_IDLE = "hover:bg-foreground/[0.04] dark:hover:bg-white/[0.05]";
/** The bot inside a choice lifts on hover and gives on press; reduced motion holds it still. */
const LIFT =
  "pointer-events-none grid place-items-center transition-transform duration-150 ease-out group-hover/tile:scale-[1.08] group-active/tile:scale-[0.95] motion-reduce:transition-none motion-reduce:group-hover/tile:scale-100 motion-reduce:group-active/tile:scale-100";

function pickRandom<T>(items: ReadonlyArray<{ id: T }>): T {
  return items[Math.floor(Math.random() * items.length)].id;
}

/**
 * The bot avatar picker. One header line (title slot, `Character | Style`, dice), then the
 * choices drawn as the bot itself, so every option previews what picking it would look like.
 *
 * `title` lets a popover caller pass its own `<PopoverTitle>` so the dialog stays named without
 * a second heading row. Only the active panel renders, so `Character` stays compact instead of
 * stretching to the taller `Style` panel.
 */
export function BotAvatarDesigner({
  value,
  onChange,
  title,
}: {
  value: BotAvatarDesign;
  onChange: (next: BotAvatarDesign) => void;
  title?: ReactNode;
}) {
  const theme = useGlassTheme();
  const [tab, setTab] = useState<Tab>("character");

  const handleRandomize = () => {
    let next: BotAvatarDesign = {
      shape: pickRandom(SHAPES),
      color: pickRandom(COLORS),
      finish: pickRandom(FINISHES),
      eyewear: pickRandom(EYEWEAR),
      topper: pickRandom(TOPPERS),
    };
    if (
      next.shape === value.shape &&
      next.color === value.color &&
      next.finish === value.finish &&
      next.eyewear === value.eyewear &&
      next.topper === value.topper
    ) {
      const nextColorIdx =
        (COLORS.findIndex((c) => c.id === value.color) + 1) % COLORS.length;
      next = { ...next, color: COLORS[nextColorIdx].id };
    }
    onChange(next);
  };

  const preview = (patch: Partial<BotAvatarDesign>, size: number) => {
    const d = { ...value, ...patch };
    return (
      <span aria-hidden className={LIFT}>
        <BotAvatar
          color={d.color}
          eyewear={d.eyewear}
          finish={d.finish}
          frozenAt={0}
          shape={d.shape}
          size={size}
          theme={theme}
          topper={d.topper}
        />
      </span>
    );
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex h-7 items-center gap-1.5">
        <div className="min-w-0 flex-1 truncate">{title}</div>
        <SegmentedTabs
          aria-label="Avatar options"
          onValueChange={setTab}
          options={TABS}
          size="sm"
          value={tab}
        />
        <GlassIconButton
          aria-label="Randomize avatar"
          className="size-6 shrink-0 text-foreground/75"
          icon={<IconDice5 aria-hidden className="size-3.5" stroke={1.75} />}
          onClick={handleRandomize}
          title="Randomize"
        />
      </div>

      {tab === "character" ? (
        <Panel label="Character">
          <div className="grid grid-cols-7 justify-items-center gap-x-0.5 gap-y-1">
            {SHAPES.map((s) => {
              const active = value.shape === s.id;
              return (
                <button
                  aria-label={s.label}
                  aria-pressed={active}
                  className={cn(
                    CHOICE,
                    "grid size-9 place-items-center rounded-full",
                    active ? CHOICE_ACTIVE : CHOICE_IDLE,
                  )}
                  key={s.id}
                  onClick={() => onChange({ ...value, shape: s.id })}
                  title={s.label}
                  type="button"
                >
                  {preview({ shape: s.id }, 32)}
                </button>
              );
            })}
          </div>

          <div aria-hidden className="mx-1 my-2 h-px bg-border/60" />

          <div className="grid grid-cols-8 justify-items-center gap-y-2 px-1">
            {COLORS.map((c) => {
              const active = value.color === c.id;
              return (
                <button
                  aria-label={c.label}
                  aria-pressed={active}
                  className={cn(
                    "size-[20px] cursor-pointer rounded-full outline-none ring-offset-2 ring-offset-popover transition-transform duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) motion-reduce:transition-none",
                    // A hairline inside every swatch so cream/butter hold an edge on white and ink on charcoal.
                    "shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)] dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.18)]",
                    active
                      ? "ring-[1.5px] ring-foreground/75"
                      : "hover:scale-110 active:scale-95 motion-reduce:hover:scale-100 motion-reduce:active:scale-100",
                  )}
                  key={c.id}
                  onClick={() => onChange({ ...value, color: c.id })}
                  style={{ backgroundColor: c.hex }}
                  title={c.label}
                  type="button"
                />
              );
            })}
          </div>
        </Panel>
      ) : (
        <Panel label="Style">
          <Group inline label="Finish">
            <div className="grid h-8 flex-1 grid-cols-2 gap-0.5 rounded-full bg-foreground/[0.04] p-0.5 dark:bg-white/[0.04]">
              {FINISHES.map((f) => {
                const active = value.finish === f.id;
                return (
                  <button
                    aria-label={`${f.label} finish`}
                    aria-pressed={active}
                    className={cn(
                      CHOICE,
                      "flex items-center justify-center gap-1.5 rounded-full",
                      active ? CHOICE_ACTIVE : CHOICE_IDLE,
                    )}
                    key={f.id}
                    onClick={() => onChange({ ...value, finish: f.id })}
                    type="button"
                  >
                    {preview({ finish: f.id }, 20)}
                    <span
                      className={cn(
                        "font-medium text-[11.5px] leading-none transition-colors",
                        active ? "text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {f.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </Group>
          <Group label="Eyewear">
            <div className="grid grid-cols-3 gap-0.5">
              {EYEWEAR.map((e) => (
                <Tile
                  active={value.eyewear === e.id}
                  key={e.id}
                  label={e.label}
                  onSelect={() => onChange({ ...value, eyewear: e.id })}
                >
                  {preview({ eyewear: e.id }, 26)}
                </Tile>
              ))}
            </div>
          </Group>
          <Group label="Topper">
            <div className="grid grid-cols-4 gap-0.5">
              {TOPPERS.map((t) => (
                <Tile
                  active={value.topper === t.id}
                  key={t.id}
                  label={t.label}
                  onSelect={() => onChange({ ...value, topper: t.id })}
                >
                  {preview({ topper: t.id }, 26)}
                </Tile>
              ))}
            </div>
          </Group>
        </Panel>
      )}
    </div>
  );
}

function Panel({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled region switched by the segmented control.
    <div aria-label={label} className="flex flex-col gap-2" role="group">
      {children}
    </div>
  );
}

function Group({
  label,
  inline = false,
  children,
}: {
  label: string;
  inline?: boolean;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled cluster of toggle buttons, not a form fieldset.
    <div
      aria-label={label}
      className={cn("flex", inline ? "items-center gap-2" : "flex-col gap-0.5")}
      role="group"
    >
      <span
        aria-hidden
        className={cn(
          "px-1 font-medium text-[11px] text-muted-foreground leading-4",
          inline && "w-12 shrink-0",
        )}
      >
        {label}
      </span>
      {children}
    </div>
  );
}

function Tile({
  active,
  label,
  onSelect,
  children,
}: {
  active: boolean;
  label: string;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <button
      aria-label={label}
      aria-pressed={active}
      className={cn(
        CHOICE,
        "flex h-[46px] flex-col items-center justify-center gap-[3px] rounded-[12px]",
        active ? CHOICE_ACTIVE : CHOICE_IDLE,
      )}
      onClick={onSelect}
      type="button"
    >
      {children}
      <span
        aria-hidden
        className={cn(
          "max-w-full truncate px-0.5 font-medium text-[10px] leading-none transition-colors",
          active ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {label}
      </span>
    </button>
  );
}
