import type Database from "better-sqlite3";
import type { InvitePaymentRecord, UnconfirmedInvitePayments } from "../../core/unconfirmed-invite-payments.ts";

/* Only the hash of the invite link is kept. A rolled back build does not read this table. */
export const unconfirmedInvitePaymentMigrations = [`CREATE TABLE telegram_unconfirmed_invite_payments (
    account_id TEXT NOT NULL,
    invite_hash TEXT NOT NULL,
    stars INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, invite_hash)
  )`];

export function createUnconfirmedInvitePayments(db: Database.Database): UnconfirmedInvitePayments {
  const read = db.prepare<[string, string], InvitePaymentRecord>(`SELECT invite_hash AS inviteHash, stars, created_at AS createdAt
    FROM telegram_unconfirmed_invite_payments WHERE account_id = ? AND invite_hash = ?`);
  const write = db.prepare(`INSERT OR REPLACE INTO telegram_unconfirmed_invite_payments
    (account_id, invite_hash, stars, created_at) VALUES (?, ?, ?, ?)`);
  const remove = db.prepare("DELETE FROM telegram_unconfirmed_invite_payments WHERE account_id = ? AND invite_hash = ?");
  const removeAccount = db.prepare("DELETE FROM telegram_unconfirmed_invite_payments WHERE account_id = ?");
  return {
    find: (accountId, inviteHash) => read.get(accountId, inviteHash),
    save: (accountId, { inviteHash, stars, createdAt }) => { write.run(accountId, inviteHash, stars, createdAt); },
    clear: (accountId, inviteHash) => { remove.run(accountId, inviteHash); },
    clearAccount: (accountId) => { removeAccount.run(accountId); },
  };
}
