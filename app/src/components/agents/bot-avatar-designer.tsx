import { IconDice5 } from "@tabler/icons-react";
import { BotAvatar } from "botos-avatars";
import type { ReactNode } from "react";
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

function pickRandom<T>(items: ReadonlyArray<{ id: T }>): T {
  return items[Math.floor(Math.random() * items.length)].id;
}

export function BotAvatarDesigner({
  value,
  onChange,
}: {
  value: BotAvatarDesign;
  onChange: (next: BotAvatarDesign) => void;
}) {
  const theme = useGlassTheme();
  const activeColorHex =
    COLORS.find((c) => c.id === value.color)?.hex ?? "#B4C8FF";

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

  return (
    <div className="flex flex-col gap-3">
      {/* Stage: the live preview on a soft wash of its own colour. */}
      <div className="relative flex h-[104px] items-center justify-center overflow-hidden rounded-[14px] bg-foreground/[0.035] dark:bg-white/[0.04]">
        <div
          aria-hidden
          className="pointer-events-none absolute size-20 rounded-full blur-2xl transition-colors duration-300"
          style={{
            backgroundColor: activeColorHex,
            opacity: theme === "dark" ? 0.26 : 0.4,
          }}
        />
        <BotAvatar
          aria-label="Bot avatar preview"
          className="relative"
          color={value.color}
          eyewear={value.eyewear}
          finish={value.finish}
          follow
          shape={value.shape}
          size={76}
          theme={theme}
          topper={value.topper}
        />
        <button
          aria-label="Randomize avatar"
          className="liquid-btn-glass absolute top-2 right-2 inline-flex size-7 items-center justify-center rounded-full text-foreground/75 transition-transform hover:text-foreground active:scale-95"
          onClick={handleRandomize}
          title="Randomize"
          type="button"
        >
          <IconDice5 aria-hidden className="size-3.5" stroke={1.75} />
        </button>
      </div>

      <Row label="Shape">
        <div className="grid flex-1 grid-cols-6 gap-0.5">
          {SHAPES.map((s) => {
            const active = value.shape === s.id;
            return (
              <button
                aria-label={s.label}
                aria-pressed={active}
                className={cn(
                  "flex h-8 items-center justify-center rounded-full transition-colors",
                  active
                    ? "bg-foreground/[0.09] ring-1 ring-[color-mix(in_oklch,var(--ring)_70%,transparent)] ring-inset"
                    : "hover:bg-foreground/[0.05]",
                )}
                key={s.id}
                onClick={() => onChange({ ...value, shape: s.id })}
                title={s.label}
                type="button"
              >
                <BotAvatar
                  color={value.color}
                  finish={value.finish}
                  frozenAt={0}
                  shape={s.id}
                  size={22}
                  theme={theme}
                />
              </button>
            );
          })}
        </div>
      </Row>

      <Row label="Color">
        <div className="flex flex-1 items-center justify-between px-1">
          {COLORS.map((c) => {
            const active = value.color === c.id;
            return (
              <button
                aria-label={c.label}
                aria-pressed={active}
                className={cn(
                  "size-[22px] rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.1)] transition-transform dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.14)]",
                  active
                    ? "ring-2 ring-[var(--ring)] ring-offset-2 ring-offset-popover"
                    : "hover:scale-110",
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
      </Row>

      <Row label="Finish">
        <Choices
          onChange={(finish) => onChange({ ...value, finish })}
          options={FINISHES}
          value={value.finish}
        />
      </Row>
      <Row label="Eyewear">
        <Choices
          onChange={(eyewear) => onChange({ ...value, eyewear })}
          options={EYEWEAR}
          value={value.eyewear}
        />
      </Row>
      <Row label="Topper">
        <Choices
          onChange={(topper) => onChange({ ...value, topper })}
          options={TOPPERS}
          value={value.topper}
        />
      </Row>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-[52px] shrink-0 font-medium text-[11.5px] text-muted-foreground">
        {label}
      </span>
      {children}
    </div>
  );
}

/** A compact run of text pills, the chosen one filled. */
function Choices<T extends string>({
  options,
  value,
  onChange,
}: {
  options: ReadonlyArray<{ id: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex flex-1 flex-wrap gap-1">
      {options.map((option) => {
        const active = value === option.id;
        return (
          <button
            aria-pressed={active}
            className={cn(
              "h-6 rounded-full px-2.5 font-medium text-[11.5px] transition-colors",
              active
                ? "bg-foreground text-background"
                : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
            )}
            key={option.id}
            onClick={() => onChange(option.id)}
            type="button"
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
