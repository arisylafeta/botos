import { IconDeviceDesktop, IconMoon, IconSun } from "@tabler/icons-react";
import { createFileRoute } from "@tanstack/react-router";
import React from "react";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SegmentedTabs } from "@/components/liquid";
import { NameRow } from "@/components/settings/profile";
import { StandingInstructionsRow } from "@/components/settings/standing-instructions";
import { ThemePackPicker } from "@/components/settings/theme-studio";
import { useTheme } from "@/components/theme-provider";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { formatHotkey, HOTKEYS } from "@/lib/hotkeys/hotkeys";
import type { ThemePreference } from "@/lib/theme";

export const Route = createFileRoute("/_authed/settings/")({
  component: RouteComponent,
});

const THEMES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const satisfies ReadonlyArray<{ value: ThemePreference; label: string }>;

/**
 * Settings v2.1 flat surface: nearly-opaque card, zero heavy backdrop-blur frost,
 * crisp hairline border, subtle shadow, monochrome icons, and tightly bunched rows.
 */
const SETTINGS_ROWS_CLASS =
  "mt-2 bg-none bg-card/[0.97] backdrop-blur-none border border-border shadow-xs [&_[data-slot=item]]:min-h-10 [&_[data-slot=item]]:py-2.5 [&_[data-slot=item-media]]:size-5 [&_[data-slot=item-media]]:bg-transparent [&_[data-slot=item-media]]:text-muted-foreground [&_[data-slot=item]:has([data-slot=item-media])+[data-slot=separator][data-orientation=horizontal]]:ml-11";

function RouteComponent() {
  const { theme, setTheme, dark } = useTheme();
  return (
    <PageShell
      info="Set your name, how Supabots looks, and the instructions every Bot follows."
      title="General"
    >
      <PageSection className="mt-5 md:mt-6" title="About you">
        <PageRows className={SETTINGS_ROWS_CLASS}>
          <NameRow />
          <Separator />
          <StandingInstructionsRow />
        </PageRows>
      </PageSection>
      <PageSection
        className="mt-5 scroll-mt-4 md:mt-6"
        id="theme"
        title="Appearance"
      >
        <PageRows className={SETTINGS_ROWS_CLASS}>
          <Item size="sm">
            <ItemMedia className="size-5 bg-transparent text-muted-foreground">
              {theme === "system" ? (
                <IconDeviceDesktop className="size-4" stroke={1.75} />
              ) : dark ? (
                <IconMoon className="size-4" stroke={1.75} />
              ) : (
                <IconSun className="size-4" stroke={1.75} />
              )}
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Theme</ItemTitle>
            </ItemContent>
            <ItemActions className="max-sm:basis-full max-sm:pl-8">
              <SegmentedTabs
                aria-label="Theme"
                onValueChange={setTheme}
                options={THEMES}
                value={theme}
              />
            </ItemActions>
          </Item>
          <Separator />
          <ThemePackPicker />
        </PageRows>
      </PageSection>
      <PageSection
        className="mt-5 max-sm:hidden md:mt-6"
        title="Keyboard shortcuts"
      >
        <PageRows className={SETTINGS_ROWS_CLASS}>
          {HOTKEYS.map((hotkey, index) => (
            <React.Fragment key={hotkey.id}>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{hotkey.label}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <span className="flex gap-1">
                    {formatHotkey(hotkey.combo).map((part) => (
                      <kbd
                        className="inline-flex h-6 min-w-6 items-center justify-center rounded-[var(--radius-xs)] bg-inset px-1.5 font-medium font-sans text-muted-foreground text-xs"
                        key={part}
                      >
                        {part}
                      </kbd>
                    ))}
                  </span>
                </ItemActions>
              </Item>
              {index !== HOTKEYS.length - 1 && <Separator />}
            </React.Fragment>
          ))}
        </PageRows>
      </PageSection>
    </PageShell>
  );
}
