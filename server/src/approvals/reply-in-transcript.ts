const ws = (s: string) => s.replace(/\s+/g, " ").trim();
type Msg = { role?: unknown; content?: unknown };

export const holdsReply = (msgs: readonly Msg[], reply: string) => {
  const r = ws(reply);
  if (!r) return true;
  const said = ws(
    msgs
      .filter((m) => m.role === "assistant" && typeof m.content === "string")
      .map((m) => String(m.content))
      .join(" "),
  );
  return said.includes(r.slice(-160));
};

export function waitForReplyInTranscript(d: {
  read: (i: {
    ownerUserId: string;
    threadId: string;
  }) => Promise<readonly Msg[]>;
  everyMs?: number;
  forMs?: number;
}) {
  const [step, dur] = [d.everyMs ?? 250, d.forMs ?? 10_000];
  return async (i: {
    ownerUserId: string;
    threadId: string;
    replyText: string;
  }) => {
    const end = Date.now() + dur;
    while (true) {
      const m = await d.read(i).catch(() => null);
      if ((m && holdsReply(m, i.replyText)) || Date.now() + step > end) return;
      await new Promise((r) => setTimeout(r, step));
    }
  };
}
