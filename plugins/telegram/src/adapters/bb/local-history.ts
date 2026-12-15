import type { ChatList, HistoryPage } from "../../core/contract.ts";
import type { Chat } from "../../core/demo.ts";
import type { LocalAccount, LocalStore } from "./local-store.ts";
import { TdError, type TdObject } from "./tdjson.ts";

// Raw TDLib flags are checked before projecting content into a persistent view.
// These checks supplement the adapter's restriction, expiration and secret-chat filters.
export function persistableMessage(raw: TdObject, id: string) {
  return raw["@type"] === "message" && raw.chat_id === Number(id) && Number.isSafeInteger(raw.id) && Number(raw.id) > 0
    && !raw.auto_delete_in && !raw.self_destruct_in && !raw.self_destruct_type && !raw.ttl && !raw.ephemeral_content
    && !raw.has_protected_content_by_current_user && !raw.has_protected_content_by_other_user
    && !raw.scheduling_state && !raw.sending_state && !raw.has_protected_content && raw.can_be_saved !== false;
}

export function createLocalHistory(store: LocalStore, identity: () => Promise<string>, ready: () => boolean,
  eligible: (row: TdObject, id: string) => boolean, checkAccess: (id: string) => Promise<boolean>,
  maySave: (row: TdObject, signal: AbortSignal) => Promise<boolean>) {
  let binding: Promise<LocalAccount> | undefined;
  let closed = false;
  let failure = false;
  let epoch = 0;
  let sequence = 0;
  const versions = new Map<string, number>();
  const previews = new WeakSet<Chat>();
  const hidden = new WeakSet<Chat>();
  type Pending = { chat: string; abort: AbortController; work: (signal: AbortSignal) => Promise<void> };
  const pending = new Map<string, Pending>();
  let draining = false;
  let retryAt = 0;

  // Newer versions of TDLib return can_be_saved on messageProperties.
  // Limit concurrent probes. Unconfirmed rows must never reach the store.
  async function verified(id: string, rows: TdObject[], signal: AbortSignal) {
    const candidates = rows.filter(row => eligible(row, id));
    const accepted: TdObject[] = [];
    for (let offset = 0; offset < candidates.length; offset += 4) {
      signal.throwIfAborted();
      const batch = candidates.slice(offset, offset + 4);
      const allowed = await Promise.all(batch.map(row => row.can_be_saved === true || maySave(row, signal)));
      accepted.push(...batch.filter((_, index) => allowed[index]));
    }
    return accepted;
  }
  async function drain() {
    if (draining) return;
    draining = true;
    try {
      while (pending.size) {
        const [key, task] = pending.entries().next().value!;
        try { await task.work(task.abort.signal); }
        catch (error) {
          // A transient failure leaves the optional page uncached. A full
          // archive uses the resumable worker and retries the same cursor.
          if (error instanceof TdError && error.code === 429) {
            retryAt = Date.now() + (error.retryAfterSeconds ?? 60) * 1000;
            pending.clear();
          }
        }
        if (pending.get(key) === task) pending.delete(key);
      }
    } finally { draining = false; }
  }
  function current() {
    if (closed || !ready()) throw new Error("Telegram session changed.");
  }
  async function account() {
    current();
    binding ??= identity().then(store.account).catch(error => { binding = undefined; throw error; });
    const data = await binding;
    current();
    return data;
  }
  function version(id: string) { return versions.get(id) ?? epoch; }
  function invalidate(id?: string) {
    for (const [key, task] of pending) if (!id || id === task.chat) {
      task.abort.abort();
      pending.delete(key);
    }
    if (!id || versions.size > 4096) { epoch = ++sequence; versions.clear(); }
    else versions.set(id, ++sequence);
  }
  async function cache(work: (data: LocalAccount) => void) {
    // A full or unavailable cache must not break Telegram's event loop or live reads.
    try { work(await account()); }
    catch { if (!closed && ready()) failure = true; }
  }
  return {
    account, invalidate, version, verified, generation: () => epoch,
    start() { void account().catch(() => { if (!closed && ready()) failure = true; }); },
    close() { closed = true; invalidate(); },
    track(view: Chat, chat: TdObject, allowed: boolean) {
      const row = chat.last_message as TdObject | undefined;
      if ((chat.type as TdObject | undefined)?.["@type"] === "chatTypeSecret") hidden.add(view);
      if (allowed && row?.can_be_saved === true && eligible(row, view.id)) previews.add(view);
    },
    saveList(list: ChatList, chats: Chat[], valid: () => boolean) {
      return cache(data => {
        if (valid()) data.saveList(list, chats.filter(c => !hidden.has(c)).map(c => previews.has(c) ? c : { ...c, messages: [] }));
      });
    },
    async list(list: ChatList) {
      if (failure || list === "saved") return null;
      return (await account()).list(list);
    },
    async page(id: string, before?: string, topic?: number) {
      if (failure) return null;
      const expected = version(id);
      const data = await account();
      const page = data.page(id, before, topic);
      if (!page) return null;
      if (!await checkAccess(id)) {
        current();
        data.revoke(id);
        return null;
      }
      current();
      return version(id) === expected ? page : null;
    },
    save(id: string, topic: number | undefined, before: string | undefined, page: HistoryPage,
      rows: TdObject[], allowed: boolean, expected: number) {
      if (closed || expected !== version(id)) return;
      const key = [id, topic, before].join("/");
      pending.get(key)?.abort.abort();
      pending.delete(key);
      const save = (verifiedRows: TdObject[], signal?: AbortSignal) => cache(data => {
        if (signal?.aborted || expected !== version(id)) return;
        if (!allowed) { data.revoke(id); return; }
        const accepted = new Set(verifiedRows.map(row => String(row.id)));
        data.remove(id, rows.filter(row => row.chat_id === Number(id) && !accepted.has(String(row.id)))
          .map(row => Number(row.id)).filter(Number.isSafeInteger));
        data.savePage(id, topic, before, { ...page, messages: page.messages.filter(m => accepted.has(m.id)) });
      });
      const candidates = allowed ? rows.filter(row => eligible(row, id)) : [];
      if (candidates.every(row => row.can_be_saved === true)) return save(candidates);
      if (Date.now() < retryAt) return;
      if (pending.size >= 8) {
        const [oldest, task] = pending.entries().next().value!;
        task.abort.abort();
        pending.delete(oldest);
      }
      pending.set(key, { chat: id, abort: new AbortController(), work: async signal =>
        save(await verified(id, candidates, signal), signal) });
      void drain();
    },
    update(event: TdObject) {
      const id = event.chat_id;
      if (typeof id !== "number" || !id || !Number.isSafeInteger(id)) return;
      const chat = String(id);
      if (event["@type"] === "updateDeleteMessages" && event.from_cache !== true && Array.isArray(event.message_ids)) {
        const ids = event.message_ids.filter(Number.isSafeInteger);
        invalidate(chat);
        void cache(data => data.remove(chat, ids));
      }
      if (event["@type"] === "updateChatHasProtectedContent" && event.has_protected_content === true) {
        invalidate(chat);
        void cache(data => data.revoke(chat));
      }
      if (["updateMessageContent", "updateMessageEdited", "updateMessageEphemeralContent"].includes(event["@type"]) && Number.isSafeInteger(event.message_id)) {
        invalidate(chat);
        void cache(data => data.edited(chat, Number(event.message_id)));
      }
    },
  };
}
