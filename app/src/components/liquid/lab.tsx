/*
 * The liquid lab: every shared primitive on one page, served only by the dev server at
 * `/liquid-lab.html`. It is where area A screenshots and records the primitives in every state
 * without depending on which screen happens to use them. Not part of the built app.
 */
import {
  IconBolt,
  IconPencil,
  IconPlus,
  IconRobot,
  IconTrash,
  IconUser,
} from "@tabler/icons-react";
import { MotionConfig } from "motion/react";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageCard,
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-parts";
import { ThemeProvider, useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogCancel,
  DialogClose,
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Toaster, toast } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { installSheen } from "@/lib/sheen";
import {
  GlassCheckbox,
  GlassSlider,
  GlassSwitch,
  ListRow,
  Notice,
  Pill,
  PrimaryButton,
  RowAction,
  RowActions,
  SegmentedTabs,
  SwitchField,
  useConfirm,
} from "./index";
import "@/styles.css";

const PEOPLE = [
  {
    name: "Ada Lovelace",
    meta: "ada@example.com · Admin · joined 3 March",
    status: "Admin",
  },
  {
    name: "A person whose name is long enough that it has to give way to the actions beside it",
    meta: "a.very.long.address.that.also.needs.cutting@subdomain.example.com · Member",
    status: "Invited",
  },
  { name: "Grace Hopper", meta: "grace@example.com · Member", status: "" },
];

/*
 * Which of the kit's WebGL elements to mount: `?kit=none`, `?kit=primary`, `?kit=tabs,controls`…
 * (all by default). The kit pictures the page again when the page changes, so its cost shows up
 * in everything else on the page; the motion scenarios measure the primitives with and without it.
 */
const KIT = new Set(
  (
    new URLSearchParams(window.location.search).get("kit") ??
    "primary,tabs,controls"
  ).split(","),
);

/** The slider keeps its own value, so a drag re-renders the slider and not the whole lab. */
function LabSlider() {
  const [volume, setVolume] = useState(40);
  return (
    <GlassSlider
      className="w-64"
      label="Volume"
      onValueChange={setVolume}
      value={volume}
    />
  );
}

function Lab() {
  const { dark, setTheme } = useTheme();
  const [view, setView] = useState<"all" | "mine" | "shared">("all");
  const [on, setOn] = useState(true);
  const [active, setActive] = useState([true, false, true]);
  const { confirm, dialog } = useConfirm();

  return (
    <div
      className="glass-backdrop flex h-svh gap-2 overflow-hidden p-2 max-md:p-0"
      data-app-frame=""
    >
      <aside className="liquid-rail hidden w-56 shrink-0 flex-col gap-1 rounded-panel p-3 md:flex">
        <p className="px-2 py-1.5 font-semibold text-base">Liquid lab</p>
        {["Surfaces", "Buttons", "Tabs", "Controls", "Rows", "Fields"].map(
          (name, index) => (
            <a
              className={`rounded-row px-2.5 py-2 text-sm transition-colors duration-fast hover:bg-surface-hover ${index === 0 ? "bg-surface-selected font-medium" : "text-muted-foreground"}`}
              href={`#${name.toLowerCase()}`}
              key={name}
            >
              {name}
            </a>
          ),
        )}
        <div className="mt-auto flex items-center justify-between px-2 text-sm">
          Dark
          <Switch
            aria-label="Dark theme"
            checked={dark}
            data-testid="lab-theme"
            onCheckedChange={(on) => setTheme(on ? "dark" : "light")}
          />
        </div>
      </aside>
      <main className="liquid-pane min-w-0 flex-1 overflow-y-auto md:rounded-panel">
        <div className="mx-auto flex max-w-[44rem] flex-col px-4 pt-6 pb-24 md:px-8">
          <h1 className="font-semibold text-2xl tracking-[-0.018em]">
            Liquid primitives
          </h1>
          <p className="mt-2 text-muted-foreground text-sm">
            Every shared surface and control, in the state it ships in.
          </p>

          <PageSection id="surfaces" title="Surfaces">
            <div className="mt-3 grid grid-cols-2 gap-3 max-sm:grid-cols-1">
              <button
                className="liquid-card flex flex-col items-start gap-1 rounded-card p-4 text-left"
                data-testid="lab-card"
                type="button"
              >
                <span className="liquid-inset flex size-8 items-center justify-center rounded-sm">
                  <IconRobot className="size-4 text-muted-foreground" />
                </span>
                <span className="mt-2 font-medium text-sm">
                  A card you can press
                </span>
                <span className="text-muted-foreground text-xs">
                  Brightens, catches the light, gives on press.
                </span>
              </button>
              <div className="liquid-card flex flex-col gap-1 rounded-card p-4">
                <span className="liquid-inset flex size-8 items-center justify-center rounded-sm">
                  <IconBolt className="size-4 text-muted-foreground" />
                </span>
                <span className="mt-2 font-medium text-sm">A card at rest</span>
                <span className="text-muted-foreground text-xs">
                  Lit from above, a hairline and an edge light.
                </span>
              </div>
            </div>
            <div className="mt-3 flex flex-col gap-2">
              <Notice onRetry={() => {}} title="Couldn't load your Bots.">
                The server didn't answer.
              </Notice>
              <Notice tone="warning">This key expires in 3 days.</Notice>
              <Notice tone="success">Saved.</Notice>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Pill>12</Pill>
              <Pill tone="accent">New</Pill>
              <Pill dot tone="success">
                Active
              </Pill>
              <Pill dot tone="warning">
                Needs you
              </Pill>
              <Pill dot tone="danger">
                Failed
              </Pill>
              <Pill tone="solid">3</Pill>
            </div>
          </PageSection>

          <PageSection id="buttons" title="Buttons">
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {KIT.has("primary") ? (
                <PrimaryButton data-testid="lab-primary">
                  <IconPlus className="size-4" />
                  New Bot
                </PrimaryButton>
              ) : null}
              <Button data-testid="lab-default">Save changes</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="outline">Outline</Button>
              <Button variant="ghost">Ghost</Button>
              <Button variant="destructive">Remove</Button>
              <Button disabled>Disabled</Button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button size="sm">Small</Button>
              <Button size="sm" variant="secondary">
                Small
              </Button>
              <Button size="lg">Large block</Button>
              <Button aria-label="Add" size="icon" variant="secondary">
                <IconPlus />
              </Button>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      aria-label="Edit"
                      data-testid="lab-tooltip"
                      size="icon-sm"
                      variant="ghost"
                    />
                  }
                >
                  <IconPencil />
                </TooltipTrigger>
                <TooltipContent>Edit</TooltipContent>
              </Tooltip>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Dialog>
                <DialogTrigger
                  render={
                    <Button data-testid="lab-dialog" variant="secondary" />
                  }
                >
                  Open dialog
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Rename Bot</DialogTitle>
                    <DialogDescription>
                      The name people see in conversations and on the Bots page.
                    </DialogDescription>
                  </DialogHeader>
                  <DialogBody>
                    <Input aria-label="Name" defaultValue="Atlas" />
                    <Textarea
                      aria-label="What it does"
                      defaultValue="Keeps the weekly report up to date."
                    />
                  </DialogBody>
                  <DialogFooter>
                    <DialogCancel />
                    <DialogClose render={<Button />}>Save</DialogClose>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
              <Button
                data-testid="lab-confirm"
                onClick={() =>
                  void confirm({
                    title: "Delete “Atlas”?",
                    description: "Its conversations are deleted with it.",
                    confirmLabel: "Delete Bot",
                    tone: "destructive",
                  })
                }
                variant="secondary"
              >
                Ask to confirm
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button data-testid="lab-menu" variant="secondary" />}
                >
                  Open menu
                </DropdownMenuTrigger>
                <DropdownMenuContent className="min-w-48">
                  <DropdownMenuItem>
                    <IconPencil />
                    Rename…
                  </DropdownMenuItem>
                  <DropdownMenuItem>
                    <IconUser />
                    Share…
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive">
                    <IconTrash />
                    Delete…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Popover>
                <PopoverTrigger
                  render={
                    <Button data-testid="lab-popover" variant="secondary" />
                  }
                >
                  Open popover
                </PopoverTrigger>
                <PopoverContent>
                  <PopoverHeader>
                    <PopoverTitle>Shared with 3 people</PopoverTitle>
                    <PopoverDescription>
                      Anyone here can talk to this Bot.
                    </PopoverDescription>
                  </PopoverHeader>
                </PopoverContent>
              </Popover>
              <Button
                data-testid="lab-toast"
                onClick={() =>
                  toast.add({
                    title: "Changes saved",
                    description: "Atlas now answers in the team channel.",
                  })
                }
                variant="secondary"
              >
                Show toast
              </Button>
            </div>
          </PageSection>

          <PageSection id="tabs" title="Tabs">
            <div className="mt-3 flex flex-col items-start gap-4">
              {KIT.has("tabs") ? (
                <SegmentedTabs
                  aria-label="Which Bots"
                  onValueChange={setView}
                  options={[
                    { value: "all", label: "All", count: 12 },
                    { value: "mine", label: "Mine", count: 4 },
                    { value: "shared", label: "Shared with me" },
                  ]}
                  value={view}
                />
              ) : null}
              <Tabs defaultValue="setup">
                <TabsList data-testid="lab-tabs">
                  <TabsTrigger value="setup">Setup</TabsTrigger>
                  <TabsTrigger value="skills">Skills</TabsTrigger>
                  <TabsTrigger value="memory">Memory</TabsTrigger>
                  <TabsTrigger value="activity">Activity log</TabsTrigger>
                </TabsList>
                <TabsContent className="text-muted-foreground" value="setup">
                  Setup
                </TabsContent>
                <TabsContent className="text-muted-foreground" value="skills">
                  Skills
                </TabsContent>
                <TabsContent className="text-muted-foreground" value="memory">
                  Memory
                </TabsContent>
                <TabsContent className="text-muted-foreground" value="activity">
                  Activity log
                </TabsContent>
              </Tabs>
            </div>
          </PageSection>

          <PageSection id="controls" title="Controls">
            <PageRows>
              <ListRow
                actions={
                  <Switch
                    aria-label="Notifications"
                    checked={on}
                    data-testid="lab-switch"
                    onCheckedChange={setOn}
                  />
                }
                meta="A switch in a row: ui/switch."
                title="Notifications"
              />
              <Separator />
              <ListRow
                actions={<Switch aria-label="Off" checked={false} disabled />}
                meta="Disabled, off."
                title="Managed by your admin"
              />
              <Separator />
              <ListRow
                actions={<Checkbox aria-label="Agree" defaultChecked />}
                meta="ui/checkbox."
                title="Include archived"
              />
            </PageRows>
            {KIT.has("controls") ? (
              <div className="mt-4 flex flex-wrap items-center gap-6">
                <GlassSwitch
                  aria-label="Glass switch"
                  checked={on}
                  onCheckedChange={setOn}
                />
                <GlassCheckbox aria-label="Glass checkbox" checked />
                <LabSlider />
              </div>
            ) : null}
          </PageSection>

          <PageSection id="rows" title="Rows">
            <PageRows>
              {PEOPLE.map((person, index) => (
                <div key={person.name}>
                  {index > 0 ? <Separator /> : null}
                  <ListRow
                    actions={
                      <RowActions label={`Actions for ${person.name}`}>
                        <RowAction icon={IconPencil}>Edit</RowAction>
                        <RowAction icon={IconTrash} tone="destructive">
                          Remove
                        </RowAction>
                      </RowActions>
                    }
                    control={
                      <SwitchField
                        checked={active[index] ?? false}
                        label="Active"
                        onCheckedChange={(next) =>
                          setActive((was) =>
                            was.map((value, at) =>
                              at === index ? next : value,
                            ),
                          )
                        }
                      />
                    }
                    media={
                      <span className="liquid-inset flex size-8 items-center justify-center rounded-full font-medium text-muted-foreground text-xs">
                        {person.name
                          .split(" ")
                          .slice(0, 2)
                          .map((part) => part[0])
                          .join("")}
                      </span>
                    }
                    meta={person.meta}
                    status={
                      person.status ? (
                        <Pill
                          tone={
                            person.status === "Invited" ? "warning" : "accent"
                          }
                        >
                          {person.status}
                        </Pill>
                      ) : null
                    }
                    title={person.name}
                  />
                </div>
              ))}
            </PageRows>
            <div className="mt-3 flex flex-col gap-2">
              <ListRow
                media={<IconRobot />}
                mediaVariant="icon"
                meta="A row that is its own card and a link."
                render={<a href="#rows" />}
                title="Atlas"
                variant="card"
              />
            </div>
            <LoadingRows label="Loading" rows={2} />
            <PageEmpty
              action={<Button variant="secondary">Add a routine</Button>}
              icon={IconBolt}
              title="No routines yet"
            >
              A routine runs a Bot on a schedule.
            </PageEmpty>
          </PageSection>

          <PageSection id="fields" title="Fields">
            <PageCard
              className="mt-3"
              footer={
                <>
                  <Button variant="outline">Cancel</Button>
                  <Button>Save</Button>
                </>
              }
            >
              <div className="flex flex-col gap-3">
                <Input aria-label="Name" placeholder="Name" />
                <Input
                  aria-invalid="true"
                  aria-label="Email"
                  defaultValue="not-an-address"
                />
                <Select defaultValue="daily">
                  <SelectTrigger
                    aria-label="How often"
                    data-testid="lab-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="hourly">Every hour</SelectItem>
                    <SelectItem value="daily">Every day</SelectItem>
                    <SelectItem value="weekly">Every week</SelectItem>
                  </SelectContent>
                </Select>
                <Textarea aria-label="Notes" placeholder="Notes" />
              </div>
            </PageCard>
          </PageSection>
        </div>
      </main>
      {dialog}
    </div>
  );
}

installSheen();
const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ThemeProvider>
        <MotionConfig reducedMotion="user">
          <TooltipProvider>
            <Lab />
            <Toaster />
          </TooltipProvider>
        </MotionConfig>
      </ThemeProvider>
    </StrictMode>,
  );
}
