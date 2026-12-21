import { IconDice5 } from "@tabler/icons-react";
import { BotAvatar } from "botos-avatars";
import { type ReactNode, useState } from "react";
import { GlassIconButton, SegmentedTabs } from "@/components/liquid";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";
import { cn } from "@/lib/utils";

const SHAPES: ReadonlyArray<{ id: BotAvatarDesign["shape"]; label: string }> = [
  { id: "squircle", label: "Squircle" },
  { id: "dome", label: "Dome" },
  { id: "hexagon", label: "Hexagon" },
  { id: "diamond", label: "Diamond" },
  { id: "cloud", label: "Cloud" },
  { id: "circle", label: "Circle" },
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
];

const FINISHES: ReadonlyArray<{
  id: BotAvatarDesign["finish"];
  label: string;
}> = [
  { id: "matte-3d", label: "Matte" },
  { id: "liquid-glass", label: "Glass" },
];

const EYEWEAR: ReadonlyArray<{
  id: BotAvatarDesign["eyewear"];
  label: string;
}> = [
  { id: "none", label: "None" },
  { id: "shades", label: "Shades" },
  { id: "round-glasses", label: "Round" },
];

const TOPPERS: ReadonlyArray<{
  id: BotAvatarDesign["topper"];
  label: string;
}> = [
  { id: "none", label: "None" },
  { id: "tuft", label: "Tuft" },
  { id: "antenna", label: "Antenna" },
  { id: "headphones", label: "Phones" },
];

type Tab = "character" | "style";

const TABS = [
  { value: "character", label: "Character" },
  { value: "style", label: "Style" },
] as const;

/** Floating choice: no card behind it at rest, a soft halo and hairline ring once chosen. */
const TILE =
  "group/tile relative flex cursor-pointer select-none flex-col items-center justify-center rounded-[14px] outline-none transition-[background-color,box-shadow,transform] duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) motion-reduce:transition-none";
const TILE_ACTIVE =
  "bg-foreground/[0.06] shadow-[inset_0_0_0_1.5px_color-mix(in_oklch,var(--foreground)_24%,transparent)] dark:bg-white/[0.07]";
const TILE_IDLE = "hover:bg-foreground/[0.035] dark:hover:bg-white/[0.04]";
/** The bot inside a tile lifts on hover and gives on press; reduced motion holds it still. */
const LIFT =
  "pointer-events-none grid place-items-center transition-transform duration-150 ease-out group-hover/tile:scale-[1.07] group-active/tile:scale-[0.96] motion-reduce:transition-none motion-reduce:group-hover/tile:scale-100 motion-reduce:group-active/tile:scale-100";

function pickRandom<T>(items: ReadonlyArray<{ id: T }>): T {
  return items[Math.floor(Math.random() * items.length)].id;
}

/**
 * The bot avatar picker. One header line (title slot, `Character | Style`, dice), then the choices
 * drawn as the bot itself, so every option previews what picking it would look like.
 *
 * `title` lets a popover caller pass its own `<PopoverTitle>` so the dialog stays named without a
 * second heading row. Both panels share one grid cell, so switching tabs never resizes the popover.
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
    <div className="flex flex-col gap-3">
      <div className="flex h-7 items-center gap-2">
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
          className="size-7 shrink-0 text-foreground/75"
          icon={<IconDice5 aria-hidden className="size-3.5" stroke={1.75} />}
          onClick={handleRandomize}
          title="Randomize"
        />
      </div>

      <div className="grid [&>*]:col-start-1 [&>*]:row-start-1">
        <Panel active={tab === "character"} label="Character">
          <div className="grid grid-cols-3 gap-1.5 px-2">
            {SHAPES.map((s) => {
              const active = value.shape === s.id;
              return (
                <button
                  aria-label={s.label}
                  aria-pressed={active}
                  className={cn(
                    TILE,
                    "h-[64px]",
                    active ? TILE_ACTIVE : TILE_IDLE,
                  )}
                  key={s.id}
                  onClick={() => onChange({ ...value, shape: s.id })}
                  title={s.label}
                  type="button"
                >
                  {preview({ shape: s.id }, 44)}
                </button>
              );
            })}
          </div>

          <div aria-hidden className="mx-2 h-px bg-border/60" />

          <div className="flex items-center justify-between px-3">
            {COLORS.map((c) => {
              const active = value.color === c.id;
              return (
                <button
                  aria-label={c.label}
                  aria-pressed={active}
                  className={cn(
                    "size-6 cursor-pointer rounded-full outline-none ring-offset-2 ring-offset-popover transition-transform duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) motion-reduce:transition-none",
                    // A hairline inside every swatch so cream/butter hold an edge on white and ink on charcoal.
                    "shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)] dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.18)]",
                    active
                      ? "ring-[1.5px] ring-foreground/75"
                      : "hover:scale-110 active:scale-95 motion-reduce:hover:scale-100",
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

        <Panel active={tab === "style"} label="Style">
          <Group label="Finish">
            <div className="grid grid-cols-4 gap-1">
              {FINISHES.map((f) => (
                <Tile
                  active={value.finish === f.id}
                  key={f.id}
                  label={f.label}
                  onSelect={() => onChange({ ...value, finish: f.id })}
                >
                  {preview({ finish: f.id }, 32)}
                </Tile>
              ))}
            </div>
          </Group>
          <div aria-hidden className="mx-2 h-px bg-border/60" />
          <Group label="Eyewear">
            <div className="grid grid-cols-4 gap-1">
              {EYEWEAR.map((e) => (
                <Tile
                  active={value.eyewear === e.id}
                  key={e.id}
                  label={e.label}
                  onSelect={() => onChange({ ...value, eyewear: e.id })}
                >
                  {preview({ eyewear: e.id }, 30)}
                </Tile>
              ))}
            </div>
          </Group>
          <div aria-hidden className="mx-2 h-px bg-border/60" />
          <Group label="Topper">
            <div className="grid grid-cols-4 gap-1">
              {TOPPERS.map((t) => (
                <Tile
                  active={value.topper === t.id}
                  key={t.id}
                  label={t.label}
                  onSelect={() => onChange({ ...value, topper: t.id })}
                >
                  {preview({ topper: t.id }, 30)}
                </Tile>
              ))}
            </div>
          </Group>
        </Panel>
      </div>
    </div>
  );
}

/** Both panels stay mounted in one cell; the hidden one is inert and invisible, so height never jumps. */
function Panel({
  active,
  label,
  children,
}: {
  active: boolean;
  label: string;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled region switched by the segmented control.
    <div
      aria-hidden={!active}
      aria-label={label}
      className={cn("flex flex-col gap-3 self-start", !active && "invisible")}
      inert={!active}
      role="group"
    >
      {children}
    </div>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled cluster of toggle buttons, not a form fieldset.
    <div aria-label={label} className="flex flex-col gap-1" role="group">
      <span
        aria-hidden
        className="px-2 font-medium text-[11px] text-muted-foreground leading-4"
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
      aria-pressed={active}
      className={cn(
        TILE,
        "h-[58px] gap-1 pt-1",
        active ? TILE_ACTIVE : TILE_IDLE,
      )}
      onClick={onSelect}
      type="button"
    >
      {children}
      <span
        className={cn(
          "font-medium text-[11px] leading-none transition-colors",
          active ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {label}
      </span>
    </button>
  );
}
