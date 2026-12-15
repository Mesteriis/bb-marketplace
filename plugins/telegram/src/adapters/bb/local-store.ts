import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import type { ChatList, HistoryPage } from "../../core/contract.ts";
import type { Chat, Message } from "../../core/demo.ts";
import type { StorageSummary } from "../../core/local-storage.ts";

export { localMigrations } from "./local-migrations.ts";

type Limits = Pick<StorageSummary, "cacheMb" | "mediaMb" | "paused">;
type Archive = { chat: string; label: Buffer; enabled: number; media: number; cursor: number | null; newest: number };
type RecordRow = { id: number; snapshot: Buffer };
type PageMark = Pick<HistoryPage, "before" | "after" | "openAt" | "readInbox" | "unreadCount"> & { ids: number[] };
const defaults: Limits = { cacheMb: 64, mediaMb: 512, paused: false };
const safe = (m: Message) => Number.isSafeInteger(Number(m.id)) && Number(m.id) > 0 && !m.restricted
  && !m.retained && !m.oneView && !m.pendingDelivery && !m.failedDelivery && !m.paidMedia;

// Use a separate key per Telegram account, under the selected BB connection's key.
// Bind ciphertext to its purpose and row, including when moved within one account.
export function createLocalStore(db: Database.Database, sessionKey: string) {
  const root = Buffer.from(sessionKey, "base64");
  if (root.length !== 32) throw new Error("Invalid Telegram history key.");
  return {
    account(id: string) {
      if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new Error("Invalid Telegram account.");
      const derive = (use: string) => createHmac("sha256", root).update("local-history/v1/" + use + "/" + id).digest();
      return bindAccount(db, derive("scope").toString("hex"), derive("content"));
    },
  };
}

function bindAccount(db: Database.Database, account: string, key: Buffer) {
  function seal(tag: string, value: unknown) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(tag));
    return Buffer.concat([nonce, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]);
  }
  function read<T>(tag: string, data: Buffer): T | undefined {
    try {
      const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      cipher.setAAD(Buffer.from(tag));
      cipher.setAuthTag(data.subarray(-16));
      return JSON.parse(Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString());
    } catch { return undefined; }
  }
  const settings = db.prepare<[string], Limits>("SELECT cacheMb,mediaMb,paused FROM telegram_local_settings WHERE account=?");
  function limits() {
    const current = settings.get(account);
    return current ? { ...current, paused: !!current.paused } : defaults;
  }
  const insert = db.prepare(`INSERT INTO telegram_local_messages (account,chat,id,topic,snapshot,archived,touched,media)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(account,chat,id) DO UPDATE SET
    snapshot=excluded.snapshot, topic=excluded.topic, archived=max(archived,excluded.archived),
    touched=excluded.touched, media=CASE WHEN excluded.media=0 THEN 0 WHEN media<>0 THEN media ELSE excluded.media END`);
  function write(chat: string, rows: Message[], archived: boolean) {
    const now = Date.now();
    for (const row of rows) {
      if (!safe(row)) continue;
      insert.run(account, chat, Number(row.id), row.forumTopicId ?? 0, seal("message/" + chat + "/" + row.id, row),
        +archived, now, row.hasPhoto || row.document?.downloadable ? -1 : 0);
    }
  }

  const getArchive = db.prepare<[string, string], Archive>("SELECT * FROM telegram_local_archives WHERE account=? AND chat=?");
  function archive(chat: string) {
    const a = getArchive.get(account, chat);
    return a && { id: chat, enabled: !!a.enabled, media: !!a.media, cursor: a.cursor, newest: a.newest };
  }
  const allArchives = db.prepare<[string], Archive>("SELECT * FROM telegram_local_archives WHERE account=? ORDER BY chat");
  type Usage = Pick<StorageSummary["archives"][number], "messages" | "bytes" | "mediaBytes" | "mediaPending" | "mediaBlocked">;
  const usage = db.prepare<[string, string], Usage>(`SELECT messages,bytes,mediaBytes,mediaPending,mediaBlocked
    FROM telegram_local_usage WHERE account=? AND scope=?`);
  function sizes(scope: string): Usage {
    return usage.get(account, scope) ?? { messages: 0, bytes: 0, mediaBytes: 0, mediaPending: 0, mediaBlocked: 0 };
  }
  function summary(): StorageSummary {
    const cache = sizes("");
    return { ...limits(), cacheMessages: cache.messages, cacheBytes: cache.bytes, archives: allArchives.all(account).map(a => ({
      id: a.chat, name: read<string>("label/" + a.chat, a.label) ?? "Telegram", enabled: !!a.enabled, media: !!a.media,
      ...sizes(a.chat), state: !a.enabled ? "stopped" : a.cursor === null ? "complete" : "partial",
    })) };
  }
  const clearCache = db.transaction(() => {
    db.prepare("DELETE FROM telegram_local_messages WHERE account=? AND archived=0").run(account);
    db.prepare("DELETE FROM telegram_local_pages WHERE account=?").run(account);
    db.prepare("DELETE FROM telegram_local_lists WHERE account=?").run(account);
  });
  // Keep the most recent 200 ordinary rows per dialog. Apply the byte budget to
  // whole buckets so a partially evicted page cannot disguise a gap as history.
  function trim(chat?: string) {
    if (chat) {
      db.prepare(`DELETE FROM telegram_local_messages WHERE rowid IN (SELECT rowid FROM telegram_local_messages
        WHERE account=? AND chat=? AND archived=0 ORDER BY id DESC LIMIT -1 OFFSET 200)`).run(account, chat);
      db.prepare(`DELETE FROM telegram_local_pages WHERE rowid IN (SELECT rowid FROM telegram_local_pages
        WHERE account=? AND chat=? ORDER BY touched DESC,rowid DESC LIMIT -1 OFFSET 32)`).run(account, chat);
    }
    const max = limits().cacheMb * 1024 * 1024;
    if (sizes("").bytes <= max) return;
    const groups = db.prepare<{ account: string }, { name: string; kind: string; bytes: number }>(`
      SELECT name,kind,sum(bytes) AS bytes FROM (
        SELECT chat AS name,'chat' AS kind,length(snapshot) AS bytes,touched FROM telegram_local_messages
          WHERE account=@account AND archived=0
        UNION ALL SELECT chat,'chat',length(snapshot),touched FROM telegram_local_pages WHERE account=@account
        UNION ALL SELECT list,'list',length(snapshot),touched FROM telegram_local_lists WHERE account=@account
      ) GROUP BY kind,name ORDER BY max(touched) DESC, name DESC`).all({ account });
    let bytes = 0;
    for (const group of groups) {
      if (bytes + group.bytes <= max) { bytes += group.bytes; continue; }
      if (group.kind === "list") db.prepare("DELETE FROM telegram_local_lists WHERE account=? AND list=?").run(account, group.name);
      else {
        db.prepare("DELETE FROM telegram_local_pages WHERE account=? AND chat=?").run(account, group.name);
        db.prepare("DELETE FROM telegram_local_messages WHERE account=? AND chat=? AND archived=0").run(account, group.name);
      }
    }
  }
  const markedPage = db.prepare<[string,string,number,number], { snapshot: Buffer }>(
    "SELECT snapshot FROM telegram_local_pages WHERE account=? AND chat=? AND topic=? AND anchor=?");
  const selected = db.prepare<[string,string,string], RecordRow>(`SELECT id,snapshot FROM telegram_local_messages
    WHERE account=? AND chat=? AND snapshot IS NOT NULL AND id IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT 100`);
  const range = `SELECT id,snapshot FROM telegram_local_messages WHERE account=? AND chat=? AND archived=1
    AND snapshot IS NOT NULL AND id<=? AND id>=?`;
  const slice = db.prepare<[string,string,number,number], RecordRow>(range + " ORDER BY id DESC LIMIT 51");
  const topicSlice = db.prepare<[string,string,number,number,number], RecordRow>(range + " AND topic=? ORDER BY id DESC LIMIT 51");
  function page(chat: string, before?: string, topic = 0): HistoryPage | null {
    const anchor = Number(before ?? 0);
    const mark = markedPage.get(account,chat,topic,anchor);
    let meta = mark && read<PageMark>(`page/${chat}/${topic}/${anchor}`, mark.snapshot);
    const a = archive(chat);
    if (!anchor && meta && a && !meta.openAt && !meta.after && a.newest > Math.max(...meta.ids)) meta = undefined;
    let rows = meta ? selected.all(account, chat, JSON.stringify(meta.ids)) : [];
    // The last cached row may have been deleted. In that case the archive
    // can still serve this page, but only inside a verified range.
    if (!rows.length) {
      if (!a?.newest || (anchor && (anchor > a.newest || anchor <= (a.cursor ?? 0)))) return null;
      meta = undefined;
      const hi = anchor ? anchor - 1 : a.newest;
      const lo = a.cursor ?? 1;
      rows = topic ? topicSlice.all(account, chat, hi, lo, topic) : slice.all(account, chat, hi, lo);
    }
    const complete = meta ? meta.before === null : a?.cursor === null && rows.length <= 50;
    if (!meta && rows.length > 50) rows.pop();
    if (!rows.length) return null;
    const messages: Message[] = [];
    for (const row of rows.reverse()) {
      const message = read<Message>("message/" + chat + "/" + row.id, row.snapshot);
      if (!message || message.id !== String(row.id) || !safe(message) || (topic && message.forumTopicId !== topic)) return null;
      messages.push(message);
    }
    if (!messages.length) return null;
    return { messages, before: complete ? null : messages[0]!.id,
      ...(meta?.openAt && messages.some(m => m.id === meta.openAt) && { openAt: meta.openAt }),
      ...(meta?.after && { after: meta.after }), readInbox: meta?.readInbox, unreadCount: meta?.unreadCount };
  }
  const lists = db.prepare<[string,string], { position: number; chat: string; preview: number | null; snapshot: Buffer }>(
    "SELECT * FROM telegram_local_lists WHERE account=? AND list=? ORDER BY position");
  function list(name: ChatList) {
    const chats: Chat[] = [];
    for (const row of lists.all(account, String(name))) {
      const chat = read<Chat>(`list/${name}/${row.position}/${row.chat}`, row.snapshot);
      if (!chat) return null;
      if (!row.preview) chat.messages = [];
      chats.push(chat);
    }
    return chats.length ? { chats, nextOffset: null } : null;
  }
  const previews = db.prepare<[string,string], { preview: number }>(
    "SELECT DISTINCT preview FROM telegram_local_lists WHERE account=? AND chat=? AND preview IS NOT NULL");
  function updatePreview(chat: string, id: number, replacement?: Message) {
    const rows = db.prepare<[string,string,number], { list: string; position: number; snapshot: Buffer }>(
      "SELECT list,position,snapshot FROM telegram_local_lists WHERE account=? AND chat=? AND preview=?").all(account,chat,id);
    for (const row of rows) {
      const tag = `list/${row.list}/${row.position}/${chat}`;
      const view = read<Chat>(tag, row.snapshot);
      if (!view) {
        db.prepare("DELETE FROM telegram_local_lists WHERE account=? AND list=?").run(account,row.list);
        continue;
      }
      const messages = replacement && safe(replacement) ? [replacement] : [];
      if (JSON.stringify(view.messages) === JSON.stringify(messages)) continue;
      db.prepare("UPDATE telegram_local_lists SET preview=?,snapshot=? WHERE account=? AND list=? AND position=?")
        .run(messages.length ? id : null, seal(tag, { ...view, messages }), account, row.list, row.position);
    }
  }
  const remove = db.transaction((chat: string, ids: number[]) => {
    const erase = db.prepare("DELETE FROM telegram_local_messages WHERE account=? AND chat=? AND id=?");
    for (const id of ids) {
      erase.run(account,chat,id);
      updatePreview(chat,id);
    }
  });
  return {
    summary, archive, page, list, remove, clearCache,
    // Hide the previous content at once, but keep the ID of an archived
    // message until verification. A crash or pause must not lose the edit.
    edited: db.transaction((chat: string, id: number) => {
      db.prepare("DELETE FROM telegram_local_messages WHERE account=? AND chat=? AND id=? AND archived=0").run(account,chat,id);
      db.prepare("UPDATE telegram_local_messages SET snapshot=NULL,media=0 WHERE account=? AND chat=? AND id=? AND archived=1")
        .run(account,chat,id);
      updatePreview(chat,id);
    }),
    settings: limits,
    archives: () => allArchives.all(account).map(row => ({ id: row.chat, enabled: !!row.enabled, media: !!row.media, newest: row.newest })),
    isArchived: (chat: string, id: number) => !!db.prepare("SELECT 1 FROM telegram_local_messages WHERE account=? AND chat=? AND id=? AND archived=1").get(account, chat, id),
    verifyIds(chat: string, before: number, from = 1) {
      return db.prepare<[string,string,number,number], { id: number }>(`SELECT id FROM telegram_local_messages
        WHERE account=? AND chat=? AND archived=1 AND id<? AND id>=? ORDER BY id DESC LIMIT 50`)
        .all(account,chat,before,from).map(row => row.id);
    },
    reconcile: db.transaction((chat: string, rows: Message[], missing: number[], newest?: number) => {
      const job = archive(chat);
      if (!job) throw new Error("Missing archive.");
      remove(chat, missing);
      // A reconnect may have missed an edit event for a list preview.
      for (const { preview } of previews.all(account, chat)) {
        const verified = rows.find(m => Number(m.id) === preview);
        if (verified) {
          updatePreview(chat, preview, verified);
          trim();
        }
      }
      write(chat, rows, true);
      if (newest !== undefined) db.prepare("UPDATE telegram_local_archives SET newest=max(newest,?) WHERE account=? AND chat=?")
        .run(newest,account,chat);
    }),
    // media: 0 none, positive size, -1 queued, -2 skipped, -3 recheck
    // after cleanup, -4 cleared (only requeue on explicit opt-in).
    nextMedia(chat: string) {
      return db.prepare<[string,string], { id: number; media: number }>(`SELECT id,media FROM telegram_local_messages
        WHERE account=? AND chat=? AND archived=1 AND media IN (-3,-1) ORDER BY media,id DESC LIMIT 1`).get(account,chat);
    },
    recheckMedia(chat: string) {
      db.prepare("UPDATE telegram_local_messages SET media=-3 WHERE account=? AND chat=? AND archived=1 AND media>0")
        .run(account,chat);
    },
    mediaLeft() {
      const used = db.prepare<[string], { size: number }>(`SELECT coalesce(sum(mediaBytes),0) AS size
        FROM telegram_local_usage WHERE account=? AND scope<>''`).get(account)!.size;
      return limits().mediaMb * 1024 * 1024 - used;
    },
    mediaResult(chat: string, id: number, size: number) {
      db.prepare("UPDATE telegram_local_messages SET media=? WHERE account=? AND chat=? AND id=? AND archived=1")
        .run(size,account,chat,id);
    },
    retryMedia(chat: string, includeCleared: boolean) {
      db.prepare(`UPDATE telegram_local_messages SET media=-1 WHERE account=? AND chat=? AND archived=1
        AND (media=-2 OR (?=1 AND media IN (-4,-3)))`).run(account,chat,+includeCleared);
    },
    saveList: db.transaction((name: ChatList, chats: Chat[]) => {
      db.prepare("DELETE FROM telegram_local_lists WHERE account=? AND list=?").run(account, String(name));
      const add = db.prepare("INSERT INTO telegram_local_lists VALUES (?,?,?,?,?,?,?)");
      chats.slice(0, 40).forEach((chat, i) => {
        const messages = chat.messages.filter(safe).slice(-1);
        add.run(account, String(name), i, chat.id, Number(messages[0]?.id) || null,
          seal(`list/${name}/${i}/${chat.id}`, { ...chat, messages }), Date.now());
      });
      trim();
    }),
    savePage: db.transaction((chat: string, topic: number | undefined, before: string | undefined, value: HistoryPage) => {
      const rows = value.messages.filter(m => safe(m) && (!topic || m.forumTopicId === topic));
      const anchor = Number(before ?? 0);
      db.prepare("DELETE FROM telegram_local_pages WHERE account=? AND chat=? AND topic=? AND anchor=?").run(account,chat,topic ?? 0,anchor);
      if (!rows.length) return;
      write(chat, rows, false);
      const meta: PageMark = { ids: rows.map(m => Number(m.id)), before: value.before, after: value.after,
        readInbox: value.readInbox, unreadCount: value.unreadCount, openAt: value.openAt };
      db.prepare("INSERT INTO telegram_local_pages VALUES (?,?,?,?,?,?)")
        .run(account, chat, topic ?? 0, anchor, seal(`page/${chat}/${topic ?? 0}/${anchor}`, meta), Date.now());
      trim(chat);
    }),
    replace: db.transaction((chat: string, rows: Message[]) => { write(chat, rows, false); trim(chat); }),
    limits: db.transaction((change: Partial<Limits>) => {
      const next = { ...limits(), ...change };
      db.prepare("INSERT OR REPLACE INTO telegram_local_settings VALUES (?,?,?,?)").run(account,next.cacheMb,next.mediaMb,+next.paused);
      trim();
    }),
    configure(chat: string, label: string, enabled: boolean, media: boolean) {
      db.prepare(`INSERT INTO telegram_local_archives VALUES (?,?,?,?,?,0,0) ON CONFLICT(account,chat) DO UPDATE SET
        label=excluded.label,enabled=excluded.enabled,media=excluded.media`)
        .run(account,chat,seal("label/" + chat, label),+enabled,+media);
    },
    commit: db.transaction((chat: string, expected: number, cursor: number | null, rows: Message[], newest = 0) => {
      const result = db.prepare(`UPDATE telegram_local_archives SET cursor=?,newest=max(newest,?)
        WHERE account=? AND chat=? AND enabled=1 AND cursor=?`).run(cursor,Math.max(newest,...rows.map(m=>Number(m.id))),account,chat,expected);
      if (result.changes !== 1) throw new Error("Stale archive page.");
      write(chat, rows, true);
    }),
    revoke: db.transaction((chat: string) => {
      db.prepare("DELETE FROM telegram_local_messages WHERE account=? AND chat=?").run(account, chat);
      db.prepare("DELETE FROM telegram_local_archives WHERE account=? AND chat=?").run(account, chat);
      db.prepare("DELETE FROM telegram_local_pages WHERE account=? AND chat=?").run(account, chat);
      db.prepare("DELETE FROM telegram_local_usage WHERE account=? AND scope=?").run(account, chat);
      db.prepare("DELETE FROM telegram_local_lists WHERE account=? AND chat=?").run(account, chat);
    }),
    drop: db.transaction((chat: string) => {
      db.prepare("DELETE FROM telegram_local_archives WHERE account=? AND chat=?").run(account,chat);
      db.prepare("DELETE FROM telegram_local_messages WHERE account=? AND chat=? AND archived=1").run(account,chat);
      db.prepare("DELETE FROM telegram_local_pages WHERE account=? AND chat=?").run(account,chat);
      db.prepare("DELETE FROM telegram_local_usage WHERE account=? AND scope=?").run(account,chat);
    }),
    purge: db.transaction(() => {
      clearCache();
      db.prepare("DELETE FROM telegram_local_messages WHERE account=?").run(account);
      db.prepare("DELETE FROM telegram_local_archives WHERE account=?").run(account);
      db.prepare("DELETE FROM telegram_local_settings WHERE account=?").run(account);
      db.prepare("DELETE FROM telegram_local_usage WHERE account=?").run(account);
    }),
  };
}
export type LocalStore = ReturnType<typeof createLocalStore>;
export type LocalAccount = ReturnType<LocalStore["account"]>;
