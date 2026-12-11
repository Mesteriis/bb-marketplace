// Tables of the ZenMoney sync. They follow the personal tables in snapshots and hold no secrets: the application key
// and the tokens live in Credential Vault only.
import { z } from "zod";
import { storedTransaction, zmTag } from "../../../core/zenmoney/api.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const zmStateTable = "ledger_zenmoney_state";
export const zmInstrumentsTable = "ledger_zenmoney_instruments";
export const zmAccountsTable = "ledger_zenmoney_accounts";
export const zmTagsTable = "ledger_zenmoney_tags";
export const zmTransactionsTable = "ledger_zenmoney_transactions";
export const zmMappingsTable = "ledger_zenmoney_mappings";
export const zmLinksTable = "ledger_zenmoney_links";
export const zmTwinsTable = "ledger_zenmoney_twins";
export const zmDecisionsTable = "ledger_zenmoney_decisions";
export const zmTagCategoriesTable = "ledger_zenmoney_tag_categories";
export const zmJournalTable = "ledger_zenmoney_journal";
export const zmPendingTable = "ledger_zenmoney_pending";
export const zenmoneyTables = [zmStateTable, zmInstrumentsTable, zmAccountsTable, zmTagsTable, zmTransactionsTable, zmMappingsTable,
  zmLinksTable, zmTwinsTable, zmDecisionsTable, zmTagCategoriesTable, zmJournalTable, zmPendingTable] as const;

/**
 * `links`: a ZenMoney key (transaction id, or `<id>:out` / `<id>:in`) and the bank operation it is — one Ledger made
 * (`zenmoney`) or a statement's (`statement`); `applied` is the planned operation last taken over. `twins`: a statement
 * row that arrived after ZenMoney and is the same operation, so a repeated import stays `same`.
 */
export const zenmoneyTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${zmStateTable} (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL CHECK(json_valid(value))) STRICT;
  CREATE TABLE IF NOT EXISTS ${zmInstrumentsTable} (id INTEGER PRIMARY KEY NOT NULL, code TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS ${zmAccountsTable} (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))) STRICT;
  CREATE TABLE IF NOT EXISTS ${zmTagsTable} (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))) STRICT;
  CREATE TABLE IF NOT EXISTS ${zmTransactionsTable} (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))) STRICT;
  CREATE TABLE IF NOT EXISTS ${zmMappingsTable} (
    zm_account TEXT PRIMARY KEY NOT NULL, account TEXT NOT NULL, currency TEXT NOT NULL, UNIQUE (account, currency)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${zmLinksTable} (
    key TEXT PRIMARY KEY NOT NULL, account TEXT NOT NULL, id TEXT NOT NULL,
    origin TEXT NOT NULL CHECK(origin IN ('zenmoney', 'statement')), state TEXT NOT NULL CHECK(state IN ('active', 'deleted')),
    applied TEXT NOT NULL CHECK(json_valid(applied)),
    UNIQUE (account, id),
    FOREIGN KEY (account, id) REFERENCES ledger_bank_operations (account, id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${zmTwinsTable} (
    account TEXT NOT NULL, statement_id TEXT NOT NULL, id TEXT NOT NULL,
    PRIMARY KEY (account, statement_id), UNIQUE (account, id),
    FOREIGN KEY (account, id) REFERENCES ledger_bank_operations (account, id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${zmDecisionsTable} (
    key TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('duplicate', 'changed', 'deleted', 'problem')),
    body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${zmTagCategoriesTable} (tag TEXT PRIMARY KEY NOT NULL, category TEXT) STRICT;
  -- Statement rows that may be an operation ZenMoney already brought: kept apart, out of the ledger, until the owner decides.
  CREATE TABLE IF NOT EXISTS ${zmPendingTable} (
    account TEXT NOT NULL, id TEXT NOT NULL, date TEXT NOT NULL, minor TEXT NOT NULL, currency TEXT NOT NULL,
    description TEXT NOT NULL, PRIMARY KEY (account, id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${zmJournalTable} (
    sequence INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL,
    detail TEXT NOT NULL CHECK(json_valid(detail))
  ) STRICT;`;

export const plannedOperation = z.strictObject({
  key: z.string().min(1).max(80), account: z.string().min(1).max(256), id: z.string().min(1).max(256), date: z.iso.date(),
  minor: z.string().regex(/^-?[1-9][0-9]*$/u), currency: z.string().regex(/^[A-Z]{3}$/u), description: z.string().max(4096),
  tags: z.array(z.string()).max(50), zmAccount: z.string().max(64).optional(), match: z.string().max(20_000).optional(),
});
export const storedAccount = z.strictObject({
  id: z.string().min(1).max(64), title: z.string().max(10_000), type: z.string().max(32), instrument: z.int().nonnegative().nullable(),
  balance: z.number().finite().nullable(), archive: z.boolean(), syncID: z.array(z.string().max(64)).max(50).nullable(),
  removed: z.boolean(),
});
export type StoredAccount = z.output<typeof storedAccount>;
export const decisionBody = z.discriminatedUnion("kind", [
  /** `existing`: the ZenMoney operation is already in Ledger and statement rows arrived after it. */
  z.strictObject({ kind: z.literal("duplicate"), planned: plannedOperation, candidates: z.array(z.string()).min(1).max(50),
    existing: z.boolean().optional() }),
  z.strictObject({ kind: z.literal("changed"), planned: plannedOperation, account: z.string(), id: z.string() }),
  z.strictObject({ kind: z.literal("deleted"), account: z.string(), id: z.string() }),
  /** Ledger cannot take the operation over as it is; `changed` is ZenMoney's stamp, a dismissal holds until it changes. */
  z.strictObject({ kind: z.literal("problem"), reason: z.string().max(500), account: z.string().nullable(), changed: z.number().int(),
    dismissed: z.boolean().optional() }),
]);
export const stateValues = z.strictObject({
  serverTimestamp: z.int().nonnegative(), configured: z.boolean(), connected: z.boolean(), needsReconnect: z.boolean(),
  lastSyncAt: z.iso.datetime().nullable(), lastError: z.string().max(500).nullable(),
  /** Records ZenMoney sent that did not pass the checks, until a valid version arrives (`key`: object and id). */
  problems: z.array(z.strictObject({ key: z.string().max(200), text: z.string().max(300) })).max(50),
  /** The return address as registered with ZenMoney (not a secret); `null` — Ledger's own callback route. */
  redirectUri: z.string().max(500).nullable(),
});
export type ZenmoneyState = z.output<typeof stateValues>;
export const stateDefaults: ZenmoneyState = {
  serverTimestamp: 0, configured: false, connected: false, needsReconnect: false, lastSyncAt: null, lastError: null, problems: [],
  redirectUri: null,
};

/** Backup check: every stored body reads as what it claims to be. */
export function verifyZenmoneyRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT key, value FROM main.${zmStateTable}`).all()) {
    // A state row of an earlier version lacks later fields; their defaults complete it.
    const value = parseJson(row.value);
    requireIntegrity(row.key === "state" && value !== null && typeof value === "object"
      && stateValues.safeParse({ ...stateDefaults, ...value }).success);
  }
  // Every waiting statement row belongs to an open doubt on its account.
  const held = new Set<string>();
  for (const row of db.prepare(`SELECT body FROM main.${zmDecisionsTable} WHERE kind='duplicate'`).all()) {
    const body = decisionBody.safeParse(parseJson(row.body)).data;
    if (body?.kind === "duplicate" && body.existing) for (const id of body.candidates) held.add(JSON.stringify([body.planned.account, id]));
  }
  for (const row of db.prepare(`SELECT account, id FROM main.${zmPendingTable}`).all()) {
    requireIntegrity(held.has(JSON.stringify([row.account, row.id])));
  }
  for (const row of db.prepare(`SELECT id, body FROM main.${zmAccountsTable}`).all()) {
    requireIntegrity(storedAccount.safeParse(parseJson(row.body)).data?.id === row.id);
  }
  for (const row of db.prepare(`SELECT id, body FROM main.${zmTagsTable}`).all()) {
    requireIntegrity(zmTag.safeParse(parseJson(row.body)).data?.id === row.id);
  }
  for (const row of db.prepare(`SELECT id, body FROM main.${zmTransactionsTable}`).all()) {
    requireIntegrity(storedTransaction.safeParse(parseJson(row.body)).data?.id === row.id);
  }
  for (const row of db.prepare(`SELECT applied FROM main.${zmLinksTable}`).all()) {
    requireIntegrity(plannedOperation.safeParse(parseJson(row.applied)).success);
  }
  for (const row of db.prepare(`SELECT kind, body FROM main.${zmDecisionsTable}`).all()) {
    requireIntegrity(decisionBody.safeParse(parseJson(row.body)).data?.kind === row.kind);
  }
}

/** Decisions of «problem» came after 1ea2f603: an older table's CHECK is rebuilt, its rows kept. */
export function migrateZenmoneyTables(db: ImportDatabase) {
  const sql = db.prepare("SELECT sql FROM main.sqlite_schema WHERE type='table' AND name=?").get(zmDecisionsTable)?.sql;
  if (typeof sql !== "string" || sql.includes("'problem'")) return;
  db.exec(`ALTER TABLE ${zmDecisionsTable} RENAME TO ${zmDecisionsTable}_before_problem;
    CREATE TABLE ${zmDecisionsTable} (
      key TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('duplicate', 'changed', 'deleted', 'problem')),
      body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
    ) STRICT;
    INSERT INTO ${zmDecisionsTable} SELECT * FROM ${zmDecisionsTable}_before_problem ORDER BY rowid;
    DROP TABLE ${zmDecisionsTable}_before_problem;`);
}

/**
 * Small slice 20: the owner's answer on a ZenMoney account not bound in Ledger that money came from or went to — `own`
 * («свои деньги вне Ledger») or `foreign` («чужой счёт»); and the operations counted as a transfer from or to such own
 * money (the sync adds the new ones after the answer `own`; the earlier ones only by the owner's preview and confirmation).
 */
export const zmOutsideTable = "ledger_zenmoney_outside";
export const zmOutsideOperationsTable = "ledger_zenmoney_outside_operations";
export const zenmoneyOutsideTables = [zmOutsideTable, zmOutsideOperationsTable] as const;
/**
 * The marks that count: an account bound in Ledger since is one mechanism, the transfer between accounts (review of money
 * pass 1, item 2) — its marks stay stored (they count again if it is unbound) but do not label anything. An account the
 * sync bound by itself keeps them: its operations before that day stay in ZenMoney, nothing earlier is recounted.
 */
/**
 * The ZenMoney accounts the sync bound by itself and the day it did (review of the current-balance slice, item 3): the
 * journal entry «createAccount» with no later binding of the owner («map»). Their operations come from that day on.
 */
export const autoBoundSql = `SELECT json_extract(c.detail, '$.zmAccount') AS zm_account, substr(c.at, 1, 10) AS since FROM ${zmJournalTable} c
  WHERE c.action='createAccount' AND NOT EXISTS (SELECT 1 FROM ${zmJournalTable} m WHERE m.action='map' AND m.sequence > c.sequence
    AND json_extract(m.detail, '$.zmAccount')=json_extract(c.detail, '$.zmAccount'))`;
export const countedOutsideSql = `SELECT account, id FROM ${zmOutsideOperationsTable}
  WHERE zm_account NOT IN (SELECT zm_account FROM ${zmMappingsTable}
    WHERE zm_account NOT IN (SELECT zm_account FROM (${autoBoundSql})))`;
export const zenmoneyOutsideDdl = `
  CREATE TABLE IF NOT EXISTS ${zmOutsideTable} (
    zm_account TEXT PRIMARY KEY NOT NULL, answer TEXT NOT NULL CHECK(answer IN ('own', 'foreign')), at TEXT NOT NULL, actor TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${zmOutsideOperationsTable} (
    account TEXT NOT NULL, id TEXT NOT NULL, zm_account TEXT NOT NULL, PRIMARY KEY (account, id),
    FOREIGN KEY (account, id) REFERENCES ledger_bank_operations (account, id)
  ) STRICT;`;

export function verifyZenmoneyOutsideRows(db: ImportDatabase) {
  const answered = new Set(db.prepare(`SELECT zm_account FROM main.${zmOutsideTable}`).all().map(row => String(row.zm_account)));
  for (const row of db.prepare(`SELECT zm_account FROM main.${zmOutsideOperationsTable}`).all()) requireIntegrity(answered.has(String(row.zm_account)));
}
