export const localMigrations = [
  `CREATE TABLE telegram_local_settings (
    account TEXT PRIMARY KEY, cacheMb INTEGER NOT NULL, mediaMb INTEGER NOT NULL, paused INTEGER NOT NULL)`,
  `CREATE TABLE telegram_local_lists (
    account TEXT NOT NULL, list TEXT NOT NULL, position INTEGER NOT NULL, chat TEXT NOT NULL,
    preview INTEGER, snapshot BLOB NOT NULL, touched INTEGER NOT NULL, PRIMARY KEY(account,list,position))`,
  `CREATE INDEX telegram_local_list_chat ON telegram_local_lists(account,chat)`,
  `CREATE TABLE telegram_local_messages (
    account TEXT NOT NULL, chat TEXT NOT NULL, id INTEGER NOT NULL, topic INTEGER NOT NULL,
    snapshot BLOB, archived INTEGER NOT NULL, touched INTEGER NOT NULL,
    media INTEGER NOT NULL, PRIMARY KEY(account,chat,id))`,
  `CREATE INDEX telegram_local_recent ON telegram_local_messages(account,chat,id) WHERE archived=0`,
  `CREATE INDEX telegram_local_tail ON telegram_local_messages(account,chat,topic,id)`,
  `CREATE INDEX telegram_local_eviction ON telegram_local_messages(account,archived,touched)`,
  `CREATE INDEX telegram_local_media ON telegram_local_messages(account,chat,media,id) WHERE archived=1`,
  `CREATE TABLE telegram_local_pages (
    account TEXT NOT NULL, chat TEXT NOT NULL, topic INTEGER NOT NULL, anchor INTEGER NOT NULL,
    snapshot BLOB NOT NULL, touched INTEGER NOT NULL, PRIMARY KEY(account,chat,topic,anchor))`,
  `CREATE TABLE telegram_local_archives (
    account TEXT NOT NULL, chat TEXT NOT NULL, label BLOB NOT NULL, enabled INTEGER NOT NULL, media INTEGER NOT NULL,
    cursor INTEGER, newest INTEGER NOT NULL, PRIMARY KEY(account,chat))`,
  `CREATE TABLE telegram_local_usage (
    account TEXT NOT NULL, scope TEXT NOT NULL, messages INTEGER NOT NULL, bytes INTEGER NOT NULL,
    mediaBytes INTEGER NOT NULL, mediaPending INTEGER NOT NULL, mediaBlocked INTEGER NOT NULL, PRIMARY KEY(account,scope))`,
  ...usageTriggers("messages"),
  ...usageTriggers("pages"),
  ...usageTriggers("lists"),
];

// The empty scope is the bounded cache. Every archive has its own scope.
// Changes of ownership, edits and evictions must update counts atomically.
// These migration strings are part of the stable BB migration sequence.
function usageTriggers(table: "messages" | "pages" | "lists") {
  function adjust(row: "new" | "old") {
    const sign = row === "old" ? "-" : "";
    const scope = table === "messages" ? `CASE WHEN ${row}.archived THEN ${row}.chat ELSE '' END` : "''";
    const count = table === "messages" ? `${sign}(${row}.snapshot IS NOT NULL)` : "0";
    const media = table === "messages"
      ? `${sign}max(${row}.media,0),${sign}(${row}.media IN (-1,-3)),${sign}(${row}.media IN (-2,-4))` : "0,0,0";
    return `INSERT INTO telegram_local_usage VALUES (
        ${row}.account,${scope},${count},${sign}coalesce(length(${row}.snapshot),0),${media})
      ON CONFLICT(account,scope) DO UPDATE SET messages=messages+excluded.messages, bytes=bytes+excluded.bytes,
        mediaBytes=mediaBytes+excluded.mediaBytes, mediaPending=mediaPending+excluded.mediaPending,
        mediaBlocked=mediaBlocked+excluded.mediaBlocked;`;
  }
  return ["insert", "update", "delete"].map(operation =>
    `CREATE TRIGGER telegram_local_${table}_${operation} AFTER ${operation} ON telegram_local_${table} BEGIN
      ${operation === "insert" ? "" : adjust("old")}
      ${operation === "delete" ? "" : adjust("new")}
    END`);
}
