import {
  IconBrandSlack,
  IconBrandTeams,
  IconChevronRight,
  IconDeviceMobileMessage,
  IconSend,
} from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useEffect, useId, useState } from "react";
import { GlassPane, PANE_SOLID } from "@/components/bots/glass-pane";
import {
  BotEmpty,
  BotRows,
  InlineError,
  LIQUID_INSET,
  Pill,
  RowsShimmer,
} from "@/components/bots/liquid";
import { PageSection } from "@/components/layout/page-shell";
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from "@/components/liquid-glass/glass-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { useBotNames } from "@/lib/agents/bot-names";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { conversationLabel } from "@/lib/channels/label";
import { channelListQueryOptions } from "@/lib/channels/queries";
import {
  type ChatLink,
  confirmSmsMutationOptions,
  deliveryQueryOptions,
  type Reachability,
  removeDeliveryBindingMutationOptions,
  startChatLinkMutationOptions,
  startSmsMutationOptions,
} from "@/lib/delivery";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * The phone verification waiting for its code, kept for the tab.
 *
 * Only the challenge id lives in the page, and the text with the code arrives on the person's
 * phone a moment after they may have looked away: leaving and coming back used to drop the box to
 * type it into, with no way to confirm the code they had just been sent.
 */
const PENDING_SMS = "openbot.reachability.pendingSms";
function readPending(): string {
  try {
    return sessionStorage.getItem(PENDING_SMS) ?? "";
  } catch {
    return "";
  }
}
function writePending(id: string) {
  try {
    if (id) sessionStorage.setItem(PENDING_SMS, id);
    else sessionStorage.removeItem(PENDING_SMS);
  } catch {
    /* A browser that keeps nothing still confirms within the visit. */
  }
}

type Transport = Reachability["bindings"][number]["transport"];
type ChatPlatform = ChatLink["platform"];

/** A one-time link message, the conversation and Bot it links, and when it stops working. */
type HeldLink = ChatLink & {
  channelId: string;
  agentId: string;
  expiresAt: number;
};

const TRANSPORT: Record<
  Transport,
  { link: string; icon: typeof IconBrandSlack; summary: string }
> = {
  slack: {
    link: "Link Slack",
    icon: IconBrandSlack,
    summary: "Continue a conversation from Slack.",
  },
  teams: {
    link: "Link Microsoft Teams",
    icon: IconBrandTeams,
    summary: "Continue a conversation from Microsoft Teams.",
  },
  sms: {
    link: "Connect a phone",
    icon: IconDeviceMobileMessage,
    summary: "Continue a conversation by text message.",
  },
};

/**
 * Continuing a conversation in Slack, Microsoft Teams or by text message. Given a Bot, only that
 * Bot's conversations and destinations, and no Bot to pick.
 *
 * The destinations already connected are rows with a Disconnect each. Connecting one is a row per
 * transport that opens a dialog, because it is several inputs — a conversation, then an account or
 * a phone number — and the answer is a code to send back.
 */
export function ReachingYou({ agentId: fixedBot }: { agentId?: string }) {
  const reach = useQuery(deliveryQueryOptions());
  // People read Bots by name; the id is what the list used to show.
  const botName = useBotNames();
  const [challengeId, setChallengeId] = useState(readPending);
  useEffect(() => writePending(challengeId), [challengeId]);
  const [connecting, setConnecting] = useState<Transport | null>(null);
  /*
   * The last link message per platform, held here rather than in the dialog: the dialog unmounts
   * when it closes, and the code is only useful once it has been sent from Slack or Teams, which is
   * exactly when somebody closes it to go and do that. Dropped once it has expired.
   */
  const [links, setLinks] = useState<Partial<Record<ChatPlatform, HeldLink>>>(
    {},
  );
  const heldLink = (transport: Transport) => {
    if (transport === "sms") return undefined;
    const held = links[transport];
    return held && held.expiresAt > Date.now() ? held : undefined;
  };
  const remove = useMutation(removeDeliveryBindingMutationOptions(queryClient));
  // The destination a Disconnect was pressed on, held while the alert asks.
  const [disconnecting, setDisconnecting] = useState<
    Reachability["bindings"][number] | null
  >(null);
  // Who can turn a transport on decides what a row that can't act says: "Admin needed" to
  // everybody else, "Not set up" to the admin, who needs no telling to ask one.
  const admin = useQuery(currentUserQueryOptions()).data?.role === "admin";
  const destinations = reach.data?.bindings.filter(
    (binding) =>
      binding.enabled &&
      (fixedBot === undefined || binding.agentId === fixedBot),
  );
  /*
   * A transport the deployment cannot reach is a row that says why rather than one that opens a
   * dialog whose every button is disabled. A phone with a code already on its way stays reachable,
   * so the code can still be confirmed.
   */
  const open = (transport: Transport) =>
    !!reach.data?.available[transport] ||
    (transport === "sms" && challengeId !== "");
  const summary = (transport: Transport) => {
    if (transport === "sms" && challengeId) {
      return "A verification code is on its way. Enter it to finish.";
    }
    if (heldLink(transport)) {
      return "Your link code is ready to send. Open this to see it again.";
    }
    if (open(transport)) return TRANSPORT[transport].summary;
    // The row's pill already says it isn't set up; this says what has to happen.
    return transport === "sms"
      ? "An admin has to turn on text messages first."
      : "An admin has to turn on Slack and Teams first.";
  };
  const destinationName = (binding: Reachability["bindings"][number]) =>
    binding.transport === "slack"
      ? "Slack"
      : binding.transport === "teams"
        ? "Microsoft Teams"
        : binding.address;

  return (
    <>
      {fixedBot === undefined ? (
        <p className="mt-6 text-muted-foreground text-sm">
          Your devices, recent deliveries, and where each kind of update goes
          are in{" "}
          <Link
            className="underline underline-offset-4"
            to="/settings/notifications"
          >
            Settings → Notifications
          </Link>
          .
        </p>
      ) : null}
      <PageSection title="Connected destinations">
        {reach.isPending ? (
          <RowsShimmer label="Loading connected destinations" rows={1} />
        ) : reach.error || !destinations ? (
          <InlineError
            onRetry={() => void reach.refetch()}
            retrying={reach.isFetching}
          >
            Couldn't load where this reaches you.
          </InlineError>
        ) : destinations.length === 0 ? (
          <BotEmpty compact icon={IconSend}>
            Nothing is connected yet.
          </BotEmpty>
        ) : (
          <BotRows>
            {destinations.map((binding, index) => {
              const Icon = TRANSPORT[binding.transport].icon;
              return (
                <Fragment key={binding.id}>
                  {index > 0 ? <Separator /> : null}
                  <Item size="sm">
                    <ItemMedia variant="icon">
                      <Icon />
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      <ItemTitle className="tabular-nums">
                        {destinationName(binding)}
                      </ItemTitle>
                      <ItemDescription>
                        {botName(binding.agentId)}
                        {binding.optedOutAt
                          ? " · You texted STOP. Text START to resume."
                          : null}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Button
                        className="rounded-full"
                        disabled={remove.isPending}
                        onClick={() => {
                          remove.reset();
                          setDisconnecting(binding);
                        }}
                        size="sm"
                        variant="outline"
                      >
                        Disconnect
                      </Button>
                    </ItemActions>
                  </Item>
                </Fragment>
              );
            })}
          </BotRows>
        )}
      </PageSection>
      {/* With nothing read there is no telling which of these can be connected, and the error
          above already says so once. */}
      {reach.error && !reach.data ? null : (
        <PageSection
          description="In a Slack or Teams channel that others can read, the Bot replies to you in a direct message."
          title="Connect a conversation"
        >
          {reach.data ? (
            <BotRows>
              {(Object.keys(TRANSPORT) as Transport[]).map(
                (transport, index) => {
                  const Icon = TRANSPORT[transport].icon;
                  const opens = open(transport);
                  return (
                    <Fragment key={transport}>
                      {index > 0 ? <Separator /> : null}
                      <Item
                        render={
                          opens ? (
                            <button
                              onClick={() => setConnecting(transport)}
                              type="button"
                            />
                          ) : undefined
                        }
                        size="sm"
                      >
                        {/* A row that can't act is drawn as one: a faded mark, a quieter title and
                            a pill that says who can change it. */}
                        <ItemMedia
                          className={cn(!opens && "[&_svg]:opacity-45")}
                          variant="icon"
                        >
                          <Icon />
                        </ItemMedia>
                        <ItemContent className="min-w-0">
                          <ItemTitle
                            className={cn(
                              "flex-wrap gap-y-1",
                              !opens && "text-muted-foreground",
                            )}
                          >
                            {TRANSPORT[transport].link}
                            {opens ? null : (
                              <Pill>
                                {admin ? "Not set up" : "Admin needed"}
                              </Pill>
                            )}
                          </ItemTitle>
                          <ItemDescription>
                            {summary(transport)}
                          </ItemDescription>
                        </ItemContent>
                        {opens ? (
                          <ItemActions>
                            <IconChevronRight className="size-4 text-muted-foreground" />
                          </ItemActions>
                        ) : null}
                      </Item>
                    </Fragment>
                  );
                },
              )}
            </BotRows>
          ) : (
            <RowsShimmer label="Loading what you can connect" rows={3} />
          )}
        </PageSection>
      )}
      <GlassDialog
        alert
        onOpenChange={(next) => {
          if (!next) setDisconnecting(null);
        }}
        open={disconnecting !== null}
      >
        <GlassPane>
          <GlassDialogTitle>
            Disconnect {disconnecting ? destinationName(disconnecting) : ""}?
          </GlassDialogTitle>
          <GlassDialogDescription>
            {disconnecting ? botName(disconnecting.agentId) : "The Bot"} stops
            continuing the conversation there. You can connect it again.
          </GlassDialogDescription>
          {remove.error ? (
            <p className="text-destructive text-sm leading-5" role="alert">
              {remove.error.message}
            </p>
          ) : null}
          <GlassDialogFooter>
            <GlassDialogClose>Cancel</GlassDialogClose>
            {/* They chose Disconnect, so the answer that confirms it is the main action. */}
            <GlassDialogClose
              action={async () => {
                if (disconnecting) await remove.mutateAsync(disconnecting.id);
              }}
              disabled={remove.isPending}
              className={PANE_SOLID}
              variant="solid"
            >
              {remove.isPending ? "Disconnecting…" : "Disconnect"}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassPane>
      </GlassDialog>
      {connecting && reach.data ? (
        <ConnectDialog
          available={reach.data.available}
          botName={botName}
          challengeId={challengeId}
          fixedBot={fixedBot}
          linked={heldLink(connecting)}
          onChallenge={setChallengeId}
          onClose={() => setConnecting(null)}
          onLinked={(link) =>
            setLinks((prior) => ({ ...prior, [link.platform]: link }))
          }
          transport={connecting}
        />
      ) : null}
    </>
  );
}

/**
 * Choose the conversation, then link an account or verify a phone. Linking an account answers with a
 * one-time `link <code>` message to send to the OpenBot app; a phone answers with a text carrying a
 * code to type back here.
 */
function ConnectDialog({
  transport,
  available,
  fixedBot,
  botName,
  challengeId,
  linked,
  onChallenge,
  onLinked,
  onClose,
}: {
  transport: Transport;
  available: Reachability["available"];
  fixedBot: string | undefined;
  botName: (id: string) => string;
  challengeId: string;
  /** The link message this platform last answered with, while it still works. */
  linked: HeldLink | undefined;
  onChallenge: (id: string) => void;
  onLinked: (link: HeldLink) => void;
  onClose: () => void;
}) {
  const formId = useId();
  const channels = useInfiniteQuery(channelListQueryOptions());
  // Reopened with a link message still held, the dialog shows the conversation it links.
  const [channelId, setChannelId] = useState(linked?.channelId ?? "");
  const [pickedBot, setAgentId] = useState(linked?.agentId ?? "");
  const agentId = fixedBot ?? pickedBot;
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const link = useMutation(startChatLinkMutationOptions());
  const sms = useMutation(startSmsMutationOptions());
  const confirm = useMutation(confirmSmsMutationOptions(queryClient));
  const startLink = (platform: ChatPlatform) =>
    link.mutate(
      { channelId, agentId, platform },
      {
        onSuccess: (result) => {
          onLinked({
            ...result,
            channelId,
            agentId,
            expiresAt: Date.now() + result.expiresInMinutes * 60_000,
          });
          setCopied(false);
        },
      },
    );
  const conversations =
    channels.data?.filter(
      (channel) =>
        channel.active &&
        (fixedBot === undefined || channel.agentIds.includes(fixedBot)),
    ) ?? [];
  const selected = channels.data?.find((channel) => channel.id === channelId);
  const chosen = !!agentId && !!channelId;
  const error = channels.error ?? link.error ?? sms.error ?? confirm.error;

  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{TRANSPORT[transport].link}</DialogTitle>
          <DialogDescription>
            Each account or phone number works with one conversation at a time.
            Linking it here moves it from the one it's linked to now.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 grid gap-4 overflow-y-auto">
          <Field>
            <FieldLabel htmlFor={`${formId}-conversation`}>
              Conversation
            </FieldLabel>
            <Select
              items={Object.fromEntries(
                conversations.map((channel) => [
                  channel.id,
                  conversationLabel(channel),
                ]),
              )}
              onValueChange={(next) => {
                setChannelId(typeof next === "string" ? next : "");
                if (fixedBot === undefined) setAgentId("");
              }}
              value={channelId || null}
            >
              <SelectTrigger className="w-full" id={`${formId}-conversation`}>
                <SelectValue placeholder="Choose a conversation" />
              </SelectTrigger>
              <SelectContent>
                {conversations.map((channel) => (
                  <SelectItem key={channel.id} value={channel.id}>
                    {conversationLabel(channel)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {fixedBot === undefined ? (
            <Field>
              <FieldLabel htmlFor={`${formId}-bot`}>Bot</FieldLabel>
              <Select
                items={Object.fromEntries(
                  (selected?.agentIds ?? []).map((id) => [id, botName(id)]),
                )}
                onValueChange={(next) =>
                  setAgentId(typeof next === "string" ? next : "")
                }
                value={pickedBot || null}
              >
                <SelectTrigger className="w-full" id={`${formId}-bot`}>
                  <SelectValue placeholder="Choose a Bot" />
                </SelectTrigger>
                <SelectContent>
                  {selected?.agentIds.map((id) => (
                    <SelectItem key={id} value={id}>
                      {botName(id)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          {channels.hasNextPage ? (
            <Button
              className="justify-self-start rounded-full"
              onClick={() => channels.fetchNextPage()}
              size="sm"
              variant="outline"
            >
              Load more conversations
            </Button>
          ) : null}
          {transport === "sms" ? (
            <>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  sms.mutate(
                    { channelId, agentId, phone },
                    { onSuccess: onChallenge },
                  );
                }}
              >
                <Field>
                  <FieldLabel htmlFor={`${formId}-phone`}>
                    Phone number
                  </FieldLabel>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <Input
                      id={`${formId}-phone`}
                      onChange={(event) => setPhone(event.target.value)}
                      pattern="\+[1-9][0-9]{7,14}"
                      placeholder="+15551234567"
                      required
                      type="tel"
                      value={phone}
                    />
                    <Button
                      className="shrink-0 rounded-full max-sm:self-end"
                      disabled={!chosen || !available.sms || sms.isPending}
                      size="sm"
                      type="submit"
                      variant={challengeId ? "outline" : "default"}
                    >
                      Send verification code
                    </Button>
                  </div>
                </Field>
              </form>
              {challengeId ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    confirm.mutate(
                      { challengeId, code },
                      {
                        onSuccess: () => {
                          onChallenge("");
                          setCode("");
                          onClose();
                        },
                      },
                    );
                  }}
                >
                  <Field>
                    <FieldLabel htmlFor={`${formId}-code`}>
                      Verification code
                    </FieldLabel>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <Input
                        autoComplete="one-time-code"
                        id={`${formId}-code`}
                        onChange={(event) => setCode(event.target.value)}
                        required
                        value={code}
                      />
                      <Button
                        className="shrink-0 rounded-full max-sm:self-end"
                        disabled={confirm.isPending}
                        size="sm"
                        type="submit"
                      >
                        Confirm phone
                      </Button>
                    </div>
                  </Field>
                </form>
              ) : null}
            </>
          ) : linked ? (
            <div
              className={cn(
                LIQUID_INSET,
                "flex flex-col gap-3 rounded-[12px] p-4",
              )}
            >
              <p className="text-pretty text-muted-foreground text-sm tabular-nums">
                Send this message to the OpenBot app in a direct message in{" "}
                {linked.platform === "teams" ? "Microsoft Teams" : "Slack"}{" "}
                within {Math.ceil((linked.expiresAt - Date.now()) / 60_000)}{" "}
                minutes. It links that account to this conversation and Bot.
              </p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-[8px] bg-foreground/[0.06] px-3 py-2 font-medium font-mono text-sm">
                  {linked.command}
                </code>
                <Button
                  className="shrink-0 rounded-full"
                  onClick={async () => {
                    await navigator.clipboard.writeText(linked.command);
                    setCopied(true);
                  }}
                  size="sm"
                  variant="outline"
                >
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
            </div>
          ) : null}
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            className="rounded-full"
            onClick={onClose}
            size="sm"
            variant="outline"
          >
            Close
          </Button>
          {/* A phone's two steps each submit their own field, beside it. */}
          {transport === "sms" ? null : (
            <Button
              className="rounded-full"
              disabled={!chosen || !available[transport] || link.isPending}
              onClick={() => startLink(transport)}
              size="sm"
            >
              {TRANSPORT[transport].link}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
