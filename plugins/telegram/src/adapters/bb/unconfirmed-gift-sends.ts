import type Database from "better-sqlite3";
import type { GiftSendRecord, UnconfirmedGiftSends } from "../../core/unconfirmed-gift-sends.ts";

/*
 * The first table is the block itself and keeps the columns of the build a rollback returns to, so both builds see
 * each other's sends. What that build does not know lives beside it and counts only while `created_at` still matches.
 */
export const unconfirmedGiftSendMigrations = [`CREATE TABLE telegram_unconfirmed_gift_sends (
    account_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    gift_id TEXT NOT NULL,
    stars INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, chat_id, gift_id)
  )`, `CREATE TABLE telegram_gift_send_deliveries (
    account_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    gift_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    sent_at INTEGER,
    attempt_id TEXT,
    PRIMARY KEY (account_id, chat_id, gift_id)
  )`];

export function createUnconfirmedGiftSends(db: Database.Database): UnconfirmedGiftSends {
  const columns = `SELECT s.chat_id AS chatId, s.gift_id AS giftId, s.stars, s.created_at AS createdAt,
      d.sent_at AS sentAt, d.attempt_id AS attemptId
    FROM telegram_unconfirmed_gift_sends s LEFT JOIN telegram_gift_send_deliveries d
      ON d.account_id = s.account_id AND d.chat_id = s.chat_id AND d.gift_id = s.gift_id AND d.created_at = s.created_at
    WHERE s.account_id = ?`;
  const read = db.prepare<[string, string, string], GiftSendRecord>(`${columns} AND s.chat_id = ? AND s.gift_id = ?`);
  const readAttempt = db.prepare<[string, string], GiftSendRecord>(`${columns} AND d.attempt_id = ?`);
  const tables = ["telegram_unconfirmed_gift_sends", "telegram_gift_send_deliveries"];
  const writeSend = db.prepare(`INSERT OR REPLACE INTO telegram_unconfirmed_gift_sends
    (account_id, chat_id, gift_id, stars, created_at) VALUES (?, ?, ?, ?, ?)`);
  const writeDelivery = db.prepare(`INSERT OR REPLACE INTO telegram_gift_send_deliveries
    (account_id, chat_id, gift_id, created_at, sent_at, attempt_id) VALUES (?, ?, ?, ?, ?, ?)`);
  const removals = tables.map((table) => db.prepare(`DELETE FROM ${table} WHERE account_id = ? AND chat_id = ? AND gift_id = ?`));
  const accountRemovals = tables.map((table) => db.prepare(`DELETE FROM ${table} WHERE account_id = ?`));
  const clear = db.transaction((accountId: string, chatId: string, giftId: string) => {
    for (const remove of removals) remove.run(accountId, chatId, giftId);
  });
  return {
    find: (accountId, chatId, giftId) => read.get(accountId, chatId, giftId),
    findAttempt: (accountId, attemptId) => readAttempt.get(accountId, attemptId),
    save: db.transaction((accountId: string, { chatId, giftId, stars, createdAt, sentAt, attemptId }: GiftSendRecord) => {
      writeSend.run(accountId, chatId, giftId, stars, createdAt);
      writeDelivery.run(accountId, chatId, giftId, createdAt, sentAt, attemptId);
    }),
    clear: (accountId, chatId, giftId) => { clear(accountId, chatId, giftId); },
    acknowledge: db.transaction((accountId: string, attemptId: string) => {
      const record = readAttempt.get(accountId, attemptId);
      if (record?.sentAt == null) return false;
      clear(accountId, record.chatId, record.giftId);
      return true;
    }),
    clearAccount: db.transaction((accountId: string) => { for (const remove of accountRemovals) remove.run(accountId); }),
  };
}
