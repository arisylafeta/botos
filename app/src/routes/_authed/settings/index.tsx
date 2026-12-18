import { IconDeviceDesktop, IconMoon, IconSun } from "@tabler/icons-react";
import { createFileRoute } from "@tanstack/react-router";
import React from "react";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SegmentedTabs } from "@/components/liquid";
import { AiModelSection } from "@/components/settings/ai-connection";
import { GlassPreference } from "@/components/settings/glass-preference";
import { MessageListPreference } from "@/components/settings/message-list-preference";
import { NameRow } from "@/components/settings/profile";
import { StandingInstructionsRow } from "@/components/settings/standing-instructions";
import { StarOnGitHubSection } from "@/components/settings/star-on-github";
import { UsageDataSection } from "@/components/settings/usage-data";
import { useTheme } from "@/components/theme-provider";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { formatHotkey, HOTKEYS } from "@/lib/hotkeys/hotkeys";
import type { ThemePreference } from "@/lib/theme";
import { SkinPicker } from "@/skins/skin-picker";

export const Route = createFileRoute("/_authed/settings/")({
  component: RouteComponent,
});

const THEMES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const satisfies ReadonlyArray<{ value: ThemePreference; label: string }>;

function RouteComponent() {
  const { theme, setTheme, dark } = useTheme();
  /*
   * The measurements that used to be written out here now live in `PageShell`, which Skills, Admin
   * and this screen all render through. The reason they match is no longer that somebody remembered
   * to copy them.
   *
   * Connected accounts used to be a section below. It is its own screen now: a connector can need
   * more from a person than one switch, and a section cannot grow a page's worth of that.
   */
  return (
    <PageShell
      description="Set your name, how OpenBot looks, and the instructions every Bot follows."
      title="General"
    >
      {/*
       * What OpenBot and every Bot know of the person, first: their name and how they want things done. Both are free
       * text, so both are a summary that opens a dialog.
       */}
      <PageSection title="About you">
        <PageRows>
          <NameRow />
          <Separator />
          <StandingInstructionsRow />
        </PageRows>
      </PageSection>
      {/* Only in OpenBot Desktop, which holds the AI connection and changes it in its own window. */}
      <AiModelSection />
      {/* Only in OpenBot Desktop, which sends usage data and keeps this choice. */}
      <UsageDataSection />
      <PageSection title="Appearance">
        <PageRows>
          {/*
           * Three named choices, so a segmented control rather than a switch: a switch says on or
           * off, and "off" is not what the light theme is. System follows the device and is where
           * everybody starts.
           */}
          <Item size="sm">
            <ItemMedia variant="icon">
              {theme === "system" ? (
                <IconDeviceDesktop />
              ) : dark ? (
                <IconMoon />
              ) : (
                <IconSun />
              )}
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Theme</ItemTitle>
              <ItemDescription>
                System matches your device's light or dark setting.
              </ItemDescription>
            </ItemContent>
            {/* On a phone the control takes its own line, as Conversation list's does. */}
            <ItemActions className="max-sm:basis-full max-sm:pl-11">
              <SegmentedTabs
                aria-label="Theme"
                onValueChange={setTheme}
                options={THEMES}
                value={theme}
              />
            </ItemActions>
          </Item>
          <Separator />
          <SkinPicker />
          <Separator />
          <GlassPreference />
          <Separator />
          <MessageListPreference />
        </PageRows>
      </PageSection>
      {/*
       * Drawn from the same registry the listeners match against, so this list is what the keys
       * actually do rather than what somebody remembered they did. Read-only on purpose: these
       * are not rebindable, and a row with nothing to click says so by having nothing to click.
       */}
      {/* Not on a phone: nothing there to press them with. */}
      <PageSection className="max-sm:hidden" title="Keyboard shortcuts">
        <PageRows>
          {HOTKEYS.map((hotkey, index) => (
            <React.Fragment key={hotkey.id}>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{hotkey.label}</ItemTitle>
                  <ItemDescription>{hotkey.description}</ItemDescription>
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
      {/* Last: OpenBot itself rather than this person's OpenBot. Gone when the deployment says so. */}
      <StarOnGitHubSection />
    </PageShell>
  );
}
