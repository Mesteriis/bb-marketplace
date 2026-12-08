// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/view/store.ts
/**
 * Published views and what the user did with each item, in the plugin's own
 * database.
 *
 * A view belongs to the thread that published it and is named by a key, so a
 * skill that publishes again under the same key replaces its view instead of
 * adding a second one. What the user did to an item is kept by item id, so it
 * survives the replacement.
 *
 * Views of one thread are independent: publishing under a key replaces only
 * that view, and the open items of every other view stay as they were.
 *
 * Views quote the user's own work, which is why they live in the database bb
 * keeps under its data directory and never in a file inside this checkout.
 */
import type { Database, Statement } from "better-sqlite3";
import type { Feedback } from "./review.js";
import { itemFingerprint } from "./fingerprint.js";
import { dismissLabelOf, isQuiet, itemThreads, type Action, type Item, type View } from "./schema.js";

/** The zone's statements. They run after the web cache's: see `../storage.ts`. */
export const ZONE_MIGRATIONS = [
  `CREATE TABLE views (
     id           INTEGER PRIMARY KEY AUTOINCREMENT,
     thread_id    TEXT NOT NULL,
     key          TEXT NOT NULL,
     body         TEXT NOT NULL,
     cwd          TEXT,
     published_at TEXT NOT NULL,
     UNIQUE (thread_id, key)
   )`,
  `CREATE TABLE item_states (
     view_id    INTEGER NOT NULL REFERENCES views(id) ON DELETE CASCADE,
     item_id    TEXT NOT NULL,
     state      TEXT NOT NULL,
     result     TEXT,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (view_id, item_id)
   )`,
  // A visual review's images, copied at publish so the review keeps showing
  // what was proposed.
  `CREATE TABLE images (
     view_id  INTEGER NOT NULL REFERENCES views(id) ON DELETE CASCADE,
     item_id  TEXT NOT NULL,
     idx      INTEGER NOT NULL,
     mime     TEXT NOT NULL,
     data     BLOB NOT NULL,
     PRIMARY KEY (view_id, item_id, idx)
   )`,
  // Set when the user hides a view from above the composer; the next publish
  // under its key clears it, since that brings something new to look at.
  `ALTER TABLE views ADD COLUMN hidden_at TEXT`,
  // What each related entry's button did, by entry id, as JSON. The item's
  // own buttons leave it alone.
  `ALTER TABLE item_states ADD COLUMN related TEXT`,
  // When the user hid a view from above another thread's composer, one that
  // shows some of the view's items. Hiding it there leaves it in the thread
  // that published it, and the next publish shows it again.
  `CREATE TABLE linked_hidden (
     view_id   INTEGER NOT NULL REFERENCES views(id) ON DELETE CASCADE,
     thread_id TEXT NOT NULL,
     hidden_at TEXT NOT NULL,
     PRIMARY KEY (view_id, thread_id)
   )`,
  // TreadChat: an answer to a question is staged into the composer draft
  // (`staged`) and counts as answered when the owner sends it. The state
  // column is free text, so the new states need no table change; this records
  // when the answer was sent.
  `ALTER TABLE item_states ADD COLUMN answered_at TEXT`,
  // The threads a view's items show in, so `linkedTo` reads by index instead of
  // scanning every view's body. Filled at publish.
  `CREATE TABLE view_threads (
     view_id   INTEGER NOT NULL REFERENCES views(id) ON DELETE CASCADE,
     thread_id TEXT NOT NULL,
     PRIMARY KEY (view_id, thread_id)
   )`,
  `CREATE INDEX view_threads_by_thread ON view_threads (thread_id)`,
  // The links of views published before the table existed.
  `INSERT OR IGNORE INTO view_threads (view_id, thread_id)
     SELECT v.id, json_extract(i.value, '$.thread')
       FROM views v, json_each(v.body, '$.sections') s, json_each(s.value, '$.items') i
      WHERE json_extract(i.value, '$.thread') IS NOT NULL`,
];

/**
 * `staged`: the answer sits in the composer draft. `done`: answered or acted
 * on. `withdrawn`: the agent took the item back; it is not waiting for anyone.
 * `removed`: the owner took the item out of the zone for good (what Dismiss was,
 * and more: an answered item can go too); `dismissed` is what older records say.
 */
export type ItemState = "open" | "staged" | "done" | "dismissed" | "withdrawn" | "removed";

/** What the last action on an item did, shown on its card. */
export interface ActionResult {
  label: string;
  at: string;
  /** A thread the action opened. */
  threadId?: string;
  /** Another thread a message went to, instead of the one that published the view. */
  sentTo?: string;
  error?: string;
  /** The user changed the text before sending it. */
  edited?: boolean;
  /** The draft as sent, when the user changed it or typed it into a one-line field. */
  draft?: string;
  /** The push-back note the user sent with the button, when it used one. */
  note?: string;
  /** What a visual review sent back. */
  feedback?: Feedback;
}

export interface StoredImage {
  mime: string;
  data: Buffer;
}

export interface ItemRecord {
  state: ItemState;
  result: ActionResult | null;
  /** What each related entry's button did, by entry id. */
  related?: Record<string, ActionResult>;
  /** A blocking question's wait is active: the owner answers it in BB's card, so the zone does not draw it. Never stored. */
  waiting?: boolean;
}

export interface StoredView {
  id: number;
  threadId: string;
  key: string;
  view: View;
  /** Where `publish` ran. */
  cwd: string | null;
  publishedAt: string;
  /** When the user hid it from above the composer, until the next publish. */
  hiddenAt: string | null;
  items: Record<string, ItemRecord>;
}

/**
 * What a state change did, so the caller can act on it. `previous` is the
 * state before (null when the view or item is not there or not the thread's);
 * `changed` is false when the change did not apply. A caller that sees
 * `previous === "staged"` on a withdrawal has a staged line to remove.
 */
export interface Transition {
  stored: StoredView | null;
  previous: ItemState | null;
  changed: boolean;
}

/** A publish's view, and the ids of staged items the new version no longer has. */
export type Published = StoredView & {
  removedStaged: string[];
  /** Items that were staged and came back with another question: opened again, their staged answer dropped. */
  resetStaged: string[];
};

export interface Store {
  /**
   * Replaces the view under this key in this thread and no other. Items the new
   * version still has keep their state, unless their title, form or buttons
   * changed (`itemFingerprint`): those open again, named in `resetStaged` when
   * they were staged. The state rows of items it dropped are
   * deleted, so done ones do not come back. Staged items it dropped are named
   * in `removedStaged`.
   */
  publish(threadId: string, key: string, view: View, cwd: string | null, now: string): Published;
  get(id: number): StoredView | null;
  forThread(threadId: string): StoredView[];
  /** Views another thread published with items that show in this one, each narrowed to those items, newest first. */
  linkedTo(threadId: string): StoredView[];
  /** One view as `threadId` lists it: whole for the thread that published it, narrowed (with that thread's own hide) for a thread its items name. Null when the view is gone or shows nothing there. */
  viewForThread(viewId: number, threadId: string): StoredView | null;
  /** Sets an item's state and last result, leaving what its related entries' buttons did. */
  setItem(viewId: number, itemId: string, record: ItemRecord, now: string): StoredView | null;
  /** Open -> staged, with the staged answer as `result`. Applies to an open item only. */
  stage(threadId: string, viewId: number, itemId: string, result: ActionResult, now: string): Transition;
  /** Staged or open -> done: the owner sent the message with the answers, or answered a blocking question that stages nothing. */
  markAnswered(threadId: string, viewId: number, itemId: string, now: string): Transition;
  /** Staged -> open: the answer left the draft. */
  reopen(threadId: string, viewId: number, itemId: string, now: string): Transition;
  /** Open or staged -> withdrawn. An answered or dismissed item stays as history. */
  withdrawItem(threadId: string, viewId: number, itemId: string, now: string): Transition;
  /** Open or staged -> dismissed: the owner turned the question down. */
  dismissItem(threadId: string, viewId: number, itemId: string, now: string): Transition;
  /** Open, staged, done or dismissed -> removed: the owner took the item out of the zone. Its last result stays. */
  removeItem(threadId: string, viewId: number, itemId: string, now: string): Transition;
  /** Removed -> `to`: the owner took the removal back (the toast's Undo); back to open the result is cleared, as a staged answer is no longer in the draft. */
  restoreItem(threadId: string, viewId: number, itemId: string, to: "open" | "done" | "dismissed", now: string): Transition;
  /** Removes one view of a thread, naming the staged items it held. */
  withdrawView(threadId: string, key: string): { removed: boolean; stagedItemIds: string[] };
  setRelated(viewId: number, itemId: string, entryId: string, result: ActionResult, now: string): StoredView | null;
  setHidden(viewId: number, hidden: boolean, now: string): StoredView | null;
  /** Hides a view from above a thread that shows some of its items, leaving it in the thread that published it. */
  setLinkedHidden(viewId: number, threadId: string, hidden: boolean, now: string): void;
  /** Replaces every image a view holds, as one publish's set. */
  putImages(viewId: number, images: Array<{ itemId: string; index: number } & StoredImage>): void;
  image(viewId: number, itemId: string, index: number): StoredImage | null;
  /** The distinct threads that published a view. */
  threadIds(): string[];
  /** Deletes the views these threads published before `publishedBefore`, with their states, links and images. Returns how many views went. */
  forgetThreads(threadIds: string[], publishedBefore: string): number;
  /** Deletes the images of the oldest views until the stored images total at most `maxBytes`. Returns how many views lost their images. */
  trimImages(maxBytes: number): number;
}

/**
 * What an item is once one of its buttons went through. A failure leaves it
 * open to try again. A button marked `repeat`, or any button on an item whose
 * status the agent sets, leaves it open too: the agent finishes it.
 */
export function stateAfterAction(item: Item, action: Action, failed: boolean): ItemState {
  return failed || action.repeat === true || item.status !== undefined ? "open" : "done";
}

/**
 * The view's items with each agent-set status applied: complete is done,
 * anything else open. A dismissal is the user's, so it stands, as does a
 * withdrawal and an answer staged in the draft; the last
 * button's result stays on the item. A removal is the user's too.
 */
export function applyStatus(view: View, items: Record<string, ItemRecord>): Record<string, ItemRecord> {
  const next = { ...items };
  for (const item of view.sections.flatMap((section) => section.items)) {
    if (item.status === undefined) continue;
    const record = items[item.id];
    if (record?.state === "dismissed" || record?.state === "withdrawn" || record?.state === "staged" || record?.state === "removed") continue;
    next[item.id] = { ...record, state: item.status.complete ? "done" : "open", result: record?.result ?? null };
  }
  return next;
}

/**
 * The view as a thread sees it. The thread that published it sees all of it;
 * a thread its items name sees only those items, without the page map, which
 * lays out items it does not have.
 */
export function viewFor(stored: StoredView, threadId: string): StoredView {
  if (stored.threadId === threadId) return stored;
  const sections = stored.view.sections
    .map((section) => ({ ...section, items: section.items.filter((item) => item.thread === threadId) }))
    .filter((section) => section.items.length > 0);
  const kept = new Set(sections.flatMap((section) => section.items.map((item) => item.id)));
  const { map: _map, ...view } = stored.view;
  return {
    ...stored,
    view: { ...view, sections },
    items: Object.fromEntries(Object.entries(stored.items).filter(([itemId]) => kept.has(itemId))),
  };
}

type ViewRow = {
  id: number;
  thread_id: string;
  key: string;
  body: string;
  cwd: string | null;
  published_at: string;
  hidden_at: string | null;
};

type StateRow = { item_id: string; state: ItemState; result: string | null; related: string | null };

/** The items still waiting for the owner across these views: open and not quiet. */
export function openItems(views: StoredView[]): Array<{ viewId: number; threadId: string; key: string; item: Item }> {
  return views.flatMap((stored) =>
    stored.view.sections.flatMap((section) =>
      section.items
        .filter((item) => !isQuiet(stored.view, item) && (stored.items[item.id]?.state ?? "open") === "open")
        .map((item) => ({ viewId: stored.id, threadId: stored.threadId, key: stored.key, item })),
    ),
  );
}

/** What the store reads from outside the database. */
export interface StoreOptions {
  /** Whether a blocking `ask_owner` call is waiting on the item right now. */
  isWaiting?: (threadId: string, viewId: number, itemId: string) => boolean;
}

export function createStore(db: Database, options: StoreOptions = {}): Store {
  // One prepared statement per SQL text, for the life of the store. A statement
  // prepared per call is garbage the moment it runs, and Node 24's ObjectWrap
  // aborts the process ("Assertion failed: (env) != nullptr") when the GC
  // finalizes a better-sqlite3 Statement; the number of statements stays fixed.
  const statements = new Map<string, Statement>();
  const prepare = (sql: string): Statement => {
    let statement = statements.get(sql);
    if (statement === undefined) {
      statement = db.prepare(sql);
      statements.set(sql, statement);
    }
    return statement;
  };

  function hydrate(row: ViewRow): StoredView {
    const view = JSON.parse(row.body) as View;
    const known = new Set(view.sections.flatMap((section) => section.items.map((item) => item.id)));
    const items: Record<string, ItemRecord> = {};
    for (const state of prepare("SELECT item_id, state, result, related FROM item_states WHERE view_id = ?")
      .all(row.id) as StateRow[]) {
      if (!known.has(state.item_id)) continue;
      items[state.item_id] = {
        state: state.state,
        result: state.result === null ? null : (JSON.parse(state.result) as ActionResult),
        ...(state.related === null ? {} : { related: JSON.parse(state.related) as Record<string, ActionResult> }),
      };
    }
    // Only an open item can be waited on; the mark rides on the record, so every surface that gets the view gets it.
    for (const id of known) {
      const record = items[id];
      if ((record?.state ?? "open") === "open" && options.isWaiting?.(row.thread_id, row.id, id) === true) items[id] = { state: "open", result: record?.result ?? null, ...(record?.related === undefined ? {} : { related: record.related }), waiting: true };
    }
    return {
      id: row.id,
      threadId: row.thread_id,
      key: row.key,
      view,
      cwd: row.cwd,
      publishedAt: row.published_at,
      hiddenAt: row.hidden_at,
      items: applyStatus(view, items),
    };
  }

  function get(id: number): StoredView | null {
    const row = prepare("SELECT * FROM views WHERE id = ?").get(id) as ViewRow | undefined;
    return row === undefined ? null : hydrate(row);
  }

  /**
   * Moves an item from one of `from` to `to`. A view that is not this
   * thread's, or an item it does not hold, changes nothing. `result` is kept
   * as it is when undefined, cleared when null.
   */
  function transition(
    threadId: string,
    viewId: number,
    itemId: string,
    from: ItemState[],
    to: ItemState,
    result: ActionResult | null | undefined,
    now: string,
  ): Transition {
    const stored = get(viewId);
    const held = stored?.view.sections.some((section) => section.items.some((item) => item.id === itemId)) ?? false;
    if (stored === null || stored.threadId !== threadId || !held) return { stored: null, previous: null, changed: false };
    const record = stored.items[itemId];
    const previous = record?.state ?? "open";
    if (!from.includes(previous)) return { stored, previous, changed: false };
    const next = result === undefined ? (record?.result ?? null) : result;
    prepare(
      `INSERT INTO item_states (view_id, item_id, state, result, updated_at, answered_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (view_id, item_id) DO UPDATE SET state = excluded.state, result = excluded.result,
         updated_at = excluded.updated_at, answered_at = excluded.answered_at`,
    ).run(viewId, itemId, to, next === null ? null : JSON.stringify(next), now, to === "done" ? now : null);
    return { stored: get(viewId), previous, changed: true };
  }

  /** A view another thread published, as `threadId` sees it: only its items, hidden by that thread's own choice. Null when it has none there. */
  function narrow(stored: StoredView, threadId: string): StoredView | null {
    const narrowed = viewFor(stored, threadId);
    if (narrowed.view.sections.length === 0) return null;
    const row = prepare("SELECT hidden_at FROM linked_hidden WHERE view_id = ? AND thread_id = ?").get(stored.id, threadId) as { hidden_at: string } | undefined;
    const hidden = row?.hidden_at ?? null;
    // A publish since it was hidden brings something new to look at.
    return { ...narrowed, hiddenAt: hidden !== null && hidden >= narrowed.publishedAt ? hidden : null };
  }

  return {
    publish(threadId, key, view, cwd, now) {
      const keep = new Set(view.sections.flatMap((section) => section.items.map((item) => item.id)));
      const removedStaged: string[] = [];
      const resetStaged: string[] = [];
      const fingerprints = (body: View) =>
        new Map(body.sections.flatMap((section) => section.items.map((item) => [item.id, itemFingerprint(item)] as const)));
      const before = prepare("SELECT body FROM views WHERE thread_id = ? AND key = ?").get(threadId, key) as { body: string } | undefined;
      const was = before === undefined ? new Map<string, string>() : fingerprints(JSON.parse(before.body) as View);
      const next = fingerprints(view);
      // An upsert keeps the row id, so item states and any open tab that
      // names the view by id carry over to the new version.
      db.transaction(() => {
      prepare(
        `INSERT INTO views (thread_id, key, body, cwd, published_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (thread_id, key) DO UPDATE SET body = excluded.body, cwd = excluded.cwd,
           published_at = excluded.published_at, hidden_at = NULL`,
      ).run(threadId, key, JSON.stringify(view), cwd, now);
      const row = prepare("SELECT * FROM views WHERE thread_id = ? AND key = ?")
        .get(threadId, key) as ViewRow;
      prepare("DELETE FROM view_threads WHERE view_id = ?").run(row.id);
      for (const linked of itemThreads(view)) prepare("INSERT OR IGNORE INTO view_threads (view_id, thread_id) VALUES (?, ?)").run(row.id, linked);
      // Only this view's rows: another view's states are under its own id.
      for (const state of prepare("SELECT item_id, state FROM item_states WHERE view_id = ?").all(row.id) as Array<{ item_id: string; state: ItemState }>) {
        if (keep.has(state.item_id)) {
          // The agent published it again, so it is waiting for the owner again.
          if (state.state === "withdrawn") prepare("DELETE FROM item_states WHERE view_id = ? AND item_id = ?").run(row.id, state.item_id);
          // Another question under the same id: whatever was decided about the old one does not carry over.
          else if (was.get(state.item_id) !== next.get(state.item_id)) {
            if (state.state === "staged") resetStaged.push(state.item_id);
            prepare("UPDATE item_states SET state = 'open', result = NULL, answered_at = NULL, updated_at = ? WHERE view_id = ? AND item_id = ?").run(now, row.id, state.item_id);
          }
          continue;
        }
        if (state.state === "staged") removedStaged.push(state.item_id);
        prepare("DELETE FROM item_states WHERE view_id = ? AND item_id = ?").run(row.id, state.item_id);
      }
      })();
      const row = prepare("SELECT * FROM views WHERE thread_id = ? AND key = ?")
        .get(threadId, key) as ViewRow;
      return { ...hydrate(row), removedStaged: removedStaged.sort(), resetStaged: resetStaged.sort() };
    },

    stage: (threadId, viewId, itemId, result, now) => transition(threadId, viewId, itemId, ["open"], "staged", result, now),
    markAnswered: (threadId, viewId, itemId, now) => transition(threadId, viewId, itemId, ["open", "staged"], "done", undefined, now),
    reopen: (threadId, viewId, itemId, now) => transition(threadId, viewId, itemId, ["staged"], "open", null, now),
    dismissItem: (threadId, viewId, itemId, now) => transition(threadId, viewId, itemId, ["open", "staged"], "dismissed", undefined, now),
    removeItem: (threadId, viewId, itemId, now) => transition(threadId, viewId, itemId, ["open", "staged", "done", "dismissed"], "removed", undefined, now),
    restoreItem: (threadId, viewId, itemId, to, now) => transition(threadId, viewId, itemId, ["removed"], to, to === "open" ? null : undefined, now),
    withdrawItem: (threadId, viewId, itemId, now) => transition(threadId, viewId, itemId, ["open", "staged"], "withdrawn", null, now),

    withdrawView(threadId, key) {
      const row = prepare("SELECT * FROM views WHERE thread_id = ? AND key = ?").get(threadId, key) as ViewRow | undefined;
      if (row === undefined) return { removed: false, stagedItemIds: [] };
      const stagedItemIds = Object.entries(hydrate(row).items)
        .filter(([, record]) => record.state === "staged")
        .map(([id]) => id)
        .sort();
      // Rows are deleted here, not left to the foreign keys' cascade.
      db.transaction(() => {
        prepare("DELETE FROM item_states WHERE view_id = ?").run(row.id);
        prepare("DELETE FROM images WHERE view_id = ?").run(row.id);
        prepare("DELETE FROM linked_hidden WHERE view_id = ?").run(row.id);
        prepare("DELETE FROM view_threads WHERE view_id = ?").run(row.id);
        prepare("DELETE FROM views WHERE id = ?").run(row.id);
      })();
      return { removed: true, stagedItemIds };
    },

    get,

    forThread(threadId) {
      return (
        prepare("SELECT * FROM views WHERE thread_id = ? ORDER BY published_at DESC, id DESC")
          .all(threadId) as ViewRow[]
      ).map(hydrate);
    },

    setItem(viewId, itemId, record, now) {
      if (get(viewId) === null) return null;
      prepare(
        `INSERT INTO item_states (view_id, item_id, state, result, updated_at, answered_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (view_id, item_id) DO UPDATE SET state = excluded.state,
           result = excluded.result, updated_at = excluded.updated_at, answered_at = excluded.answered_at`,
      ).run(viewId, itemId, record.state, record.result === null ? null : JSON.stringify(record.result), now, record.state === "done" ? now : null);
      return get(viewId);
    },

    setRelated(viewId, itemId, entryId, result, now) {
      const stored = get(viewId);
      if (stored === null) return null;
      const related = { ...stored.items[itemId]?.related, [entryId]: result };
      prepare(
        `INSERT INTO item_states (view_id, item_id, state, result, related, updated_at) VALUES (?, ?, 'open', NULL, ?, ?)
         ON CONFLICT (view_id, item_id) DO UPDATE SET related = excluded.related, updated_at = excluded.updated_at`,
      ).run(viewId, itemId, JSON.stringify(related), now);
      return get(viewId);
    },

    linkedTo(threadId) {
      const rows = prepare(
        `SELECT v.* FROM view_threads l JOIN views v ON v.id = l.view_id
          WHERE l.thread_id = ? AND v.thread_id != ? ORDER BY v.published_at DESC, v.id DESC`,
      ).all(threadId, threadId) as ViewRow[];
      return rows.flatMap((row) => {
        const narrowed = narrow(hydrate(row), threadId);
        return narrowed === null ? [] : [narrowed];
      });
    },

    viewForThread(viewId, threadId) {
      const stored = get(viewId);
      if (stored === null) return null;
      return stored.threadId === threadId ? stored : narrow(stored, threadId);
    },

    setLinkedHidden(viewId, threadId, hidden, now) {
      if (hidden) {
        prepare(
          `INSERT INTO linked_hidden (view_id, thread_id, hidden_at) VALUES (?, ?, ?)
           ON CONFLICT (view_id, thread_id) DO UPDATE SET hidden_at = excluded.hidden_at`,
        ).run(viewId, threadId, now);
      } else {
        prepare("DELETE FROM linked_hidden WHERE view_id = ? AND thread_id = ?").run(viewId, threadId);
      }
    },

    setHidden(viewId, hidden, now) {
      prepare("UPDATE views SET hidden_at = ? WHERE id = ?").run(hidden ? now : null, viewId);
      return get(viewId);
    },

    putImages(viewId, images) {
      const insert = prepare("INSERT INTO images (view_id, item_id, idx, mime, data) VALUES (?, ?, ?, ?, ?)");
      db.transaction(() => {
        prepare("DELETE FROM images WHERE view_id = ?").run(viewId);
        for (const image of images) insert.run(viewId, image.itemId, image.index, image.mime, image.data);
      })();
    },

    image(viewId, itemId, index) {
      const row = prepare("SELECT mime, data FROM images WHERE view_id = ? AND item_id = ? AND idx = ?")
        .get(viewId, itemId, index) as StoredImage | undefined;
      return row ?? null;
    },

    threadIds() {
      return (prepare("SELECT DISTINCT thread_id FROM views").all() as Array<{ thread_id: string }>).map((row) => row.thread_id);
    },

    forgetThreads(threadIds, publishedBefore) {
      let removed = 0;
      db.transaction(() => {
        for (const threadId of threadIds) {
          for (const { id } of prepare("SELECT id FROM views WHERE thread_id = ? AND published_at < ?").all(threadId, publishedBefore) as Array<{ id: number }>) {
            prepare("DELETE FROM item_states WHERE view_id = ?").run(id);
            prepare("DELETE FROM images WHERE view_id = ?").run(id);
            prepare("DELETE FROM linked_hidden WHERE view_id = ?").run(id);
            prepare("DELETE FROM view_threads WHERE view_id = ?").run(id);
            prepare("DELETE FROM views WHERE id = ?").run(id);
            removed += 1;
          }
        }
      })();
      return removed;
    },

    trimImages(maxBytes) {
      const sizes = prepare(
        `SELECT i.view_id AS id, SUM(length(i.data)) AS bytes FROM images i JOIN views v ON v.id = i.view_id
          GROUP BY i.view_id ORDER BY v.published_at ASC, v.id ASC`,
      ).all() as Array<{ id: number; bytes: number }>;
      let total = sizes.reduce((sum, row) => sum + row.bytes, 0);
      let trimmed = 0;
      for (const row of sizes) {
        if (total <= maxBytes) break;
        prepare("DELETE FROM images WHERE view_id = ?").run(row.id);
        total -= row.bytes;
        trimmed += 1;
      }
      return trimmed;
    },
  };
}

/**
 * Where an item stands, for the CLI and the agent reading it back. A quiet row
 * has no decision on it, so it reads as listed rather than open.
 */
export function describeItems(stored: StoredView): string[] {
  return stored.view.sections.flatMap((section) =>
    section.items.flatMap((item) => {
      if (isQuiet(stored.view, item)) return [`[listed] ${item.id}  ${item.title}`];
      const record = stored.items[item.id];
      const state = record?.state ?? "open";
      const result = record?.result;
      const dismissLabel = dismissLabelOf(stored.view, item);
      const detail =
        state === "dismissed" && dismissLabel !== "Dismiss"
          ? `  (${dismissLabel})`
          : result === null || result === undefined
          ? ""
          : `  (${result.label}${result.note === undefined ? "" : `, note: "${result.note}"`}${result.edited ? (result.draft === undefined ? ", edited" : `, edited to "${result.draft}"`) : result.draft === undefined ? "" : `: "${result.draft}"`}${result.sentTo === undefined ? "" : `, sent to ${result.sentTo}`}${result.threadId === undefined ? "" : ` → ${result.threadId}`}${result.error === undefined ? "" : `, failed: ${result.error}`}${
              result.feedback?.pick == null ? "" : `, picked ${item.variations[result.feedback.pick]?.label ?? result.feedback.pick}`
            })`;
      const related = Object.entries(record?.related ?? {}).map(
        ([entryId, entry]) => `    [related] ${entryId}  (${entry.label}${entry.sentTo === undefined ? "" : `, sent to ${entry.sentTo}`}${entry.error === undefined ? "" : `, failed: ${entry.error}`})`,
      );
      return [`[${state}] ${item.id}  ${item.title}${item.status === undefined ? "" : `  {${item.status.label}}`}${detail}`, ...related];
    }),
  );
}
