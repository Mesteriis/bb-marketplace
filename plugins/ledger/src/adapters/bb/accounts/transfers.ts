// Transfers between the owner's accounts: suggested pairs, and the owner's confirmed or rejected decisions.
import { AccountError } from "../../../core/accounts/model.ts";
import { exchangeHold } from "../../../core/accounts/transfer-hold.ts";
import { settlementLinkedKeys } from "../settlements/linked.ts";
import { legacyStandingSql } from "../settlements/legacy.ts";
import { operationRef, pairRef, suggestTransfers, type TransferSuggestion } from "../../../core/accounts/transfers.ts";
import type { BankOperation, OperationKey } from "../../../core/reconciliation/csv.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { accountTransfersTable, ownerAccountsTable } from "./schema.ts";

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

  /**
   * Pairs the owner returned to the proposals (review of small slice 16, item 4). Stored as a rejection by hand — a form
   * an earlier build reads (it shows the pair rejected); a rejection of the owner's own is never by hand. Proposed again,
   * never confirmed by the sync; the owner's next decision replaces it.
   */
  function returned(): Set<string> {
    return new Set(db.prepare(`SELECT * FROM ${accountTransfersTable} WHERE state='rejected' AND manual=1`).all()
      .map(row => pairRef({ account: String(row.from_account), id: String(row.from_id) }, { account: String(row.to_account), id: String(row.to_id) })));
  }

  function decided(): Decision[] {
    return db.prepare(`SELECT * FROM ${accountTransfersTable} WHERE NOT (state='rejected' AND manual=1)
      ORDER BY at, from_account, from_id`).all().map(row => ({
      from: { account: String(row.from_account), id: String(row.from_id) },
      to: { account: String(row.to_account), id: String(row.to_id) },
      state: row.state as Decision["state"], manual: row.manual === 1, at: String(row.at),
      ...row.author === zenmoneyAuthor ? { automatic: true as const } : {},
    }));
  }

  const exchangeDealKeys = () => db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_exchange_deal_operations'").get()
    ? db.prepare("SELECT account, id FROM ledger_exchange_deal_operations").all().map(row => operationRef({ account: String(row.account), id: String(row.id) }))
    : [];

  function suggested(): TransferSuggestion[] {
    const all = decided();
    const taken = new Set(all.filter(row => row.state === "confirmed").flatMap(row => [operationRef(row.from), operationRef(row.to)]));
    // The sides of an exchange deal (small slice 18) are the deal's: never suggested as a transfer, so the sync never
    // confirms one (a ZenMoney transfer RU → ES taken into a deal stops being proposed).
    for (const key of exchangeDealKeys()) taken.add(key);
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
        const dealt = new Set(exchangeDealKeys());
        if ([from, to].some(key => dealt.has(operationRef(key)))) throw new AccountError("conflict", "Операция в сделке обмена: сначала отмените сделку.");
      }
      // A link by hand replaces the owner's earlier rejection of the same pair; any decision replaces a return.
      db.prepare(`DELETE FROM ${accountTransfersTable} WHERE from_account=? AND from_id=? AND to_account=? AND to_id=?
        AND state='rejected' AND (manual=1 OR ?)`).run(from.account, from.id, to.account, to.id, manual ? 1 : 0);
      const at = new Date().toISOString();
      db.prepare(`INSERT INTO ${accountTransfersTable} VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(from.account, from.id, to.account, to.id, state, manual ? 1 : 0, author, at);
      return { from, to, state, manual, at };
    }
  }

  /**
   * The pairs a sync confirms: suggested as both sides of one ZenMoney transfer (`proposed`), not rejected (a rejected pair
   * is never suggested), sides of one currency with the same sum (another currency — an exchange — as one by one). No
   * period holds one (review of small slice 16, item 3): a confirmed transfer changes the personal labels, the
   * reconciliation queue and a package issued later — no answer a closed or filed period freezes (303, 130, the books,
   * IRPF, «Периоды», a close's snapshot), for personal accounts and the account of the activity alike. Pairs suggested on
   * other grounds stay for the owner.
   */
  /**
   * Why the sync leaves a suggested pair of one ZenMoney transfer to the owner, when the database alone tells it (the
   * account card says it, review 2 of small slice 16); `null` — it confirms it unless a side is «обмен» by the labels.
   */
  function heldBy(): (pair: TransferSuggestion) => string | null {
    const back = returned();
    const countries = new Map(db.prepare(`SELECT id, json_extract(body, '$.country') AS country FROM ${ownerAccountsTable}`).all()
      .map(row => [String(row.id), typeof row.country === "string" && row.country ? row.country : undefined]));
    return pair => {
      if (back.has(pairRef(pair.from, pair.to))) return "Возвращена владельцем: синхронизация её не подтвердит.";
      const debit = operation.get(pair.from.account, pair.from.id);
      const credit = operation.get(pair.to.account, pair.to.id);
      if (!debit || !credit) return "Операция не найдена.";
      // Small slice 16.1: two currencies on accounts of two countries («рубли ушли, евро пришли») — an exchange; 16.2: or
      // on an account that names no country.
      const exchange = exchangeHold({ currency: String(debit.currency), country: countries.get(pair.from.account) },
        { currency: String(credit.currency), country: countries.get(pair.to.account) });
      if (exchange) return exchange;
      if (debit.currency === credit.currency && BigInt(String(debit.minor)) !== -BigInt(String(credit.minor))) {
        return "Суммы сторон разошлись — проверьте и решите сами.";
      }
      return null;
    };
  }

  function automatic(exchange: (key: OperationKey) => boolean = () => false): TransferSuggestion[] {
    const known = new Set(proposed().map(pair => pairRef(pair.from, pair.to)));
    if (!known.size) return [];
    const held = heldBy();
    // Small slice 16.1: a side the owner's labels make «обмен» (the owner, a rule, a deal) — the owner's to decide.
    return suggested().filter(pair => known.has(pairRef(pair.from, pair.to)) && held(pair) === null
      && !exchange(pair.from) && !exchange(pair.to));
  }

  return {
    suggested,
    /**
     * Suggested pairs with the reason the sync leaves one of one ZenMoney transfer. `exchange` — the sides «обмен» by the
     * owner's labels (16.2, item 3): asked only when a pair the database alone does not hold is there, so a card without
     * such a pair never counts the spheres.
     */
    async suggestedWithReasons(exchange?: () => Promise<(key: OperationKey) => boolean>): Promise<TransferSuggestion[]> {
      const known = new Set(proposed().map(pair => pairRef(pair.from, pair.to)));
      const held = heldBy();
      const back = returned();
      const rows = suggested().map(pair => ({ pair, reason: known.has(pairRef(pair.from, pair.to)) ? held(pair) : null }));
      const open = rows.some(row => known.has(pairRef(row.pair.from, row.pair.to)) && row.reason === null);
      const labelled = open && exchange ? await exchange() : null;
      return rows.map(({ pair, reason }) => {
        const why = reason ?? (labelled && known.has(pairRef(pair.from, pair.to)) && (labelled(pair.from) || labelled(pair.to))
          ? "Размечена как обмен — решите сами." : null);
        return { ...pair, ...why ? { held: why } : {}, ...back.has(pairRef(pair.from, pair.to)) ? { returned: true as const } : {} };
      });
    },
    /** A pair of one ZenMoney transfer the sync would confirm, before the owner's labels are asked (16.2, item 5). */
    pendingZenmoney: () => automatic().length > 0,
    decided,
    /**
     * Confirms what `automatic` names, each by the owner's own path (`decideIn`), all in one transaction: all or none
     * (review of small slice 16). The count confirmed; a failure throws with nothing written.
     */
    confirmZenmoney(exchange?: (key: OperationKey) => boolean): number {
      return registryTransaction(db, () => {
        let count = 0;
        for (const pair of automatic(exchange)) {
          decideIn(zenmoneyAuthor, pair.from, pair.to, "confirmed", false);
          count += 1;
        }
        return count;
      });
    },
    confirm: (author: string, from: OperationKey, to: OperationKey, manual = false) => decide(author, from, to, "confirmed", manual),
    reject: (author: string, from: OperationKey, to: OperationKey) => decide(author, from, to, "rejected", false),
    /** «Разбор»: the proposed pairs with both operations' days and descriptions, in the order they are proposed. */
    async queue(exchange?: () => Promise<(key: OperationKey) => boolean>) {
      const side = (key: OperationKey) => {
        const row = operation.get(key.account, key.id);
        return { account: key.account, id: key.id, date: String(row?.date ?? ""), description: String(row?.description ?? "") };
      };
      return (await this.suggestedWithReasons(exchange)).map(pair => ({ from: side(pair.from), to: side(pair.to), minor: pair.minor,
        currency: pair.currency, ...pair.held ? { held: pair.held } : {}, ...pair.returned ? { returned: true as const } : {} }));
    },
    /**
     * A decision of «Разбор» taken back exactly: the owner's confirmation or refusal of a proposed pair goes, and the
     * pair is a plain proposal again — as it was before the decision, for the owner and for the ZenMoney sync alike.
     * Not for a link by hand, a pair returned to the proposals (both stored by hand) or the sync's own confirmation.
     */
    withdrawDecision(author: string, from: OperationKey, to: OperationKey, returned = false) {
      return registryTransaction(db, () => {
        const found = db.prepare(`DELETE FROM ${accountTransfersTable} WHERE from_account=? AND from_id=? AND to_account=? AND to_id=?
          AND manual=0 AND author<>?`).run(from.account, from.id, to.account, to.id, zenmoneyAuthor) as { changes?: number | bigint };
        if (!Number(found.changes ?? 0)) throw new AccountError("conflict", "Решения по этой паре нет: возвращать нечего.");
        // The decision had replaced the owner's return (`decideIn`): the pair is returned again, as «Вернуть в
        // предложенные» stores it, so the sync still leaves it to the owner.
        if (returned) db.prepare(`INSERT INTO ${accountTransfersTable} VALUES (?, ?, ?, ?, 'rejected', 1, ?, ?)`)
          .run(from.account, from.id, to.account, to.id, author, new Date().toISOString());
        return { withdrawn: true as const };
      });
    },
    /** «Вернуть в предложенные»: a confirmed transfer of any author goes back to the proposals, the sync leaves it there. */
    returnToProposed(author: string, from: OperationKey, to: OperationKey) {
      return registryTransaction(db, () => {
        const found = db.prepare(`DELETE FROM ${accountTransfersTable} WHERE from_account=? AND from_id=? AND to_account=? AND to_id=?
          AND state='confirmed'`).run(from.account, from.id, to.account, to.id) as { changes?: number | bigint };
        if (!Number(found.changes ?? 0)) throw new AccountError("conflict", "Перевод не подтверждён: возвращать нечего.");
        db.prepare(`INSERT INTO ${accountTransfersTable} VALUES (?, ?, ?, ?, 'rejected', 1, ?, ?)`)
          .run(from.account, from.id, to.account, to.id, author, new Date().toISOString());
        return { returned: true as const };
      });
    },
  };
}

/**
 * The sync's confirmation (small slices 16.1–16.2): the spheres of the operations are counted only when a pair is there to
 * confirm — a sync without one asks nothing of «Личные финансы».
 */
export async function confirmByLabels(transfers: { pendingZenmoney(): boolean; confirmZenmoney(exchange: (key: OperationKey) => boolean): number },
  exchangeSides: () => Promise<ReadonlySet<string>>): Promise<number> {
  if (!transfers.pendingZenmoney()) return 0;
  const exchange = await exchangeSides();
  return transfers.confirmZenmoney(key => exchange.has(`${key.account}\u0000${key.id}`));
}
