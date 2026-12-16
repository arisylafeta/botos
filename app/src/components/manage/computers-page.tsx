import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import {
  IconBolt,
  IconClockPause,
  IconDeviceDesktop,
  IconDots,
  IconFolder,
  IconSchool,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  ClearBrowserDialog,
  useClearBrowserData,
} from "@/components/browser/browser-bar";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import {
  CodeChip,
  InlineNotice,
  Monogram,
  StatusPill,
  surface,
} from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useBotNames } from "@/lib/agents/bot-names";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { clearBrowserMutationOptions } from "@/lib/browser/mutations";
import { ClientError } from "@/lib/client";
import {
  type HostAccessPendingOperation,
  type HostFolderGrant,
  hostAccessQueryOptions,
  requestHostFolderGrantMutationOptions,
  revokeHostFolderGrantMutationOptions,
  stopHostAccessMutationOptions,
} from "@/lib/computers/host-access";
import { setComputerStateMutationOptions } from "@/lib/computers/mutations";
import {
  type ComputerProfile,
  computerFleetQueryOptions,
} from "@/lib/computers/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useManagePaths } from "@/lib/manage-paths";
import { cn } from "@/lib/utils";

/**
 * A row's buttons. Beside the text on a wide screen; on a phone they take a line of their own under
 * it, lined up with the title, so three buttons do not squeeze the row's words into a ribbon.
 */
const ROW_ACTIONS = "max-sm:basis-full max-sm:flex-wrap max-sm:pl-11";

/**
 * The server has no Bot computer at all: its computer routes are mounted only with a provider and
 * the policy that governs it, so the list answers 404 and always will until the deployment changes.
 * That is a fact about the setup, not a read that failed, and asking again cannot change it.
 */
function isNotSetUp(error: unknown): boolean {
  return error instanceof ClientError && error.status === 404;
}

/** One row's identity: the computer, and on a shared computer the Bot's seat on it. */
function rowId(computer: ComputerProfile): string {
  return `${computer.computer}|${computer.botId ?? ""}`;
}

/**
 * A person's own OpenBot browser, the one Teach a Bot records in. It is listed beside the Bots' browsers, under an id
 * that is no Bot's, so it read "A Bot no longer here" until it was named for what it is.
 */
function isOwnBrowser(computer: ComputerProfile): boolean {
  return computer.botId !== undefined && isPersonBrowserId(computer.botId);
}

/**
 * What a confirmation is about, kept while its dialog closes.
 *
 * The dialog fades out after Cancel or Reset it, and its words are drawn on every frame of that.
 * Cleared on close, the row went with it, and the title fell back to its words for no row: "Reset the
 * computer?" flashed up as the dialog left after "Reset Fernhill Guide's browser?" was answered. So
 * closing only closes, and what the dialog names is replaced the next time it asks.
 */
function useConfirmation() {
  const [asking, setAsking] = useState<{
    about: ComputerProfile;
    open: boolean;
  } | null>(null);
  return {
    /** The row asked about, still named while the dialog closes. */
    about: asking?.about ?? null,
    open: asking?.open === true,
    ask: (about: ComputerProfile) => setAsking({ about, open: true }),
    close: () =>
      setAsking((current) => (current ? { ...current, open: false } : null)),
  };
}

/**
 * `children` are sections only the team edition's Admin adds below the page's own (the admin's
 * controls for these). The personal edition's Settings renders this page with none.
 *
 * In the personal edition this is one person's one computer. What only a team can act on goes: the
 * notice about giving each person a computer of their own, whose seat a row is, and where its
 * traffic leaves. Each Bot's browser stays, with Stop and Reset, because this is the one place the
 * person can sign a Bot out of everything.
 */
export function ComputersPage({
  children,
  agentId,
  embedded = false,
}: {
  children?: ReactNode;
  /**
   * One Bot's part, for its own Computer page: its folders on this computer and its own computer or
   * browser, with no page frame (the Bot's page draws one). Absent, the whole page.
   */
  agentId?: string;
  /** The sections only, inside a page that draws its own frame (Settings → Computer). */
  embedded?: boolean;
} = {}) {
  const paths = useManagePaths();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  /** The row currently running a stop/reset request. */
  const [busy, setBusy] = useState<string | null>(null);
  /** Reset deletes the browser profiles, so it requires confirmation. */
  const reset = useConfirmation();
  const confirming = reset.about;
  /** Updating restarts a running computer mid-task, so it is confirmed too. */
  const update = useConfirmation();
  const confirmingUpdate = update.about;
  const queryClient = useQueryClient();
  const nameFor = useBotNames();
  /*
   * The person's own OpenBot browser is cleared the way Teach a Bot clears it: a recording in it ends first, and its
   * Recorder connection ends with the profile. A Bot's Reset does neither.
   */
  const clearOwnBrowser = useMutation(clearBrowserMutationOptions(queryClient));
  const clearing = useClearBrowserData(clearOwnBrowser);

  // Every computer is an admin's to list. On one Bot's page a person who isn't an admin has only folders.
  const admin = useQuery(currentUserQueryOptions()).data?.role === "admin";
  const fleet = useQuery({
    ...computerFleetQueryOptions(),
    enabled: agentId === undefined || admin,
    // "There are none here" is an answer, so it is not asked twice. Anything else keeps the app's one retry.
    retry: (failures, error) => !isNotSetUp(error) && failures < 1,
  });
  const hostAccess = useQuery(hostAccessQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const setState = useMutation(setComputerStateMutationOptions(queryClient));
  const requestGrant = useMutation(
    requestHostFolderGrantMutationOptions(queryClient),
  );
  const revokeGrant = useMutation(
    revokeHostFolderGrantMutationOptions(queryClient),
  );
  const stopHostAccess = useMutation(
    stopHostAccessMutationOptions(queryClient),
  );

  const computers =
    fleet.data?.computers.filter(
      (computer) => agentId === undefined || computer.botId === agentId,
    ) ?? null;
  const isolation = fleet.data?.isolation ?? null;
  /*
   * A list that could not be read is said once, where the list would be. A refused stop, reset or
   * update is said beside the buttons, because the top of this page is a long scroll away from them.
   */
  const problem = fleet.error !== null;
  const notSetUp = isNotSetUp(fleet.error);
  /** Each Bot's avatar seed, for the rows that are a Bot's. A Bot that is gone has none. */
  const seeds = new Map(
    (agents.data ?? []).map((agent) => [agent.id, agent.avatarSeed]),
  );
  const hostProblem = hostAccess.error
    ? hostAccess.error.message
    : requestGrant.error
      ? requestGrant.error.message
      : revokeGrant.error
        ? revokeGrant.error.message
        : stopHostAccess.error
          ? stopHostAccess.error.message
          : null;

  const run = (
    computer: ComputerProfile,
    action: "stop" | "reset" | "update",
  ) => {
    setBusy(rowId(computer));
    reset.close();
    update.close();
    setState.mutate(
      {
        action,
        computer: computer.computer,
        ...(computer.botId ? { botId: computer.botId } : {}),
      },
      { onSettled: () => setBusy(null) },
    );
  };

  /**
   * Whose computer a row is, in the words the rest of Admin uses.
   *
   * A person's computer is named for the person. An isolated Bot's is named for the Bot. On a shared
   * computer a row is one person's seat on one Bot, so it names both.
   */
  const titleOf = (computer: ComputerProfile): string => {
    if (isOwnBrowser(computer)) {
      if (personal) return "Your OpenBot browser";
      const owner = computer.person?.name ?? computer.person?.email;
      return owner
        ? `${owner}'s OpenBot browser`
        : "A person's OpenBot browser";
    }
    // One person, so a row is one of their Bots.
    if (personal) return computer.botId ? nameFor(computer.botId) : "Computer";
    const person =
      computer.person?.name ?? computer.person?.email ?? computer.personId;
    if (computer.kind === "person") {
      return computer.botId
        ? `${person} · ${nameFor(computer.botId)}`
        : `${person}'s computer`;
    }
    return computer.botId ? nameFor(computer.botId) : computer.computer;
  };

  /** What a row carries, said once before its state. */
  const scopeOf = (computer: ComputerProfile): string => {
    if (isOwnBrowser(computer)) return "Their own browser for Teach a Bot";
    if (computer.kind === "person") {
      return computer.botId
        ? "This person's profile and folder for this Bot"
        : "Runs every Bot this person uses";
    }
    return isolation === "shared"
      ? "This Bot's profile from before each person had their own"
      : "Isolated: a computer of its own, shared by everyone who uses it";
  };

  /** Whether its browser runs, and when it starts again. */
  const stateOf = (computer: ComputerProfile): string => {
    const since = computer.running
      ? `Browser running since ${new Date(computer.startedAt ?? "").toLocaleTimeString()}`
      : "No browser running";
    if (!isOwnBrowser(computer))
      return computer.running
        ? since
        : `${since}. It starts when the Bot next needs it.`;
    // In the team edition the row already says it is that person's browser for Teach a Bot.
    if (!personal) return since;
    return computer.running
      ? `${since}. You record in it with Teach a Bot.`
      : `${since}. It opens when you record with Teach a Bot.`;
  };

  const body = (
    <>
      {personal || agentId ? null : isolation === "shared" ? (
        <InlineNotice
          className="mt-4"
          title="Every person's Bots run on one computer."
          tone="warning"
        >
          Each person keeps their own browser profile and folder for each Bot,
          so logins aren't shared. A command one Bot runs can still read
          another's files. Set <CodeChip>COMPUTER_SUPERVISOR_URL</CodeChip> to
          give each person a computer of their own.
        </InlineNotice>
      ) : isolation === "per-person" ? (
        <InlineNotice
          className="mt-4"
          title="Each person has their own computer."
          tone="info"
        >
          Every Bot they use runs on it, public Bots made by other people
          included. Each Bot keeps its own browser profile and folder there, but
          a command one Bot runs can reach anything else on that person's
          computer. An isolated Bot has a computer of its own.
        </InlineNotice>
      ) : null}

      {/* On one Bot's page, folders only where they exist: inside OpenBot Desktop. */}
      {agentId && hostAccess.data?.desktop === false ? null : (
        <HostFoldersSection
          connected={hostAccess.data?.connected ?? false}
          desktop={hostAccess.data?.desktop !== false}
          grants={hostAccess.data?.grants ?? []}
          botIds={
            agentId ? [agentId] : (agents.data ?? []).map((agent) => agent.id)
          }
          loading={hostAccess.isPending || agents.isPending}
          nameFor={nameFor}
          onRetry={
            hostAccess.error ? () => void hostAccess.refetch() : undefined
          }
          retrying={hostAccess.isRefetching}
          seeds={seeds}
          onGrant={(botId) => requestGrant.mutate({ botId })}
          onRevoke={(grantId) => revokeGrant.mutate({ grantId })}
          onStop={() => stopHostAccess.mutate()}
          pending={hostAccess.data?.pending ?? []}
          personal={personal}
          problem={hostProblem}
          requestingBotId={
            requestGrant.isPending
              ? (requestGrant.variables?.botId ?? null)
              : null
          }
          revokingGrantId={
            revokeGrant.isPending
              ? (revokeGrant.variables?.grantId ?? null)
              : null
          }
          stopping={stopHostAccess.isPending}
        />
      )}

      {agentId && !admin ? null : (
        <PageSection
          title={
            agentId
              ? personal
                ? "Its browser"
                : "Its computer"
              : personal
                ? "Your Bots' browsers"
                : "Computers in this deployment"
          }
        >
          {setState.error ? (
            <InlineNotice className="mt-3">
              {setState.error.message}
            </InlineNotice>
          ) : null}
          {notSetUp ? (
            /* Not a failure, so no alarm and no Try again: the same answer would come back. */
            <InlineNotice
              className="mt-3"
              title={
                personal ? "Bot browsers are off" : "Bot computers are off"
              }
              tone="info"
            >
              {personal
                ? "OpenBot is running without a computer for your Bots, so there are no browsers to list."
                : "This deployment runs without a computer for its Bots, so there are none to list. Whoever runs the server can turn them on in its configuration."}
            </InlineNotice>
          ) : problem ? (
            <InlineNotice
              className="mt-3"
              onRetry={() => void fleet.refetch()}
              retrying={fleet.isRefetching}
              title={
                personal
                  ? "Couldn't load the browsers"
                  : "Couldn't load the computers"
              }
            >
              Check that OpenBot is running, then try again.
            </InlineNotice>
          ) : computers === null ? (
            <LoadingRows
              label={
                personal ? "Loading the browsers" : "Loading the computers"
              }
              rows={2}
            />
          ) : computers.length === 0 ? (
            <PageEmpty
              icon={IconDeviceDesktop}
              title={personal ? "No browsers yet" : "No computers yet"}
            >
              {personal
                ? "One starts the first time a Bot opens a page."
                : "One shows up the first time a Bot opens a page."}
            </PageEmpty>
          ) : (
            <PageRows>
              {computers.map((computer, index) => {
                const seed = computer.botId
                  ? seeds.get(computer.botId)
                  : undefined;
                return (
                  <StaggerItem index={index} key={rowId(computer)}>
                    <Item size="sm">
                      {/* A Bot's row carries the Bot's face; a person's own browser and a whole
                          computer carry a mark for what they are. */}
                      {isOwnBrowser(computer) ? (
                        <ItemMedia variant="icon">
                          <IconSchool />
                        </ItemMedia>
                      ) : seed && computer.botId ? (
                        <ItemMedia>
                          <AbstractAvatar
                            name={nameFor(computer.botId)}
                            seed={seed}
                            size={32}
                          />
                        </ItemMedia>
                      ) : (
                        <ItemMedia variant="icon">
                          <IconDeviceDesktop />
                        </ItemMedia>
                      )}
                      <ItemContent className="min-w-0">
                        <div className="flex flex-row flex-wrap items-center gap-x-2 gap-y-1">
                          <ItemTitle
                            className="max-w-full"
                            title={computer.computer}
                          >
                            <span className="truncate">
                              {titleOf(computer)}
                            </span>
                          </ItemTitle>
                          <StatusPill
                            dot
                            tone={computer.running ? "success" : "neutral"}
                          >
                            {computer.running ? "Running" : "Stopped"}
                          </StatusPill>
                          {computer.updateAvailable ? (
                            <StatusPill tone="warning">Older image</StatusPill>
                          ) : null}
                        </div>
                        <ItemDescription className="line-clamp-none">
                          {personal ? null : `${scopeOf(computer)} · `}
                          {stateOf(computer)}
                          {personal
                            ? null
                            : ` · ${
                                computer.egress === undefined
                                  ? "Egress not reported"
                                  : computer.egress === null
                                    ? "Leaves directly"
                                    : `Leaves through ${computer.egress}`
                              }`}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions className="max-sm:hidden">
                        {computer.updateAvailable ? (
                          <Button
                            aria-label="Update computer"
                            disabled={busy === rowId(computer)}
                            onClick={() => update.ask(computer)}
                            size="sm"
                            variant="secondary"
                          >
                            Update
                          </Button>
                        ) : null}
                        <Button
                          disabled={
                            busy === rowId(computer) || !computer.running
                          }
                          onClick={() => void run(computer, "stop")}
                          size="sm"
                          variant="outline"
                        >
                          {busy === rowId(computer)
                            ? "Working…"
                            : "Stop browser"}
                        </Button>
                        {personal && isOwnBrowser(computer) ? (
                          <Button
                            disabled={
                              busy === rowId(computer) ||
                              clearOwnBrowser.isPending
                            }
                            onClick={clearing.ask}
                            size="sm"
                            variant="outline"
                          >
                            Clear browser data
                          </Button>
                        ) : (
                          <Button
                            disabled={busy === rowId(computer)}
                            onClick={() => reset.ask(computer)}
                            size="sm"
                            variant="outline"
                          >
                            Reset
                          </Button>
                        )}
                      </ItemActions>
                      {/*
                       * On a phone the same actions sit behind one button at the row's end. Three
                       * buttons there wrapped into two loose lines under every row.
                       */}
                      <ItemActions className="self-start sm:hidden">
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                aria-label={`More for ${titleOf(computer)}`}
                                disabled={busy === rowId(computer)}
                                size="icon-sm"
                                type="button"
                                variant="ghost"
                              >
                                <IconDots />
                              </Button>
                            }
                          />
                          <DropdownMenuContent align="end" className="w-auto">
                            {computer.updateAvailable ? (
                              <DropdownMenuItem
                                onClick={() => update.ask(computer)}
                              >
                                Update
                              </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem
                              disabled={!computer.running}
                              onClick={() => void run(computer, "stop")}
                            >
                              Stop browser
                            </DropdownMenuItem>
                            {personal && isOwnBrowser(computer) ? (
                              <DropdownMenuItem
                                disabled={clearOwnBrowser.isPending}
                                onClick={clearing.ask}
                                variant="destructive"
                              >
                                Clear browser data
                              </DropdownMenuItem>
                            ) : (
                              <DropdownMenuItem
                                onClick={() => reset.ask(computer)}
                                variant="destructive"
                              >
                                Reset
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </ItemActions>
                    </Item>
                    {index !== computers.length - 1 && <Separator />}
                  </StaggerItem>
                );
              })}
            </PageRows>
          )}
        </PageSection>
      )}

      {/*
       * A DIALOG RATHER THAN AN INLINE CONFIRM. Resetting signs a Bot out of everything it has ever
       * logged into and cannot be undone, and the row it was confirmed on was one of several
       * identical-looking rows. The dialog names whose computer it is, so the sentence somebody
       * agrees to says which computer it destroys.
       */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) reset.close();
        }}
        open={reset.open}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {personal
                ? confirming?.botId
                  ? `Reset ${nameFor(confirming.botId)}'s browser?`
                  : "Reset the computer?"
                : `Reset ${confirming ? titleOf(confirming) : ""}?`}
            </DialogTitle>
            <DialogDescription>
              {confirming?.kind === "person" && !confirming.botId
                ? "Every Bot's profile on this person's computer is deleted. Each is signed out of every service and starts clean."
                : confirming && isOwnBrowser(confirming)
                  ? "Its profile is deleted. The person is signed out of every site they signed in to in it."
                  : "Its profile is deleted. The Bot is signed out of every service and starts clean."}{" "}
              You can't undo this.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={reset.close} size="sm" variant="outline">
              Cancel
            </Button>
            <Button
              disabled={
                reset.open && confirming !== null && busy === rowId(confirming)
              }
              onClick={() => {
                if (confirming) void run(confirming, "reset");
              }}
              size="sm"
              variant="destructive"
            >
              {reset.open && confirming !== null && busy === rowId(confirming)
                ? "Resetting…"
                : "Reset it"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ClearBrowserDialog
        clear={clearOwnBrowser}
        onOpenChange={clearing.setAsking}
        open={clearing.asking}
      />

      <Dialog
        onOpenChange={(open) => {
          if (!open) update.close();
        }}
        open={update.open}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Update {confirmingUpdate ? titleOf(confirmingUpdate) : ""}?
            </DialogTitle>
            <DialogDescription>
              It moves to the computer image {paths.deploymentName} now runs.
              Its files and sign-ins are kept. If it's running, it restarts and
              stops what it's doing.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={update.close} size="sm" variant="outline">
              Cancel
            </Button>
            <Button
              disabled={
                update.open &&
                confirmingUpdate !== null &&
                busy === rowId(confirmingUpdate)
              }
              onClick={() => {
                if (confirmingUpdate) void run(confirmingUpdate, "update");
              }}
              size="sm"
            >
              {update.open &&
              confirmingUpdate !== null &&
              busy === rowId(confirmingUpdate)
                ? "Updating…"
                : "Update it"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* What each button does, once, under the rows that carry them. Nothing to explain when
          the list is not there. */}
      {(agentId && !admin) || !computers?.length ? null : personal ? (
        <p className="mt-3 px-1 text-pretty text-muted-foreground text-xs leading-relaxed">
          Stop browser closes a browser and keeps its sign-ins. Reset deletes a
          Bot's browser profile and signs it out of everything.{" "}
          {computers.some(isOwnBrowser)
            ? "Clear browser data does the same for your OpenBot browser. "
            : null}
          Each shows in{" "}
          <Link className="underline underline-offset-4" {...paths.audit()}>
            {paths.auditLabel}
          </Link>
          .
        </p>
      ) : (
        <p className="mt-3 px-1 text-pretty text-muted-foreground text-xs leading-relaxed">
          Stop browser closes a computer's browsers and keeps their logins.
          Reset deletes the profiles and signs every Bot on it out of
          everything. Update moves a computer on an older image to the new one
          and keeps its files and sign-ins. All three show in{" "}
          <Link className="underline underline-offset-4" {...paths.audit()}>
            {paths.auditLabel}
          </Link>
          .
        </p>
      )}
      {children}
    </>
  );
  if (agentId || embedded) return body;
  return (
    <PageShell
      description={
        personal
          ? "Your Bots share one computer. Each Bot keeps its own browser profile there, which keeps it signed in. A command one Bot runs can still read another Bot's files."
          : "Each person's computer, and each isolated Bot's. Every Bot keeps its own browser profile on it, which keeps that Bot signed in. Resetting a computer signs every Bot on it out of everything."
      }
      title={personal ? "Computer" : "Computers"}
    >
      {body}
    </PageShell>
  );
}

type HostFoldersSectionProps = {
  botIds: string[];
  connected: boolean;
  /** This OpenBot runs in OpenBot Desktop. Without it no folder can ever be chosen here. */
  desktop: boolean;
  grants: HostFolderGrant[];
  loading: boolean;
  nameFor: (botId: string) => string;
  /** Reads the folders again, when it is the read that failed. */
  onRetry?: () => void;
  retrying: boolean;
  /** Each Bot's avatar seed. A Bot that is gone has none and gets its initial. */
  seeds: Map<string, string>;
  onGrant: (botId: string) => void;
  onRevoke: (grantId: string) => void;
  onStop: () => void;
  pending: HostAccessPendingOperation[];
  /**
   * The personal edition, where the person reading is the one OpenBot Desktop asks. In the team
   * edition the desktop's owner may be somebody else, so a waiting request names them instead.
   */
  personal: boolean;
  problem: string | null;
  requestingBotId: string | null;
  revokingGrantId: string | null;
  stopping: boolean;
};

function HostFoldersSection({
  botIds: knownBotIds,
  connected,
  desktop,
  grants,
  loading,
  nameFor,
  onRetry,
  retrying,
  seeds,
  onGrant,
  onRevoke,
  onStop,
  pending,
  personal,
  problem,
  requestingBotId,
  revokingGrantId,
  stopping,
}: HostFoldersSectionProps) {
  const paths = useManagePaths();
  const botIds = Array.from(
    new Set([
      ...knownBotIds,
      ...grants.map((grant) => grant.botId),
      // Stop folder access is addressed to every Bot ("*"), not one: it is no Bot's row.
      ...pending.map((one) => one.botId).filter((botId) => botId !== ALL_BOTS),
    ]),
  ).sort((left, right) => nameFor(left).localeCompare(nameFor(right)));

  return (
    <PageSection
      description="Choose folders a Bot can read on this computer. The desktop app asks before each edit or command. Access ends when you stop OpenBot."
      title="Folders on this computer"
    >
      {problem ? (
        <InlineNotice className="mt-3" onRetry={onRetry} retrying={retrying}>
          {problem}
        </InlineNotice>
      ) : null}

      {desktop && !connected && !loading ? (
        <InlineNotice
          className="mt-3"
          title="The desktop app is offline."
          tone="warning"
        >
          Open it to approve folders or run commands.
        </InlineNotice>
      ) : null}

      {loading ? (
        <LoadingRows label="Loading folders" media="avatar" rows={2} />
      ) : !desktop ? (
        <InlineNotice
          className="mt-3"
          title="Needs OpenBot Desktop"
          tone="info"
        >
          This OpenBot isn't running in the desktop app. Use OpenBot Desktop to
          let Bots read folders on this computer.
        </InlineNotice>
      ) : botIds.length === 0 ? (
        <PageEmpty icon={IconBolt} title="No Bots yet">
          Create one, then choose its folders.
        </PageEmpty>
      ) : (
        <PageRows>
          {botIds.map((botId, index) => {
            const seed = seeds.get(botId);
            return (
              <StaggerItem index={index} key={botId}>
                <Item size="sm">
                  <ItemMedia>
                    {seed ? (
                      <AbstractAvatar
                        name={nameFor(botId)}
                        seed={seed}
                        size={32}
                      />
                    ) : (
                      <Monogram name={nameFor(botId)} />
                    )}
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle>{nameFor(botId)}</ItemTitle>
                    <ItemDescription>
                      {summaryFor(botId, grants, pending)}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions className={ROW_ACTIONS}>
                    <Button
                      disabled={!connected || requestingBotId === botId}
                      onClick={() => onGrant(botId)}
                      size="sm"
                      variant="outline"
                    >
                      {requestingBotId === botId ? "Waiting…" : "Choose folder"}
                    </Button>
                  </ItemActions>
                  <FolderGrantList
                    botId={botId}
                    grants={grants}
                    onRevoke={onRevoke}
                    pending={pending}
                    personal={personal}
                    revokingGrantId={revokingGrantId}
                  />
                </Item>
                {index !== botIds.length - 1 && <Separator />}
              </StaggerItem>
            );
          })}
        </PageRows>
      )}

      {desktop ? (
        <div className="mt-3 flex flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1">
          <p className="text-pretty text-muted-foreground text-xs leading-relaxed">
            Folders are read-only. When a Bot needs to write, the desktop app
            asks you first.{" "}
            <Link className="underline underline-offset-4" {...paths.audit()}>
              Open {paths.auditLabel}
            </Link>
          </p>
          <Button
            disabled={!connected || stopping}
            onClick={onStop}
            size="sm"
            variant="outline"
          >
            {stopping ? "Stopping…" : "Stop folder access"}
          </Button>
        </div>
      ) : null}
    </PageSection>
  );
}

function FolderGrantList({
  botId,
  grants,
  onRevoke,
  pending,
  personal,
  revokingGrantId,
}: {
  botId: string;
  grants: HostFolderGrant[];
  onRevoke: (grantId: string) => void;
  pending: HostAccessPendingOperation[];
  personal: boolean;
  revokingGrantId: string | null;
}) {
  const botGrants = grants.filter(
    (grant) => grant.botId === botId && !grant.revoked,
  );
  const botPending = pending.filter((request) => request.botId === botId);

  if (botGrants.length === 0 && botPending.length === 0) return null;

  return (
    /* A line of its own under the row, lined up with the Bot's name. */
    <div className="flex basis-full flex-col gap-1.5 pl-11">
      {botGrants.map((grant) => (
        <div
          className={cn(
            surface.inset,
            "flex flex-row items-center gap-2.5 rounded-[8px] py-1.5 pr-1.5 pl-3",
          )}
          key={grant.id}
        >
          <IconFolder
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-sm">{grant.displayName}</p>
            <p className="text-muted-foreground text-xs">
              {personal
                ? "Read-only"
                : `Approved by ${ownerLabel(grant)} · Read-only`}
            </p>
          </div>
          <Button
            disabled={revokingGrantId === grant.id}
            onClick={() => onRevoke(grant.id)}
            size="sm"
            variant="ghost"
          >
            {revokingGrantId === grant.id ? "Revoking…" : "Revoke"}
          </Button>
        </div>
      ))}
      {botPending.map((request) => (
        <div
          className={cn(
            surface.inset,
            "flex flex-row items-start gap-2.5 rounded-[8px] px-3 py-2 text-sm",
          )}
          key={request.operationId}
        >
          <IconClockPause
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-warning"
          />
          <p className="min-w-0 text-pretty">
            {pendingSentence(request, personal)}
          </p>
        </div>
      ))}
    </div>
  );
}

function summaryFor(
  botId: string,
  grants: HostFolderGrant[],
  pending: HostAccessPendingOperation[],
) {
  const active = grants.filter(
    (grant) => grant.botId === botId && !grant.revoked,
  ).length;
  const waiting = pending.filter((request) => request.botId === botId).length;
  const parts = [];
  if (active > 0)
    parts.push(`${active} read-only ${active === 1 ? "folder" : "folders"}`);
  if (waiting > 0)
    parts.push(`${waiting} pending ${waiting === 1 ? "request" : "requests"}`);
  return parts.length > 0 ? parts.join(" · ") : "No folders approved.";
}

/** The Bot id Stop folder access is addressed to: every Bot at once. */
const ALL_BOTS = "*";

function ownerLabel(grant: { ownerName?: string; ownerEmail?: string }) {
  return grant.ownerName ?? grant.ownerEmail ?? "the desktop owner";
}

/**
 * What a folder request still open is waiting on, as a sentence.
 *
 * Reading and listing need nobody's answer, so they say only what is happening. A folder, a file
 * change or a command waits for the person at the computer: in the personal edition that is the
 * person reading, so it says OpenBot Desktop is asking them, in a window. It used to say "waiting for
 * approval from the desktop owner" to the desktop's owner, and "Listing files from the desktop owner".
 */
function pendingSentence(
  request: HostAccessPendingOperation,
  personal: boolean,
): string {
  switch (request.kind) {
    case "list_files":
      return "Listing files.";
    case "read_file":
      return "Reading a file.";
    case "cancel":
    case "stop":
      return "Stopping folder work.";
  }
  if (personal) {
    switch (request.kind) {
      case "write_file":
        return "A file change is waiting for you. OpenBot Desktop is asking you in a window.";
      case "run_command":
        return "A command is waiting for you or still running. OpenBot Desktop asks you in a window.";
      default:
        return "Folder access is waiting for you. OpenBot Desktop is asking you in a window.";
    }
  }
  const owner = ownerLabel(request);
  switch (request.kind) {
    case "write_file":
      return `File change waiting for approval from ${owner}, or to finish.`;
    case "run_command":
      return `Command waiting for approval from ${owner}, or to finish.`;
    default:
      return `Folder access waiting for approval from ${owner}.`;
  }
}
