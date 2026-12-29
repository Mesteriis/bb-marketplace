import type Database from "better-sqlite3";
import type { GiftSendRecord, UnconfirmedGiftSends } from "../../core/unconfirmed-gift-sends.ts";

export const unconfirmedGiftSendMigrations = [`CREATE TABLE telegram_unconfirmed_gift_sends (
    account_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    gift_id TEXT NOT NULL,
    stars INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, chat_id, gift_id)
  )`, `ALTER TABLE telegram_unconfirmed_gift_sends ADD COLUMN sent_at INTEGER;
  ALTER TABLE telegram_unconfirmed_gift_sends ADD COLUMN attempt_id TEXT`];

export function createUnconfirmedGiftSends(db: Database.Database): UnconfirmedGiftSends {
  const columns = `SELECT chat_id AS chatId, gift_id AS giftId, stars, created_at AS createdAt, sent_at AS sentAt, attempt_id AS attemptId
    FROM telegram_unconfirmed_gift_sends WHERE account_id = ?`;
  const read = db.prepare<[string, string, string], GiftSendRecord>(`${columns} AND chat_id = ? AND gift_id = ?`);
  const readAttempt = db.prepare<[string, string], GiftSendRecord>(`${columns} AND attempt_id = ?`);
  const write = db.prepare(`INSERT OR REPLACE INTO telegram_unconfirmed_gift_sends
    (account_id, chat_id, gift_id, stars, created_at, sent_at, attempt_id) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const remove = db.prepare("DELETE FROM telegram_unconfirmed_gift_sends WHERE account_id = ? AND chat_id = ? AND gift_id = ?");
  const acknowledge = db.prepare("DELETE FROM telegram_unconfirmed_gift_sends WHERE account_id = ? AND attempt_id = ? AND sent_at IS NOT NULL");
  const removeAccount = db.prepare("DELETE FROM telegram_unconfirmed_gift_sends WHERE account_id = ?");
  return {
    find: (accountId, chatId, giftId) => read.get(accountId, chatId, giftId),
    findAttempt: (accountId, attemptId) => readAttempt.get(accountId, attemptId),
    save: (accountId, { chatId, giftId, stars, createdAt, sentAt, attemptId }) => {
      write.run(accountId, chatId, giftId, stars, createdAt, sentAt, attemptId);
    },
    clear: (accountId, chatId, giftId) => { remove.run(accountId, chatId, giftId); },
    acknowledge: (accountId, attemptId) => acknowledge.run(accountId, attemptId).changes > 0,
    clearAccount: (accountId) => { removeAccount.run(accountId); },
  };
}
