import { type ReactNode, useEffect, useRef } from "react";
import { BotWorkingStrip } from "@/components/channels/bot-working-strip";
import { BOT_PROSE, MINE_BUBBLE } from "@/components/channels/bubble-styles";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { MessageContent, Message as MessageRow } from "@/components/ui/message";
import type {
  BotChatMessage,
  SubmitToolOutputPayload,
  SubmitToolOutputResult,
} from "@/lib/chat/types";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { cn } from "@/lib/utils";
import { type ToolPartLike, ToolPartRenderer } from "./tool-part-renderer";

export type MessageListProps = {
  messages: readonly BotChatMessage[];
  isStreaming: boolean;
  loading?: boolean;
  activeRunId?: string | null;
  botName: string;
  botSeed: string;
  computerId?: string;
  intro?: ReactNode;
  notice?: ReactNode;
  liveVoiceTurns?: ReactNode;
  workingExtra?: ReactNode;
  error?: string | null;
  onSubmitToolOutput?: (
    payload: SubmitToolOutputPayload,
  ) => Promise<SubmitToolOutputResult>;
};

function isToolPart(
  part: BotChatMessage["parts"][number],
): part is ToolPartLike & BotChatMessage["parts"][number] {
  return part.type.startsWith("tool-") && "toolCallId" in part;
}

function ReasoningPart({
  text,
  streaming,
}: {
  text: string;
  streaming: boolean;
}) {
  if (!text.trim()) return null;
  return (
    <details className="my-1.5 min-w-0">
      <summary className="cursor-pointer list-none text-muted-foreground text-xs hover:text-foreground [&::-webkit-details-marker]:hidden">
        {streaming ? (
          <span className="tool-line-running">Thinking…</span>
        ) : (
          "Thought process"
        )}
      </summary>
      <div className="liquid-inset mt-1.5 whitespace-pre-wrap rounded-[8px] px-3 py-2 text-muted-foreground text-xs leading-relaxed">
        {text}
      </div>
    </details>
  );
}

/**
 * Scrollable AI SDK transcript rendering typed `UIMessage.parts`:
 * - User text in dark charcoal pill (`MINE_BUBBLE`)
 * - Assistant text directly on canvas (`BOT_PROSE` + `BotMarkdown`) per `DESIGN.md`
 * - Collapsible `reasoning`, `file` attachments, and `tool-*` via `ToolPartRenderer`
 * - `<BotWorkingStrip>` while streaming and `<LiveVoiceTurns>` during live calls.
 */
export function MessageList({
  messages,
  isStreaming,
  loading = false,
  activeRunId,
  botName,
  botSeed,
  computerId,
  intro,
  notice,
  liveVoiceTurns,
  workingExtra,
  error,
  onSubmitToolOutput,
}: MessageListProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const handleScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distance < 120;
  };

  const lastMessageId = messages.at(-1)?.id;
  const lastMessagePartCount = messages.at(-1)?.parts.length ?? 0;
  const hasLiveVoice = Boolean(liveVoiceTurns);
  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollerRef.current;
    if (!el) return;
    // Touching latest message metadata/stream state ensures scrolling tracks new chunks.
    if (
      messages.length >= 0 ||
      isStreaming ||
      lastMessageId ||
      lastMessagePartCount >= 0 ||
      hasLiveVoice
    ) {
      el.scrollTop = el.scrollHeight;
    }
  }, [
    messages.length,
    isStreaming,
    lastMessageId,
    lastMessagePartCount,
    hasLiveVoice,
  ]);

  const showEmptyIntro = !loading && messages.length === 0 && !liveVoiceTurns;

  return (
    <div
      className="chat-fade-top chat-fade-bottom min-h-0 flex-1 overflow-y-auto px-3 py-4 md:px-6"
      onScroll={handleScroll}
      ref={scrollerRef}
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 pb-8">
        {notice}
        {showEmptyIntro && intro ? <div className="pt-8">{intro}</div> : null}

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
            const textParts = message.parts.filter((p) => p.type === "text");
            const fileParts = message.parts.filter((p) => p.type === "file");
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
                          {textParts.map((part) => part.text).join("\n")}
                        </span>
                      </BubbleContent>
                    </Bubble>
                  ) : null}
                </MessageContent>
              </MessageRow>
            );
          }

          if (message.role === "system") return null;

          return (
            <MessageRow align="start" key={message.id}>
              <MessageContent className="w-full min-w-0">
                {message.parts.map((part, partIdx) => {
                  const partKey = `${message.id}-p-${partIdx}`;
                  if (part.type === "reasoning") {
                    return (
                      <ReasoningPart
                        key={partKey}
                        streaming={
                          isStreaming && isLast && part.state === "streaming"
                        }
                        text={part.text}
                      />
                    );
                  }
                  if (part.type === "text") {
                    if (!part.text.trim()) return null;
                    return (
                      <Bubble
                        align="start"
                        aria-busy={isStreaming && isLast}
                        className="w-full"
                        key={partKey}
                        variant="ghost"
                      >
                        <BubbleContent className={cn("w-full", BOT_PROSE)}>
                          <BotMarkdown
                            components={markdownComponents}
                            mode={
                              isStreaming && isLast ? "streaming" : "static"
                            }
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
                  if (isToolPart(part)) {
                    return (
                      <ToolPartRenderer
                        computerId={computerId}
                        key={part.toolCallId}
                        onSubmitToolOutput={onSubmitToolOutput}
                        part={part}
                        runId={runId}
                      />
                    );
                  }
                  return null;
                })}
              </MessageContent>
            </MessageRow>
          );
        })}

        {liveVoiceTurns}

        {isStreaming ? (
          <BotWorkingStrip
            avatarSeed={botSeed}
            label={`${botName} is working…`}
            name={botName}
            status="working"
          />
        ) : (
          workingExtra
        )}

        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
