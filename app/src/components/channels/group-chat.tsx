import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef } from "react";
import {
  QuestionNotice,
  type WaitingQuestion,
} from "@/components/approvals/question-notice";
import {
  ScrollToBottomButton,
  useChatAutoScroll,
} from "@/components/chat/scroll-to-bottom-button";
import { TranscriptSkeleton } from "@/components/skeletons";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  MessageContent,
  MessageHeader,
  Message as MessageRow,
} from "@/components/ui/message";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type ApprovalInboxData,
  answerPersonQuestionMutationOptions,
  approvalInboxOptions,
} from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { setChannelBusy } from "@/lib/channels/mutations";
import type { Attachment } from "@/lib/chat/attachment-types";
import {
  type GroupAttachmentInput,
  type GroupMessage,
  groupKeys,
  groupQueryOptions,
  sendGroupMessageMutationOptions,
} from "@/lib/groups";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { newId } from "@/lib/new-id";
import { cn } from "@/lib/utils";
import { useScrollToBottomOnKeyboard } from "@/lib/visual-viewport";
import { ChannelAvatar } from "./avatar";
import { BOT_PROSE, MINE_BUBBLE, THEIRS_BUBBLE } from "./bubble-styles";
import { Composer, toAgentOptions } from "./composer";
import { ComposerDrawer } from "./composer-drawer";
import { InlineNotice } from "./inline-notice";
import { SentFileCard } from "./sent-file-card";
import { TeamBotConsentCard } from "./team-bot-consent";
import { ThinkingIndicator } from "./thinking-indicator";
import { TRANSCRIPT_FADE } from "./transcript-fade";

/**
 * One conversation with several Bots, read from the server's shared transcript.
 *
 * Not the CopilotKit chat. Each Bot answers in a thread of its own on the server, so there is no one
 * agent for a browser run to bind to; the person posts a message, the server runs every addressed
 * Bot through the ordinary headless AG-UI path, and this draws what each of them said, attributed.
 * `@Name` in the composer addresses one Bot; otherwise every Bot answers, one after another.
 *
 * A Bot here can ask the person something (`ask_person`), as it can in a conversation of its own.
 * The question waits above the composer, and what the person sends while it does is their answer,
 * unless they address another Bot. The server puts the answer in the transcript and runs the Bot
 * that asked on it (`approvals/questions.ts`).
 */
export function GroupChat({ channelId }: { channelId: string }) {
  const queryClient = useQueryClient();
  const group = useQuery(groupQueryOptions(channelId));
  const me = useQuery(currentUserQueryOptions()).data;
  const send = useMutation(
    sendGroupMessageMutationOptions(queryClient, channelId),
  );
  const bots = group.data?.bots ?? [];
  const names = new Map(bots.map((bot) => [bot.id, bot.name]));
  // The people in it, as its members list names them: a person's line is headed with who sent it.
  const people = new Map(
    (group.data?.people ?? []).map((person) => [
      person.userId,
      person.name || person.email,
    ]),
  );
  const messages = group.data?.messages ?? [];
  const working = messages.some(
    (message) => message.status === "running" || message.status === "queued",
  );
  const isGroupBusy = send.isPending || working;
  useEffect(() => {
    if (!isGroupBusy) return;
    void setChannelBusy({ channelId, busy: true, queryClient });
    return () => {
      void setChannelBusy({ channelId, busy: false, queryClient });
    };
  }, [channelId, isGroupBusy, queryClient]);

  const inbox = useQuery(approvalInboxOptions());
  const question = groupQuestion(inbox.data, channelId);
  // The Bot whose conversation it is: for a hand-off, the one that handed the work on.
  const askerId = question?.conversationBotId ?? question?.botId;
  const asker = useQuery(agentListQueryOptions()).data?.find(
    (bot) => bot.id === askerId,
  );
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  const answerTo = async (text: string, asked: WaitingQuestion) => {
    await answer.mutateAsync({ id: asked.id, response: text });
    // The answer is in the transcript now, and the Bot's turn on it is queued.
    await queryClient.invalidateQueries({
      queryKey: groupKeys.detail(channelId),
    });
  };
  /*
   * The inbox is read every 10 s, and a Bot that asks ends its turn on the question. Read again the
   * moment the Bots stop, so the question is above the composer when the reply that asks it is.
   */
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working)
      void queryClient.invalidateQueries({
        queryKey: approvalInboxOptions().queryKey,
      });
    wasWorking.current = working;
  }, [working, queryClient]);

  /*
   * LAND AT THE BOTTOM BEFORE THE FIRST PAINT, THEN FOLLOW ONLY A READER WHO IS STILL THERE.
   *
   * This was `scrollIntoView` in a `useEffect`, which runs after the browser has painted: every
   * group chat showed its top for a frame and then jumped. A layout effect moves it before paint.
   * And it followed every new line unconditionally, pulling somebody reading an earlier answer back
   * down each time a Bot spoke; `atBottom` is where the reader was at their last scroll.
   */
  const {
    scrollerRef: viewportRef,
    stickToBottomRef: atBottom,
    showScrollButton,
    setScrollerNode,
    setContentNode,
    pinToBottom,
    scrollToBottom,
    scrollerProps,
  } = useChatAutoScroll({ followThreshold: 80 });
  useScrollToBottomOnKeyboard(viewportRef, pinToBottom);
  // Once per mount, which is once per channel: the route keys `GroupChat` on its channel id.
  const landed = useRef(false);
  const newest = messages.at(-1);
  const newestIsMine = newest !== undefined && newest.ownerUserId === me?.id;
  const lastKey = `${messages.length}:${newest?.status ?? ""}`;
  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (element === null || lastKey === "0:") return;
    if (
      shouldFollowGroup({
        landed: landed.current,
        atBottom: atBottom.current,
        newestIsMine,
      })
    ) {
      pinToBottom();
      landed.current = true;
    }
  }, [lastKey, newestIsMine, viewportRef, atBottom, pinToBottom]);

  // The composer docked from the first frame, so it never pops in under the transcript.
  if (group.isPending) return <TranscriptSkeleton channelId={channelId} />;
  // Only when nothing ever loaded: a refetch that fails keeps the conversation on screen.
  if (group.data === undefined)
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-6">
        <InlineNotice
          onRetry={() => void group.refetch()}
          retrying={group.isFetching}
        >
          Couldn't load this conversation.
        </InlineNotice>
      </div>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          className={cn(
            "no-scrollbar min-h-0 flex-1 overflow-y-auto",
            TRANSCRIPT_FADE,
          )}
          data-slot="group-chat-scroller"
          {...scrollerProps}
          ref={setScrollerNode}
        >
          <div
            className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-6"
            data-transcript-column
            ref={setContentNode}
          >
            {messages.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Say something to {bots.map((bot) => bot.name).join(" and ")}.
                Every Bot answers in turn; start with @Name to ask just one.
              </p>
            ) : null}
            {messages.map((message) => (
              <GroupLine
                key={message.id}
                message={message}
                name={
                  message.agentId
                    ? (names.get(message.agentId) ?? "A Bot no longer here")
                    : message.ownerUserId === me?.id
                      ? "You"
                      : // Only the people still in it are named: someone taken out is no longer the reader's to see.
                        people.get(message.ownerUserId) || "Someone who left"
                }
                answeredBy={
                  message.answeredBy
                    ? (names.get(message.answeredBy) ?? "another Bot")
                    : undefined
                }
                mine={message.ownerUserId === me?.id}
              />
            ))}
          </div>
        </div>
        <ScrollToBottomButton
          onClick={scrollToBottom}
          visible={showScrollButton}
        />
      </div>
      {/* The same column and the same compact composer as a conversation with one Bot. */}
      <div className="mx-auto w-full max-w-[calc(var(--container-3xl)+2rem)] shrink-0 px-4 pb-4 max-md:pb-[max(0.75rem,calc(env(safe-area-inset-bottom,0px)*0.6))] max-md:[[data-keyboard-open]_&]:pb-2">
        {send.error ? (
          <p className="pb-2 text-sm text-destructive" role="alert">
            {send.error.message}
          </p>
        ) : null}
        {answer.error ? (
          <p className="pb-2 text-sm text-destructive" role="alert">
            {answer.error.message}
          </p>
        ) : null}
        {/* The same drawer a conversation with one Bot draws its question in. */}
        {question ? (
          <ComposerDrawer>
            <QuestionNotice
              avatarSeed={asker?.avatarSeed || (askerId ?? question.id)}
              botId={askerId ?? undefined}
              botName={
                (askerId && names.get(askerId)) || asker?.name || "A Bot"
              }
              onAnswered={(text) => answerTo(text, question)}
              question={question}
            />
          </ComposerDrawer>
        ) : null}
        <Composer
          agents={toAgentOptions(bots)}
          channelId={channelId}
          className="relative mt-auto w-full"
          commands={[]}
          compact
          disabled={bots.length === 0}
          pending={send.isPending || answer.isPending || working}
          autoFocus
          onSubmit={async (draft) => {
            const attachments = groupAttachmentsOf(draft.attachments);
            if (!draft.text && attachments.length === 0) return;
            if (
              question &&
              draft.text &&
              attachments.length === 0 &&
              (!draft.agentId || draft.agentId === askerId)
            ) {
              await answerTo(draft.text, question);
              return;
            }
            await send.mutateAsync({
              id: newId(),
              text: draft.text,
              agentId: draft.agentId,
              ...(attachments.length > 0 ? { attachments } : {}),
            });
          }}
        />
      </div>
    </div>
  );
}

/**
 * The newest open question a Bot asked in this group, from an inbox read. Each Bot here asks from a
 * thread of its own, so it is found by the conversation, not by a thread.
 */
export function groupQuestion(
  inbox: ApprovalInboxData | undefined,
  channelId: string,
): WaitingQuestion | undefined {
  return inbox?.questions.find((question) => question.channelId === channelId);
}

/** One attributed line: a person's bubble, and a Bot's named reply on the left. */
function GroupLine({
  message,
  name,
  answeredBy,
  mine,
}: {
  message: GroupMessage;
  name: string;
  answeredBy?: string;
  mine: boolean;
}) {
  if (message.agentId === null)
    return (
      <MessageRow align={mine ? "end" : "start"}>
        <MessageContent>
          {mine ? null : (
            <MessageHeader className="text-xs font-medium text-muted-foreground">
              {name}
            </MessageHeader>
          )}
          {message.text ? (
            <Bubble align={mine ? "end" : "start"} variant="muted">
              <BubbleContent className={mine ? MINE_BUBBLE : THEIRS_BUBBLE}>
                <span className="whitespace-pre-wrap">{message.text}</span>
              </BubbleContent>
            </Bubble>
          ) : null}
          {message.files && message.files.length > 0 ? (
            <div
              className={cn(
                "flex flex-wrap gap-2",
                mine ? "justify-end self-end" : "justify-start",
              )}
              data-slot="message-attachments"
            >
              {message.files.map((file) => (
                <SentFileCard compact file={file} key={file.attachmentId} />
              ))}
            </div>
          ) : null}
        </MessageContent>
      </MessageRow>
    );
  return (
    <MessageRow align="start" data-speaker={message.agentId}>
      <div className="shrink-0 pt-0.5">
        <ChannelAvatar participantIds={[message.agentId]} size={24} />
      </div>
      <MessageContent>
        <MessageHeader className="text-xs font-medium text-muted-foreground">
          {name}
          {answeredBy ? ` · answer from ${answeredBy}` : null}
        </MessageHeader>
        {(message.status === "running" || message.status === "queued") &&
        !message.text ? (
          <ThinkingIndicator>Thinking</ThinkingIndicator>
        ) : message.status === "waiting" ? (
          /*
           * Only the person whose turn it was can answer what the Bot is waiting on, on the Bot's
           * page. Everyone else reads why it waits, in words the server writes for them, and is
           * given nothing to do: the link would open a page with nothing of theirs to answer.
           */
          <p className="text-sm text-muted-foreground" role="status">
            {message.reason ??
              (mine
                ? "Waiting for your response."
                : "Waiting for someone else to answer.")}
            {mine ? (
              <>
                {" "}
                <Link
                  className="rounded-xs underline underline-offset-4 decoration-foreground/30 transition-colors duration-fast ease-out hover:text-foreground hover:decoration-foreground"
                  params={{ agentId: message.agentId }}
                  to="/bots/$agentId"
                >
                  Open {name}
                </Link>
              </>
            ) : null}
          </p>
        ) : message.consent ? (
          // Only the person whose account it asked for can answer; everyone else sees the ask.
          mine ? (
            <TeamBotConsentCard
              botId={message.consent.botId}
              message={message.text}
              serverId={message.consent.serverId}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Asked someone else for permission to use their own{" "}
              {message.consent.serverId} account.
            </p>
          )
        ) : message.status === "failed" && message.declined ? (
          // A reply its person chose not to share is a choice, not a fault: a notice, never red.
          <p className="text-sm text-muted-foreground" role="status">
            {message.text}
          </p>
        ) : message.status === "failed" ? (
          <p className="text-sm text-destructive" role="alert">
            {message.text || "This Bot couldn't answer."}
          </p>
        ) : (
          <>
            <Bubble
              align="start"
              aria-busy={message.status === "running"}
              variant="ghost"
              className="w-full"
            >
              <BubbleContent className={cn("w-full", BOT_PROSE)}>
                <BotMarkdown
                  components={markdownComponents}
                  plugins={markdownPlugins}
                  remarkPlugins={replyRemarkPlugins}
                >
                  {message.text}
                </BotMarkdown>
              </BubbleContent>
            </Bubble>
            {/*
             * The files the Bot sent from its computer with this reply, each as the card a
             * conversation of its own draws, under its words: the reply is all a group keeps of a
             * turn, so without them the file was a name in the words and nothing to open.
             */}
            {message.files?.map((file) => (
              <SentFileCard file={file} key={file.attachmentId} />
            ))}
          </>
        )}
      </MessageContent>
    </MessageRow>
  );
}

/**
 * Whether a scrolled element is close enough to its end to count as reading the newest line.
 *
 * Exported so it can be checked without mounting anything.
 */
export function isNearBottom(
  element: { scrollTop: number; scrollHeight: number; clientHeight: number },
  threshold = 80,
): boolean {
  return (
    element.scrollHeight - element.scrollTop - element.clientHeight <= threshold
  );
}

/**
 * Whether the group chat moves to its newest line.
 *
 * Always on opening, and always for the person's own message: they just sent it and are looking for
 * it. A Bot's line only for a reader already at the bottom, so somebody reading an earlier answer
 * keeps their place.
 *
 * Exported so it can be checked without mounting anything.
 */
/** Convert uploaded composer attachments into the group message send payload. */
function groupAttachmentsOf(
  attachments: readonly Attachment[] | undefined,
): GroupAttachmentInput[] {
  const result: GroupAttachmentInput[] = [];
  for (const attachment of attachments ?? []) {
    if (attachment.source.type !== "url") continue;
    const id = /^\/api\/attachments\/([^/?#]+)$/.exec(
      attachment.source.value,
    )?.[1];
    if (!id) continue;
    const metadata = attachment.metadata as
      | { filename?: unknown; sizeBytes?: unknown }
      | undefined;
    const name =
      attachment.filename ??
      (typeof metadata?.filename === "string"
        ? metadata.filename
        : "Attachment");
    const sizeBytes =
      typeof attachment.size === "number"
        ? attachment.size
        : typeof metadata?.sizeBytes === "number"
          ? metadata.sizeBytes
          : undefined;
    result.push({
      id,
      name,
      mimeType: attachment.source.mimeType ?? "application/octet-stream",
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    });
  }
  return result;
}

export function shouldFollowGroup({
  landed,
  atBottom,
  newestIsMine,
}: {
  landed: boolean;
  atBottom: boolean;
  newestIsMine: boolean;
}): boolean {
  return !landed || atBottom || newestIsMine;
}
