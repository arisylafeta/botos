import type { Message } from "@openbot/shared/ag-ui-types";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { approvalInboxOptions } from "@/lib/approvals";
import { conversationActivity } from "./activity-conversation";
import {
  type ActivityDetails,
  type ComputerActivity,
  type ConversationCall,
  decisionsIn,
  NO_DECISIONS,
} from "./activity-types";
import {
  afterWipe,
  readWipe,
  WIPED_STORAGE_PREFIX,
  type Wipe,
  wipeIn,
  writeWipe,
} from "./activity-wipe";
import { followView, latestView } from "./panel-view";

/**
 * The most recent entries per computer.
 *
 * Bounded, because a Bot working through a large job runs a lot of commands and this is a pane, not
 * an archive. The oldest go first: what somebody watching wants is what just happened.
 */
const LIMIT = 200;

/** A stable empty array, so `useSyncExternalStore` does not see a new value on every render. */
const NONE: ComputerActivity[] = [];

function sameDetails(entry: ComputerActivity, details: ActivityDetails) {
  return (
    entry.kind === details.kind &&
    entry.step === details.step &&
    entry.failed === details.failed &&
    entry.subject === details.subject &&
    entry.output === details.output &&
    entry.exitCode === details.exitCode &&
    entry.refused === details.refused &&
    entry.declined === details.declined &&
    entry.allowed === details.allowed &&
    entry.doneByPerson === details.doneByPerson &&
    entry.truncated === details.truncated &&
    entry.timedOut === details.timedOut
  );
}

export interface ActivityStore {
  recordActivity(computerId: string, calls: readonly ConversationCall[]): void;
  noteWatched(toolCallId: string): void;
  noteAnswered(toolCallId: string): void;
  activityFor(computerId: string): ComputerActivity[];
  useConversationActivity(
    computerId: string,
    messages: readonly Message[],
  ): void;
  noteBrowsed(computerId: string): void;
  subscribeToActivity(listener: () => void): () => void;
  clearActivity(computerId: string): void;
}

/**
 * Creates a page-scoped computer activity store backed by cross-tab `localStorage` wipe markers.
 *
 * Instantiated once at module evaluation time in `activity.ts`, so reloading the `activity.ts`
 * module starts with fresh in-memory maps while honoring persisted wipes in `localStorage`.
 */
export function createActivityStore(): ActivityStore {
  const byComputer = new Map<string, ComputerActivity[]>();
  /**
   * Every call a computer's pane has taken in, including the ones it has since let go: aged out
   * past the limit, or wiped with the computer. The conversation is read again on every change,
   * and those must stay gone rather than come back on the next read.
   */
  const taken = new Map<string, Set<string>>();
  const wipes = new Map<string, Wipe | null>();
  /**
   * Calls this page watched, so their answer can say when it came: ones this page started running,
   * and ones the person answered here.
   */
  const asked = new Set<string>();
  /**
   * When the person answered a step held for them here: when a step they declined or did
   * themselves happened.
   */
  const answeredHere = new Map<string, number>();
  const listeners = new Set<() => void>();
  const browsed = new Set<string>();

  function notify(): void {
    for (const listener of listeners) listener();
  }

  /*
   * Another tab wiping a computer drops what this one shows of it too. The browser tells every
   * other page on this origin when `localStorage` changes, never the page that changed it. A change
   * that is the same wipe (another tab noting a call it watched run after it) only adds what it learnt.
   */
  if (typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
      if (!event.key?.startsWith(WIPED_STORAGE_PREFIX)) return;
      const computerId = event.key.slice(WIPED_STORAGE_PREFIX.length);
      const wipe = wipeIn(event.newValue);
      if (!wipe) return;
      // What this page knew, not what storage holds now: that is already the new value.
      const previous = wipes.get(computerId);
      wipes.set(computerId, wipe);
      if (previous && previous.at === wipe.at) {
        for (const id of previous.before) wipe.before.add(id);
        for (const id of previous.after) wipe.after.add(id);
        return;
      }
      const current = byComputer.get(computerId);
      if (!current) return;
      const kept = current.filter((entry) =>
        wipe.at === undefined
          ? !wipe.before.has(entry.id)
          : entry.at !== undefined && entry.at >= wipe.at,
      );
      if (kept.length === current.length) return;
      byComputer.set(computerId, kept);
      notify();
    });
  }

  function recordActivity(
    computerId: string,
    calls: readonly ConversationCall[],
  ): void {
    const current = byComputer.get(computerId) ?? NONE;
    const had = taken.get(computerId) ?? new Set<string>();
    const present = new Map(current.map((entry) => [entry.id, entry]));
    const wipe = readWipe(wipes, computerId);
    // Where this conversation's calls from after the last wipe begin, if it can be told.
    const since = afterWipe(calls, wipe);
    let next: ComputerActivity[] | null = null;
    let watchedSinceWipe = false;
    // The nearest later call of this conversation that the pane holds, which a new one goes before.
    let after: string | undefined;
    for (let index = calls.length - 1; index >= (since ?? 0); index -= 1) {
      const call = calls[index];
      if (!call?.did) continue;
      const existing = present.get(call.id);
      if (existing) {
        // The server's answer can arrive after the browser's placeholder, with when it finished.
        const at = existing.at ?? call.finishedAt ?? call.decidedAt;
        if (!sameDetails(existing, call.did) || at !== existing.at) {
          next ??= [...current];
          const position = next.findIndex((entry) => entry.id === call.id);
          next[position] = {
            ...call.did,
            id: call.id,
            ...(at === undefined ? {} : { at }),
          };
        }
        after = call.id;
        continue;
      }
      // Wiped, or aged out past the limit.
      if (had.has(call.id)) continue;
      // A conversation that cannot place the wipe: only what this page watched is from after it.
      if (since === null && !asked.has(call.id)) continue;
      next ??= [...current];
      const watched = asked.delete(call.id);
      const answeredAt = answeredHere.get(call.id);
      answeredHere.delete(call.id);
      // When the step says it finished, when the person answered it here, or when this page saw its answer arrive.
      const at =
        call.finishedAt ??
        call.decidedAt ??
        answeredAt ??
        (watched ? Date.now() : undefined);
      const entry: ComputerActivity = {
        ...call.did,
        id: call.id,
        ...(at === undefined ? {} : { at }),
      };
      const before =
        after === undefined
          ? -1
          : next.findIndex((candidate) => candidate.id === after);
      next.splice(before === -1 ? next.length : before, 0, entry);
      had.add(call.id);
      after = call.id;
      // Watched after the wipe, so it places the wipe in its conversation for every page from now on.
      if (wipe?.at !== undefined && at !== undefined && at >= wipe.at) {
        wipe.after.add(call.id);
        watchedSinceWipe = true;
      }
    }
    if (wipe && watchedSinceWipe) writeWipe(wipes, computerId, wipe);
    if (!next) return;
    taken.set(computerId, had);
    byComputer.set(computerId, next.slice(-LIMIT));
    notify();
  }

  function noteWatched(toolCallId: string): void {
    asked.add(toolCallId);
  }

  function noteAnswered(toolCallId: string): void {
    asked.add(toolCallId);
    answeredHere.set(toolCallId, Date.now());
  }

  function activityFor(computerId: string): ComputerActivity[] {
    return byComputer.get(computerId) ?? NONE;
  }

  function useConversationActivity(
    computerId: string,
    messages: readonly Message[],
  ): void {
    // The person's answers on the steps' cards: the same inbox the conversation's cards read.
    const decisions = useQuery({
      ...approvalInboxOptions(),
      select: decisionsIn,
    }).data;
    useEffect(() => {
      recordActivity(
        computerId,
        conversationActivity(messages, decisions ?? NO_DECISIONS),
      );
      // And which of the panel's views the Bot is working in: see panel-view.ts.
      followView(computerId, latestView(messages));
    });
  }

  function noteBrowsed(computerId: string): void {
    if (browsed.has(computerId)) return;
    browsed.add(computerId);
    notify();
  }

  function subscribeToActivity(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function clearActivity(computerId: string): void {
    const previous = readWipe(wipes, computerId);
    // Everything known about the machine before this wipe ran on it, the last wipe's newer calls too.
    const before = new Set([
      ...(previous?.before ?? []),
      ...(previous?.after ?? []),
      ...(taken.get(computerId) ?? []),
    ]);
    writeWipe(wipes, computerId, { at: Date.now(), before, after: new Set() });
    byComputer.delete(computerId);
    browsed.delete(computerId);
    notify();
  }

  return {
    recordActivity,
    noteWatched,
    noteAnswered,
    activityFor,
    useConversationActivity,
    noteBrowsed,
    subscribeToActivity,
    clearActivity,
  };
}
