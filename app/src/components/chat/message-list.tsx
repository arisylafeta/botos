import { answeredBy, handedOffBy } from "@openbot/shared/handoff-markers";
import type { ClassifiedRunError } from "@openbot/shared/run-error";
import { IconChevronRight, IconX } from "@tabler/icons-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { BOT_PROSE, MINE_BUBBLE } from "@/components/channels/bubble-styles";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { ThinkingIndicator } from "@/components/channels/thinking-indicator";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { MessageContent, Message as MessageRow } from "@/components/ui/message";
import type {
  BotChatMessage,
  SubmitToolOutputPayload,
  SubmitToolOutputResult,
} from "@/lib/chat/types";
import {
  ArtifactLinkProvider,
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { cn } from "@/lib/utils";
import { useScrollToBottomOnKeyboard } from "@/lib/visual-viewport";
import {
  AssistantMessageActions,
  extractAssistantText,
} from "./assistant-message-actions";
import {
  BackgroundEventRow,
  parseBackgroundEvent,
} from "./background-event-row";
import { RunErrorCard } from "./run-error-card";
import {
  ScrollToBottomButton,
  useChatAutoScroll,
} from "./scroll-to-bottom-button";
import {
  describeToolActivity,
  isFoldableToolPart,
  summarizeToolRun,
  type ToolBotInfo,
  type ToolPartLike,
  ToolPartRenderer,
} from "./tool-part-renderer";

export type MessageListProps = {
  messages: readonly BotChatMessage[];
  isStreaming: boolean;
  loading?: boolean;
  activeRunId?: string | null;
  agentId?: string;
  /** The Bot's name and seed. The working bar that uses them lives over the composer. */
  botName: string;
  botSeed: string;
  computerId?: string;
  /** Optional lookup for peer Bots (name, avatar seed, and direct conversation link). */
  botOf?: (botIdOrName: string) => ToolBotInfo | undefined;
  intro?: ReactNode;
  notice?: ReactNode;
  liveVoiceTurns?: ReactNode;
  workingExtra?: ReactNode;
  error?: string | null;
  /** Non-run action/load error shown as a plain dismissible notice without Retry. */
  noticeError?: string | null;
  onDismissNoticeError?: () => void;
  onRetry?: () => void | Promise<void>;
  retrying?: boolean;
  onLogError?: (details: ClassifiedRunError) => void | Promise<void>;
  onSubmitToolOutput?: (
    payload: SubmitToolOutputPayload,
  ) => Promise<SubmitToolOutputResult>;
  onOpenArtifact?: (artifactId: string) => void;
  /** Re-runs the preceding user turn for the latest completed assistant message. */
  onRetryMessage?: (assistantMessageId: string) => void;
};

type ChatPart = BotChatMessage["parts"][number];
type ToolPart = ToolPartLike & ChatPart;

function isToolPart(part: ChatPart): part is ToolPart {
  return (
    (part.type.startsWith("tool-") || part.type === "dynamic-tool") &&
    "toolCallId" in part
  );
}

/** Parts that draw nothing (step boundaries, empty text, data parts) never split a run of tools. */
function drawsSomething(part: ChatPart): boolean {
  if (part.type === "text" || part.type === "reasoning") {
    return part.text.trim().length > 0;
  }
  return part.type === "file" || isToolPart(part);
}

function isRunning(part: ToolPartLike): boolean {
  return part.state === "input-streaming" || part.state === "input-available";
}

/**
 * What the working bar over the composer says while a Bot has the turn, read off the newest part
 * of the reply: the tool it is running ("Searching the web · Bitcoin price today"), or Thinking /
 * Writing. Null when nothing is streaming.
 */
export function deriveLiveWorkingLabel(
  messages: readonly BotChatMessage[],
  isStreaming: boolean,
): string | null {
  if (!isStreaming) return null;
  const last = messages.at(-1);
  if (last?.role !== "assistant") return "Thinking";
  const part = last.parts.findLast(drawsSomething);
  if (!part) return "Thinking";
  if (isToolPart(part)) {
    return isRunning(part) ? describeToolActivity(part, true) : "Thinking";
  }
  if (part.type === "text") return "Writing";
  return "Thinking";
}

type Segment =
  | { kind: "part"; part: ChatPart; index: number }
  | { kind: "tools"; parts: ToolPart[] };

/** Consecutive foldable tool calls gather into one segment; everything else stands alone. */
function segmentParts(parts: readonly ChatPart[]): Segment[] {
  const segments: Segment[] = [];
  parts.forEach((part, index) => {
    if (!drawsSomething(part)) return;
    if (isToolPart(part) && isFoldableToolPart(part)) {
      const prev = segments.at(-1);
      if (prev?.kind === "tools") prev.parts.push(part);
      else segments.push({ kind: "tools", parts: [part] });
      return;
    }
    segments.push({ kind: "part", part, index });
  });
  return segments;
}

/** A finished run of background tool calls: one quiet trigger with a smooth 2px columnar trace rail. */
function ToolRunDisclosure({
  parts,
  renderTool,
}: {
  parts: readonly ToolPart[];
  renderTool: (part: ToolPart) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const contentId = useId();

  return (
    <div
      className="my-1.5 min-w-0"
      data-open={open || undefined}
      data-slot="tool-run"
    >
      <button
        aria-controls={contentId}
        aria-expanded={open}
        className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full py-0.5 font-medium text-[13px] text-muted-foreground leading-5 outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
        onClick={() => setOpen((prev) => !prev)}
        type="button"
      >
        <span className="truncate">{summarizeToolRun(parts)}</span>
        <IconChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground/80 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
            open && "rotate-90",
          )}
          stroke={2}
        />
      </button>
      <div
        aria-hidden={!open || undefined}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
        id={contentId}
        inert={!open || undefined}
      >
        <div className="overflow-hidden">
          <div
            className={cn(
              "mt-1.5 mb-1 ml-1.5 flex flex-col gap-0.5 border-foreground/20 border-l-2 pl-3.5 dark:border-white/22",
              open && "tool-trace-rail",
            )}
          >
            {parts.map(renderTool)}
          </div>
        </div>
      </div>
    </div>
  );
}

function ReasoningPart({
  text,
  streaming,
}: {
  text: string;
  streaming: boolean;
}) {
  const [open, setOpen] = useState(false);
  const contentId = useId();
  if (!text.trim()) return null;
  return (
    <div
      className="my-1.5 min-w-0"
      data-open={open || undefined}
      data-slot="reasoning"
    >
      <button
        aria-controls={contentId}
        aria-expanded={open}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full py-0.5 font-medium text-[12.5px] text-muted-foreground leading-5 outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
        onClick={() => setOpen((prev) => !prev)}
        type="button"
      >
        {streaming ? (
          <ThinkingIndicator
            asStatus={false}
            className="gap-2"
            labelClassName="text-[12.5px]"
          >
            Thinking
          </ThinkingIndicator>
        ) : (
          <span>Thought process</span>
        )}
        <IconChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground/80 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
            open && "rotate-90",
          )}
          stroke={2}
        />
      </button>
      <div
        aria-hidden={!open || undefined}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
        id={contentId}
        inert={!open || undefined}
      >
        <div className="overflow-hidden">
          <div className="mt-1.5 mb-1 ml-1.5 whitespace-pre-wrap border-foreground/20 border-l-2 py-0.5 pl-3.5 text-muted-foreground text-xs leading-relaxed dark:border-white/22">
            {text}
          </div>
        </div>
      </div>
    </div>
  );
}

/** An assistant message's parts, with background tool calls folded (see `segmentParts`). */
function AssistantParts({
  message,
  live,
  isLastMessage,
  agentId,
  runId,
  computerId,
  botOf,
  onSubmitToolOutput,
  onOpenArtifact,
}: {
  message: BotChatMessage;
  /** This is the reply being streamed right now. */
  live: boolean;
  /** True when this assistant message is the final message in the thread. */
  isLastMessage: boolean;
  agentId?: string;
  runId?: string | null;
  computerId?: string;
  botOf?: MessageListProps["botOf"];
  onSubmitToolOutput?: MessageListProps["onSubmitToolOutput"];
  onOpenArtifact?: MessageListProps["onOpenArtifact"];
}) {
  const lastDrawnPartIdx = message.parts.findLastIndex(drawsSomething);
  const renderTool = (part: ToolPart, partIdx?: number) => (
    <ToolPartRenderer
      agentId={agentId ?? computerId}
      botOf={botOf}
      computerId={computerId}
      isLatest={
        isLastMessage &&
        !live &&
        (partIdx === undefined || partIdx === lastDrawnPartIdx)
      }
      key={part.toolCallId}
      onOpenArtifact={onOpenArtifact}
      onSubmitToolOutput={onSubmitToolOutput}
      part={part}
      runId={runId}
    />
  );
  const renderPart = (part: ChatPart, partIdx: number) => {
    const partKey = `${message.id}-p-${partIdx}`;
    if (part.type === "reasoning") {
      return (
        <ReasoningPart
          key={partKey}
          streaming={live && part.state === "streaming"}
          text={part.text}
        />
      );
    }
    if (part.type === "text") {
      if (!part.text.trim()) return null;
      return (
        <Bubble
          align="start"
          aria-busy={live}
          className="w-full"
          key={partKey}
          variant="ghost"
        >
          <BubbleContent className={cn("w-full", BOT_PROSE)}>
            <BotMarkdown
              components={markdownComponents}
              mode={live ? "streaming" : "static"}
              plugins={markdownPlugins}
              remarkPlugins={replyRemarkPlugins}
            >
              {part.text}
            </BotMarkdown>
          </BubbleContent>
        </Bubble>
      );
    }
    if (part.type === "file") {
      return (
        <SentFileCard
          file={{
            attachmentId: `${message.id}-p-${partIdx}`,
            name: part.filename ?? "File",
            url: part.url,
            mimeType: part.mediaType,
            sizeBytes: 0,
          }}
          key={partKey}
        />
      );
    }
    if (isToolPart(part)) return renderTool(part, partIdx);
    return null;
  };
  const segments = segmentParts(message.parts);
  return segments.map((segment, segIdx) => {
    if (segment.kind === "part") {
      return renderPart(segment.part, segment.index);
    }
    const first = segment.parts[0]?.toolCallId ?? segIdx;
    // The run still under way is said by the working bar, not drawn here.
    if (live && segIdx === segments.length - 1) return null;
    return (
      <ToolRunDisclosure
        key={`${message.id}-tools-${first}`}
        parts={segment.parts}
        renderTool={renderTool}
      />
    );
  });
}

/**
 * Scrollable AI SDK transcript rendering typed `UIMessage.parts`:
 * - User text in dark charcoal pill (`MINE_BUBBLE`)
 * - Assistant text directly on canvas (`BOT_PROSE` + `BotMarkdown`) per `DESIGN.md`
 * - Collapsible `reasoning`, `file` attachments, and `tool-*` via `ToolPartRenderer`
 * - Background tool calls (searches, fetches, MCP calls) folded: the one running now is said by the
 *   working bar over the composer, and a finished run collapses into one quiet disclosure
 * - `<LiveVoiceTurns>` during live calls.
 */
export function MessageList({
  messages,
  isStreaming,
  loading = false,
  activeRunId,
  agentId,
  computerId,
  botOf,
  intro,
  notice,
  liveVoiceTurns,
  workingExtra,
  error,
  noticeError,
  onDismissNoticeError,
  onRetry,
  retrying = false,
  onLogError,
  onSubmitToolOutput,
  onOpenArtifact,
  onRetryMessage,
}: MessageListProps) {
  const {
    scrollerRef,
    showScrollButton,
    setScrollerNode,
    setContentNode,
    pinToBottom,
    followIfPinned,
    hideScrollButton,
    scrollToBottom,
    scrollerProps,
  } = useChatAutoScroll();
  useScrollToBottomOnKeyboard(scrollerRef, pinToBottom);

  const lastMessage = messages.at(-1);
  const lastMessageId = lastMessage?.id;
  const lastMessageRole = lastMessage?.role;
  const lastMessagePartCount = lastMessage?.parts.length ?? 0;
  const hasLiveVoice = Boolean(liveVoiceTurns);
  const hasError = Boolean(error || noticeError);
  const lastUserMessage = messages.findLast((m) => m.role === "user");
  const isHandoffTurn = Boolean(
    lastUserMessage && handedOffBy(lastUserMessage.id),
  );
  const retryHandler = isHandoffTurn ? undefined : onRetry;
  const prevLastMessageIdRef = useRef<string | undefined>(lastMessageId);

  useEffect(() => {
    const isNewUserMessage =
      lastMessageRole === "user" &&
      lastMessageId !== undefined &&
      lastMessageId !== prevLastMessageIdRef.current;
    prevLastMessageIdRef.current = lastMessageId;

    if (messages.length === 0 && !hasLiveVoice && !hasError) {
      hideScrollButton();
      return;
    }

    if (isNewUserMessage) {
      pinToBottom();
      return;
    }

    // Touching latest message metadata/stream state ensures scrolling tracks new chunks.
    if (
      messages.length > 0 ||
      isStreaming ||
      lastMessageId ||
      lastMessagePartCount >= 0 ||
      hasLiveVoice ||
      hasError
    ) {
      followIfPinned();
    }
  }, [
    messages.length,
    isStreaming,
    lastMessageId,
    lastMessageRole,
    lastMessagePartCount,
    hasLiveVoice,
    hasError,
    pinToBottom,
    followIfPinned,
    hideScrollButton,
  ]);

  // Keep the Bot's intro mounted above the transcript (matching `start.$startId.tsx` and
  // `ConversationView`) so the first message never jolts upward when `messages.length` goes 0 → 1.
  const showIntro = !loading && !liveVoiceTurns;

  return (
    <ArtifactLinkProvider onOpenArtifact={onOpenArtifact}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          className="chat-fade-top chat-fade-bottom no-scrollbar min-h-0 flex-1 overflow-y-auto px-3 py-4 md:px-6"
          data-slot="message-list-scroller"
          {...scrollerProps}
          ref={setScrollerNode}
        >
          <div
            className="mx-auto flex w-full max-w-3xl flex-col gap-6 pb-12"
            ref={setContentNode}
          >
            {notice}
            {showIntro && intro ? <div className="pt-8">{intro}</div> : null}

            {loading && messages.length === 0 ? (
              <div className="flex flex-col gap-4 py-8">
                <div className="liquid-shimmer-text h-4 w-40 rounded-full bg-muted/60" />
                <div className="liquid-shimmer-text h-4 w-72 rounded-full bg-muted/40" />
              </div>
            ) : null}

            {messages.map((message, idx) => {
              const isLast = idx === messages.length - 1;
              const runId =
                message.metadata?.runId ?? (isLast ? activeRunId : undefined);
              if (message.role === "user") {
                const textParts = message.parts.filter(
                  (p) => p.type === "text",
                );
                const fileParts = message.parts.filter(
                  (p) => p.type === "file",
                );
                const senderBotId = handedOffBy(message.id);
                if (senderBotId) {
                  const sender = botOf?.(senderBotId);
                  const senderName = sender?.name ?? senderBotId;
                  const senderSeed = sender?.avatarSeed ?? senderBotId;
                  return (
                    <MessageRow
                      align="start"
                      data-handoff-from={senderBotId}
                      key={message.id}
                    >
                      <MessageContent className="flex max-w-[min(100%,40rem)] flex-col items-start gap-2">
                        <div className="w-full rounded-card border border-hairline bg-muted/35 px-3.5 py-2.5">
                          <div
                            className="mb-1.5 flex items-center gap-2 text-muted-foreground text-xs"
                            data-slot="message-header"
                          >
                            <AbstractAvatar
                              botId={sender?.id ?? senderBotId}
                              name={senderName}
                              seed={senderSeed}
                              size={18}
                            />
                            {sender?.href ? (
                              <a
                                className="inline-flex items-center rounded-full border border-hairline bg-background/70 px-2 py-0.5 font-medium text-foreground transition-colors hover:bg-background"
                                href={sender.href}
                              >
                                From {senderName}
                              </a>
                            ) : (
                              <span className="inline-flex items-center rounded-full border border-hairline bg-background/70 px-2 py-0.5 font-medium text-foreground">
                                From {senderName}
                              </span>
                            )}
                          </div>
                          {textParts.length > 0 ? (
                            <div className="whitespace-pre-wrap text-foreground text-sm leading-relaxed">
                              {textParts.map((part) => part.text).join("\n")}
                            </div>
                          ) : null}
                          {fileParts.length > 0 ? (
                            <div className="mt-2 flex flex-wrap gap-2">
                              {fileParts.map((file) => (
                                <SentFileCard
                                  compact
                                  file={{
                                    attachmentId: `${message.id}-${file.url}`,
                                    name: file.filename ?? "Attachment",
                                    url: file.url,
                                    mimeType: file.mediaType,
                                    sizeBytes: 0,
                                  }}
                                  key={`${message.id}-${file.url}`}
                                />
                              ))}
                            </div>
                          ) : null}
                        </div>
                      </MessageContent>
                    </MessageRow>
                  );
                }
                const joinedText = textParts
                  .map((part) => part.text)
                  .join("\n");
                const backgroundEvent =
                  fileParts.length === 0 && textParts.length > 0
                    ? parseBackgroundEvent(joinedText)
                    : null;
                if (backgroundEvent) {
                  return (
                    <BackgroundEventRow
                      event={backgroundEvent}
                      key={message.id}
                    />
                  );
                }
                return (
                  <MessageRow align="end" key={message.id}>
                    <MessageContent className="flex flex-col items-end gap-2">
                      {fileParts.length > 0 ? (
                        <div className="flex flex-wrap justify-end gap-2">
                          {fileParts.map((file) => (
                            <SentFileCard
                              compact
                              file={{
                                attachmentId: `${message.id}-${file.url}`,
                                name: file.filename ?? "Attachment",
                                url: file.url,
                                mimeType: file.mediaType,
                                sizeBytes: 0,
                              }}
                              key={`${message.id}-${file.url}`}
                            />
                          ))}
                        </div>
                      ) : null}
                      {textParts.length > 0 ? (
                        <Bubble align="end" variant="muted">
                          <BubbleContent className={MINE_BUBBLE}>
                            <span className="whitespace-pre-wrap">
                              {joinedText}
                            </span>
                          </BubbleContent>
                        </Bubble>
                      ) : null}
                    </MessageContent>
                  </MessageRow>
                );
              }

              if (message.role === "system") return null;

              const answererBotId = answeredBy(message.id);
              const answerer = answererBotId
                ? botOf?.(answererBotId)
                : undefined;
              const answererName = answerer?.name ?? answererBotId ?? "";
              const answererSeed = answerer?.avatarSeed ?? answererBotId ?? "";

              const assistantText = extractAssistantText(message.parts);

              return (
                <MessageRow
                  align="start"
                  className="group/assistant"
                  {...(answererBotId ? { "data-speaker": answererBotId } : {})}
                  key={message.id}
                >
                  <MessageContent className="w-full min-w-0">
                    {answererBotId ? (
                      <div
                        className="mb-1.5 flex items-center gap-2 text-muted-foreground text-xs"
                        data-slot="message-header"
                      >
                        <AbstractAvatar
                          botId={answerer?.id ?? answererBotId}
                          name={answererName}
                          seed={answererSeed}
                          size={20}
                        />
                        {answerer?.href ? (
                          <a
                            className="font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground/60"
                            href={answerer.href}
                          >
                            Answered by {answererName}
                          </a>
                        ) : (
                          <span className="font-medium text-foreground">
                            Answered by {answererName}
                          </span>
                        )}
                      </div>
                    ) : null}
                    <AssistantParts
                      agentId={agentId}
                      botOf={botOf}
                      computerId={computerId}
                      isLastMessage={isLast}
                      live={isStreaming && isLast}
                      message={message}
                      onOpenArtifact={onOpenArtifact}
                      onSubmitToolOutput={onSubmitToolOutput}
                      runId={runId}
                    />
                    <AssistantMessageActions
                      isLatest={isLast}
                      live={isStreaming && isLast}
                      onRetry={
                        onRetryMessage && isLast && !isStreaming
                          ? () => onRetryMessage(message.id)
                          : undefined
                      }
                      text={assistantText}
                    />
                  </MessageContent>
                </MessageRow>
              );
            })}

            {liveVoiceTurns}

            {isStreaming ? null : workingExtra}

            {noticeError ? (
              <div
                className="flex w-full max-w-xl items-center justify-between gap-2 rounded-xl border border-border/80 bg-muted/40 px-3.5 py-2 text-muted-foreground text-sm"
                data-slot="chat-notice-error"
                role="alert"
              >
                <span className="min-w-0 leading-snug">{noticeError}</span>
                {onDismissNoticeError ? (
                  <button
                    aria-label="Dismiss error"
                    className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none transition-colors duration-150 hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
                    onClick={onDismissNoticeError}
                    type="button"
                  >
                    <IconX aria-hidden className="size-3.5" stroke={2} />
                  </button>
                ) : null}
              </div>
            ) : null}

            {error ? (
              <RunErrorCard
                error={error}
                onLog={onLogError}
                onRetry={retryHandler}
                retrying={retrying}
              />
            ) : null}
          </div>
        </div>
        <ScrollToBottomButton
          className={isStreaming ? "bottom-11" : undefined}
          onClick={scrollToBottom}
          visible={showScrollButton}
        />
      </div>
    </ArtifactLinkProvider>
  );
}
