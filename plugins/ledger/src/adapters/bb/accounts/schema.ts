// Tables of the owner's accounts. They follow the bank tables in snapshots: an account's `id` is the `account` key of
// its bank operations, so operations, payments and marks of earlier versions stay attached without rewriting.
export const ownerAccountsTable = "ledger_owner_accounts";
export const ownerAccountJournalTable = "ledger_owner_account_journal";
export const accountBalancesTable = "ledger_account_balances";
export const accountTransfersTable = "ledger_account_transfers";
export const accountTables = [ownerAccountsTable, ownerAccountJournalTable, accountBalancesTable, accountTransfersTable] as const;

// `body` holds the open description; full requisites and the credit contract stay in `requisites`, which only the
// owner's explicit reveal returns. The journal keeps masked views only.
export const accountTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${ownerAccountsTable} (
    id TEXT PRIMARY KEY NOT NULL, origin TEXT NOT NULL CHECK(origin IN ('migrated', 'owner')),
    body TEXT NOT NULL CHECK(json_valid(body)), requisites TEXT CHECK(requisites IS NULL OR json_valid(requisites))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${ownerAccountJournalTable} (
    sequence INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, at TEXT NOT NULL, account TEXT NOT NULL,
    action TEXT NOT NULL, view TEXT NOT NULL CHECK(json_valid(view))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${accountBalancesTable} (
    account TEXT NOT NULL, currency TEXT NOT NULL, product TEXT NOT NULL, on_date TEXT NOT NULL, minor TEXT NOT NULL,
    PRIMARY KEY (account, currency, product)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${accountTransfersTable} (
    from_account TEXT NOT NULL, from_id TEXT NOT NULL, to_account TEXT NOT NULL, to_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('confirmed', 'rejected')), manual INTEGER NOT NULL CHECK(manual IN (0, 1)),
    author TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (from_account, from_id, to_account, to_id),
    FOREIGN KEY (from_account, from_id) REFERENCES ledger_bank_operations (account, id),
    FOREIGN KEY (to_account, to_id) REFERENCES ledger_bank_operations (account, id)
  ) STRICT;
  -- An operation belongs to one confirmed transfer at most; a rejection refuses only its own pair.
  CREATE UNIQUE INDEX IF NOT EXISTS ${accountTransfersTable}_from ON ${accountTransfersTable} (from_account, from_id) WHERE state='confirmed';
  CREATE UNIQUE INDEX IF NOT EXISTS ${accountTransfersTable}_to ON ${accountTransfersTable} (to_account, to_id) WHERE state='confirmed';`

type Database = { prepare(sql: string): { all(...values: unknown[]): Record<string, unknown>[] } };

/** Rows a snapshot brings must read as accounts: the open description and the requisites together. */
export function verifyAccountRows(db: Database, valid: (row: Record<string, unknown>) => boolean) {
  for (const row of db.prepare(`SELECT * FROM main.${ownerAccountsTable}`).all()) {
    if (!valid(row)) throw new Error("Нарушена целостность данных или ссылок снимка Ledger.");
  }
}
