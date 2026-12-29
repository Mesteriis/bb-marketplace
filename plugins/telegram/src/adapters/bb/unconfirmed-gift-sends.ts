import type Database from "better-sqlite3";
import type { UnconfirmedGiftSends } from "../../core/unconfirmed-gift-sends.ts";

export const unconfirmedGiftSendMigration = `CREATE TABLE telegram_unconfirmed_gift_sends (
    account_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    gift_id TEXT NOT NULL,
    stars INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, chat_id, gift_id)
  )`;

export function createUnconfirmedGiftSends(db: Database.Database): UnconfirmedGiftSends {
  const read = db.prepare("SELECT 1 FROM telegram_unconfirmed_gift_sends WHERE account_id = ? AND chat_id = ? AND gift_id = ?");
  const write = db.prepare("INSERT OR REPLACE INTO telegram_unconfirmed_gift_sends VALUES (?, ?, ?, ?, ?)");
  const remove = db.prepare("DELETE FROM telegram_unconfirmed_gift_sends WHERE account_id = ? AND chat_id = ? AND gift_id = ?");
  const removeAccount = db.prepare("DELETE FROM telegram_unconfirmed_gift_sends WHERE account_id = ?");
  return {
    has: (accountId, chatId, giftId) => !!read.get(accountId, chatId, giftId),
    record: (accountId, chatId, giftId, stars, at) => { write.run(accountId, chatId, giftId, stars, at); },
    clear: (accountId, chatId, giftId) => { remove.run(accountId, chatId, giftId); },
    clearAccount: (accountId) => { removeAccount.run(accountId); },
  };
}
