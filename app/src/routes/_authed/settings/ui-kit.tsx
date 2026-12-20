import {
  IconBell,
  IconBolt,
  IconBrain,
  IconChevronRight,
  IconClock,
  IconLayoutGrid,
  IconPalette,
  IconPaperclip,
  IconPhoto,
  IconPlus,
  IconSearch,
  IconSettings,
  IconShare2,
  IconSparkles,
  IconSun,
  IconX,
} from "@tabler/icons-react";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import {
  PageCard,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  GlassIconButton,
  Loading,
  PrimaryButton,
  SecondaryGlassButton,
  SegmentedTabs,
  ShimmerBar,
  ShimmerText,
} from "@/components/liquid";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { SKINS } from "@/skins/registry";
import { setSkin, useSkinId } from "@/skins/store";
import { SKIN_IDS, type SkinId } from "@/skins/types";

export const Route = createFileRoute("/_authed/settings/ui-kit")({
  component: UiKitShowcase,
});

function UiKitShowcase() {
  const glassTheme = useGlassTheme();
  const { theme, setTheme } = useTheme();
  const skin = useSkinId();
  const [tab, setTab] = useState("overview");
  const [search, setSearch] = useState("");
  const [notifications, setNotifications] = useState(true);
  const [soundEffects, setSoundEffects] = useState(false);
  const [selectedModel, setSelectedModel] = useState("claude-sonnet-4");

  return (
    <PageShell
      description="Hidden preview page for BotOS Liquid Glass controls, frosted shadcn overlays, and macOS System Settings surfaces."
      title="UI Kit"
    >
      <PageSection title="Live Preview Controls">
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconSun />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Appearance</ItemTitle>
              <ItemDescription>
                Toggle Light, Dark, or System live across every component below.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <SegmentedTabs
                aria-label="Appearance"
                onValueChange={(v) =>
                  setTheme(v as "system" | "light" | "dark")
                }
                options={[
                  { value: "system", label: "System" },
                  { value: "light", label: "Light" },
                  { value: "dark", label: "Dark" },
                ]}
                value={theme}
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconPalette />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Color Theme</ItemTitle>
              <ItemDescription>
                Preview all 8 pure-CSS VS Code palettes without changing layout.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Select
                onValueChange={(value) => {
                  const id = SKIN_IDS.find((k) => k === value);
                  if (id) setSkin(id);
                }}
                value={skin}
              >
                <SelectTrigger className="h-8! w-48 rounded-full border border-foreground/[0.08] bg-card/90 px-3.5 font-medium text-[13px] shadow-xs hover:bg-foreground/[0.06] dark:bg-secondary/90">
                  <SelectValue>{SKINS[skin].name}</SelectValue>
                </SelectTrigger>
                <SelectContent align="end">
                  {SKIN_IDS.map((id: SkinId) => (
                    <SelectItem key={id} value={id}>
                      {SKINS[id].name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>

      <PageSection
        description="Unified lighter frosted glass buttons across sidebar, header, composer, and dialogs."
        title="Buttons"
      >
        <PageCard className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center gap-3">
            <PrimaryButton>Primary Glass</PrimaryButton>
            <SecondaryGlassButton>Secondary Glass</SecondaryGlassButton>
            <PrimaryButton disabled>Disabled</PrimaryButton>
          </div>
          <Separator className="bg-foreground/[0.08]" />
          <div className="flex flex-wrap items-center gap-3">
            <span className="mr-1 font-medium text-[12px] text-muted-foreground">
              GlassIconButton:
            </span>
            <GlassIconButton
              aria-label="Search"
              icon={<IconSearch className="size-4" stroke={1.75} />}
              size="sm"
            />
            <GlassIconButton
              aria-label="New chat"
              icon={<IconPlus className="size-4" stroke={1.9} />}
              size="sm"
            />
            <GlassIconButton
              aria-label="Workspace apps"
              icon={<IconLayoutGrid className="size-4" stroke={1.75} />}
              size="sm"
            />
            <GlassIconButton
              aria-label="Settings"
              icon={<IconSettings className="size-4" stroke={1.75} />}
              size="sm"
            />
            <GlassIconButton
              aria-label="Share"
              icon={<IconShare2 className="size-4" stroke={1.75} />}
              size="sm"
            />
            <GlassIconButton
              aria-label="Close"
              icon={<IconX className="size-4" stroke={1.75} />}
              size="sm"
            />
          </div>
          <Separator className="bg-foreground/[0.08]" />
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="mr-1 font-medium text-[12px] text-muted-foreground">
              Standard Button:
            </span>
            <Button size="sm" variant="default">
              Default
            </Button>
            <Button size="sm" variant="secondary">
              Secondary
            </Button>
            <Button size="sm" variant="outline">
              Outline
            </Button>
            <Button size="sm" variant="ghost">
              Ghost
            </Button>
            <Button size="sm" variant="destructive">
              Destructive
            </Button>
            <Button size="sm" variant="danger">
              Danger
            </Button>
          </div>
        </PageCard>
      </PageSection>

      <PageSection
        description="Crisp frosted shadcn overlays with 28px backdrop-filter blur and concentric 12px / 8px corners."
        title="Frosted Overlays"
      >
        <div className="relative overflow-hidden rounded-[12px] border border-foreground/[0.08] bg-[radial-gradient(circle_at_18%_25%,rgb(99_102_241/0.35),transparent_48%),radial-gradient(circle_at_82%_70%,rgb(236_72_153/0.32),transparent_50%),radial-gradient(circle_at_55%_10%,rgb(56_189_248/0.28),transparent_45%)] p-6">
          <div className="flex flex-wrap items-center gap-3">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <GlassIconButton
                    aria-label="Open Frosted Menu"
                    icon={<IconLayoutGrid className="size-4" stroke={1.75} />}
                    size="sm"
                  />
                }
              />
              <DropdownMenuContent
                align="start"
                className="w-48"
                sideOffset={8}
              >
                <DropdownMenuItem>
                  <IconBolt className="size-4" stroke={1.75} />
                  <span>Bots</span>
                </DropdownMenuItem>
                <DropdownMenuItem>
                  <IconClock className="size-4" stroke={1.75} />
                  <span>Routines</span>
                </DropdownMenuItem>
                <DropdownMenuItem>
                  <IconBrain className="size-4" stroke={1.75} />
                  <span>Memory</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <GlassIconButton
                    aria-label="Open attach menu"
                    icon={<IconPlus className="size-4" stroke={1.9} />}
                    size="sm"
                  />
                }
              />
              <DropdownMenuContent
                align="start"
                className="w-44"
                sideOffset={8}
              >
                <DropdownMenuItem>
                  <IconPhoto className="size-4" stroke={1.75} />
                  <span>Add image</span>
                </DropdownMenuItem>
                <DropdownMenuItem>
                  <IconPaperclip className="size-4" stroke={1.75} />
                  <span>Add file</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <Select
              onValueChange={(v) => v && setSelectedModel(v)}
              value={selectedModel}
            >
              <SelectTrigger className="h-8! w-48 rounded-full border border-foreground/[0.08] bg-card/90 px-3.5 font-medium text-[13px] shadow-xs hover:bg-foreground/[0.06] dark:bg-secondary/90">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="claude-sonnet-4">Claude Sonnet 4</SelectItem>
                <SelectItem value="gemini-2.5-pro">Gemini 2.5 Pro</SelectItem>
                <SelectItem value="gpt-5">GPT-5</SelectItem>
              </SelectContent>
            </Select>

            <Popover>
              <PopoverTrigger
                render={
                  <SecondaryGlassButton>Open Popover</SecondaryGlassButton>
                }
              />
              <PopoverContent className="w-64">
                <p className="font-semibold text-[13px]">Frosted Popover</p>
                <p className="mt-1 text-[12px] text-muted-foreground">
                  Uses the same translucent frosted material with 28px backdrop
                  blur and top specular edge.
                </p>
              </PopoverContent>
            </Popover>

            <Dialog>
              <DialogTrigger
                render={
                  <SecondaryGlassButton>Open Dialog</SecondaryGlassButton>
                }
              />
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>macOS Modal Dialog</DialogTitle>
                  <DialogDescription>
                    Centered modal sheet over a blurred backdrop scrim.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <PrimaryButton>Confirm</PrimaryButton>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        </div>
      </PageSection>

      <PageSection title="Segmented Controls & Inputs">
        <PageCard className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-4">
            <SegmentedTabs
              aria-label="Preview tabs"
              onValueChange={setTab}
              options={[
                { value: "overview", label: "Overview" },
                { value: "activity", label: "Activity" },
                { value: "library", label: "Library" },
              ]}
              value={tab}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <GlassInput
              key={glassTheme}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Liquid Glass search..."
              start={<IconSearch className="size-4" stroke={1.75} />}
              value={search}
            />
            <Input placeholder="Frosted text field..." />
          </div>
        </PageCard>
      </PageSection>

      <PageSection
        description="12px flat-elevated card, 44px rows, 26px squircle badges, and text-aligned inset hairlines."
        title="macOS Grouped Settings List"
      >
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconBell />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Desktop notifications</ItemTitle>
              <ItemDescription>
                Show alerts when a Bot finishes a background routine.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                checked={notifications}
                onCheckedChange={setNotifications}
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconSparkles />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Subtle sound cues</ItemTitle>
              <ItemDescription>
                Play a gentle chime when voice mode connects.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                checked={soundEffects}
                onCheckedChange={setSoundEffects}
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item data-interactive="" size="sm">
            <ItemMedia variant="icon">
              <IconSettings />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Interactive disclosure row</ItemTitle>
              <ItemDescription>
                Hover highlights flush to the 12px card edge.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <span className="inline-flex items-center gap-1">
                <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-foreground/10 bg-foreground/[0.06] px-1.5 font-sans font-medium text-[11px] text-muted-foreground">
                  ⌘
                </kbd>
                <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-foreground/10 bg-foreground/[0.06] px-1.5 font-sans font-medium text-[11px] text-muted-foreground">
                  K
                </kbd>
              </span>
              <IconChevronRight className="size-4 text-muted-foreground/50" />
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>

      <PageSection title="Selected Chat Pill & Placeholders">
        <PageCard className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <div className="liquid-chat-selected flex items-center justify-between rounded-xl px-3 py-2 font-medium text-[13px]">
              <span>Selected Bot Row</span>
              <span className="text-[11px] text-muted-foreground">2m</span>
            </div>
            <div className="flex items-center justify-between rounded-xl px-3 py-2 text-[13px] text-muted-foreground hover:bg-foreground/[0.04]">
              <span>Idle Bot Row</span>
              <span className="text-[11px] text-muted-foreground">1h</span>
            </div>
          </div>
          <Loading className="flex flex-col gap-2" label="Loading preview">
            <div className="flex items-center gap-2.5">
              <ShimmerBar h={28} round w={28} />
              <div className="flex flex-1 flex-col gap-1">
                <ShimmerText h={11} lineHeight={16} w="60%" />
                <ShimmerText h={10} lineHeight={14} w="85%" />
              </div>
            </div>
          </Loading>
        </PageCard>
      </PageSection>
    </PageShell>
  );
}
