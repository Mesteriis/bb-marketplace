// The owner's cash wallets in the Ledger database: ATM suggestions become transfers with a wallet, a count of the
// balance becomes the wallet's operations, labelled by the owner's split.
import { AccountError, accountTitle, type AccountView } from "../../../core/accounts/model.ts";
import {
  CashError, cashAllocation, cashCount, cashKind, cashRef, cashShortage, cashSuggestions, type CashAllocation, type CashLine, type CashSuggestion,
} from "../../../core/accounts/cash.ts";
import type { CashCountRecord } from "../../../core/accounts/cash-contract.ts";
import type { Category } from "../../../core/personal/categories.ts";
import type { PersonalOperation } from "../../../core/personal/contract.ts";
import { regionOf, type Region } from "../../../core/personal/summary.ts";
import { budgetCurrency } from "../../../core/budget/flows.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { keepFirstLabels } from "../personal/first-labels.ts";
import { personalLabelsTable } from "../personal/schema.ts";
import { openPersonalStore } from "../personal/store.ts";
import { registryTransaction } from "../registry/migration.ts";
import { cashCountVersionsTable, cashCountsTable, cashDismissedTable, cashTablesDdl, countBody, type CountBody } from "./cash-schema.ts";
import { accountBalancesTable, accountTransfersTable } from "./schema.ts";
import type { AccountStore } from "./store.ts";

type Actor = { id: string };
type Key = { account: string; id: string };
export type CashDeps = {
  db: ImportDatabase; accounts: Pick<AccountStore, "views" | "walletFor" | "recordBalances">;
  personal: { all(): Promise<PersonalOperation[]>; categories(): { categories: Category[] } };
};

const dayText = (date: string) => date.split("-").reverse().join(".");
const mirrorId = (key: Key) => `cash:${sha256(JSON.stringify([key.account, key.id])).slice(0, 24)}`;

export function openCash({ db, accounts, personal }: CashDeps) {
  const labels = openPersonalStore(db);
  /**
   * A write of the wallet's operations, in one transaction: the operations it brought keep their first labels in it, as an
   * import's do (small slice 12) — no read keeps them later.
   */
  function writeCash<T>(write: () => T): T {
    return registryTransaction(db, () => {
      const result = write();
      keepFirstLabels(labels);
      return result;
    });
  }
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
    const { token, lines, explanation, operations, currency, previous, opening, inMinor, outMinor, spentMinor, version, stale } = row.body;
    return { wallet: id, on: row.on, minor: row.minor, currency, previous, opening, inMinor, outMinor, spentMinor, token, lines, explanation,
      operations, at: row.at, version: version ?? 1, stale: Boolean(stale) };
  };

  /**
   * A movement dated inside counted time: refused unless the owner asks to count again; then only the last count may be
   * concerned, and it is marked stale until counted again.
   */
  function guard(walletId: string, date: string, recount: boolean | undefined) {
    const all = counts(walletId);
    const last = all.at(-1);
    if (!last || date > last.on) return;
    const first = all.find(row => row.on >= date)!;
    if (!recount) {
      throw new AccountError("conflict", `Операция ${dayText(date)} — в уже сверенном периоде (сверка ${dayText(last.on)}): подтвердите с пересчётом сверки.`);
    }
    if (first.on !== last.on || (all.length > 1 && date <= all[all.length - 2].on)) {
      throw new AccountError("conflict", `Операция ${dayText(date)} — до сверки ${dayText(first.on)}: пересчитать можно только последнюю сверку; отметьте её «Не наличные».`);
    }
    if (last.body.stale) return;
    db.prepare(`UPDATE ${cashCountsTable} SET body=? WHERE wallet=? AND on_date=?`)
      .run(JSON.stringify(countBody.parse({ ...last.body, stale: true })), walletId, last.on);
  }

  /** ATM operations waiting for the owner, over the labelled operations (a confirmed transfer is labelled `transfer`). */
  function suggestionsOf(rows: readonly PersonalOperation[], range: { from?: string; through?: string } = {}): (CashSuggestion & { accountTitle: string })[] {
    const own = wallets();
    const cashAccounts = new Set(accounts.views().filter(view => view.kind === "cash").map(view => view.id));
    const dismissed = new Set(db.prepare(`SELECT account, id FROM ${cashDismissedTable}`).all().map(row => cashRef(String(row.account), String(row.id))));
    const titles = new Map<string, string>();
    // One pass, the cheap test first: only cash-like operations become candidates (a confirmed transfer is not one).
    const candidates: Parameters<typeof cashSuggestions>[0][number][] = [];
    for (const row of rows) {
      if (row.sphere === "transfer" || cashAccounts.has(row.account) || (range.from && row.date < range.from) || (range.through && row.date > range.through)
        || !cashKind(row.description, row.minor, row.category)) continue;
      titles.set(cashRef(row.account, row.id), row.accountTitle);
      candidates.push({ account: row.account, id: row.id, date: row.date, minor: row.minor, currency: row.currency, description: row.description,
        region: row.region, category: row.category });
    }
    return cashSuggestions(candidates, own.map(view => ({ id: view.id, region: regionOf(view.country), currency: view.currencies[0] })), new Set(), dismissed)
      .map(row => ({ ...row, accountTitle: titles.get(cashRef(row.operation.account, row.operation.id)) ?? row.operation.account }));
  }

  const viewOf = (row: ReturnType<typeof suggestionsOf>[number]) => {
    const { accountTitle: title, operation, ...rest } = row;
    const { region: _, category: __, ...plain } = operation;
    return { ...rest, operation: { ...plain, accountTitle: title } };
  };

  /** The wallet's own movements (transfers and sources), not the operations its counts spread. */
  const movementsOf = (id: string) => db.prepare(`SELECT date, minor FROM ledger_bank_operations WHERE account=? AND id NOT LIKE 'count:%'
    AND id NOT LIKE 'spent:%'`).all(id).map(row => ({ date: String(row.date), minor: String(row.minor) }));
  const lastCount = (id: string) => {
    const last = counts(id).at(-1);
    return last ? { on: last.on, minor: last.minor } : null;
  };

  /** Inside the caller's transaction: mirrored wallet operation and confirmed pair; false when already confirmed. */
  function move(actor: Actor, found: CashSuggestion, walletId: string) {
    const source = found.operation;
    const mirror = { account: walletId, id: mirrorId(source) };
    const withdrawal = found.kind === "withdrawal";
    const amount = source.minor.startsWith("-") ? source.minor.slice(1) : source.minor;
    db.prepare("INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, ?, ?, ?, ?, ?)")
      .run(mirror.account, mirror.id, source.date, withdrawal ? amount : `-${amount}`, source.currency,
        `Наличные: ${withdrawal ? "снятие" : "внесение"} · ${source.description}`.slice(0, 4096));
    if (withdrawal) {
      // Withdrawn cash stays spent in its month (as the card debit was) until a count says how much is still in the wallet.
      const spent = `spent:${mirror.id.slice("cash:".length)}`;
      db.prepare("INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, ?, ?, ?, ?, ?)")
        .run(mirror.account, spent, source.date, `-${amount}`, source.currency, `Наличные: потрачено, не разнесено · ${source.description}`.slice(0, 4096));
      db.prepare(`INSERT INTO ${personalLabelsTable} (account, id, rule, owner, at) VALUES (?, ?, NULL, ?, ?)`)
        .run(mirror.account, spent, JSON.stringify({ category: "cash" }), new Date().toISOString());
    }
    const key = { account: source.account, id: source.id };
    const [from, to] = withdrawal ? [key, mirror] : [mirror, key];
    db.prepare(`INSERT INTO ${accountTransfersTable} VALUES (?, ?, ?, ?, 'confirmed', 1, ?, ?)`)
      .run(from.account, from.id, to.account, to.id, actor.id, new Date().toISOString());
    return { from, to };
  }

  function batchOf(rows: readonly PersonalOperation[], input: { region: Region; from?: string; through?: string }) {
    const currency = budgetCurrency[input.region];
    const items = suggestionsOf(rows, input).filter(row => row.region === input.region && row.currency === currency);
    const walletId = wallets().find(view => regionOf(view.country) === input.region && view.currencies[0] === currency)?.id ?? null;
    const sum = (kind: string) => {
      const chosen = items.filter(row => row.kind === kind);
      return { count: chosen.length, minor: chosen.reduce((total, row) => total + BigInt(row.operation.minor.replace(/^-/u, "")), 0n).toString() };
    };
    const added = items.map(row => ({ date: row.operation.date, minor: row.kind === "withdrawal" ? row.operation.minor.replace(/^-/u, "")
      : `-${row.operation.minor}` }));
    const spentNow = items.filter(row => row.kind === "withdrawal").map(row => ({ date: row.operation.date, minor: row.operation.minor }));
    // The shortage reads the cash physically at hand (withdrawals, deposits, sources): «потрачено, не разнесено» is the
    // budget's view of withdrawn money, not money gone from the wallet.
    const shortage = cashShortage(walletId ? lastCount(walletId) : null, [...walletId ? movementsOf(walletId) : [], ...added]);
    // Spending by month: the card debits before, the cash «потрачено, не разнесено» after — the same sums.
    const months = new Map<string, bigint>();
    for (const row of spentNow) months.set(row.date.slice(0, 7), (months.get(row.date.slice(0, 7)) ?? 0n) - BigInt(row.minor));
    const token = sha256(JSON.stringify(["cash-batch-v1", input.region, input.from ?? null, input.through ?? null, walletId,
      items.map(row => [row.operation.account, row.operation.id, row.kind])]));
    return { items, preview: { region: input.region, currency, wallet: walletId, withdrawals: sum("withdrawal"), deposits: sum("deposit"),
      months: [...months].sort(([a], [b]) => a.localeCompare(b)).map(([month, minor]) => ({ month, beforeMinor: minor.toString(), afterMinor: minor.toString() })),
      shortMinor: shortage.shortMinor, shortSince: shortage.since, earliest: items.map(row => row.operation.date).sort()[0] ?? null, token } };
  }

  function previewOf(id: string, on: string, minor: string, rows: readonly PersonalOperation[]) {
    const view = wallet(id);
    const all = counts(id);
    const latest = all.at(-1);
    const recount = Boolean(latest?.body.stale && latest.on === on);
    if (!recount && all.some(row => row.on === on)) throw new AccountError("conflict", `Сверка на ${dayText(on)} уже есть.`);
    if (!recount && latest?.body.stale) throw new AccountError("conflict", `Сначала пересчитайте сверку ${dayText(latest.on)}.`);
    const last = recount ? all.at(-2) : latest;
    const previous = last ? { on: last.on, minor: last.minor } : null;
    const movements = movementsOf(id).filter(row => !previous || row.date > previous.on);
    let counted;
    try {
      counted = cashCount({ previous, on, minor, movements });
    } catch (error) {
      if (error instanceof CashError) throw new AccountError(error.code, error.message);
      throw error;
    }
    // The suggestions of the wallet's region and currency inside the period: the count waits for the owner's word on each.
    const waiting = previous ? suggestionsOf(rows).filter(row => (row.wallet === id || (row.wallet === null && row.region === regionOf(view.country)
      && row.currency === view.currencies[0])) && row.operation.date > previous.on && row.operation.date <= on) : [];
    const version = recount ? (latest!.body.version ?? 1) + 1 : 1;
    const token = sha256(JSON.stringify(["cash-count-v2", id, on, minor, previous, counted.inMinor, counted.outMinor, version]));
    return { wallet: id, on, minor, currency: view.currencies[0], previous, ...counted, pending: waiting.length, token, recount,
      pendingOperations: waiting.map(row => ({ account: row.operation.account, id: row.operation.id, date: row.operation.date,
        minor: row.operation.minor, description: row.operation.description })) };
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
        const shortage = cashShortage(last ? { on: last.on, minor: last.minor } : null, movementsOf(view.id));
        return { id: view.id, title: accountTitle(view), currency: view.currencies[0], minor: last?.minor ?? null, on: last?.on ?? null,
          shortMinor: shortage.shortMinor, shortSince: shortage.since, staleOn: last?.body.stale ? last.on : null };
      });
    },
    suggestionsOf,
    suggestionView: viewOf,
    async suggestions(range: { from?: string; through?: string } = {}) {
      return { suggestions: suggestionsOf(await personal.all(), range).map(viewOf) };
    },

    async previewBatch(input: { region: Region; from?: string; through?: string }) {
      return batchOf(await personal.all(), input).preview;
    },

    /** The previewed batch at once; the wallet opens if there is none. A repeat finds nothing left. */
    async confirmBatch(actor: Actor, input: { region: Region; from?: string; through?: string; confirmation: string; recount?: boolean }) {
      const rows = await personal.all();
      return writeCash(() => {
        const { items, preview } = batchOf(rows, input);
        const currency = budgetCurrency[input.region];
        if (!items.length) {
          const view = accounts.walletFor(actor, input.region, currency);
          return { confirmed: 0, wallet: view.id };
        }
        if (preview.token !== input.confirmation) throw new AccountError("conflict", "Предпросмотр снятий устарел: посмотрите его снова.");
        const view = accounts.walletFor(actor, input.region, currency);
        const earliest = items.map(item => item.operation.date).sort()[0];
        guard(view.id, earliest, input.recount);
        for (const item of items) move(actor, item, view.id);
        return { confirmed: items.length, wallet: view.id };
      });
    },

    /** Cash from outside the bank: income by the owner's word, otherwise «не учитывать» with his reason. */
    addSource(actor: Actor, input: { id: string; wallet: string; on: string; minor: string; kind: "savings" | "exchange" | "income" | "not_income"; category?: string;
      reason?: string; recount?: boolean }) {
      return writeCash(() => {
        const view = wallet(input.wallet);
        const id = `source:${input.id}`;
        const known = db.prepare("SELECT 1 FROM ledger_bank_operations WHERE account=? AND id=?").get(view.id, id);
        if (known) return { id, created: false };
        guard(view.id, input.on, input.recount);
        const reason = input.reason?.trim() ?? "";
        let owner: Record<string, unknown>;
        let text: string;
        if (input.kind === "savings") {
          owner = { sphere: "excluded", reason: reason || "Накопления наличными" };
          text = reason || "накопления";
        } else if (input.kind === "exchange") {
          owner = { sphere: "exchange" };
          text = reason ? `обмен валюты · ${reason}` : "обмен валюты";
        } else if (input.kind === "not_income") {
          if (!reason) throw new AccountError("invalid", "Поясните, откуда наличные: например, возврат долга или перевод от себя.");
          owner = { sphere: "excluded", reason };
          text = reason;
        } else {
          const category = input.category ?? "income-other";
          const found = personal.categories().categories.find(row => row.id === category);
          if (!found || found.type !== "income" || found.hidden) throw new AccountError("invalid", "Доход ставится в категорию дохода.");
          owner = { category };
          text = reason || found.name;
        }
        db.prepare("INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, ?, ?, ?, ?, ?)")
          .run(view.id, id, input.on, input.minor, view.currencies[0], `Наличные: поступление · ${text}`.slice(0, 4096));
        db.prepare(`INSERT INTO ${personalLabelsTable} (account, id, rule, owner, at) VALUES (?, ?, NULL, ?, ?)`)
          .run(view.id, id, JSON.stringify(owner), new Date().toISOString());
        return { id, created: true };
      });
    },

    /** The operation becomes a transfer with the wallet: a mirrored wallet operation and a confirmed pair. A repeat returns it. */
    async confirm(actor: Actor, operation: Key, walletId?: string, recount?: boolean) {
      const rows = await personal.all();
      return writeCash(() => {
        const found = suggestionsOf(rows).find(row => row.operation.account === operation.account && row.operation.id === operation.id);
        // A repeat without the wallet: the pair already made with the operation's mirror.
        const mirrored = !walletId && !found ? db.prepare(`SELECT from_account, from_id, to_account, to_id FROM ${accountTransfersTable}
          WHERE state='confirmed' AND (to_id=? OR from_id=?) AND (from_account=? AND from_id=? OR to_account=? AND to_id=?)`)
          .get(mirrorId(operation), mirrorId(operation), operation.account, operation.id, operation.account, operation.id) : undefined;
        if (mirrored) {
          return { from: { account: String(mirrored.from_account), id: String(mirrored.from_id) },
            to: { account: String(mirrored.to_account), id: String(mirrored.to_id) }, created: false };
        }
        const view = walletId ? wallet(walletId) : found ? accounts.walletFor(actor, found.region, found.currency) : null;
        if (!view) throw new AccountError("conflict", "Операция больше не предлагается как наличные.");
        const mirror = { account: view.id, id: mirrorId(operation) };
        const pair = db.prepare(`SELECT from_account, from_id, to_account, to_id FROM ${accountTransfersTable}
          WHERE state='confirmed' AND ((from_account=? AND from_id=? AND to_account=? AND to_id=?) OR (from_account=? AND from_id=? AND to_account=? AND to_id=?))`)
          .get(operation.account, operation.id, mirror.account, mirror.id, mirror.account, mirror.id, operation.account, operation.id);
        if (pair) {
          return { from: { account: String(pair.from_account), id: String(pair.from_id) }, to: { account: String(pair.to_account), id: String(pair.to_id) },
            created: false };
        }
        if (!found) throw new AccountError("conflict", "Операция больше не предлагается как наличные.");
        if (regionOf(view.country) !== found.region || view.currencies[0] !== found.currency) {
          throw new AccountError("invalid", "Кошелёк другого региона или валюты.");
        }
        guard(view.id, found.operation.date, recount);
        return { ...move(actor, found, view.id), created: true };
      });
    },

    /** «Не наличные» for a suggested operation only. It moves nothing in the wallet: a counted period does not stop it. */
    async dismiss(actor: Actor, operation: Key) {
      const rows = await personal.all();
      return writeCash(() => {
        if (db.prepare(`SELECT 1 FROM ${cashDismissedTable} WHERE account=? AND id=?`).get(operation.account, operation.id)) return { changed: false };
        if (!suggestionsOf(rows).some(row => row.operation.account === operation.account && row.operation.id === operation.id)) {
          throw new AccountError("conflict", "Операция не предлагается как наличные.");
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
    async apply(actor: Actor, input: { wallet: string; on: string; minor: string; confirmation: string; lines: CashLine[]; explanation?: string;
      receivedAs?: "income" | "not_income" }) {
      const rows = await personal.all();
      return writeCash(() => {
        const stored = counts(input.wallet).find(row => row.on === input.on);
        if (stored && !stored.body.stale) {
          if (stored.body.token === input.confirmation) return record(input.wallet, stored);
          throw new AccountError("conflict", `Сверка на ${dayText(input.on)} уже есть.`);
        }
        const preview = previewOf(input.wallet, input.on, input.minor, rows);
        if (preview.token !== input.confirmation) throw new AccountError("conflict", "Предпросмотр сверки устарел: посмотрите его снова.");
        if (preview.pending) throw new AccountError("conflict", `Подтвердите или отклоните снятия и внесения периода: ${preview.pending}.`);
        const version = preview.recount ? (stored!.body.version ?? 1) + 1 : 1;
        if (preview.recount && stored) {
          // The earlier version stays in the history; its operations and their labels give way to the new ones.
          db.prepare(`INSERT INTO ${cashCountVersionsTable} (wallet, on_date, version, minor, body, author, at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .run(input.wallet, input.on, stored.body.version ?? 1, stored.minor, JSON.stringify(stored.body), actor.id, new Date().toISOString());
          const prefix = `count:${input.on}:%`;
          db.prepare(`DELETE FROM ${personalLabelsTable} WHERE account=? AND id LIKE ?`).run(input.wallet, prefix);
          db.prepare("DELETE FROM ledger_bank_operations WHERE account=? AND id LIKE ?").run(input.wallet, prefix);
          db.prepare(`DELETE FROM ${cashCountsTable} WHERE wallet=? AND on_date=?`).run(input.wallet, input.on);
        }
        const stamp = version > 1 ? `v${version}:` : "";
        // The count replaces «потрачено, не разнесено» of its period with the owner's split.
        db.prepare(`DELETE FROM ${personalLabelsTable} WHERE account=? AND id LIKE 'spent:%' AND id IN (SELECT id FROM ledger_bank_operations
          WHERE account=? AND id LIKE 'spent:%' AND date <= ? AND date > ?)`).run(input.wallet, input.wallet, input.on, preview.previous?.on ?? "");
        db.prepare("DELETE FROM ledger_bank_operations WHERE account=? AND id LIKE 'spent:%' AND date <= ? AND date > ?")
          .run(input.wallet, input.on, preview.previous?.on ?? "");
        const allocation = allocate(preview.spentMinor, input.lines, input.explanation);
        const names = new Map(personal.categories().categories.map(row => [row.id, row.name]));
        const at = new Date().toISOString();
        const addOperation = db.prepare("INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, ?, ?, ?, ?, ?)");
        const addLabel = db.prepare(`INSERT INTO ${personalLabelsTable} (account, id, rule, owner, at) VALUES (?, ?, NULL, ?, ?)`);
        let written = 0;
        if (allocation.kind === "spent") {
          allocation.lines.forEach((line, index) => {
            const id = `count:${input.on}:${stamp}${index + 1}`;
            addOperation.run(input.wallet, id, input.on, `-${line.minor}`, preview.currency,
              `Наличные · сверка ${dayText(input.on)} · ${line.category ? names.get(line.category) ?? line.category : "Без категории"}`);
            addLabel.run(input.wallet, id, JSON.stringify({ category: line.category }), at);
            written++;
          });
        } else if (allocation.kind === "received") {
          const id = `count:${input.on}:${stamp}1`;
          addOperation.run(input.wallet, id, input.on, allocation.minor, preview.currency,
            `Наличные · поступление · ${allocation.explanation}`);
          // Not income unless the owner says so: a debt returned, a gift or his own money moved in cash.
          addLabel.run(input.wallet, id, JSON.stringify(input.receivedAs === "income" ? { category: "income-other" }
            : { sphere: "excluded", reason: allocation.explanation }), at);
          written++;
        }
        const body: CountBody = {
          currency: preview.currency, previous: preview.previous, opening: preview.opening, inMinor: preview.inMinor, outMinor: preview.outMinor,
          spentMinor: preview.spentMinor, token: preview.token, lines: allocation.kind === "spent" ? allocation.lines : [],
          // The opening balance may carry its own word («накопления»): it is not income.
          explanation: allocation.kind === "received" ? allocation.explanation : preview.opening ? input.explanation?.trim() || null : null,
          operations: written, ...version > 1 ? { version } : {},
        };
        db.prepare(`INSERT INTO ${cashCountsTable} (wallet, on_date, minor, body, author, at) VALUES (?, ?, ?, ?, ?, ?)`)
          .run(input.wallet, input.on, input.minor, JSON.stringify(countBody.parse(body)), actor.id, at);
        if (preview.recount) {
          db.prepare(`UPDATE ${accountBalancesTable} SET minor=? WHERE account=? AND currency=? AND product='cash' AND on_date=?`)
            .run(input.minor, input.wallet, preview.currency, input.on);
        }
        accounts.recordBalances(input.wallet, [{ currency: preview.currency, product: "cash", on: input.on, minor: input.minor }]);
        return record(input.wallet, counts(input.wallet).find(row => row.on === input.on)!);
      });
    },

    counts: (id: string) => {
      wallet(id);
      return { counts: counts(id).map(row => record(id, row)) };
    },
    history: (id: string) => {
      wallet(id);
      return { versions: db.prepare(`SELECT on_date, minor, body, at FROM ${cashCountVersionsTable} WHERE wallet=? ORDER BY on_date, version`).all(id)
        .map(row => record(id, { on: String(row.on_date), minor: String(row.minor), body: countBody.parse(JSON.parse(String(row.body))), at: String(row.at) })) };
    },
  };
}

export type Cash = ReturnType<typeof openCash>;
