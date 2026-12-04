// The owner's cash wallets in the Ledger database: ATM suggestions become transfers with a wallet, a count of the
// balance becomes the wallet's operations, labelled by the owner's split.
import { AccountError, accountTitle, type AccountView } from "../../../core/accounts/model.ts";
import {
  CashError, cashAllocation, cashCount, cashRef, cashSuggestions, type CashAllocation, type CashLine, type CashSuggestion,
} from "../../../core/accounts/cash.ts";
import type { CashCountRecord } from "../../../core/accounts/cash-contract.ts";
import type { Category } from "../../../core/personal/categories.ts";
import type { PersonalOperation } from "../../../core/personal/contract.ts";
import { regionOf, type Region } from "../../../core/personal/summary.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { personalLabelsTable } from "../personal/schema.ts";
import { registryTransaction } from "../registry/migration.ts";
import { cashCountsTable, cashDismissedTable, cashTablesDdl, countBody, type CountBody } from "./cash-schema.ts";
import { accountTransfersTable } from "./schema.ts";
import type { AccountStore } from "./store.ts";

type Actor = { id: string };
type Key = { account: string; id: string };
export type CashDeps = {
  db: ImportDatabase; accounts: AccountStore;
  personal: { all(): Promise<PersonalOperation[]>; categories(): { categories: Category[] } };
};

const dayText = (date: string) => date.split("-").reverse().join(".");
const mirrorId = (key: Key) => `cash:${sha256(JSON.stringify([key.account, key.id])).slice(0, 24)}`;

export function openCash({ db, accounts, personal }: CashDeps) {
  db.exec(cashTablesDdl);

  const isOpen = (view: AccountView) => !view.archived && !view.closedOn;
  const wallets = () => accounts.views().filter(view => view.kind === "cash" && isOpen(view));

  function wallet(id: string) {
    const view = accounts.views().find(row => row.id === id);
    if (!view || view.kind !== "cash") throw new AccountError("not_found", "Кошелёк наличных не найден.");
    if (!isOpen(view)) throw new AccountError("conflict", "Кошелёк закрыт.");
    return view;
  }

  function counts(id: string) {
    return db.prepare(`SELECT on_date, minor, body, at FROM ${cashCountsTable} WHERE wallet=? ORDER BY on_date`).all(id)
      .map(row => ({ on: String(row.on_date), minor: String(row.minor), body: countBody.parse(JSON.parse(String(row.body))), at: String(row.at) }));
  }

  const record = (id: string, row: ReturnType<typeof counts>[number]): CashCountRecord => {
    const { token, lines, explanation, operations, currency, previous, opening, inMinor, outMinor, spentMinor } = row.body;
    return { wallet: id, on: row.on, minor: row.minor, currency, previous, opening, inMinor, outMinor, spentMinor, token, lines, explanation,
      operations, at: row.at };
  };

  /** ATM operations waiting for the owner, over the labelled operations (a confirmed transfer is labelled `transfer`). */
  function suggestionsOf(rows: readonly PersonalOperation[]): (CashSuggestion & { accountTitle: string })[] {
    const own = wallets();
    const cashAccounts = new Set(accounts.views().filter(view => view.kind === "cash").map(view => view.id));
    const dismissed = new Set(db.prepare(`SELECT account, id FROM ${cashDismissedTable}`).all().map(row => cashRef(String(row.account), String(row.id))));
    const titles = new Map<string, string>();
    const candidates = rows.filter(row => !cashAccounts.has(row.account)).map(row => {
      titles.set(cashRef(row.account, row.id), row.accountTitle);
      return { account: row.account, id: row.id, date: row.date, minor: row.minor, currency: row.currency, description: row.description,
        region: row.region, category: row.category };
    });
    const taken = new Set(rows.filter(row => row.sphere === "transfer").map(row => cashRef(row.account, row.id)));
    return cashSuggestions(candidates, own.map(view => ({ id: view.id, region: regionOf(view.country), currency: view.currencies[0] })), taken, dismissed)
      .map(row => ({ ...row, accountTitle: titles.get(cashRef(row.operation.account, row.operation.id)) ?? row.operation.account }));
  }

  const viewOf = (row: ReturnType<typeof suggestionsOf>[number]) => {
    const { accountTitle: title, operation, ...rest } = row;
    const { region: _, category: __, ...plain } = operation;
    return { ...rest, operation: { ...plain, accountTitle: title } };
  };

  function previewOf(id: string, on: string, minor: string, rows: readonly PersonalOperation[]) {
    const view = wallet(id);
    const all = counts(id);
    if (all.some(row => row.on === on)) throw new AccountError("conflict", `Сверка на ${dayText(on)} уже есть.`);
    const last = all.at(-1);
    const previous = last ? { on: last.on, minor: last.minor } : null;
    const movements = db.prepare(`SELECT date, minor FROM ledger_bank_operations WHERE account=? AND id NOT LIKE 'count:%'`).all(id)
      .map(row => ({ date: String(row.date), minor: String(row.minor) }));
    let counted;
    try {
      counted = cashCount({ previous, on, minor, movements });
    } catch (error) {
      if (error instanceof CashError) throw new AccountError(error.code, error.message);
      throw error;
    }
    const pending = previous ? suggestionsOf(rows).filter(row => row.wallet === id && row.operation.date > previous.on && row.operation.date <= on).length : 0;
    const token = sha256(JSON.stringify(["cash-count-v1", id, on, minor, previous, counted.inMinor, counted.outMinor]));
    return { wallet: id, on, minor, currency: view.currencies[0], previous, ...counted, pending, token };
  }

  function allocate(spentMinor: string, lines: readonly CashLine[], explanation: string | undefined): CashAllocation {
    try {
      return cashAllocation({ spentMinor, lines, explanation, categories: personal.categories().categories });
    } catch (error) {
      if (error instanceof CashError) throw new AccountError(error.code, error.message);
      throw error;
    }
  }

  return {
    wallets,
    /** The region's open wallets with their last count. */
    walletLines(region: Region) {
      return wallets().filter(view => regionOf(view.country) === region).map(view => {
        const last = counts(view.id).at(-1);
        return { id: view.id, title: accountTitle(view), currency: view.currencies[0], minor: last?.minor ?? null, on: last?.on ?? null };
      });
    },
    suggestionsOf,
    suggestionView: viewOf,
    async suggestions() {
      return { suggestions: suggestionsOf(await personal.all()).map(viewOf) };
    },

    /** The operation becomes a transfer with the wallet: a mirrored wallet operation and a confirmed pair. A repeat returns it. */
    async confirm(actor: Actor, operation: Key, walletId: string) {
      const rows = await personal.all();
      return registryTransaction(db, () => {
        const view = wallet(walletId);
        const mirror = { account: walletId, id: mirrorId(operation) };
        const pair = db.prepare(`SELECT from_account, from_id, to_account, to_id FROM ${accountTransfersTable}
          WHERE state='confirmed' AND ((from_account=? AND from_id=? AND to_account=? AND to_id=?) OR (from_account=? AND from_id=? AND to_account=? AND to_id=?))`)
          .get(operation.account, operation.id, mirror.account, mirror.id, mirror.account, mirror.id, operation.account, operation.id);
        if (pair) {
          return { from: { account: String(pair.from_account), id: String(pair.from_id) }, to: { account: String(pair.to_account), id: String(pair.to_id) },
            created: false };
        }
        const found = suggestionsOf(rows).find(row => row.operation.account === operation.account && row.operation.id === operation.id);
        if (!found) throw new AccountError("conflict", "Операция больше не предлагается как наличные.");
        if (found.wallet !== view.id) throw new AccountError("invalid", "Кошелёк другого региона или валюты.");
        const source = found.operation;
        const withdrawal = found.kind === "withdrawal";
        const amount = source.minor.startsWith("-") ? source.minor.slice(1) : source.minor;
        db.prepare("INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, ?, ?, ?, ?, ?)")
          .run(mirror.account, mirror.id, source.date, withdrawal ? amount : `-${amount}`, source.currency,
            `Наличные: ${withdrawal ? "снятие" : "внесение"} · ${source.description}`.slice(0, 4096));
        const [from, to] = withdrawal ? [operation, mirror] : [mirror, operation];
        db.prepare(`INSERT INTO ${accountTransfersTable} VALUES (?, ?, ?, ?, 'confirmed', 1, ?, ?)`)
          .run(from.account, from.id, to.account, to.id, actor.id, new Date().toISOString());
        return { from, to, created: true };
      });
    },

    dismiss(actor: Actor, operation: Key) {
      return registryTransaction(db, () => {
        if (!db.prepare("SELECT 1 FROM ledger_bank_operations WHERE account=? AND id=?").get(operation.account, operation.id)) {
          throw new AccountError("not_found", "Операция счёта владельца не найдена.");
        }
        const result = db.prepare(`INSERT INTO ${cashDismissedTable} (account, id, author, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`)
          .run(operation.account, operation.id, actor.id, new Date().toISOString());
        return { changed: Number((result as { changes: number | bigint }).changes) > 0 };
      });
    },

    async preview(id: string, on: string, minor: string) {
      return previewOf(id, on, minor, await personal.all());
    },

    /** The count, its operations, their labels and the wallet's balance in one transaction; a repeat returns the first. */
    async apply(actor: Actor, input: { wallet: string; on: string; minor: string; confirmation: string; lines: CashLine[]; explanation?: string }) {
      const rows = await personal.all();
      return registryTransaction(db, () => {
        const stored = counts(input.wallet).find(row => row.on === input.on);
        if (stored) {
          if (stored.body.token === input.confirmation) return record(input.wallet, stored);
          throw new AccountError("conflict", `Сверка на ${dayText(input.on)} уже есть.`);
        }
        const preview = previewOf(input.wallet, input.on, input.minor, rows);
        if (preview.token !== input.confirmation) throw new AccountError("conflict", "Предпросмотр сверки устарел: посмотрите его снова.");
        const allocation = allocate(preview.spentMinor, input.lines, input.explanation);
        const names = new Map(personal.categories().categories.map(row => [row.id, row.name]));
        const at = new Date().toISOString();
        const addOperation = db.prepare("INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, ?, ?, ?, ?, ?)");
        const addLabel = db.prepare(`INSERT INTO ${personalLabelsTable} (account, id, rule, owner, at) VALUES (?, ?, NULL, ?, ?)`);
        let written = 0;
        if (allocation.kind === "spent") {
          allocation.lines.forEach((line, index) => {
            const id = `count:${input.on}:${index + 1}`;
            addOperation.run(input.wallet, id, input.on, `-${line.minor}`, preview.currency,
              `Наличные · сверка ${dayText(input.on)} · ${line.category ? names.get(line.category) ?? line.category : "Без категории"}`);
            addLabel.run(input.wallet, id, JSON.stringify({ category: line.category }), at);
            written++;
          });
        } else if (allocation.kind === "received") {
          const id = `count:${input.on}:1`;
          addOperation.run(input.wallet, id, input.on, allocation.minor, preview.currency,
            `Наличные · поступление · ${allocation.explanation}`);
          addLabel.run(input.wallet, id, JSON.stringify({ category: "income-other" }), at);
          written++;
        }
        const body: CountBody = {
          currency: preview.currency, previous: preview.previous, opening: preview.opening, inMinor: preview.inMinor, outMinor: preview.outMinor,
          spentMinor: preview.spentMinor, token: preview.token, lines: allocation.kind === "spent" ? allocation.lines : [],
          explanation: allocation.kind === "received" ? allocation.explanation : null, operations: written,
        };
        db.prepare(`INSERT INTO ${cashCountsTable} (wallet, on_date, minor, body, author, at) VALUES (?, ?, ?, ?, ?, ?)`)
          .run(input.wallet, input.on, input.minor, JSON.stringify(countBody.parse(body)), actor.id, at);
        accounts.recordBalances(input.wallet, [{ currency: preview.currency, product: "cash", on: input.on, minor: input.minor }]);
        return record(input.wallet, counts(input.wallet).find(row => row.on === input.on)!);
      });
    },

    counts: (id: string) => {
      wallet(id);
      return { counts: counts(id).map(row => record(id, row)) };
    },
  };
}

export type Cash = ReturnType<typeof openCash>;
