// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/server.ts
// The zone's shared state and the operations the agent tool, the RPC handlers
// and the CLI all use: one store, one set of events, one way to publish, run a
// button and answer an item. The `command` action, the changes block and the
// item-thread RPCs are not ported.
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { MIGRATIONS } from "../storage";
import { fillTally, openBeforeClosing } from "./closing.js";
import { feedbackMessage, hasFeedback, imageMime, MAX_IMAGE_BYTES, type Feedback } from "./review.js";
import {
  fillDraft,
  fillNote,
  itemThreads,
  messageTargets,
  usesDraft,
  usesNote,
  type Action,
  type Item,
  type View,
} from "./schema.js";
import { MAX_STORED_IMAGE_BYTES, existingThreads, pruneZone } from "./retention.js";
import { isListed } from "./listing.js";
import { fetchArgsFor, threadEnvironment } from "./thread-environment.js";
import {
  createStore,
  stateAfterAction,
  type ActionResult,
  type StoredImage,
  type StoredView,
  type Store,
} from "./store.js";

/** Published with `{ threadId, viewId }` to every thread that shows a view, whenever it is published. */
export const PUBLISHED = "treadchat-zone-published";
/** Published with `{ threadId, viewId }` whenever an item changes. */
export const CHANGED = "treadchat-zone-changed";

export const KEY = /^[A-Za-z0-9._-]{1,60}$/;

export const ZONE_SETTINGS = {
  zoneProviderId: {
    type: "string",
    label: "Provider for threads a zone item opens",
    // A row's task usually names a skill, and skills belong to one provider.
    description: "The provider a `thread` button starts its new thread with. Empty: the project's default.",
    default: "claude-code",
  },
} as const;

/** Why a waiting question's form was released by the plugin rather than by the owner. */
export type ReleaseReason = "withdrawn" | "replaced" | "answered-in-zone" | "dismissed";

/** The forms of blocking questions, so a change to the zone releases the form it makes stale. */
export interface Waits {
  /** Starts tracking a form, releasing an earlier one for the same item first. */
  begin(threadId: string, viewId: number, itemId: string): AbortController;
  end(threadId: string, viewId: number, itemId: string, controller: AbortController): void;
  /** Releases the form of one item, or of every item of the view. */
  release(threadId: string, viewId: number, itemId: string | null, reason: ReleaseReason): void;
}

export interface Zone {
  waits: Waits;
  /** The store on the live database. */
  store(): Store;
  now(): string;
  /** Tells every thread that shows the view to look again. */
  changed(stored: StoredView): void;
  requireView(viewId: number): StoredView;
  findItem(stored: StoredView, itemId: string): Item;
  /** Refuses a view naming a thread that does not exist. */
  checkTargets(view: View): Promise<void>;
  /** Stores a parsed view under the thread's key and announces it. */
  publish(threadId: string, key: string, view: View, cwd: string | null): Promise<StoredView>;
  runAction(viewId: number, itemId: string, index: number, draft?: string, note?: string): Promise<StoredView>;
  dismiss(viewId: number, itemId: string, dismissed: boolean): StoredView;
  /** Takes the item out of the zone for good; a form waiting on it is released as `dismissed`. */
  remove(viewId: number, itemId: string): StoredView;
  /** Undoes a removal; the form that was released is not brought back. */
  restore(viewId: number, itemId: string, state: "open" | "done" | "dismissed"): StoredView;
  submitReview(viewId: number, itemId: string, feedback: Feedback): Promise<StoredView>;
  /** Forgets the views of deleted threads (archived ones keep theirs) and trims stored images to the cap. */
  prune(): Promise<void>;
}

/** A publish starts a prune pass at most this often. */
const PRUNE_EVERY_MS = 60 * 60 * 1000;

export function createZone(bb: BbPluginApi): Zone {
  const settings = bb.settings.define(ZONE_SETTINGS);
  let migrated: unknown = null;
  let current: Store | null = null;
  // The database handle can be replaced (a reload); migrate whichever one is live.
  const store = (): Store => {
    const db = bb.storage.database();
    if (current === null || db !== migrated) {
      bb.storage.migrate(db, [...MIGRATIONS]);
      migrated = db;
      current = createStore(db as never, { isWaiting: (threadId, viewId, itemId) => pending.has(waitKey(threadId, viewId, itemId)) });
    }
    return current;
  };
  const now = () => new Date().toISOString();

  const pending = new Map<string, AbortController>();
  const waitKey = (threadId: string, viewId: number, itemId: string) => `${threadId}\u0000${viewId}\u0000${itemId}`;
  const waits: Waits = {
    begin(threadId, viewId, itemId) {
      waits.release(threadId, viewId, itemId, "replaced");
      const controller = new AbortController();
      pending.set(waitKey(threadId, viewId, itemId), controller);
      return controller;
    },
    end(threadId, viewId, itemId, controller) {
      const key = waitKey(threadId, viewId, itemId);
      if (pending.get(key) === controller) pending.delete(key);
    },
    release(threadId, viewId, itemId, reason) {
      const prefix = waitKey(threadId, viewId, itemId ?? "");
      for (const [key, controller] of [...pending]) {
        if (itemId === null ? key.startsWith(prefix) : key === prefix) {
          pending.delete(key);
          controller.abort(reason);
        }
      }
    },
  };

  /** projects.list leaves out the personal project; the sidebar bootstrap has it. */
  async function personalProjectId(): Promise<string | null> {
    try {
      const bootstrap = (await bb.sdk.projects.sidebarBootstrap()) as { personalProject?: { id?: string } };
      return bootstrap.personalProject?.id ?? null;
    } catch (error) {
      bb.log.warn(`could not resolve the personal project: ${String(error)}`);
      return null;
    }
  }

  type ProjectSource = { path?: string | null; hostId?: string | null; isDefault?: boolean | null };

  /** The project, with where its default checkout is, which a worktree for it is made from. */
  async function projectFor(
    name: string,
  ): Promise<{ id: string; personal: boolean; hostId: string | null; path: string | null }> {
    const wanted = name.trim();
    const personal = await personalProjectId();
    if (personal !== null && (wanted.toLowerCase() === "personal" || wanted === personal)) {
      return { id: personal, personal: true, hostId: null, path: null };
    }
    const projects = (await bb.sdk.projects.list({})) as Array<{ id: string; name: string; sources?: ProjectSource[] | null }>;
    const match = projects.find(
      (project) => project.id === wanted || project.name.toLowerCase() === wanted.toLowerCase(),
    );
    if (match === undefined) {
      throw new Error(`No bb project named "${name}". Projects: ${projects.map((p) => p.name).join(", ")}.`);
    }
    const sources = (match.sources ?? []).filter((source) => source.path && source.hostId);
    const source = sources.find((candidate) => candidate.isDefault) ?? sources[0];
    return { id: match.id, personal: false, hostId: source?.hostId ?? null, path: source?.path ?? null };
  }

  function git(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
    return new Promise((done) => {
      execFile("git", ["-C", cwd, ...args], { timeout: 60_000 }, (error, stdout, stderr) =>
        done({ ok: !error, stdout: stdout ?? "", stderr: (stderr ?? "").trim() || (error ? error.message : "") }),
      );
    });
  }

  /** Fetches a `<remote>/<branch>` base before a worktree is cut from it; a failed fetch is logged, the ref may still be good. */
  async function fetchBase(path: string, baseBranch: string) {
    const remotes = (await git(path, ["remote"])).stdout.split("\n").map((line) => line.trim()).filter(Boolean);
    const args = fetchArgsFor(baseBranch, remotes);
    if (args === null) return;
    const fetched = await git(path, args);
    if (!fetched.ok) bb.log.warn(`could not fetch ${baseBranch} in ${path}: ${fetched.stderr}`);
  }

  /**
   * Tells every thread that shows the view, with the view as that thread lists
   * it: a client applies it as it is and does not read the list again. `null`
   * when the view is gone, hidden there or shows nothing there. `stored` may be
   * a copy from before the change; the view is read again.
   */
  function announce(channel: string, stored: StoredView, earlier: readonly string[] = []) {
    const fresh = store().get(stored.id);
    const threads = new Set([stored.threadId, ...earlier, ...itemThreads(stored.view), ...(fresh === null ? [] : itemThreads(fresh.view))]);
    for (const threadId of threads) {
      const shown = fresh === null ? null : store().viewForThread(fresh.id, threadId);
      bb.realtime.publish(channel, { threadId, viewId: stored.id, view: shown === null || !isListed(shown) ? null : shown });
    }
  }

  function changed(stored: StoredView) {
    announce(CHANGED, stored);
  }

  function requireView(viewId: number): StoredView {
    const stored = store().get(viewId);
    if (stored === null) throw new Error(`No view ${viewId}.`);
    return stored;
  }

  function findItem(stored: StoredView, itemId: string): Item {
    for (const section of stored.view.sections) {
      const item = section.items.find((candidate) => candidate.id === itemId);
      if (item !== undefined) return item;
    }
    throw new Error(`No item ${itemId} in view ${stored.id}.`);
  }

  function threadName(thread: { id: string; title: string | null; titleFallback: string | null }): string {
    const title = thread.title ?? thread.titleFallback;
    return title === null ? thread.id : `${title} (${thread.id})`;
  }

  async function checkTargets(view: View) {
    for (const { threadId, where } of messageTargets(view)) {
      try {
        await bb.sdk.threads.get({ threadId });
      } catch {
        throw new Error(`${where}: no bb thread ${threadId}.`);
      }
    }
  }

  /** Where a message goes when that is not the thread that published the view, kept whether or not the send works. */
  function sentTo(stored: StoredView, action: Action): Pick<ActionResult, "sentTo"> {
    return action.type === "message" && action.threadId !== undefined && action.threadId !== stored.threadId ? { sentTo: action.threadId } : {};
  }

  async function perform(stored: StoredView, action: Action): Promise<Omit<ActionResult, "label" | "at">> {
    switch (action.type) {
      case "message": {
        // "auto" starts a turn in an idle thread and joins a running one, as typing into it would.
        const target = action.threadId ?? stored.threadId;
        if (target !== stored.threadId) {
          const thread = await bb.sdk.threads.get({ threadId: target });
          if (thread.archivedAt !== null) throw new Error(`${threadName(thread)} is archived. Unarchive it and try again.`);
        }
        await bb.sdk.threads.send({
          threadId: target,
          mode: "auto",
          input: [{ type: "text", text: action.text, mentions: [] }],
        });
        return {};
      }
      case "thread": {
        const project = await projectFor(action.project);
        const environment = threadEnvironment({ baseBranch: action.baseBranch, project: action.project, ...project });
        if (action.baseBranch !== undefined && project.path !== null) await fetchBase(project.path, action.baseBranch);
        const providerId = (await settings.get()).zoneProviderId.trim();
        const thread = await bb.sdk.threads.spawn({
          projectId: project.id,
          environment,
          ...(providerId === "" ? {} : { providerId }),
          prompt: action.prompt,
          title: action.title,
        });
        return { threadId: thread.id };
      }
      case "link":
        // The panel opens links itself; nothing for the server to do.
        return {};
    }
  }

  /** A closing step's button with `{tally}` filled in from what was done with the items before it. */
  function withTally(action: Action, stored: StoredView): Action {
    if (action.type === "message") return { ...action, text: fillTally(action.text, stored) };
    if (action.type === "thread") return { ...action, prompt: fillTally(action.prompt, stored) };
    return action;
  }

  async function runAction(viewId: number, itemId: string, index: number, draft?: string, note?: string): Promise<StoredView> {
    const stored = requireView(viewId);
    const item = findItem(stored, itemId);
    const original = item.actions[index];
    if (original === undefined) throw new Error(`Item ${itemId} has no action ${index}.`);
    // Only a button that sends the draft takes the user's version of it.
    if (draft !== undefined && !usesDraft(original)) throw new Error(`"${original.label}" does not send the draft.`);
    // A text field can start empty, and an empty answer is not one to send.
    if (usesDraft(original) && (draft ?? item.draft).trim() === "") throw new Error(`Fill in "${item.draftLabel}" before "${original.label}".`);
    if (note !== undefined && !usesNote(original)) throw new Error(`"${original.label}" does not send the note.`);
    // The panel disables these too, but what it draws is not a check.
    const left = item.closing ? openBeforeClosing(stored) : 0;
    if (left > 0) throw new Error(`Handle the ${left} open item${left === 1 ? "" : "s"} before "${original.label}".`);
    const filled = fillDraft(original, item.draft, draft);
    const edited = filled.edited;
    const noted = usesNote(original) ? fillNote(filled.action, note ?? "") : filled.action;
    const action = item.closing ? withTally(noted, stored) : noted;
    // What was sent is kept when the user changed it, or typed it into a
    // one-line field, so the card, the list, and the agent see it.
    const keep = edited || (item.draftFormat === "text" && usesDraft(original));
    const sent = {
      ...sentTo(stored, action),
      ...(edited ? { edited: true } : {}),
      ...(keep ? { draft: draft ?? item.draft } : {}),
      ...(note === undefined || note === "" ? {} : { note }),
    };
    let result: ActionResult;
    try {
      result = { label: action.label, at: now(), ...sent, ...(await perform(stored, action)) };
    } catch (error) {
      result = { label: action.label, at: now(), ...sent, error: error instanceof Error ? error.message : String(error) };
    }
    // A failed spawn or send leaves the item open, with the failure on it.
    const failed = result.error !== undefined;
    const updated = store().setItem(viewId, itemId, { state: stateAfterAction(item, original, failed), result }, now())!;
    changed(stored);
    bb.log.info(`ran "${action.label}" (${action.type}) on ${itemId} in view ${viewId}${failed ? ", failed" : ""}`);
    return updated;
  }

  function dismiss(viewId: number, itemId: string, dismissed: boolean): StoredView {
    const stored = requireView(viewId);
    findItem(stored, itemId);
    if (dismissed) waits.release(stored.threadId, viewId, itemId, "dismissed");
    const previous = stored.items[itemId]?.result ?? null;
    const updated = store().setItem(viewId, itemId, { state: dismissed ? "dismissed" : "open", result: previous }, now())!;
    changed(stored);
    return updated;
  }

  function remove(viewId: number, itemId: string): StoredView {
    const stored = requireView(viewId);
    findItem(stored, itemId);
    const moved = store().removeItem(stored.threadId, viewId, itemId, now());
    // Already removed, or withdrawn by the agent: nothing changed, nothing to announce.
    if (!moved.changed) return moved.stored ?? stored;
    waits.release(stored.threadId, viewId, itemId, "dismissed");
    changed(stored);
    return moved.stored ?? stored;
  }

  function restore(viewId: number, itemId: string, state: "open" | "done" | "dismissed"): StoredView {
    const stored = requireView(viewId);
    findItem(stored, itemId);
    const moved = store().restoreItem(stored.threadId, viewId, itemId, state, now());
    if (moved.changed) changed(stored);
    return moved.stored ?? stored;
  }

  /** Reads every visual review image a view names, so a bad path fails the publish. */
  async function loadImages(view: View, cwd: string | null) {
    const images: Array<{ itemId: string; index: number } & StoredImage> = [];
    for (const item of view.sections.flatMap((section) => section.items)) {
      for (const [index, variation] of item.variations.entries()) {
        const where = `${item.id}, variation ${index + 1} ("${variation.label}")`;
        const mime = imageMime(variation.image);
        if (mime === null) throw new Error(`${where}: ${variation.image} is not a PNG, JPEG, WebP, or GIF.`);
        const path = cwd === null || isAbsolute(variation.image) ? variation.image : resolve(cwd, variation.image);
        let size: number;
        try {
          size = (await stat(path)).size;
        } catch {
          throw new Error(`${where}: no image at ${path}.`);
        }
        if (size > MAX_IMAGE_BYTES) {
          throw new Error(`${where}: ${path} is ${Math.round(size / 1024 / 1024)} MB; the limit is 8 MB. Crop it or take it at a lower scale.`);
        }
        images.push({ itemId: item.id, index, mime, data: await readFile(path) });
      }
    }
    return images;
  }

  let lastPrune = 0;
  async function prune(): Promise<void> {
    lastPrune = Date.now();
    try {
      const result = await pruneZone(
        store(),
        existingThreads(async (args) => (await bb.sdk.threads.list(args)) as Array<{ id: string }>),
      );
      if (result.error !== undefined) bb.log.warn(`zone retention could not list threads: ${result.error}`);
      if (result.forgotten > 0 || result.trimmed > 0) bb.log.info(`zone retention: forgot ${result.forgotten} view(s), trimmed images of ${result.trimmed}`);
    } catch (error) {
      bb.log.warn(`zone retention failed: ${String(error)}`);
    }
  }

  async function publish(threadId: string, key: string, view: View, cwd: string | null): Promise<StoredView> {
    await checkTargets(view);
    const images = await loadImages(view, cwd);
    // Threads the earlier version's items showed in must hear that they no longer do.
    const earlier = store().forThread(threadId).find((candidate) => candidate.key === key);
    const stored = store().publish(threadId, key, view, cwd, now());
    store().putImages(stored.id, images);
    if (images.length > 0) store().trimImages(MAX_STORED_IMAGE_BYTES);
    if (Date.now() - lastPrune >= PRUNE_EVERY_MS) void prune();
    // A form of this view's earlier version no longer matches what is shown.
    waits.release(threadId, stored.id, null, "replaced");
    announce(PUBLISHED, stored, earlier === undefined ? [] : itemThreads(earlier.view));
    return stored;
  }

  async function submitReview(viewId: number, itemId: string, feedback: Feedback): Promise<StoredView> {
    const stored = requireView(viewId);
    const item = findItem(stored, itemId);
    if (item.variations.length === 0) throw new Error(`Item ${itemId} is not a visual review.`);
    if (feedback.pick !== null && item.variations[feedback.pick] === undefined) throw new Error(`Item ${itemId} has no variation ${feedback.pick}.`);
    if (!hasFeedback(feedback)) throw new Error("Pick a variation or write a note first.");
    if ((stored.items[itemId]?.state ?? "open") === "done") throw new Error("This review's feedback was already sent.");
    let result: ActionResult = { label: "Send feedback", at: now(), feedback };
    try {
      await bb.sdk.threads.send({
        threadId: stored.threadId,
        mode: "auto",
        input: [{ type: "text", text: feedbackMessage(item, feedback), mentions: [] }],
      });
    } catch (error) {
      result = { ...result, error: error instanceof Error ? error.message : String(error) };
    }
    const updated = store().setItem(viewId, itemId, { state: result.error === undefined ? "done" : "open", result }, now())!;
    changed(stored);
    bb.log.info(`sent visual review feedback on ${itemId} in view ${viewId}${result.error === undefined ? "" : ", failed"}`);
    return updated;
  }

  return { store, waits, now, changed, requireView, findItem, checkTargets, publish, runAction, dismiss, remove, restore, submitReview, prune };
}
