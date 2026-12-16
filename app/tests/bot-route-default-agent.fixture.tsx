import { mock } from "bun:test";
import * as realCopilot from "@copilotkit/react-core/v2";
import * as realBotActivity from "@/lib/copilot/bot-activity";
import * as realBotThread from "@/lib/copilot/bot-thread";
import * as realStoppedTurn from "@/lib/copilot/stopped-turn";
import { useState } from "react";

/*
 * EVERY MOCK HERE KEEPS THE REST OF ITS MODULE. bun cannot take a module mock back off, so it stands
 * in for the module in every file run after this one in the same process. The chat package mocked
 * as `CopilotChat` alone took `CopilotChatSuggestionView` away from the starter tasks on `/`, which
 * then never drew, and starter-tour-route failed whenever it ran after this file.
 */
const copilot = { ...realCopilot };
const botThread = { ...realBotThread };
const stoppedTurn = { ...realStoppedTurn };
const botActivity = { ...realBotActivity };

mock.module("@copilotkit/react-core/v2", () => ({
  ...copilot,
  CopilotChat: ({
    agentId,
    threadId,
  }: {
    agentId: string;
    threadId?: string;
  }) => (
    <div
      data-agent-id={agentId}
      data-thread-id={threadId}
      data-testid="copilot-chat"
    >
      <textarea aria-label="Chat draft" />
    </div>
  ),
}));

/*
 * `@/lib/copilot/active-bot` IS NOT MOCKED, though the route calls `useActiveBot`. Drawn without an
 * `ActiveBotProvider`, as these tests draw it, the real hook finds no holder and does nothing — which
 * is all the mock that used to be here did. And a module mock is not this file's to keep: bun cannot
 * take one back off, so a replacement exporting only `useActiveBot` stood in for the whole module in
 * every file walked into the same process, and `useDeclaredBotId` — the app-access card's fallback
 * for a refusal that names no Bot — stopped existing there.
 */

mock.module("@/lib/copilot/bot-thread", () => ({
  ...botThread,
  useBotThread: (agentId: string) => {
    const [revision, setRevision] = useState(0);
    return {
      history: "ready",
      startNew: () => setRevision((value) => value + 1),
      threadId: `thread-${agentId}-${revision}`,
    };
  },
}));

mock.module("@/lib/copilot/stopped-turn", () => ({
  ...stoppedTurn,
  useStoppedTurn: () => null,
}));

// Reads the same shared agent `useStoppedTurn` does, which needs the CopilotKit provider this page is drawn without.
mock.module("@/lib/copilot/bot-activity", () => ({
  ...botActivity,
  useBotActivity: () => {},
}));
