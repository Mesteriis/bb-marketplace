// Pure rules behind useSuperseded: whether a reply has been answered, and
// which thread changes can change that. No React, no DOM, no SDK.

/** One message of BB's conversation outline (`sdk.threads.conversationOutline`), in thread order. */
export interface OutlineItem {
  readonly id: string;
  readonly role: "assistant" | "user";
}

/** A user row's event sequence, from its `<thread>:user-seed:<seq>` id; null for any other id. */
function userSeq(id: string): number | null {
  const match = /:user-seed:(\d+)$/.exec(id);
  return match === null ? null : Number(match[1]);
}

/**
 * Whether a user message follows the message `anchorId` (the assistant reply
 * holding a block). Null when the anchor is not in the outline, so the
 * caller can keep what it knew: a nested agent's message, or a reply the
 * outline no longer lists.
 *
 * A user row whose sequence is below one already seen is out of place, not a
 * reply: BB's outline can list a rejected steer, sent long before, at its end.
 */
export function hasLaterUserMessage(items: readonly OutlineItem[] | null, anchorId: string): boolean | null {
  return items === null ? null : new OutlineIndex(items).hasLaterUser(anchorId);
}

/**
 * An outline read once for every question put to it. `hasLaterUserMessage`
 * walks the whole outline per reply; a thread with many blocks asks about each
 * on every outline change, so the answers are tabulated here in one pass and
 * each question is a lookup.
 */
export class OutlineIndex {
  private readonly position = new Map<string, number>();
  /** The highest sequence among the user rows at or before each index; -1 when none. */
  private readonly seen: number[];
  /** Whether a user row with no sequence lies after each index. */
  private readonly laterUnnumbered: boolean[];
  /** The highest sequence among the numbered user rows after each index. */
  private readonly laterHighest: number[];

  constructor(readonly items: readonly OutlineItem[]) {
    const n = items.length;
    this.seen = new Array<number>(n);
    this.laterUnnumbered = new Array<boolean>(n);
    this.laterHighest = new Array<number>(n);
    let highest = -1;
    for (let i = 0; i < n; i++) {
      const item = items[i]!;
      if (!this.position.has(item.id)) this.position.set(item.id, i);
      if (item.role === "user") highest = Math.max(highest, userSeq(item.id) ?? -1);
      this.seen[i] = highest;
    }
    let unnumbered = false;
    let later = Number.NEGATIVE_INFINITY;
    for (let i = n - 1; i >= 0; i--) {
      this.laterUnnumbered[i] = unnumbered;
      this.laterHighest[i] = later;
      const item = items[i]!;
      if (item.role !== "user") continue;
      const seq = userSeq(item.id);
      if (seq === null) unnumbered = true;
      else later = Math.max(later, seq);
    }
  }

  /** Where the message sits in the outline, or null when it is not listed. */
  indexOf(id: string): number | null {
    return this.position.get(id) ?? null;
  }

  /** `hasLaterUserMessage` for this outline. */
  hasLaterUser(anchorId: string): boolean | null {
    const anchor = this.position.get(anchorId);
    if (anchor === undefined) return null;
    // A user row after the anchor counts unless its sequence is below one already seen.
    return this.laterUnnumbered[anchor]! || this.laterHighest[anchor]! >= this.seen[anchor]!;
  }
}

/** The part of BB's `thread:changed` realtime event this module reads. */
export interface ThreadChange {
  readonly changes: readonly string[];
  readonly metadata?: { readonly eventTypes?: readonly string[] };
}

/**
 * Thread events that add, accept, reject or drop a user message. Every user
 * message (typed, sent by a plugin or the CLI, dispatched from the queue)
 * enters as `client/turn/requested`; the rest cover steering, manager
 * messages and context resets.
 */
const CONVERSATION_EVENTS: Readonly<Record<string, true>> = {
  "client/thread/start": true,
  "client/turn/requested": true,
  "client/turn/rejected": true,
  "client/turn/start": true,
  "turn/input/accepted": true,
  "turn/started": true,
  "system/manager/user_message": true,
  "thread/context/cleared": true,
  "thread/compacted": true,
};

/**
 * Whether a change can move a user message in or out of the outline, so it
 * must be read again. Streaming deltas and tool progress never can, which
 * keeps a running reply from refetching on every token.
 */
export function affectsConversation(change: ThreadChange): boolean {
  return change.changes.some((kind) => {
    if (kind === "history-rewritten" || kind === "history-compacted") return true;
    if (kind !== "events-appended") return false;
    const types = change.metadata?.eventTypes;
    // An append that doesn't say what it appended may be anything.
    return types === undefined || types.some((type) => Object.hasOwn(CONVERSATION_EVENTS, type));
  });
}

/** Whether two outlines list the same messages, with the same roles, in the same order. */
export function sameOutline(a: readonly OutlineItem[], b: readonly OutlineItem[]): boolean {
  return a.length === b.length && a.every((item, i) => item.id === b[i]!.id && item.role === b[i]!.role);
}
