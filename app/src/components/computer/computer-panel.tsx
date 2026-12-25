import {
  IconActivity,
  IconChevronRight,
  IconDeviceDesktop,
  IconDeviceDesktopOff,
  IconTerminal2,
} from "@tabler/icons-react";
import {
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { PageEmpty } from "@/components/layout/page-parts";
import { SegmentedTabs, ShimmerBar } from "@/components/liquid";
import { activityFor, subscribeToActivity } from "@/lib/computers/activity";
import {
  followedView,
  onComputerViewRequest,
  type PanelView,
  subscribeToViews,
  takeRequestedView,
} from "@/lib/computers/panel-view";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { cn } from "@/lib/utils";
import { ActivityLog } from "./activity-log";
import { ComputerView } from "./computer-view";

const ComputerTerminal = lazy(() =>
  import("./computer-terminal").then((module) => ({
    default: module.ComputerTerminal,
  })),
);

const STANDALONE_VIEWS = [
  {
    value: "screen",
    label: "Screen",
    icon: <IconDeviceDesktop stroke={1.75} />,
  },
  {
    value: "terminal",
    label: "Terminal",
    icon: <IconTerminal2 stroke={1.75} />,
  },
] as const satisfies readonly {
  value: PanelView;
  label: string;
  icon: ReactNode;
}[];

function shortTimeOf(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * The current live computer view hosted inside the Artifact Pane.
 *
 * When `view` is controlled by the Artifact Pane's top tab strip (`"browser"` or `"terminal"`),
 * zero second toolbar is rendered: Browser and Terminal live directly as first-class tabs.
 * When `view` is omitted (standalone callers), falls back to following the Bot with an inline toggle.
 *
 * The Terminal mounts only while active so a closed terminal holds no socket; the Browser screen
 * stays mounted behind Terminal and stops polling automatically while hidden.
 */
export function ComputerViewPanel({
  agentId,
  name,
  view: controlledView,
}: {
  agentId: string;
  name?: string;
  view?: "browser" | "terminal";
}) {
  const noComputers = useNoBotComputers();
  if (noComputers === undefined) return null;
  if (noComputers)
    return (
      <section aria-label="Computer sidebar" className="px-4 pb-4">
        <PageEmpty icon={IconDeviceDesktopOff} title="No computers for Bots">
          Bots can't browse or run commands on this Supabots. An admin can set
          computers up.
        </PageEmpty>
      </section>
    );
  return (
    <LiveComputerPanel
      agentId={agentId}
      controlledView={controlledView}
      name={name}
    />
  );
}

function LiveComputerPanel({
  agentId,
  name,
  controlledView,
}: {
  agentId: string;
  name?: string;
  controlledView?: "browser" | "terminal";
}) {
  const following = useSyncExternalStore(
    subscribeToViews,
    () => followedView(agentId),
    () => followedView(agentId),
  );
  const [picked, setPicked] = useState<{
    agentId: string;
    view: PanelView;
  } | null>(() => {
    const asked = takeRequestedView(agentId);
    return asked ? { agentId, view: asked } : null;
  });

  useEffect(
    () =>
      onComputerViewRequest((request) => {
        if (request.computerId !== agentId) return;
        takeRequestedView(agentId);
        setPicked({ agentId, view: request.view });
      }),
    [agentId],
  );

  const view: PanelView = controlledView
    ? controlledView === "terminal"
      ? "terminal"
      : "screen"
    : ((picked?.agentId === agentId ? picked.view : undefined) ??
      following ??
      "screen");

  const entries = useSyncExternalStore(
    subscribeToActivity,
    () => activityFor(agentId),
    () => activityFor(agentId),
  );
  const latestAt = entries[entries.length - 1]?.at;
  const [activityOpen, setActivityOpen] = useState(false);

  // Lazily mount Terminal on first visit, then keep it mounted across Browser ↔ Terminal switches
  // so xterm's buffer and WebSocket stay alive instead of disposing on tab switch.
  const [mountedTerminalFor, setMountedTerminalFor] = useState<string | null>(
    () => (view === "terminal" ? agentId : null),
  );
  if (view === "terminal" && mountedTerminalFor !== agentId) {
    setMountedTerminalFor(agentId);
  }
  const terminalMounted = mountedTerminalFor === agentId;

  return (
    <section
      aria-label="Computer sidebar"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Only show an internal toggle when rendered standalone without the Artifact Pane tab strip. */}
      {controlledView ? null : (
        <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-3">
          <SegmentedTabs
            aria-label="Computer view"
            onValueChange={(next) => setPicked({ agentId, view: next })}
            options={STANDALONE_VIEWS}
            value={view}
          />
        </div>
      )}

      {/* Viewport stage fills remaining space cleanly so Activity never pushes the screen away. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2.5">
        <section
          aria-label="Screen"
          className={cn(
            "shrink-0",
            view === "screen" ? "flex flex-col" : "hidden",
          )}
          hidden={view !== "screen"}
        >
          <ComputerView
            active
            computerId={agentId}
            inPane
            minWidth={0}
            name={name}
          />
        </section>

        {terminalMounted ? (
          <section
            aria-label="Terminal"
            className={cn(
              "liquid-fade-in min-h-0 flex-1 flex-col",
              view === "terminal" ? "flex" : "hidden",
            )}
            hidden={view !== "terminal"}
          >
            <Suspense
              fallback={
                <div className="flex min-h-[16rem] flex-1 flex-col items-center justify-center gap-3 rounded-card border border-sidebar-border/80 bg-[#0c0c0f] p-6">
                  <ShimmerBar h={12} round w="42%" />
                  <span className="text-white/50 text-xs">
                    Connecting to shell…
                  </span>
                </div>
              }
            >
              <ComputerTerminal computerId={agentId} key={agentId} />
            </Suspense>
          </section>
        ) : null}
      </div>

      {/* Docked collapsible Activity tray: collapsed by default so the viewport owns the pane. */}
      <div
        className={cn(
          "flex shrink-0 flex-col border-sidebar-border/60 border-t bg-sidebar",
          activityOpen && "max-h-[40%]",
        )}
        data-slot="activity-tray"
      >
        <button
          aria-expanded={activityOpen}
          className="group/activity flex h-9 w-full shrink-0 cursor-pointer items-center gap-1.5 px-3 text-left text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.03] hover:text-foreground focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) focus-visible:ring-inset motion-reduce:transition-none"
          onClick={() => setActivityOpen((was) => !was)}
          type="button"
        >
          <IconChevronRight
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150 group-hover/activity:text-foreground/80 motion-reduce:transition-none",
              activityOpen && "rotate-90",
            )}
            stroke={1.75}
          />
          <IconActivity
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover/activity:text-foreground motion-reduce:transition-none"
            data-slot="activity-tray-icon"
            stroke={1.75}
          />
          <h3 className="font-medium text-xs tracking-[-0.005em]">Activity</h3>
          {entries.length > 0 ? (
            <span className="rounded-full bg-foreground/[0.07] px-1.5 py-0.5 font-medium text-[10.5px] text-foreground/80 tabular-nums leading-none">
              {entries.length}
            </span>
          ) : null}
          {latestAt !== undefined ? (
            <time
              className="ml-auto text-[11px] text-muted-foreground/75 tabular-nums"
              dateTime={new Date(latestAt).toISOString()}
            >
              {shortTimeOf(latestAt)}
            </time>
          ) : null}
        </button>

        {activityOpen ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
            <ActivityLog computerId={agentId} />
          </div>
        ) : null}
      </div>
    </section>
  );
}
