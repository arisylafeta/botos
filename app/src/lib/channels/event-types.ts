import type { ChannelWork } from "./queries";

/** The server saying it may have missed announcements, so the roster we hold may be wrong. */
export type ChannelResyncEvent = { resync: true };

/** What arrives on the socket. `resync` is the discriminant; an activity event never carries it. */
export type ChannelSocketMessage = ChannelActivityEvent | ChannelResyncEvent;

export type ChannelActivityEvent = {
  channelId: string;
  lastMessage: string | null;
  /** The roster's one-line preview of it, from a server that writes one. Else `lastMessage` stands in. */
  lastMessagePreview?: string | null;
  lastMessageAt: string | null;
  lastMessageAgentId: string | null;
  /**
   * A Bot's reply, its first line as plain text, for the notice a reply raises while OpenBot is out
   * of sight. `lastMessage` runs every line into one. Only on a Bot's message, and absent from a
   * server older than this.
   */
  firstLine?: string;
  /**
   * What the channel is called now: a newly written summary, or a rename. Null when a cleared name
   * leaves it with no summary yet. Absent on an ordinary activity event.
   */
  summary?: string | null;
  /** A person's first words, newly written: the row's name until its summary. Absent otherwise. */
  opening?: string;
  /** The channel is gone from every member's roster. Absent on an ordinary activity event. */
  deleted?: true;
  /**
   * This member's pin, changed. Absent on an ordinary activity event.
   *
   * The server scopes a pin to the member who made it, so one arriving here is the reader's own,
   * made in another tab or on another replica.
   */
  pinned?: boolean;
  /**
   * A turn started or ended in this channel. Absent on an ordinary activity event.
   *
   * Carries no message: it patches only the row's `busy` flag, so the roster can show a working
   * indicator without disturbing the preview or the order.
   */
  busy?: boolean;
  /**
   * Everything the channel is waiting on now, replacing what the row held. Absent on an ordinary
   * activity event. Rides on every busy event, and alone on the one the server sends when a hop
   * settles without a turn starting or ending.
   */
  work?: ChannelWork[];
  /**
   * When the server read `work`, as fixed-width UTC that compares as a string. Two events can
   * arrive in the other order from the one they were read in, so a list older than the one already
   * held is ignored. See `newerWork`.
   */
  workAt?: string;
};
