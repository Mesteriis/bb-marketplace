import type { StorageCommand, StorageSummary } from "../../core/local-storage.ts";
import type { Message } from "../../core/demo.ts";
import type { createLocalHistory } from "./local-history.ts";
import type { LocalAccount } from "./local-store.ts";
import { TdError, type TdObject } from "./tdjson.ts";

type ArchiveIO = {
  request: (query: TdObject, timeout?: number, signal?: AbortSignal) => Promise<TdObject>;
  allowed: (chat: TdObject) => boolean;
  title: (chat: TdObject) => string;
  present: (id: string, rows: TdObject[], title: string, signal: AbortSignal) => Promise<Message[]>;
  media: (id: string, messageId: number, remaining: number, signal: AbortSignal, checkOnly: boolean) => Promise<number>;
};
type Job = {
  id: string;
  catchUp?: { before: number; top: number };
  verifyBefore?: number;
  verifyFrom?: number;
  verifyNext: boolean;
  edits: Set<number>;
  due: number;
  failures: number;
  done: boolean;
};

function job(id: string, resume: boolean, enabled: boolean): Job {
  return { id, edits: new Set(), verifyNext: true, due: 0, failures: 0, done: false,
    catchUp: resume && enabled ? { before: 0, top: 0 } : undefined,
    verifyBefore: resume ? Number.MAX_SAFE_INTEGER : undefined };
}

function validRow(row: TdObject | null, chat: number): row is TdObject {
  return !!row && row["@type"] === "message" && row.chat_id === chat && Number.isSafeInteger(row.id) && Number(row.id) > 0;
}

// A TDLib page can be short and can include its starting row. A repeated
// boundary alone isn't proof of completion. Probe strictly below it.
async function historyPage(io: ArchiveIO, id: string, before: number, signal: AbortSignal) {
  const chat = Number(id);
  async function fetch(anchor: number) {
    const result = await io.request({ "@type": "getChatHistory", chat_id: chat, from_message_id: anchor,
      offset: 0, limit: 50, only_local: false }, undefined, signal);
    if (result["@type"] !== "messages" || !Array.isArray(result.messages) || result.messages.length > 50) {
      throw new Error("Invalid archive page.");
    }
    const rows = new Map<number,TdObject>();
    for (const raw of result.messages) {
      if (!validRow(raw, chat) || (anchor && Number(raw.id) > anchor)) throw new Error("Unexpected archive row.");
      if (raw.id !== before) rows.set(Number(raw.id), raw);
    }
    return [...rows.values()].sort((a,b) => Number(b.id) - Number(a.id));
  }
  if (before === 1) return [];
  const page = await fetch(before);
  return before && !page.length ? fetch(before - 1) : page;
}

export function createHistorySync(local: ReturnType<typeof createLocalHistory>, io: ArchiveIO) {
  const jobs = new Map<string, Job>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;
  let closed = false;
  let paused = false;
  let quietUntil = 0;
  let visibleRequests = 0;
  let floodUntil = 0;
  let started: Promise<LocalAccount> | undefined;

  function schedule() {
    if (closed || paused || active || timer || visibleRequests) return;
    let due = Infinity;
    for (const task of jobs.values()) if (!task.done) due = Math.min(due, task.due);
    if (!Number.isFinite(due)) return;
    const delay = Math.max(400, Math.max(due, quietUntil, floodUntil) - Date.now());
    timer = setTimeout(() => { timer = undefined; void run(); }, Math.min(delay, 2_000_000_000));
    timer.unref?.();
  }
  async function init() {
    const data = await local.account();
    if (closed) throw new Error("Telegram session changed.");
    paused = data.settings().paused;
    for (const item of data.archives()) {
      jobs.set(item.id, job(item.id, true, item.enabled));
    }
    schedule();
    return data;
  }
  function storage() {
    if (closed) return Promise.reject<LocalAccount>(new Error("Telegram session changed."));
    return started ??= init().catch(error => { started = undefined; throw error; });
  }
  function stopTimer() {
    clearTimeout(timer);
    timer = undefined;
    active?.abort();
  }
  async function inspect(id: string, signal?: AbortSignal) {
    const chat = await io.request({ "@type": "getChat", chat_id: Number(id) }, undefined, signal);
    if (chat["@type"] !== "chat" || chat.id !== Number(id) || closed) throw new Error("Chat unavailable.");
    return chat;
  }

  async function step(data: LocalAccount, task: Job, signal: AbortSignal) {
    const id = task.id;
    const a = data.archive(id);
    if (!a) { jobs.delete(id); return; }
    if (a.cursor === 0) {
      task.catchUp = undefined;
      task.verifyBefore = undefined;
    }
    // Alternate verification and backfill. Do not re-verify the new pages
    // fetched during this pass or wait for a long rescan before resuming.
    if (task.verifyBefore !== undefined) task.verifyFrom ??= a.cursor ?? 1;
    const revision = local.version(id);
    const check = () => {
      signal.throwIfAborted();
      if (closed || paused || jobs.get(id) !== task || local.version(id) !== revision) throw new Error("Archive changed.");
    };
    const chat = await inspect(id, signal);
    check();
    if (!io.allowed(chat)) {
      local.invalidate(id);
      data.revoke(id);
      jobs.delete(id);
      return;
    }
    const title = io.title(chat);
    const verify = task.verifyBefore !== undefined &&
      (!a.enabled || (!task.catchUp && (a.cursor === null || task.verifyNext)));
    if (task.edits.size || verify) {
      const editing = task.edits.size > 0;
      const edits = editing ? [...task.edits].slice(0, 50) : undefined;
      const ids = edits ? edits.filter(key => data.isArchived(id, key)) : data.verifyIds(id, task.verifyBefore!, task.verifyFrom);
      if (!ids.length) {
        if (edits) for (const key of edits) task.edits.delete(key);
        else task.verifyBefore = undefined;
        return;
      }
      const result = await io.request({ "@type": "getMessages", chat_id: Number(id), message_ids: ids }, undefined, signal);
      if (result["@type"] !== "messages" || !Array.isArray(result.messages) || result.messages.length !== ids.length) {
        throw new Error("Incomplete archive verification.");
      }
      const raw: TdObject[] = [];
      for (const [index, item] of result.messages.entries()) {
        if (item === null) continue;
        if (!validRow(item, Number(id)) || item.id !== ids[index]) throw new Error("Invalid verification result.");
        raw.push(item);
      }
      const rows = await io.present(id, raw, title, signal);
      check();
      const present = new Set(rows.map(m => Number(m.id)));
      data.reconcile(id, rows, ids.filter(key => !present.has(key)));
      if (edits) for (const key of edits) task.edits.delete(key);
      else {
        task.verifyBefore = ids.length < 50 ? undefined : ids.at(-1);
        task.verifyNext = false;
      }
      return;
    }
    if (a.enabled && (task.catchUp || a.cursor !== null)) {
      const newer = task.catchUp;
      const before = newer?.before ?? a.cursor!;
      const raw = await historyPage(io, id, before, signal);
      const top = Number(raw[0]?.id ?? 0);
      if (!before && !top && (chat.last_message as TdObject | undefined)?.id) throw new Error("History not ready.");
      const bottom = raw.length ? Number(raw.at(-1)!.id) : null;
      const rows = await io.present(id, raw, title, signal);
      check();
      // An arrival or reconnect requested a new pass while this page was in flight.
      if (newer !== task.catchUp) return;
      if (newer) {
        const reached = bottom === null || bottom <= a.newest;
        const newest = newer.top || top;
        data.reconcile(id, rows, [], reached ? newest : undefined);
        task.catchUp = reached ? undefined : { before: bottom, top: newest };
      } else {
        data.commit(id, before, bottom, rows, top);
        task.verifyNext = true;
      }
      return;
    }
    if (a.enabled && a.media) {
      const next = data.nextMedia(id);
      if (next !== undefined) {
        const size = await io.media(id, next.id, data.mediaLeft(), signal, next.media === -3).catch(error => {
          // A denied or missing attachment must not block later files.
          // Transport failures and rate limits still use the normal backoff.
          if (error instanceof TdError && (error.code === 403 || error.code === 404)) return -2;
          throw error;
        });
        check();
        data.mediaResult(id, next.id, size);
        return;
      }
    }
    task.done = true;
  }

  async function run() {
    if (closed || paused || active || visibleRequests) return;
    const now = Date.now();
    const task = [...jobs.values()].find(item => !item.done && item.due <= now);
    if (!task || now < Math.max(quietUntil, floodUntil)) { schedule(); return; }
    // Rotate dialogs after each bounded page, even after errors.
    jobs.delete(task.id);
    jobs.set(task.id, task);
    const controller = active = new AbortController();
    try {
      await step(await storage(), task, controller.signal);
      task.failures = 0;
      task.due = 0;
    } catch (error) {
      if (!controller.signal.aborted && jobs.get(task.id) === task) {
        task.failures++;
        const flood = error instanceof TdError && error.code === 429;
        const retry = flood ? (error.retryAfterSeconds ?? 60) * 1000 : Math.min(300000, 2000 * 2 ** Math.min(task.failures, 8));
        task.due = Date.now() + retry;
        if (flood) floodUntil = task.due;
      }
    } finally { active = undefined; schedule(); }
  }

  function report(data: LocalAccount): StorageSummary {
    const status = data.summary();
    for (const item of status.archives) {
      const task = jobs.get(item.id);
      if (!task || !item.enabled) continue;
      if (task.failures || floodUntil > Date.now()) item.state = "waiting";
      else if (task.verifyBefore !== undefined || task.catchUp || task.edits.size) item.state = "checking";
    }
    return status;
  }

  async function change(command: StorageCommand) {
    const data = await storage();
    if (closed) throw new Error("Telegram session changed.");
    if (command.action === "configure") {
      const { id, enabled, media } = command;
      const previous = data.archive(id);
      const current = jobs.get(id);
      const revision = local.version(id);
      const chat = enabled ? await inspect(id) : undefined;
      if (jobs.get(id) !== current || local.version(id) !== revision) throw new Error("Archive changed.");
      if (chat && !io.allowed(chat)) throw new Error("Protected chat.");
      if (!enabled && !previous) throw new Error("Unknown archive.");
      const label = chat ? io.title(chat) : data.summary().archives.find(item => item.id === id)!.name;
      stopTimer();
      data.configure(id, label, enabled, enabled && media);
      if (enabled && media && !previous?.media) data.retryMedia(id, true);
      jobs.set(id, job(id, !!previous && previous.cursor !== 0, enabled));
    } else if (command.action === "clearCache") {
      local.invalidate();
      data.clearCache();
    } else if (command.action === "remove") {
      stopTimer();
      local.invalidate(command.id);
      data.drop(command.id);
      jobs.delete(command.id);
    } else {
      stopTimer();
      const old = data.settings();
      data.limits(command);
      paused = command.paused;
      for (const task of jobs.values()) {
        if (command.mediaMb > old.mediaMb) data.retryMedia(task.id, false);
        task.done = false;
      }
    }
    return report(data);
  }

  return {
    start() { return storage(); },
    close() { closed = true; stopTimer(); jobs.clear(); },
    foreground() { quietUntil = Date.now() + 800; },
    async visible<T>(work: () => Promise<T>) {
      visibleRequests++;
      stopTimer();
      try { return await work(); }
      finally {
        visibleRequests--;
        quietUntil = Date.now() + 800;
        schedule();
      }
    },
    status: async () => report(await storage()),
    change: (command: StorageCommand) => change(command).finally(schedule),
    mediaEvicted(id?: string) {
      void storage().then(data => {
        for (const task of jobs.values()) if (!id || id === task.id) {
          data.recheckMedia(task.id);
          task.done = false;
        }
        schedule();
      }).catch(() => { /* Reconcile after reconnect. */ });
    },
    update(event: TdObject) {
      const type = event["@type"];
      if (type === "updateConnectionState" && (event.state as TdObject | undefined)?.["@type"] === "connectionStateReady") {
        for (const task of jobs.values()) {
          task.catchUp = { before: 0, top: 0 };
          task.verifyBefore = Number.MAX_SAFE_INTEGER;
          task.verifyFrom = undefined;
          task.verifyNext = true;
          task.done = false;
        }
        schedule();
        return;
      }
      const raw = event.message as TdObject | undefined;
      const id = String(event.chat_id ?? raw?.chat_id);
      const task = jobs.get(id);
      if (!task) return;
      if (type === "updateDeleteMessages" && event.from_cache !== true && Array.isArray(event.message_ids)) {
        for (const key of event.message_ids) task.edits.delete(key);
        return;
      }
      if (type === "updateNewMessage" || type === "updateMessageSendSucceeded" || type === "updateChatLastMessage") {
        task.catchUp = { before: 0, top: 0 };
        task.done = false;
        schedule();
      } else if ((type === "updateMessageContent" || type === "updateMessageEdited" || type === "updateMessageEphemeralContent") && Number.isSafeInteger(event.message_id)) {
        task.edits.add(Number(event.message_id));
        if (task.edits.size > 256) {
          task.edits.clear();
          task.verifyBefore = Number.MAX_SAFE_INTEGER;
          task.verifyFrom = undefined;
          task.verifyNext = true;
        }
        task.done = false;
        schedule();
      }
    },
  };
}
