// Persistence of what ZenMoney sent and what the owner decided about it: state, entities, mappings, tag categories and
// the journal. Links, twins and decisions belong to the transfer into the bank ledger (`apply.ts`).
import { storedTransaction, zmTag, type DiffResponse, type ZmTag, type ZmTransaction } from "../../../core/zenmoney/api.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import {
  migrateZenmoneyTables, stateDefaults, zenmoneyOutsideDdl, stateValues, storedAccount, zenmoneyTablesDdl, zmAccountsTable, zmInstrumentsTable, zmJournalTable, zmMappingsTable, zmStateTable,
  zmTagCategoriesTable, zmTagsTable, zmTransactionsTable, type StoredAccount, type ZenmoneyState,
} from "./schema.ts";

const initial: ZenmoneyState = stateDefaults;

export function openZenmoneyStore(db: ImportDatabase) {
  db.exec(zenmoneyTablesDdl);
  db.exec(zenmoneyOutsideDdl);
  registryTransaction(db, () => migrateZenmoneyTables(db));
  const normalize = () => {
    // A state row of an earlier version is completed with the later fields' defaults right away.
    if (db.prepare(`SELECT 1 FROM ${zmStateTable} WHERE key='state'`).get()) setState({});
  };

  function state(): ZenmoneyState {
    const row = db.prepare(`SELECT value FROM ${zmStateTable} WHERE key='state'`).get();
    if (!row) return initial;
    try {
      return stateValues.parse({ ...initial, ...JSON.parse(String(row.value)) });
    } catch {
      return initial;
    }
  }
  function setState(change: Partial<ZenmoneyState>) {
    const next = stateValues.parse({ ...state(), ...change });
    db.prepare(`INSERT INTO ${zmStateTable} (key, value) VALUES ('state', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
      .run(JSON.stringify(next));
    return next;
  }

  function accounts(): StoredAccount[] {
    return db.prepare(`SELECT body FROM ${zmAccountsTable} ORDER BY id`).all()
      .map(row => storedAccount.parse(JSON.parse(String(row.body))));
  }

  normalize();

  return {
    state,
    setState,
    /** Everything one diff brought and its `serverTimestamp`, in one transaction: a failure keeps the previous mark. */
    saveDiff(diff: DiffResponse, rejected: readonly { key: string; text: string }[] = []) {
      registryTransaction(db, () => {
        const putInstrument = db.prepare(`INSERT INTO ${zmInstrumentsTable} (id, code) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET code=excluded.code`);
        for (const row of diff.instrument ?? []) putInstrument.run(row.id, row.shortTitle);
        const putAccount = db.prepare(`INSERT INTO ${zmAccountsTable} (id, body) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`);
        for (const row of diff.account ?? []) putAccount.run(row.id, JSON.stringify(storedAccount.parse({ ...row, removed: false })));
        const putTag = db.prepare(`INSERT INTO ${zmTagsTable} (id, body) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`);
        for (const row of diff.tag ?? []) putTag.run(row.id, JSON.stringify(zmTag.parse(row)));
        const putTransaction = db.prepare(`INSERT INTO ${zmTransactionsTable} (id, body) VALUES (?, ?)
          ON CONFLICT(id) DO UPDATE SET body=excluded.body`);
        for (const row of diff.transaction ?? []) putTransaction.run(row.id, JSON.stringify(storedTransaction.parse(row)));
        for (const { id, object } of diff.deletion ?? []) {
          if (object === "transaction") {
            db.prepare(`UPDATE ${zmTransactionsTable} SET body=json_set(body, '$.deleted', json('true')) WHERE id=?`).run(id);
          } else if (object === "account") {
            db.prepare(`UPDATE ${zmAccountsTable} SET body=json_set(body, '$.removed', json('true')) WHERE id=?`).run(id);
          } else if (object === "tag") {
            db.prepare(`DELETE FROM ${zmTagsTable} WHERE id=?`).run(id);
          }
        }
        // A record that arrives valid clears its earlier problem; the newest problems are kept, fifty at most.
        const arrived = new Set(Object.entries({ instrument: diff.instrument, account: diff.account, tag: diff.tag,
          transaction: diff.transaction, deletion: diff.deletion })
          .flatMap(([name, list]) => (list ?? []).map(row => `${name}:${String(row.id)}`)));
        const fresh = new Set(rejected.map(row => row.key));
        const problems = [...state().problems.filter(row => !arrived.has(row.key) && !fresh.has(row.key)), ...rejected].slice(-50);
        setState({ serverTimestamp: diff.serverTimestamp, problems });
      });
    },
    instruments(): Map<number, string> {
      return new Map(db.prepare(`SELECT id, code FROM ${zmInstrumentsTable}`).all().map(row => [Number(row.id), String(row.code)]));
    },
    accounts,
    tags(): ZmTag[] {
      return db.prepare(`SELECT body FROM ${zmTagsTable} ORDER BY json_extract(body, '$.title'), id`).all()
        .map(row => zmTag.parse(JSON.parse(String(row.body))));
    },
    transactions(): ZmTransaction[] {
      return db.prepare(`SELECT body FROM ${zmTransactionsTable} ORDER BY json_extract(body, '$.date'), id`).all()
        .map(row => storedTransaction.parse(JSON.parse(String(row.body))));
    },
    mappings(): Map<string, { account: string; currency: string }> {
      return new Map(db.prepare(`SELECT * FROM ${zmMappingsTable}`).all()
        .map(row => [String(row.zm_account), { account: String(row.account), currency: String(row.currency) }]));
    },
    setMapping(zmAccount: string, mapped: { account: string; currency: string } | null) {
      db.prepare(`DELETE FROM ${zmMappingsTable} WHERE zm_account=?`).run(zmAccount);
      if (mapped) db.prepare(`INSERT INTO ${zmMappingsTable} (zm_account, account, currency) VALUES (?, ?, ?)`)
        .run(zmAccount, mapped.account, mapped.currency);
    },
    tagCategories(): Map<string, string | null> {
      return new Map(db.prepare(`SELECT tag, category FROM ${zmTagCategoriesTable}`).all()
        .map(row => [String(row.tag), row.category === null ? null : String(row.category)]));
    },
    setTagCategory(tag: string, category: string | null) {
      db.prepare(`INSERT INTO ${zmTagCategoriesTable} (tag, category) VALUES (?, ?) ON CONFLICT(tag) DO UPDATE SET category=excluded.category`)
        .run(tag, category);
    },
    /** Actions only: never a key, a token or a ZenMoney answer. */
    /**
     * How the owner last connected, from the journal (tails, money 3): «connected» — OAuth, «connectToken» — a ready token,
     * «disconnect» — none; `undefined` — the journal says nothing. Earlier builds write the same entries; no new storage.
     */
    connectionWay(): "oauth" | "token" | null | undefined {
      const row = db.prepare(`SELECT action FROM ${zmJournalTable} WHERE action IN ('connected', 'connectToken', 'disconnect')
        ORDER BY sequence DESC LIMIT 1`).get();
      if (!row) return undefined;
      return row.action === "connected" ? "oauth" : row.action === "connectToken" ? "token" : null;
    },
    record(actor: string, action: string, detail: Record<string, unknown>, at = new Date().toISOString()) {
      db.prepare(`INSERT INTO ${zmJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
        .run(actor, at, action, JSON.stringify(detail));
    },
    /** The transfers the sync of `lastSyncAt` confirmed, or its failure: its journal entry has that very time (small slice 16). */
    /**
     * The sync's failure to confirm its transfers: one entry while the same failure repeats sync after sync (`repeats`,
     * `lastAt` — the last sync's time); another reason, or a sync between them that did not fail so, starts a new one.
     */
    recordTransfersFailure(actor: string, failed: string, at: string, previous: string | null) {
      const last = db.prepare(`SELECT sequence, at, detail FROM ${zmJournalTable} WHERE action='confirmTransfers' ORDER BY sequence DESC LIMIT 1`).get();
      const detail = last ? JSON.parse(String(last.detail)) as { failed?: string; repeats?: number; lastAt?: string } : null;
      if (last && detail?.failed === failed && previous !== null && (detail.lastAt ?? String(last.at)) === previous) {
        db.prepare(`UPDATE ${zmJournalTable} SET detail=? WHERE sequence=?`)
          .run(JSON.stringify({ ...detail, repeats: (detail.repeats ?? 1) + 1, lastAt: at }), last.sequence as number);
        return;
      }
      db.prepare(`INSERT INTO ${zmJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
        .run(actor, at, "confirmTransfers", JSON.stringify({ count: 0, failed, repeats: 1, lastAt: at }));
    },
    confirmedAt(at: string | null): { count: number; failed: string | null } {
      if (at === null) return { count: 0, failed: null };
      const row = db.prepare(`SELECT json_extract(detail, '$.count') AS count, json_extract(detail, '$.failed') AS failed FROM ${zmJournalTable}
        WHERE action='confirmTransfers' AND (at=? OR json_extract(detail, '$.lastAt')=?) ORDER BY sequence DESC LIMIT 1`).get(at, at);
      return { count: typeof row?.count === "number" ? row.count : 0, failed: typeof row?.failed === "string" ? row.failed : null };
    },
  };
}

export type ZenmoneyStore = ReturnType<typeof openZenmoneyStore>;
