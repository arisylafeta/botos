import { createHash } from "node:crypto";
import { type AuditStore, recordAuditEvent } from "../audit";
import type { WorkQueue } from "../work/queue";
import type { RunAssertion } from "./callback-token";
import { isBotPaused } from "./lifecycle";
import type { AgentProfileStore } from "./profile-store";
import type { AgentActor, AgentProfile } from "./profile-types";

export const HANDOFF_KIND = "bot.message";
export const HANDOFF_GRANT = "bot";

export type HandoffEnvelope = {
  task: string;
  constraints?: string;
  expecting?: string;
};
export type HandoffCaps = { maxDepth: number; maxPerRun: number };
export type AddressedBot<Profile> =
  | { kind: "found"; bot: Profile }
  | { kind: "ambiguous"; candidates: Profile[] }
  | { kind: "none" };
export type HandoffOutcome =
  | { ok: true; to: string; toName: string }
  | { ok: false; refusal: string };

export type HandoffDesk = {
  send: (input: {
    from: RunAssertion;
    target: string;
    envelope: HandoffEnvelope;
    attachments?: string[];
  }) => Promise<HandoffOutcome>;
  addressesSelf?: (
    from: RunAssertion,
    target: string,
  ) => Promise<string | null>;
};

export function addressKey(said: string): string {
  return said
    .toLowerCase()
    .trim()
    .replace(/^@+/, "")
    .replace(/[\s_-]+/g, " ")
    .trim()
    .replace(/^the /, "")
    .replace(/ bot$/, "")
    .trim();
}

export function resolveAddressedBot<
  Profile extends Pick<AgentProfile, "id" | "name" | "hidden" | "deletedAt">,
>(roster: readonly Profile[], target: string): AddressedBot<Profile> {
  const wanted = target.trim().toLowerCase();
  const byId = roster.find((c) => c.id.toLowerCase() === wanted);
  if (byId) return { kind: "found", bot: byId };
  const reachable = roster.filter((c) => !c.hidden && c.deletedAt === null);
  const byName = reachable.filter((c) => c.name.toLowerCase() === wanted);
  if (byName.length > 1) return { kind: "ambiguous", candidates: byName };
  if (byName[0]) return { kind: "found", bot: byName[0] };
  const key = addressKey(target);
  if (!key) return { kind: "none" };
  const loose = reachable.filter(
    (c) => addressKey(c.name) === key || addressKey(c.id) === key,
  );
  if (loose.length > 1) return { kind: "ambiguous", candidates: loose };
  return loose[0] ? { kind: "found", bot: loose[0] } : { kind: "none" };
}

export const selfRefusal = (name: string) =>
  `Nothing was sent: you are ${name}, so a request for ${name} is a request to you. Do the work yourself and answer the person.`;

export function createHandoffDesk(options: {
  queue: WorkQueue;
  profiles: AgentProfileStore;
  mayAddress: (fromBotId: string, toBotId: string) => Promise<boolean>;
  actorFor: (userId: string) => Promise<AgentActor | null>;
  addressable?: (fromBotId: string) => Promise<readonly string[]>;
  auditStore: AuditStore;
  caps: HandoffCaps;
  validateAttachments?: (
    scope: { actorId: string; threadId: string },
    ids: readonly string[],
  ) => Promise<{ ok: true; ids: string[] } | { ok: false; refusal: string }>;
  onOffered?: (threadId: string) => Promise<void>;
  findBackgroundAgent?: (
    actor: AgentActor,
    fromBotId: string,
    target: string,
  ) => Promise<{ id: string; name: string } | null>;
}): HandoffDesk {
  const {
    queue,
    profiles,
    mayAddress,
    actorFor,
    addressable,
    auditStore,
    caps,
    validateAttachments,
    onOffered,
    findBackgroundAgent,
  } = options;

  const canAsk = async (
    from: RunAssertion,
    roster: readonly AgentProfile[],
  ) => {
    if (!addressable) return "";
    const granted = new Set(
      await addressable(from.botId).catch(() => [] as string[]),
    );
    const names = roster
      .filter(
        (c) =>
          granted.has(c.id) &&
          c.id !== from.botId &&
          !c.hidden &&
          c.deletedAt === null,
      )
      .map((c) => c.name);
    return names.length > 0
      ? ` The Bots you can ask are: ${names.join(", ")}.`
      : " You have not been given any Bot to ask.";
  };

  const refuse = async (
    from: RunAssertion,
    target: string,
    reason: string,
    refusal: string,
  ): Promise<HandoffOutcome> => {
    await recordAuditEvent(auditStore, {
      eventType: "agent.handoff_refused",
      targetType: "agent",
      targetId: from.botId,
      ...(from.actorId ? { actorUserId: from.actorId } : {}),
      ...(from.initiator ? { initiator: from.initiator } : {}),
      payload: {
        bot: from.botId,
        from: from.botId,
        target: target.slice(0, 120),
        run: from.runId,
        depth: from.depth ?? 0,
        reason,
      },
    });
    return { ok: false, refusal };
  };

  return {
    async addressesSelf(from, target) {
      try {
        const actor = await actorFor(from.actorId);
        if (!actor) return null;
        const resolved = resolveAddressedBot(
          await profiles.list(actor),
          target,
        );
        if (resolved.kind !== "found" || resolved.bot.id !== from.botId)
          return null;
        const refusal = selfRefusal(resolved.bot.name);
        await refuse(from, target, "self", refusal);
        return refusal;
      } catch {
        return null;
      }
    },
    async send({ from, target, envelope, attachments: reqAttachments }) {
      const task = envelope.task?.trim() ?? "";
      if (!task) {
        return refuse(
          from,
          target,
          "no_task",
          "Nothing was sent: a handoff has to say what the other Bot is being asked to do.",
        );
      }
      if (!from.threadId) {
        return refuse(
          from,
          target,
          "no_thread",
          "This run is not in a conversation, so there is nowhere for another Bot's answer to land.",
        );
      }
      const depth = from.depth ?? 0;
      if (depth >= caps.maxDepth) {
        return refuse(
          from,
          target,
          "depth_cap",
          caps.maxDepth === 0
            ? "This deployment does not let one Bot hand work to another."
            : `This is already ${depth} ${depth === 1 ? "Bot" : "Bots"} deep, which is as far as this deployment allows. Answer with what you have, or ask the person.`,
        );
      }
      const actor = await actorFor(from.actorId);
      if (!actor) {
        return refuse(
          from,
          target,
          "no_actor",
          "Who you are asking on behalf of could not be confirmed just now, so this was not sent. Try again, or ask the person.",
        );
      }
      const roster = await profiles.list(actor);
      const resolved = resolveAddressedBot(roster, target);
      if (resolved.kind === "ambiguous") {
        return refuse(
          from,
          target,
          "ambiguous_bot",
          `More than one Bot answers to "${target.trim().slice(0, 60)}": ${resolved.candidates
            .map((c) => `${c.name} (${c.id})`)
            .join(", ")}. Ask again using the id of the one you mean.`,
        );
      }
      const found = resolved.kind === "found" ? resolved.bot : undefined;
      if (!found || found.hidden || found.deletedAt !== null) {
        const bg = await findBackgroundAgent?.(actor, from.botId, target).catch(
          () => null,
        );
        if (bg) {
          return refuse(
            from,
            target,
            "is_background_agent",
            `${bg.name} is a Background Agent, not a peer Bot. Call message_background_agent(agent: "${bg.name}", ...) instead.`,
          );
        }
        return refuse(
          from,
          target,
          "no_such_bot",
          `There is no Bot called "${target.trim().slice(0, 60)}" that you can reach.${await canAsk(from, roster)}`,
        );
      }
      if (found.id === from.botId) {
        return refuse(from, target, "self", selfRefusal(found.name));
      }
      if (!(await mayAddress(from.botId, found.id))) {
        return refuse(
          from,
          target,
          "not_granted",
          `You have not been given ${found.name} to hand work to. An administrator grants that.`,
        );
      }
      if (await isBotPaused(from.actorId, found.id)) {
        return refuse(
          from,
          target,
          "paused",
          `${found.name} is paused, so nothing was sent. The person can resume it from its profile.`,
        );
      }
      let validIds: string[] = [];
      if (reqAttachments?.length) {
        if (!validateAttachments) {
          return refuse(
            from,
            target,
            "attachments_unsupported",
            "Nothing was sent: attachment handoffs are not configured on this deployment.",
          );
        }
        const checked = await validateAttachments(
          { actorId: from.actorId, threadId: from.threadId },
          reqAttachments,
        );
        if (!checked.ok) {
          return refuse(from, target, "invalid_attachment", checked.refusal);
        }
        validIds = checked.ids;
      }
      const runPrefix = `hop:${createHash("sha256").update(`${from.actorId}\u0000${from.runId}`).digest("hex").slice(0, 32)}:`;
      const hashParts = [
        found.id,
        task,
        envelope.constraints ?? "",
        envelope.expecting ?? "",
        ...(validIds.length ? [validIds] : []),
      ];
      const key = `${runPrefix}${createHash("sha256").update(JSON.stringify(hashParts)).digest("hex").slice(0, 32)}`;
      const fromName = roster.find((p) => p.id === from.botId)?.name;
      const offered = await queue.offer({
        kind: HANDOFF_KIND,
        key,
        atMost: { keyPrefix: runPrefix, max: caps.maxPerRun },
        payload: {
          fromBotId: from.botId,
          toBotId: found.id,
          actorId: from.actorId,
          threadId: from.threadId,
          runId: from.runId,
          depth: depth + 1,
          ...(from.initiator ? { initiator: from.initiator } : {}),
          ...(fromName ? { fromName } : {}),
          toName: found.name,
          task,
          ...(envelope.constraints
            ? { constraints: envelope.constraints }
            : {}),
          ...(envelope.expecting ? { expecting: envelope.expecting } : {}),
          ...(validIds.length ? { attachments: validIds } : {}),
        },
      });
      if (offered === "refused") {
        return refuse(
          from,
          target,
          "fanout_cap",
          `This turn has already asked ${caps.maxPerRun} ${caps.maxPerRun === 1 ? "Bot" : "Bots"}, which is as many as this deployment allows. Answer with what you have, or ask the person.`,
        );
      }
      if (offered === "already") {
        return refuse(
          from,
          target,
          "duplicate",
          `You have already asked ${found.name} exactly this. Wait for that answer rather than asking again.`,
        );
      }
      await recordAuditEvent(auditStore, {
        eventType: "agent.handoff_offered",
        targetType: "agent",
        targetId: found.id,
        ...(from.actorId ? { actorUserId: from.actorId } : {}),
        ...(from.initiator ? { initiator: from.initiator } : {}),
        payload: {
          bot: from.botId,
          from: from.botId,
          to: found.id,
          run: from.runId,
          depth: depth + 1,
          task: task.slice(0, 500),
        },
      });
      try {
        void onOffered?.(from.threadId).catch(() => {});
      } catch {}
      return { ok: true, to: found.id, toName: found.name };
    },
  };
}
