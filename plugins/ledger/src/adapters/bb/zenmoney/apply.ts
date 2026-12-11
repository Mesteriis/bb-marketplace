// The transfer of ZenMoney transactions into the bank ledger. It runs over every stored transaction and is idempotent:
// after a sync, after a mapping change, and again with nothing new it changes nothing. It goes in batches of 500
// transactions, each in its own SQLite transaction, and yields to the event loop between them.
import { pairStatements, statementWindow, type StatementRow } from "../../../core/zenmoney/match.ts";

/** The question «в выписке нет»: the statement already covers the day and holds no pair. */
export const missingReason = "в выписке за этот день операции нет";
import { settlementLinked } from "../settlements/linked.ts";
import { boundAccount, planTransaction, type PlannedOperation } from "../../../core/zenmoney/plan.ts";
import type { ZmTransaction } from "../../../core/zenmoney/api.ts";
import type { BankOperation } from "../../../core/reconciliation/csv.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { decisionBody, plannedOperation, zmAccountsTable, zmDecisionsTable, zmLinksTable, zmOutsideOperationsTable, zmPendingTable, zmTwinsTable, autoBoundSql } from "./schema.ts";
import type { ZenmoneyStore } from "./store.ts";

export type ApplyCounts = {
  created: number; linked: number; updated: number; deleted: number; decisions: number; problems: number; hold: number;
  /** A sync's answer only: transfers between own accounts it confirmed (small slice 16). */
  transfers?: number;
};
export type LedgerAccountInfo = { id: string; title: string; currencies: readonly string[]; closedOn: string | null };
type Stored = ReturnType<typeof plannedOperation.parse>;
type Link = { key: string; account: string; id: string; origin: "zenmoney" | "statement"; state: "active" | "deleted"; applied: Stored };
type Body = ReturnType<typeof decisionBody.parse>;
type Decision = { key: string } & Body;
/**
 * Statement rows that arrived after ZenMoney: sure pairs counted `same`; rows in doubt wait apart (`pending`), out of the
 * ledger, until the owner settles the decision.
 */
export type TwinPlan = {
  same: ReadonlyMap<string, string>; pending: ReadonlySet<string>; doubts: ReadonlyMap<string, { zmId: string; rows: string[] }>;
};

export const chunkSize = 500;
const emptyCounts = (): ApplyCounts => ({ created: 0, linked: 0, updated: 0, deleted: 0, decisions: 0, problems: 0, hold: 0 });
const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const fingerprint = ({ account, date, minor, currency, description }: Stored) => JSON.stringify([account, date, minor, currency, description]);
const transactionOf = (key: string) => key.replace(/:(out|in)$/u, "");
const sideAccount = (tx: ZmTransaction, key: string) => key.endsWith(":out") ? tx.outcomeAccount : tx.incomeAccount;
const dayText = (date: string) => date.split("-").reverse().join(".");
const yieldToLoop = () => new Promise<void>(resolve => setImmediate(resolve));
const refusedByDatabase = (id: string) => `операция ${id}: база Ledger не приняла запись`;

export function openZenmoneyLedger(db: ImportDatabase, store: ZenmoneyStore) {
  // Opened before the bank tables exist (the import hooks need it): statements are prepared on use.
  const operation = { get: (account: string, id: string) => db.prepare("SELECT * FROM ledger_bank_operations WHERE account=? AND id=?").get(account, id) };

  /** One transaction's writes: a refusal of the database undoes them only and is reported for that transaction. */
  function guarded(run: () => void, refused: (error: unknown) => void) {
    db.exec("SAVEPOINT zenmoney_operation");
    try {
      run();
      db.exec("RELEASE zenmoney_operation");
    } catch (error) {
      db.exec("ROLLBACK TO zenmoney_operation");
      db.exec("RELEASE zenmoney_operation");
      refused(error);
    }
  }

  function links(): Link[] {
    return db.prepare(`SELECT * FROM ${zmLinksTable} ORDER BY key`).all().map(row => ({
      key: String(row.key), account: String(row.account), id: String(row.id), origin: row.origin as Link["origin"],
      state: row.state as Link["state"], applied: plannedOperation.parse(JSON.parse(String(row.applied))),
    }));
  }
  function decisions(): Decision[] {
    return db.prepare(`SELECT key, body FROM ${zmDecisionsTable} ORDER BY key`).all()
      .map(row => ({ key: String(row.key), ...decisionBody.parse(JSON.parse(String(row.body))) }));
  }
  function putLink(link: Link) {
    db.prepare(`INSERT INTO ${zmLinksTable} (key, account, id, origin, state, applied) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET account=excluded.account, id=excluded.id, origin=excluded.origin, state=excluded.state,
        applied=excluded.applied`).run(link.key, link.account, link.id, link.origin, link.state, JSON.stringify(link.applied));
  }
  /** Writes a decision; true when it is new (not a repeat of the stored one). */
  function putDecision(key: string, body: Body) {
    const known = db.prepare(`SELECT body FROM ${zmDecisionsTable} WHERE key=?`).get(key);
    if (known && known.body === JSON.stringify(body)) return false;
    db.prepare(`INSERT INTO ${zmDecisionsTable} (key, kind, body, at) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET kind=excluded.kind, body=excluded.body`).run(key, body.kind, JSON.stringify(body), new Date().toISOString());
    return !known;
  }
  const dropDecision = (key: string) => db.prepare(`DELETE FROM ${zmDecisionsTable} WHERE key=?`).run(key);

  /**
   * What ties an operation to the owner's other records: an invoice payment, a receipt without an invoice, a confirmed
   * transfer, a payroll mark, an expense's «Потрачено», or a statement row that confirmed it.
   */
  function referenced(account: string, id: string) {
    const checks = [
      "SELECT 1 FROM ledger_bank_payments WHERE account=? AND id=?",
      "SELECT 1 FROM ledger_bank_non_invoice WHERE account=? AND id=?",
      "SELECT 1 FROM ledger_payroll_marks WHERE account=? AND id=?",
      `SELECT 1 FROM ${zmTwinsTable} WHERE account=? AND id=?`,
    ];
    if (checks.some(sql => db.prepare(sql).get(account, id)) || settlementLinked(db, account, id)) return true;
    if (db.prepare(`SELECT 1 FROM ledger_account_transfers WHERE state='confirmed'
      AND ((from_account=? AND from_id=?) OR (to_account=? AND to_id=?))`).get(account, id, account, id)) return true;
    return tableExists(db, "ledger_expense_marks") && Boolean(db.prepare(`SELECT 1 FROM ledger_expense_marks
      WHERE json_extract(body, '$.spent.account')=? AND json_extract(body, '$.spent.operationId')=?`).get(account, id));
  }
  const ownerLabelled = (account: string, id: string) => Boolean(tableExists(db, "ledger_personal_labels")
    && db.prepare("SELECT 1 FROM ledger_personal_labels WHERE account=? AND id=? AND owner IS NOT NULL").get(account, id));

  /** Operations of the account that did not come from ZenMoney and no ZenMoney key holds yet. */
  function statementRows(account: string): StatementRow[] {
    return db.prepare(`SELECT o.* FROM ledger_bank_operations o WHERE o.account=? AND o.id NOT LIKE 'zm:%'
      AND NOT EXISTS (SELECT 1 FROM ${zmLinksTable} l WHERE l.account=o.account AND l.id=o.id)`).all(account)
      .map(row => ({ id: String(row.id), date: String(row.date), minor: String(row.minor), currency: String(row.currency),
        description: String(row.description) }));
  }

  /**
   * The statement already covers the operation's day: the account has statement rows later than the day plus the window.
   * Statement rows are the account's operations ZenMoney did not make (`zm:…`); a cash wallet has none (its operations are
   * the owner's own).
   */
  /** The statement's last day by account, read once per pass of the sync (statement rows do not change during it). */
  const lastStatementDay = new Map<string, string | null>();
  function covered(op: { account: string; date: string }) {
    const wallet = tableExists(db, "ledger_owner_accounts") && db.prepare(`SELECT 1 FROM ledger_owner_accounts
      WHERE id=? AND json_extract(body, '$.kind')='cash'`).get(op.account);
    if (wallet) return false;
    if (!lastStatementDay.has(op.account)) {
      const value = db.prepare("SELECT max(date) AS last FROM ledger_bank_operations WHERE account=? AND id NOT LIKE 'zm:%'").get(op.account)?.last;
      lastStatementDay.set(op.account, typeof value === "string" ? value : null);
    }
    const last = lastStatementDay.get(op.account);
    if (typeof last !== "string") return false;
    const edge = new Date(Date.parse(`${op.date}T00:00:00Z`) + statementWindow.after * 86_400_000).toISOString().slice(0, 10);
    return last > edge;
  }

  /** The ZenMoney account syncs with the bank (it has a syncID): small slice 14. */
  const syncedOf = new Map<string, boolean>();
  function syncedAccount(zmAccount: string | undefined) {
    if (!zmAccount) return false;
    if (!syncedOf.has(zmAccount)) {
      const row = db.prepare(`SELECT json_array_length(json_extract(body, '$.syncID')) AS n FROM ${zmAccountsTable} WHERE id=?`).get(zmAccount);
      syncedOf.set(zmAccount, Number(row?.n ?? 0) > 0);
    }
    return syncedOf.get(zmAccount)!;
  }

  function insert(op: Stored) {
    db.prepare("INSERT INTO ledger_bank_operations VALUES (?, ?, ?, ?, ?, ?)")
      .run(op.account, op.id, op.date, op.minor, op.currency, op.description);
  }
  /** A ZenMoney operation Ledger made goes with its service label, its mark «свои деньги» and refused transfer pairs. */
  function erase(account: string, id: string) {
    if (tableExists(db, zmOutsideOperationsTable)) db.prepare(`DELETE FROM ${zmOutsideOperationsTable} WHERE account=? AND id=?`).run(account, id);
    if (tableExists(db, "ledger_personal_labels")) db.prepare("DELETE FROM ledger_personal_labels WHERE account=? AND id=?").run(account, id);
    db.prepare(`DELETE FROM ledger_account_transfers WHERE state='rejected' AND ((from_account=? AND from_id=?) OR (to_account=? AND to_id=?))`)
      .run(account, id, account, id);
    db.prepare("DELETE FROM ledger_bank_operations WHERE account=? AND id=?").run(account, id);
  }

  function planContext() {
    return {
      instruments: store.instruments(),
      accounts: new Map(store.accounts().map(row => [row.id, { type: row.type, instrument: row.instrument }])),
      mapping: new Map([...store.mappings()].map(([zm, row]) => [zm, row.account])),
      since: new Map(db.prepare(autoBoundSql).all().map(row => [String(row.zm_account), String(row.since)])),
    };
  }
  /**
   * The operation a question «в выписке нет» stands for, planned again from the stored ZenMoney transaction: the question
   * keeps the earlier problem's form only (build 83de1809 reads its body strictly), no planned operation.
   */
  function plannedOf(key: string): PlannedOperation | null {
    const tx = store.transactions().find(row => row.id === transactionOf(key));
    if (!tx) return null;
    const plan = planTransaction(tx, planContext());
    return plan.kind === "ops" ? plan.ops.find(op => op.key === key) ?? null : null;
  }

  /** One batch: its own decisions and links, read fresh (the owner may act between batches). */
  function batch(transactions: readonly ZmTransaction[], accounts: ReadonlyMap<string, LedgerAccountInfo>, counts: ApplyCounts) {
    const context = planContext();
    const ids = new Set(transactions.map(tx => tx.id));
    const changedOf = new Map(transactions.map(tx => [tx.id, tx.changed]));
    const byTransaction = new Map<string, Link[]>();
    for (const link of links()) {
      const id = transactionOf(link.key);
      if (ids.has(id)) byTransaction.set(id, [...byTransaction.get(id) ?? [], link]);
    }
    const known = new Map(decisions().filter(row => ids.has(transactionOf(row.key))).map(row => [row.key, row]));
    const touched = new Set<string>();
    lastStatementDay.clear();
    syncedOf.clear();
    const decide = (key: string, body: Body) => {
      touched.add(key);
      if (putDecision(key, body)) counts.decisions++;
    };
    /**
     * A ZenMoney operation without a pair on a day the account's statement already covers: the owner's question, not a
     * silent operation (small slice 13). Unchanged since a dismissal, it stays dismissed.
     */
    function missing(op: PlannedOperation, changed: number) {
      touched.add(op.key);
      const prior = known.get(op.key);
      if (prior?.kind === "problem" && prior.reason === missingReason && prior.changed === changed) return;
      putDecision(op.key, { kind: "problem", reason: missingReason, account: op.account, changed });
      counts.decisions++;
    }
    function problem(key: string, reason: string, account: string | null, changed: number) {
      touched.add(key);
      const prior = known.get(key);
      if (prior?.kind === "problem" && prior.reason === reason && prior.changed === changed) return;
      putDecision(key, { kind: "problem", reason, account, changed });
      counts.problems++;
    }
    /**
     * Statement rows a doubt kept waiting go into the ledger as ordinary statement operations — unless another open
     * doubt still holds them.
     */
    function release(account: string, ids: readonly string[], except: string) {
      const held = new Set(decisions().flatMap(row => row.key !== except && row.kind === "duplicate" && row.existing ? row.candidates : []));
      for (const id of ids) {
        if (held.has(id)) continue;
        const row = db.prepare(`SELECT * FROM ${zmPendingTable} WHERE account=? AND id=?`).get(account, id);
        if (!row) continue;
        if (!operation.get(account, id)) {
          db.prepare("INSERT INTO ledger_bank_operations VALUES (?, ?, ?, ?, ?, ?)")
            .run(account, id, String(row.date), String(row.minor), String(row.currency), String(row.description));
        }
        db.prepare(`DELETE FROM ${zmPendingTable} WHERE account=? AND id=?`).run(account, id);
      }
    }
    /** The ZenMoney operation behind a doubt changed its sum, date or currency: its waiting rows are matched again. */
    function recheck(link: Link, op: Stored): Link {
      const decision = known.get(link.key);
      if (decision?.kind !== "duplicate" || !decision.existing) return link;
      const before = decision.planned;
      if (before.date === op.date && before.minor === op.minor && before.currency === op.currency) return link;
      const waiting = decision.candidates.flatMap(id => {
        const row = db.prepare(`SELECT * FROM ${zmPendingTable} WHERE account=? AND id=?`).get(link.account, id);
        return row ? [{ id, date: String(row.date), minor: String(row.minor), currency: String(row.currency), description: String(row.description) }] : [];
      });
      const { pairs, doubts } = pairStatements([{ key: link.key, date: op.date, minor: op.minor, currency: op.currency, text: op.match ?? "", synced: syncedAccount(op.zmAccount),
        tags: op.tags }], waiting);
      const pair = pairs.get(link.key);
      const still = doubts.get(link.key) ?? [];
      let result = link;
      if (pair) {
        // The changed operation is that waiting row: it takes ZenMoney's new values first, then the row confirms it.
        db.prepare("UPDATE ledger_bank_operations SET date=?, minor=?, currency=?, description=? WHERE account=? AND id=?")
          .run(op.date, op.minor, op.currency, op.description, link.account, link.id);
        result = { ...link, state: "active", applied: op };
        putLink(result);
        counts.updated++;
        db.prepare(`INSERT INTO ${zmTwinsTable} (account, statement_id, id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(link.account, pair, link.id);
        db.prepare(`DELETE FROM ${zmPendingTable} WHERE account=? AND id=?`).run(link.account, pair);
      }
      if (still.length) putDecision(link.key, { kind: "duplicate", planned: op, candidates: still, existing: true });
      else dropDecision(link.key);
      known.delete(link.key);
      release(link.account, waiting.map(row => row.id).filter(id => id !== pair && !still.includes(id)), still.length ? "" : link.key);
      return result;
    }

    /** Why the operation cannot go to its owner account as it is, if it cannot. */
    function refusal(op: PlannedOperation | Stored) {
      const target = accounts.get(op.account);
      if (target && !target.currencies.includes(op.currency)) return `валюты ${op.currency} нет у счёта ${target.title}`;
      if (target?.closedOn && op.date > target.closedOn) return `счёт ${target.title} закрыт ${dayText(target.closedOn)}`;
      return null;
    }

    function remove(link: Link) {
      const waiting = known.get(link.key);
      dropDecision(link.key);
      known.delete(link.key);
      if (waiting?.kind === "duplicate" && waiting.existing) release(link.account, waiting.candidates, link.key);
      if (link.origin === "statement" || db.prepare(`SELECT 1 FROM ${zmTwinsTable} WHERE account=? AND id=?`).get(link.account, link.id)) {
        // A statement's operation is never deleted; one a statement confirmed stays too.
        db.prepare(`DELETE FROM ${zmLinksTable} WHERE key=?`).run(link.key);
        return;
      }
      if (!operation.get(link.account, link.id)) {
        db.prepare(`DELETE FROM ${zmLinksTable} WHERE key=?`).run(link.key);
        return;
      }
      if (referenced(link.account, link.id) || ownerLabelled(link.account, link.id)) {
        touched.add(link.key);
        if (link.state !== "deleted") {
          putLink({ ...link, state: "deleted" });
          decide(link.key, { kind: "deleted", account: link.account, id: link.id });
        }
        return;
      }
      db.prepare(`DELETE FROM ${zmLinksTable} WHERE key=?`).run(link.key);
      erase(link.account, link.id);
      counts.deleted++;
    }

    function change(link: Link, op: Stored, changed: number) {
      const restored = link.state === "deleted" ? { ...link, state: "active" as const } : link;
      if (restored !== link) {
        putLink(restored);
        dropDecision(link.key);
      }
      if (fingerprint(link.applied) === fingerprint(op)) {
        if (JSON.stringify([link.applied.tags, link.applied.match, link.applied.zmAccount])
          !== JSON.stringify([op.tags, op.match, op.zmAccount])) putLink({ ...restored, applied: op });
        return;
      }
      const onlyText = link.applied.date === op.date && link.applied.minor === op.minor && link.applied.currency === op.currency;
      if (link.origin === "statement" && onlyText) {
        putLink({ ...restored, applied: op });
        return;
      }
      const why = refusal(op);
      if (why) return problem(op.key, `операция ${transactionOf(op.key)}: ${why}`, op.account, changed);
      if (link.origin === "statement" || referenced(link.account, link.id)) {
        return decide(op.key, { kind: "changed", planned: op, account: link.account, id: link.id });
      }
      db.prepare("UPDATE ledger_bank_operations SET date=?, minor=?, currency=?, description=? WHERE account=? AND id=?")
        .run(op.date, op.minor, op.currency, op.description, link.account, link.id);
      putLink({ ...restored, applied: op });
      counts.updated++;
    }

    const fresh = new Map<string, PlannedOperation[]>();
    for (const tx of transactions) guarded(() => transfer(tx), () => problem(tx.id, refusedByDatabase(tx.id), null, tx.changed));
    function transfer(tx: ZmTransaction) {
      const plan = planTransaction(tx, context);
      const own = byTransaction.get(tx.id) ?? [];
      if (plan.kind === "hold") {
        if (!own.length) counts.hold++;
        for (const key of known.keys()) if (transactionOf(key) === tx.id) touched.add(key);
        return;
      }
      if (plan.kind === "problem") {
        problem(tx.id, plan.reason, context.mapping.get(tx.incomeAccount) ?? context.mapping.get(tx.outcomeAccount) ?? null, tx.changed);
        for (const link of own) touched.add(link.key);
        return;
      }
      const wanted = new Map(plan.ops.map(op => [op.key, op]));
      for (const link of own) {
        const side = sideAccount(tx, link.key);
        const planned = wanted.get(link.key);
        wanted.delete(link.key);
        if (planned) {
          // A mapping moved to another owner account: what was taken over stays where it is.
          if ((link.applied.zmAccount ?? planned.zmAccount) === planned.zmAccount) {
            const current = recheck(link, { ...planned, account: link.account });
            change(current, { ...planned, account: link.account }, tx.changed);
          } else {
            // The operation moved to another ZenMoney account: it leaves the old owner account.
            remove(link);
            if (!db.prepare(`SELECT 1 FROM ${zmLinksTable} WHERE key=?`).get(planned.key)) fresh.set(planned.account,
              [...fresh.get(planned.account) ?? [], planned]);
          }
        } else if (!tx.deleted && (link.applied.zmAccount ?? side) === side && !boundAccount(context, side, tx.date)) {
          // Unmapped since (or bound by the sync later than its day): the operation stays as it was taken over.
          touched.add(link.key);
        } else {
          remove(link);
        }
      }
      for (const op of wanted.values()) {
        const why = refusal(op);
        if (why) {
          problem(op.key, `операция ${tx.id}: ${why}`, op.account, tx.changed);
          continue;
        }
        fresh.set(op.account, [...fresh.get(op.account) ?? [], op]);
      }
    }

    for (const [account, ops] of fresh) {
      const { pairs, doubts } = pairStatements(ops.map(op => ({ key: op.key, date: op.date, minor: op.minor, currency: op.currency,
        text: op.match, synced: syncedAccount(op.zmAccount), tags: op.tags })), statementRows(account));
      for (const op of ops) guarded(() => place(op), () => problem(op.key, refusedByDatabase(transactionOf(op.key)), op.account,
        changedOf.get(transactionOf(op.key)) ?? 0));
      function place(op: PlannedOperation) {
        const pair = pairs.get(op.key);
        const doubt = doubts.get(op.key);
        const left = operation.get(op.account, op.id);
        if (left) {
          // Left from an earlier link (a transaction ZenMoney deleted and restored): take it over as it is stored now.
          const link: Link = { key: op.key, account: op.account, id: op.id, origin: "zenmoney", state: "active", applied: {
            ...op, date: String(left.date), minor: String(left.minor), currency: String(left.currency), description: String(left.description) } };
          putLink(link);
          change(link, op, 0);
        } else if (pair) {
          putLink({ key: op.key, account: op.account, id: pair, origin: "statement", state: "active", applied: op });
          counts.linked++;
        } else if (doubt) {
          decide(op.key, { kind: "duplicate", planned: op, candidates: doubt.slice(0, 50) });
        } else if (covered(op)) {
          missing(op, changedOf.get(transactionOf(op.key)) ?? 0);
        } else {
          insert(op);
          putLink({ key: op.key, account: op.account, id: op.id, origin: "zenmoney", state: "active", applied: op });
          counts.created++;
        }
      }
    }

    // Decisions nothing asked for again are settled — except deletions, doubts of statements that came after ZenMoney
    // (only the owner closes them) and the operations' own problems the owner dismissed while unchanged.
    for (const [key, decision] of known) {
      if (touched.has(key) || decision.kind === "deleted" || (decision.kind === "duplicate" && decision.existing)) continue;
      dropDecision(key);
    }
  }

  let queue: Promise<unknown> = Promise.resolve();
  async function runAll(accounts: readonly LedgerAccountInfo[]) {
    const counts = emptyCounts();
    const byId = new Map(accounts.map(row => [row.id, row]));
    const transactions = store.transactions();
    for (let start = 0; start < transactions.length; start += chunkSize) {
      if (start) await yieldToLoop();
      registryTransaction(db, () => batch(transactions.slice(start, start + chunkSize), byId, counts));
    }
    return counts;
  }

  return {
    /** One run at a time: a second waits for the first and then runs over the result. */
    run(accounts: readonly LedgerAccountInfo[]): Promise<ApplyCounts> {
      const next = queue.then(() => runAll(accounts));
      queue = next.catch(() => undefined);
      return next;
    },
    links,
    plannedOf,
    /** Open decisions; a problem the owner dismissed is not shown again until ZenMoney changes the operation. */
    decisions: () => decisions().filter(row => !(row.kind === "problem" && row.dismissed)),
    /** Operations ZenMoney deleted that stay for their references: out of the personal operations and totals. */
    hidden(): { account: string; id: string }[] {
      return db.prepare(`SELECT account, id FROM ${zmLinksTable} WHERE state='deleted'`).all()
        .map(row => ({ account: String(row.account), id: String(row.id) }));
    },
    /** Both sides of each ZenMoney transfer between mapped accounts: proposed as a transfer between own accounts. */
    transferPairs(): { from: { account: string; id: string }; to: { account: string; id: string } }[] {
      const active = links().filter(link => link.state === "active");
      const byKey = new Map(active.map(link => [link.key, link]));
      return active.filter(link => link.key.endsWith(":out")).flatMap(out => {
        const into = byKey.get(`${transactionOf(out.key)}:in`);
        return into ? [{ from: { account: out.account, id: out.id }, to: { account: into.account, id: into.id } }] : [];
      });
    },
    /** Tags of the ZenMoney transaction behind each linked operation. */
    tagsByOperation(): Map<string, { account: string; id: string; tags: string[] }> {
      return new Map(links().filter(link => link.state === "active")
        .map(link => [JSON.stringify([link.account, link.id]), { account: link.account, id: link.id, tags: link.applied.tags }]));
    },
    /**
     * Statement rows arriving after ZenMoney, matched against the operations ZenMoney brought for the whole statement at
     * once: a sure pair is `same` and remembered; rows in doubt wait apart for the owner (also on a repeated import).
     */
    twins(account: string, incoming: readonly BankOperation[]): TwinPlan {
      const known = new Map(db.prepare(`SELECT statement_id, id FROM ${zmTwinsTable} WHERE account=?`).all(account)
        .map(row => [String(row.statement_id), String(row.id)]));
      // Only rows an open doubt holds wait; a row left without one (older versions) is imported as usual.
      const held = new Set(decisions().flatMap(row => row.kind === "duplicate" && row.existing && row.planned.account === account
        ? row.candidates : []));
      const waiting = new Set(db.prepare(`SELECT id FROM ${zmPendingTable} WHERE account=?`).all(account).map(row => String(row.id))
        .filter(id => held.has(id)));
      const free = db.prepare(`SELECT o.*, l.key AS zm_key, l.applied AS zm_applied FROM ledger_bank_operations o
        JOIN ${zmLinksTable} l ON l.account=o.account AND l.id=o.id
        WHERE o.account=? AND l.origin='zenmoney' AND l.state='active'
          AND NOT EXISTS (SELECT 1 FROM ${zmTwinsTable} t WHERE t.account=o.account AND t.id=o.id)`).all(account);
      const idOf = new Map(free.map(row => [String(row.zm_key), String(row.id)]));
      const same = new Map<string, string>();
      const pending = new Set<string>();
      for (const row of incoming) {
        const earlier = known.get(row.id);
        if (earlier) same.set(row.id, earlier);
        else if (waiting.has(row.id)) pending.add(row.id);
      }
      const { pairs, doubts } = pairStatements(free.map(row => {
        const applied = plannedOperation.parse(JSON.parse(String(row.zm_applied)));
        return { key: String(row.zm_key), date: String(row.date), minor: String(row.minor), currency: String(row.currency),
          text: applied.match ?? "", synced: syncedAccount(applied.zmAccount), tags: applied.tags };
      }),
      incoming.filter(row => !same.has(row.id) && !pending.has(row.id)));
      for (const [key, rowId] of pairs) same.set(rowId, idOf.get(key)!);
      // The operation is in Ledger already: only free rows wait for the owner; a row another operation took goes in as it is.
      const taken = new Set(pairs.values());
      const asked = [...doubts].map(([key, rows]) => [key, rows.filter(id => !taken.has(id))] as const).filter(([, rows]) => rows.length);
      for (const [, rows] of asked) for (const id of rows) pending.add(id);
      return { same, pending, doubts: new Map(asked.map(([key, rows]) => [key, { zmId: idOf.get(key)!, rows }])) };
    },
    recordTwins(account: string, plan: TwinPlan, incoming: readonly BankOperation[]) {
      const put = db.prepare(`INSERT INTO ${zmTwinsTable} (account, statement_id, id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`);
      for (const [statementId, id] of plan.same) put.run(account, statementId, id);
      const hold = db.prepare(`INSERT INTO ${zmPendingTable} (account, id, date, minor, currency, description) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT DO NOTHING`);
      const drop = db.prepare(`DELETE FROM ${zmPendingTable} WHERE account=? AND id=?`);
      for (const row of incoming) {
        if (plan.pending.has(row.id)) hold.run(account, row.id, row.date, row.minor, row.currency, row.description);
        else drop.run(account, row.id);
      }
      for (const [key, { rows }] of plan.doubts) {
        const link = links().find(row => row.key === key);
        if (!link) continue;
        const prior = decisions().find(row => row.key === key);
        const candidates = [...new Set([...(prior?.kind === "duplicate" ? prior.candidates : []), ...rows])].sort().slice(0, 50);
        putDecision(key, { kind: "duplicate", planned: link.applied, candidates, existing: true });
      }
    },
    /** Statement rows waiting for a decision, for its screen. */
    pending(account: string, id: string): StatementRow | null {
      const row = db.prepare(`SELECT * FROM ${zmPendingTable} WHERE account=? AND id=?`).get(account, id);
      return row ? { id: String(row.id), date: String(row.date), minor: String(row.minor), currency: String(row.currency),
        description: String(row.description) } : null;
    },
    /**
     * Operations taken over from a ZenMoney account that would move to another owner account: those nothing refers to
     * yet (no reconciliation, confirmed transfer, payroll or expense mark, statement twin, statement link).
     */
    movePlan(zmAccount: string, target: string) {
      const transactions = new Map(store.transactions().map(tx => [tx.id, tx]));
      const movable: Link[] = [];
      let kept = 0;
      const doubted = new Set(decisions().flatMap(row => row.kind === "duplicate" && row.existing ? [row.key] : []));
      for (const link of links()) {
        const tx = transactions.get(transactionOf(link.key));
        if (!tx || link.state !== "active" || link.account === target
          || (link.applied.zmAccount ?? sideAccount(tx, link.key)) !== zmAccount || sideAccount(tx, link.key) !== zmAccount) continue;
        if (link.origin === "zenmoney" && !referenced(link.account, link.id)) movable.push(link);
        else kept++;
      }
      // Statement rows waiting on one of them stay with the old account: those must be decided before a move.
      return { movable, kept, waiting: movable.filter(link => doubted.has(link.key)).length };
    },
    /** Moves the operations of `movePlan` to `target` with their labels; inside the caller's transaction. */
    move(links: readonly Link[], target: string) {
      // Labels and links follow their operation within this transaction; references are checked at its end.
      db.exec("PRAGMA defer_foreign_keys = ON");
      for (const link of links) {
        db.prepare(`DELETE FROM ledger_account_transfers WHERE state='rejected' AND ((from_account=? AND from_id=?) OR (to_account=? AND to_id=?))`)
          .run(link.account, link.id, link.account, link.id);
        db.prepare("UPDATE ledger_bank_operations SET account=? WHERE account=? AND id=?").run(target, link.account, link.id);
        if (tableExists(db, "ledger_personal_labels")) {
          db.prepare("UPDATE ledger_personal_labels SET account=? WHERE account=? AND id=?").run(target, link.account, link.id);
        }
        if (tableExists(db, zmOutsideOperationsTable)) {
          db.prepare(`UPDATE ${zmOutsideOperationsTable} SET account=? WHERE account=? AND id=?`).run(target, link.account, link.id);
        }
        putLink({ ...link, account: target, applied: { ...link.applied, account: target } });
      }
    },
    /** The owner's answer to «Требует решения». `null`: the action does not fit the decision. */
    resolve(key: string, action: "link" | "separate" | "dismiss", candidate?: string) {
      return registryTransaction(db, () => {
        const decision = decisions().find(row => row.key === key);
        if (!decision) return false;
        if (decision.kind === "duplicate") {
          const { planned } = decision;
          if (decision.existing) {
            // Statement rows that came after ZenMoney wait apart: the chosen one is the operation, the rest go in.
            const waiting = decision.candidates.filter(id => db.prepare(`SELECT 1 FROM ${zmPendingTable} WHERE account=? AND id=?`)
              .get(planned.account, id));
            if (action === "link") {
              if (!candidate || !waiting.includes(candidate) || !operation.get(planned.account, planned.id)) return null;
              db.prepare(`INSERT INTO ${zmTwinsTable} (account, statement_id, id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`)
                .run(planned.account, candidate, planned.id);
              db.prepare(`DELETE FROM ${zmPendingTable} WHERE account=? AND id=?`).run(planned.account, candidate);
            } else if (action !== "separate") return null;
            dropDecision(key);
            const others = new Set(decisions().flatMap(row => row.kind === "duplicate" && row.existing ? row.candidates : []));
            for (const id of waiting) {
              if (id === candidate || others.has(id)) continue;
              const row = db.prepare(`SELECT * FROM ${zmPendingTable} WHERE account=? AND id=?`).get(planned.account, id);
              if (!row) continue;
              if (!operation.get(planned.account, id)) {
                db.prepare("INSERT INTO ledger_bank_operations VALUES (?, ?, ?, ?, ?, ?)")
                  .run(planned.account, id, String(row.date), String(row.minor), String(row.currency), String(row.description));
              }
              db.prepare(`DELETE FROM ${zmPendingTable} WHERE account=? AND id=?`).run(planned.account, id);
            }
            return true;
          }
          if (action === "link") {
            if (!candidate || !decision.candidates.includes(candidate) || !statementRows(planned.account).some(row => row.id === candidate)) return null;
            putLink({ key, account: planned.account, id: candidate, origin: "statement", state: "active", applied: planned });
          } else if (action === "separate") {
            if (operation.get(planned.account, planned.id)) return null;
            insert(planned);
            putLink({ key, account: planned.account, id: planned.id, origin: "zenmoney", state: "active", applied: planned });
          } else return null;
        } else if (decision.kind === "changed") {
          if (action !== "dismiss") return null;
          const link = links().find(row => row.key === key);
          if (link) putLink({ ...link, applied: decision.planned });
        } else if (decision.kind === "problem") {
          // «В выписке нет»: «создать» takes the operation over as ZenMoney has it.
          if (decision.reason === missingReason && action === "separate") {
            const planned = plannedOf(key);
            if (!planned || operation.get(planned.account, planned.id)) return null;
            insert(planned);
            putLink({ key, account: planned.account, id: planned.id, origin: "zenmoney", state: "active", applied: planned });
            dropDecision(key);
            return true;
          }
          if (action !== "dismiss") return null;
          const { key: _, ...body } = decision;
          putDecision(key, { ...body, dismissed: true });
          return true;
        } else if (action !== "dismiss") return null;
        dropDecision(key);
        return true;
      });
    },
  };
}

export type ZenmoneyLedger = ReturnType<typeof openZenmoneyLedger>;
