import { IconDice5 } from "@tabler/icons-react";
import { botAvatarPresets } from "bot-avatars";
import { type ReactNode, useState } from "react";
import { BotDesignAvatar } from "@/components/agents/bot-avatar";
import { GlassIconButton, SegmentedTabs } from "@/components/liquid";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import {
  BOT_AVATAR_COLORS,
  BOT_AVATAR_SHAPES,
  type BotAvatarDesign,
} from "@/lib/settings/bot-avatars";
import { cn } from "@/lib/utils";

const SHAPES = BOT_AVATAR_SHAPES.map((id) => ({
  id,
  label: botAvatarPresets[id].label,
}));

const FINISHES: ReadonlyArray<{
  id: BotAvatarDesign["shading"];
  label: string;
}> = [
  { id: "plastic", label: "Glossy" },
  { id: "fabric", label: "Plush" },
];

const HATS: ReadonlyArray<{ id: BotAvatarDesign["hat"]; label: string }> = [
  { id: "none", label: "None" },
  { id: "beanie", label: "Beanie" },
  { id: "beret", label: "Beret" },
  { id: "party", label: "Party" },
  { id: "crown", label: "Crown" },
];

const GLASSES: ReadonlyArray<{
  id: BotAvatarDesign["glasses"];
  label: string;
}> = [
  { id: "none", label: "None" },
  { id: "round", label: "Round" },
  { id: "square", label: "Square" },
  { id: "shades", label: "Shades" },
];

type Tab = "character" | "style";

const TABS = [
  { value: "character", label: "Character" },
  { value: "style", label: "Style" },
] as const;

/** Floating choice: nothing behind it at rest, a soft halo and hairline ring once chosen. */
const TILE =
  "group/tile relative flex cursor-pointer select-none flex-col items-center justify-center outline-none transition-[background-color,box-shadow] duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) motion-reduce:transition-none";
const TILE_ACTIVE =
  "bg-foreground/[0.06] shadow-[inset_0_0_0_1.5px_color-mix(in_oklch,var(--foreground)_24%,transparent)] dark:bg-white/[0.07]";
/** The bot inside a tile lifts on hover and gives on press; reduced motion holds it still. */
const LIFT =
  "pointer-events-none grid place-items-center transition-transform duration-150 ease-out group-hover/tile:scale-[1.08] group-active/tile:scale-[0.96] motion-reduce:transition-none motion-reduce:group-hover/tile:scale-100 motion-reduce:group-active/tile:scale-100";

function pickRandom<T>(items: ReadonlyArray<T>): T {
  return items[Math.floor(Math.random() * items.length)] as T;
}

function sameDesign(a: BotAvatarDesign, b: BotAvatarDesign): boolean {
  return (
    a.shape === b.shape &&
    a.color === b.color &&
    a.shading === b.shading &&
    a.hat === b.hat &&
    a.glasses === b.glasses &&
    a.headphones === b.headphones &&
    a.bowTie === b.bowTie
  );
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
      shape: pickRandom(SHAPES).id,
      color: pickRandom(BOT_AVATAR_COLORS).hex,
      shading: pickRandom(FINISHES).id,
      // Mostly bare-headed: a dice that always dresses the bot up gets tiring.
      hat: Math.random() < 0.35 ? pickRandom(HATS).id : "none",
      glasses: Math.random() < 0.35 ? pickRandom(GLASSES).id : "none",
      headphones: Math.random() < 0.2,
      bowTie: Math.random() < 0.2,
    };
    if (sameDesign(next, value)) {
      const i = BOT_AVATAR_COLORS.findIndex((c) => c.hex === value.color);
      next = {
        ...next,
        color: BOT_AVATAR_COLORS[(i + 1) % BOT_AVATAR_COLORS.length].hex,
      };
    }
    onChange(next);
  };

  const preview = (patch: Partial<BotAvatarDesign>, size: number) => (
    <span aria-hidden className={LIFT}>
      <BotDesignAvatar
        design={{ ...value, ...patch }}
        paused
        size={size}
        theme={theme}
      />
    </span>
  );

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
          <div className="grid grid-cols-6 gap-x-1 gap-y-1.5 px-1">
            {SHAPES.map((s) => {
              const active = value.shape === s.id;
              return (
                <button
                  aria-label={s.label}
                  aria-pressed={active}
                  className={cn(
                    TILE,
                    "aspect-square rounded-full",
                    active && TILE_ACTIVE,
                  )}
                  key={s.id}
                  onClick={() => onChange({ ...value, shape: s.id })}
                  title={s.label}
                  type="button"
                >
                  {preview({ shape: s.id }, 36)}
                </button>
              );
            })}
          </div>

          <div aria-hidden className="mx-2 h-px bg-border/60" />

          <div className="flex items-center justify-between px-2 pb-0.5">
            {BOT_AVATAR_COLORS.map((c) => {
              const active = value.color === c.hex;
              return (
                <button
                  aria-label={c.label}
                  aria-pressed={active}
                  className={cn(
                    "size-5.5 cursor-pointer rounded-full outline-none ring-offset-2 ring-offset-popover transition-transform duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) motion-reduce:transition-none",
                    // A hairline inside every swatch so white holds an edge on white and slate on charcoal.
                    "shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)] dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.18)]",
                    active
                      ? "ring-2 ring-foreground/80"
                      : "hover:scale-110 active:scale-95 motion-reduce:hover:scale-100",
                  )}
                  key={c.id}
                  onClick={() => onChange({ ...value, color: c.hex })}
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
            {FINISHES.map((f) => (
              <Tile
                active={value.shading === f.id}
                key={f.id}
                label={f.label}
                onSelect={() => onChange({ ...value, shading: f.id })}
              >
                {preview({ shading: f.id }, 28)}
              </Tile>
            ))}
          </Group>
          <Group label="Hat">
            {HATS.map((h) => (
              <Tile
                active={value.hat === h.id}
                key={h.id}
                label={h.label}
                onSelect={() => onChange({ ...value, hat: h.id })}
              >
                {preview({ hat: h.id }, 28)}
              </Tile>
            ))}
          </Group>
          <Group label="Glasses">
            {GLASSES.map((g) => (
              <Tile
                active={value.glasses === g.id}
                key={g.id}
                label={g.label}
                onSelect={() => onChange({ ...value, glasses: g.id })}
              >
                {preview({ glasses: g.id }, 28)}
              </Tile>
            ))}
          </Group>
          <Group label="Extras">
            <Tile
              active={value.headphones}
              label="Headphones"
              onSelect={() =>
                onChange({ ...value, headphones: !value.headphones })
              }
            >
              {preview({ headphones: true }, 28)}
            </Tile>
            <Tile
              active={value.bowTie}
              label="Bow tie"
              onSelect={() => onChange({ ...value, bowTie: !value.bowTie })}
            >
              {preview({ bowTie: true }, 28)}
            </Tile>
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
      <div className="grid grid-cols-5 gap-1">{children}</div>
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
        "h-[54px] gap-1 rounded-[14px] pt-1",
        active
          ? TILE_ACTIVE
          : "hover:bg-foreground/[0.035] dark:hover:bg-white/[0.04]",
      )}
      onClick={onSelect}
      type="button"
    >
      {children}
      <span
        className={cn(
          "max-w-full truncate font-medium text-[11px] leading-none tracking-tight transition-colors",
          active ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {label}
      </span>
    </button>
  );
}
