// Transfers between the owner's accounts: suggested pairs, and the owner's confirmed or rejected decisions.
import { AccountError } from "../../../core/accounts/model.ts";
import { settlementLinkedKeys } from "../settlements/linked.ts";
import { legacyStandingSql } from "../settlements/legacy.ts";
import { operationRef, pairRef, suggestTransfers, type TransferSuggestion } from "../../../core/accounts/transfers.ts";
import type { BankOperation, OperationKey } from "../../../core/reconciliation/csv.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { accountTransfersTable, ownerAccountsTable } from "./schema.ts";
import { dayState } from "../../../core/periods/gate.ts";
import { stateSources } from "../periods/state-sources.ts";

/**
 * The author of a transfer the ZenMoney sync confirmed (small slice 16, the owner's decision of 09.12.2026): the stored row
 * is the one a confirmation by hand writes, its author tells it apart (a base of an earlier build reads it unchanged).
 */
export const zenmoneyAuthor = "zenmoney:auto";

type Decision = { from: OperationKey; to: OperationKey; state: "confirmed" | "rejected"; manual: boolean; at: string; automatic?: true };

const operationOf = (row: Record<string, unknown>): BankOperation => ({
  account: String(row.account), id: String(row.id), date: String(row.date), minor: String(row.minor),
  currency: String(row.currency), description: String(row.description),
});
const same = (a: OperationKey, b: OperationKey) => a.account === b.account && a.id === b.id;

/** `proposed`: pairs another source already knows are one transfer (both sides of a ZenMoney transfer), in any currency. */
export function openTransfers(db: ImportDatabase, proposed: () => { from: OperationKey; to: OperationKey }[] = () => []) {
  // Operations of owner accounts not yet explained otherwise: not an invoice payment, not accounted, not payroll. A cash
  // wallet's operations are linked only through its own ATM suggestions: its spread spending would pair with anything.
  const open = db.prepare(`SELECT o.* FROM ledger_bank_operations o JOIN ${ownerAccountsTable} a ON a.id=o.account
    WHERE json_extract(a.body, '$.kind')<>'cash' AND NOT EXISTS (SELECT 1 FROM ledger_bank_payments p WHERE p.account=o.account AND p.id=o.id AND ${legacyStandingSql(db, "p")})
      AND NOT EXISTS (SELECT 1 FROM ledger_bank_non_invoice n WHERE n.account=o.account AND n.id=o.id)
      AND NOT EXISTS (SELECT 1 FROM ledger_payroll_marks m WHERE m.account=o.account AND m.id=o.id)
    ORDER BY o.date, o.account, o.id`);
  const operation = db.prepare(`SELECT o.* FROM ledger_bank_operations o JOIN ${ownerAccountsTable} a ON a.id=o.account
    WHERE o.account=? AND o.id=?`);

  function decided(): Decision[] {
    return db.prepare(`SELECT * FROM ${accountTransfersTable} ORDER BY at, from_account, from_id`).all().map(row => ({
      from: { account: String(row.from_account), id: String(row.from_id) },
      to: { account: String(row.to_account), id: String(row.to_id) },
      state: row.state as Decision["state"], manual: row.manual === 1, at: String(row.at),
      ...row.author === zenmoneyAuthor ? { automatic: true as const } : {},
    }));
  }

  function suggested(): TransferSuggestion[] {
    const all = decided();
    const taken = new Set(all.filter(row => row.state === "confirmed").flatMap(row => [operationRef(row.from), operationRef(row.to)]));
    const rejected = new Set(all.filter(row => row.state === "rejected").map(row => pairRef(row.from, row.to)));
    const linked = settlementLinkedKeys(db);
    const operations = open.all().map(operationOf).filter(row => !linked.has(`${row.account}\u0000${row.id}`));
    const byRef = new Map(operations.map(row => [operationRef(row), row]));
    const known: TransferSuggestion[] = [];
    for (const { from, to } of proposed()) {
      const debit = byRef.get(operationRef(from));
      const credit = byRef.get(operationRef(to));
      if (!debit || !credit || taken.has(operationRef(from)) || taken.has(operationRef(to)) || rejected.has(pairRef(from, to))) continue;
      taken.add(operationRef(from));
      taken.add(operationRef(to));
      known.push({ from, to, minor: (-BigInt(debit.minor)).toString(), currency: debit.currency, fromDate: debit.date, toDate: credit.date });
    }
    return [...known, ...suggestTransfers(operations, taken, rejected)];
  }

  function decide(author: string, from: OperationKey, to: OperationKey, state: Decision["state"], manual: boolean): Decision {
    return registryTransaction(db, () => decideIn(author, from, to, state, manual));
  }

  /** One decision inside the caller's transaction. */
  function decideIn(author: string, from: OperationKey, to: OperationKey, state: Decision["state"], manual: boolean): Decision {
    {
      // A repeated decision (e.g. after a lost answer) returns the one already stored.
      const prior = decided().find(row => same(row.from, from) && same(row.to, to) && row.state === state);
      if (prior) return prior;
      if (!manual && !suggested().some(row => same(row.from, from) && same(row.to, to))) {
        throw new AccountError("conflict", "Пара больше не предлагается как перевод.");
      }
      if (manual) {
        const debit = operation.get(from.account, from.id);
        const credit = operation.get(to.account, to.id);
        if (!debit || !credit) throw new AccountError("not_found", "Операция счёта владельца не найдена.");
        if (BigInt(String(debit.minor)) >= 0n || BigInt(String(credit.minor)) <= 0n
          || (from.account === to.account && debit.currency === credit.currency)) {
          throw new AccountError("invalid", "Связь — это списание и поступление: на другой счёт или в другой валюте (обмен).");
        }
        const linked = settlementLinkedKeys(db);
        const free = new Set(open.all().map(operationOf).filter(row => !linked.has(`${row.account}\u0000${row.id}`)).map(operationRef));
        const taken = new Set(decided().filter(row => row.state === "confirmed")
          .flatMap(row => [operationRef(row.from), operationRef(row.to)]));
        if ([from, to].some(key => !free.has(operationRef(key)) || taken.has(operationRef(key)))) {
          throw new AccountError("conflict", "Операция уже сверена или связана.");
        }
      }
      // A link by hand replaces the owner's earlier rejection of the same pair.
      if (manual) {
        db.prepare(`DELETE FROM ${accountTransfersTable} WHERE from_account=? AND from_id=? AND to_account=? AND to_id=?
          AND state='rejected'`).run(from.account, from.id, to.account, to.id);
      }
      const at = new Date().toISOString();
      db.prepare(`INSERT INTO ${accountTransfersTable} VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(from.account, from.id, to.account, to.id, state, manual ? 1 : 0, author, at);
      return { from, to, state, manual, at };
    }
  }

  /**
   * Accounts of the activity: purpose «business», an autónomo settlement account, an account of a business card. A confirmed
   * transfer reaches what a period freezes only through them (the reconciliation queue and the quarter's package of a
   * settlement account); on personal accounts it changes the personal labels only — no 303, 130, book, IRPF or snapshot.
   */
  function activityAccounts() {
    const ids = new Set(db.prepare(`SELECT id FROM ${ownerAccountsTable} WHERE json_extract(body, '$.purpose')='business'`).all()
      .map(row => String(row.id)));
    if (db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_registry_records'").get()) {
      for (const row of db.prepare(`SELECT json_extract(body, '$.accountId') AS id FROM ledger_registry_records
        WHERE kind='settlement' AND json_extract(body, '$.contour')='autonomo'`).all()) ids.add(String(row.id));
      for (const row of db.prepare(`SELECT json_extract(link.value, '$.id') AS id FROM ledger_registry_records record,
        json_each(record.body, '$.card.accounts') link WHERE record.kind='business'`).all()) ids.add(String(row.id));
    }
    return ids;
  }

  /**
   * The pairs a sync confirms: suggested as both sides of one ZenMoney transfer (`proposed`), not rejected (a rejected pair
   * is never suggested), sides of one currency with the same sum (another currency — an exchange — as one by one). A
   * closed or filed period (a quarter, a closed year) holds a pair only when a side is an account of the activity (probe 1
   * of the coordinator: personal rouble transfers in quarters whose 303 and 130 are filed). Pairs suggested on other
   * grounds stay for the owner.
   */
  function automatic(): TransferSuggestion[] {
    const known = new Set(proposed().map(pair => pairRef(pair.from, pair.to)));
    if (!known.size) return [];
    const sources = stateSources(db);
    const activity = activityAccounts();
    return suggested().filter(pair => {
      if (!known.has(pairRef(pair.from, pair.to))) return false;
      const debit = operation.get(pair.from.account, pair.from.id);
      const credit = operation.get(pair.to.account, pair.to.id);
      if (!debit || !credit) return false;
      if (debit.currency === credit.currency && BigInt(String(debit.minor)) !== -BigInt(String(credit.minor))) return false;
      if (!activity.has(pair.from.account) && !activity.has(pair.to.account)) return true;
      return dayState(sources, String(debit.date)) === "open" && dayState(sources, String(credit.date)) === "open";
    });
  }

  return {
    suggested,
    decided,
    /**
     * Confirms what `automatic` names, each by the owner's own path (`decideIn`), all in one transaction: all or none
     * (review of small slice 16). The count confirmed; a failure throws with nothing written.
     */
    confirmZenmoney(): number {
      return registryTransaction(db, () => {
        let count = 0;
        for (const pair of automatic()) {
          decideIn(zenmoneyAuthor, pair.from, pair.to, "confirmed", false);
          count += 1;
        }
        return count;
      });
    },
    confirm: (author: string, from: OperationKey, to: OperationKey, manual = false) => decide(author, from, to, "confirmed", manual),
    reject: (author: string, from: OperationKey, to: OperationKey) => decide(author, from, to, "rejected", false),
  };
}
