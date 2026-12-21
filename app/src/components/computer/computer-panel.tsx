import {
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
import { SegmentedTabs } from "@/components/liquid";
import {
  followedView,
  onComputerViewRequest,
  type PanelView,
  subscribeToViews,
  takeRequestedView,
} from "@/lib/computers/panel-view";
import { useComputerControl } from "@/lib/computers/use-control";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { ActivityLog } from "./activity-log";
import { ComputerView } from "./computer-view";

const ComputerTerminal = lazy(() =>
  import("./computer-terminal").then((module) => ({
    default: module.ComputerTerminal,
  })),
);

const VIEWS = [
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

/**
 * The current live computer, separate from screenshots kept in historical tool results.
 *
 * Two views of the one computer: its screen, and its terminal (the Bot's live shell).
 *
 * WHICH ONE IS IN FRONT. The one the Bot last worked in: a command puts the terminal in front, a page
 * the screen, and a Bot that has only used its shell opens on the terminal (panel-view.ts). Once the
 * person picks a tab, or clicks a command in the chat to see it here, their choice holds until the
 * panel closes; opened again, it follows the Bot again.
 *
 * The Terminal tab mounts only while it is open, so a closed one holds no socket; the screen stays
 * mounted, and stops polling on its own while it cannot be seen.
 */
export function ComputerViewPanel({
  agentId,
  name,
}: {
  agentId: string;
  name?: string;
}) {
  /*
   * AN OPENBOT WITH NO COMPUTERS FOR BOTS SAYS SO, AND ASKS NOTHING. The server refuses every call
   * about a computer there. The screen read those refusals as a computer on its way up, so the panel
   * said "Starting the Bot's computer" for two and a half minutes and then "Can't show the screen
   * right now", over a wheel that reported it could not be checked. Nothing in the live panel is
   * drawn in that state, so nothing in it reads a status, the wheel or a screenshot.
   *
   * Until the deployment has said which it is, nothing is drawn: the first read of the wheel is
   * refused at once where there are no computers, and would be on screen as a failure.
   */
  const noComputers = useNoBotComputers();
  if (noComputers === undefined) return null;
  if (noComputers)
    return (
      // The empty state brings its own 16px above it, which is the panel's top padding.
      <section aria-label="Computer sidebar" className="px-4 pb-4">
        <PageEmpty icon={IconDeviceDesktopOff} title="No computers for Bots">
          Bots can't browse or run commands on this Supabots. An admin can set
          computers up.
        </PageEmpty>
      </section>
    );
  return <LiveComputerPanel agentId={agentId} name={name} />;
}

/** The panel where there are computers for Bots: this Bot's screen, its terminal and what it did. */
function LiveComputerPanel({
  agentId,
  name,
}: {
  agentId: string;
  name?: string;
}) {
  const following = useSyncExternalStore(
    subscribeToViews,
    () => followedView(agentId),
    () => followedView(agentId),
  );
  /** The person's own choice, for this Bot, until the panel closes. */
  const [picked, setPicked] = useState<{
    agentId: string;
    view: PanelView;
  } | null>(() => {
    const asked = takeRequestedView(agentId);
    return asked ? { agentId, view: asked } : null;
  });
  // Asked for while the panel is open: a command in the chat clicked.
  useEffect(
    () =>
      onComputerViewRequest((request) => {
        if (request.computerId !== agentId) return;
        takeRequestedView(agentId);
        setPicked({ agentId, view: request.view });
      }),
    [agentId],
  );
  const view =
    (picked?.agentId === agentId ? picked.view : undefined) ??
    following ??
    "screen";

  // One wheel for the whole computer: whoever holds it holds the screen and the terminal both.
  const { control, someoneElse } = useComputerControl(agentId);
  const youHaveIt =
    control?.holder === "human" && !control.transitioning && !someoneElse;

  return (
    <section aria-label="Computer sidebar" className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* The travelling lens, as everywhere a view switches between a few siblings. */}
        <SegmentedTabs
          aria-label="Computer view"
          onValueChange={(next) => setPicked({ agentId, view: next })}
          options={VIEWS}
          value={view}
        />
        {youHaveIt ? (
          <span
            className="rounded-full bg-warning/12 px-2.5 py-1 font-medium text-warning text-xs"
            role="status"
          >
            You have control
          </span>
        ) : null}
      </div>
      {/* The screen stays mounted behind the terminal (it stops polling while hidden); the
          terminal mounts only while it is in front, so a closed one holds no socket. */}
      <section aria-label="Screen" className="mt-3" hidden={view !== "screen"}>
        <ComputerView active computerId={agentId} minWidth={0} name={name} />
      </section>
      {view === "terminal" ? (
        <section aria-label="Terminal" className="liquid-fade-in mt-3">
          <Suspense
            fallback={
              <div className="flex h-64 items-center justify-center rounded-xl bg-surface-muted/40 text-muted-foreground text-xs">
                Loading terminal…
              </div>
            }
          >
            <ComputerTerminal computerId={agentId} />
          </Suspense>
        </section>
      ) : null}
      <div className="mt-8">
        <h3 className="mb-3 font-semibold text-base tracking-[-0.01em]">
          Activity
        </h3>
        <ActivityLog computerId={agentId} />
      </div>
    </section>
  );
}
