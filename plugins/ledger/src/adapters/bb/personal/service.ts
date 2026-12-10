// The owner's personal operations: every operation of every owner account with its sphere and category.
import { dataVersion } from "../data-version.ts";
import { settlementLinks } from "../settlements/linked.ts";
import { legacyStandingSql } from "../settlements/legacy.ts";
import { accountTitle, type AccountView } from "../../../core/accounts/model.ts";
import { categoryList, signAllows, type Category, type CategoryType } from "../../../core/personal/categories.ts";
import {
  operationsPageSize, type OperationFilter, type OperationKey, type PersonalOperation,
} from "../../../core/personal/contract.ts";
import { isAeatTaxPayment } from "../../../core/personal/tax-payment.ts";
import { effectiveLabel, type OwnerLabel, type RuleLabel, type SettableSphere } from "../../../core/personal/label.ts";
import { checkRule, ruleMatcher, RuleError, type Rule } from "../../../core/personal/rules.ts";
import { monthSummary, regionOf } from "../../../core/personal/summary.ts";
import type { AccountStore } from "../accounts/store.ts";
import { zenmoneyAuthor } from "../accounts/transfers.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { registryTransaction } from "../registry/migration.ts";
import { firstLabels, keepFirstLabels, labelOf } from "./first-labels.ts";
import type { LabelRow, PersonalStore } from "./store.ts";
import { zmOutsideOperationsTable } from "../zenmoney/schema.ts";

export class PersonalError extends Error {
  readonly code: "invalid" | "not_found" | "conflict";
  constructor(code: "invalid" | "not_found" | "conflict", message: string) {
    super(message);
    this.code = code;
  }
}

type Actor = { id: string };
type Operation = { account: string; id: string; date: string; minor: string; currency: string; description: string };
type LabelInput = { operations: OperationKey[]; sphere?: SettableSphere; category?: string | null; reason?: string; clear?: true };
type RuleInput = Omit<Rule, "id"> & { id: string };

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase("ru") === b.trim().toLocaleLowerCase("ru");
const ruleBodyOf = ({ id: _, ...body }: Rule) => body;
const sameRuleLabel = (a: RuleLabel | null, b: RuleLabel | null) =>
  (a?.sphere ?? null) === (b?.sphere ?? null) && (a?.category ?? null) === (b?.category ?? null) && (a?.reason ?? null) === (b?.reason ?? null);
/** A rule label change the owner sees: a field the owner did not set himself takes another value. */
function visible(before: RuleLabel | null, after: RuleLabel | null, owner: OwnerLabel | null) {
  const sphere = owner?.sphere === undefined && ((before?.sphere ?? null) !== (after?.sphere ?? null)
    || ((after?.sphere ?? before?.sphere) === "excluded" && (before?.reason ?? null) !== (after?.reason ?? null)));
  const category = owner?.category === undefined && (before?.category ?? null) !== (after?.category ?? null);
  return sphere || category;
}

export function createPersonal(deps: {
  db: ImportDatabase; store: PersonalStore; accounts: AccountStore;
  /** Keys (`store.keyOf`) of incoming operations matched with a payslip's payment or marked «зарплата». */
  salary(): Promise<ReadonlySet<string>>;
  /** ZenMoney: categories its tags suggest, and operations it deleted that stay for their references (both by `keyOf`). */
  zenmoney?: { hints(): ReadonlyMap<string, string>; hidden(): ReadonlySet<string> };
  /** The subscription of each operation (by `keyOf`), found over all the labelled operations. */
  subscriptions?(rows: readonly PersonalOperation[]): ReadonlyMap<string, { id: string; title: string }>;
  /** The last index found, without a new search: for the answer of a label change (the page is read again after it). */
  recentSubscriptions?(): ReadonlyMap<string, { id: string; title: string }>;
}) {
  const { db, store, accounts } = deps;
  const keyOf = store.keyOf;

  const categories = () => categoryList(store.categories());

  /** Labels new operations with the rules in force now; runs inside the caller's transaction. */
  const sweep = () => keepFirstLabels(store);

  /** Before a write of labels: new operations get their rule label kept. A read never calls it (small slice 12). */
  function ensure() {
    registryTransaction(db, sweep);
  }

  /** The stored labels, and for operations no pass has seen yet the rule label a pass would keep now — in memory only. */
  function labelsNow() {
    const labels = store.labels();
    for (const row of firstLabels(store)) labels.set(keyOf(row.account, row.id), row);
    return labels;
  }

  /** Everything a label depends on, read once. */
  function facts() {
    const views = new Map(accounts.views().map(view => [view.id, view]));
    const hidden = deps.zenmoney?.hidden() ?? new Set<string>();
    const operations = db.prepare(`SELECT account, id, date, minor, currency, description FROM ledger_bank_operations
      ORDER BY date DESC, account DESC, id DESC`).all().map(row => ({
      account: String(row.account), id: String(row.id), date: String(row.date), minor: String(row.minor),
      currency: String(row.currency), description: String(row.description),
    })).filter(row => views.has(row.account) && !hidden.has(keyOf(row.account, row.id)));
    // Each side of a confirmed transfer: whether the owner confirmed or linked it (16.2, probe 1) and whether its sides are in
    // two currencies (review of 16.2, item 1) — what a rule «обмен» may reach.
    const transfers = new Map<string, { byOwner: boolean; mixed: boolean }>(tableExists(db, "ledger_account_transfers")
      ? db.prepare(`SELECT t.from_account, t.from_id, t.to_account, t.to_id, t.author, f.currency AS from_currency, c.currency AS to_currency
          FROM ledger_account_transfers t
          LEFT JOIN ledger_bank_operations f ON f.account=t.from_account AND f.id=t.from_id
          LEFT JOIN ledger_bank_operations c ON c.account=t.to_account AND c.id=t.to_id WHERE t.state='confirmed'`).all()
        .flatMap(row => [keyOf(String(row.from_account), String(row.from_id)), keyOf(String(row.to_account), String(row.to_id))]
          .map(key => [key, { byOwner: row.author !== zenmoneyAuthor, mixed: row.from_currency !== row.to_currency }] as const))
      : []);
    // Small slice 20: operations from or to own money outside Ledger (a ZenMoney account the owner answered «свои деньги»).
    const outside = new Set(tableExists(db, zmOutsideOperationsTable)
      ? db.prepare(`SELECT account, id FROM ${zmOutsideOperationsTable}`).all().map(row => keyOf(String(row.account), String(row.id))) : []);
    const payments = new Map<string, { archive: string; year: number; number: number | string }>(
      db.prepare(`SELECT p.account, p.id, p.archive, p.year, p.number FROM ledger_bank_payments p WHERE ${legacyStandingSql(db, "p")}`).all()
        .map(row => [keyOf(String(row.account), String(row.id)),
          { archive: String(row.archive), year: Number(row.year), number: row.number as number | string }]));
    // A receipt spread over invoices (K1) is a client's payment as well.
    for (const [key, link] of settlementLinks(db, keyOf)) if (!payments.has(key)) payments.set(key, link);
    const expenses = new Map(tableExists(db, "ledger_expense_marks")
      ? db.prepare(`SELECT project_id, expense_id, json_extract(body, '$.spent.account') AS account,
          json_extract(body, '$.spent.operationId') AS operation FROM ledger_expense_marks
          WHERE json_extract(body, '$.spent.account') IS NOT NULL ORDER BY project_id, expense_id`).all()
        .map(row => [keyOf(String(row.account), String(row.operation)),
          { projectId: String(row.project_id), expenseId: String(row.expense_id) }])
      : []);
    const byKey = new Map(operations.map(row => [keyOf(row.account, row.id), row]));
    // Operations of exchange deals (small slice 18): «Обмен валюты» from the deal.
    const deals = new Set(tableExists(db, "ledger_exchange_deal_operations")
      ? db.prepare("SELECT account, id FROM ledger_exchange_deal_operations").all().map(row => keyOf(String(row.account), String(row.id))) : []);
    const types = new Map<string, CategoryType>(categories().map(row => [row.id, row.type]));
    return { views, operations, byKey, transfers, outside, payments, expenses, deals, labels: labelsNow(), types,
      hints: deps.zenmoney?.hints() ?? new Map<string, string>() };
  }
  type Facts = ReturnType<typeof facts>;

  /** A ZenMoney tag's category, when the category exists and fits the sign (no income category on a debit). */
  function hintFor(known: Facts, key: string, minor: string) {
    const category = known.hints.get(key);
    const type = category === undefined ? undefined : known.types.get(category);
    return category !== undefined && type !== undefined && signAllows(type, minor) ? category : null;
  }

  function rowOf(operation: Operation, known: Facts, salary: ReadonlySet<string>): PersonalOperation {
    const key = keyOf(operation.account, operation.id);
    const view = known.views.get(operation.account) as AccountView;
    const stored = known.labels.get(key);
    const label = effectiveLabel({
      // Small slice 20: own money outside Ledger is a transfer on a personal account only (an account of the activity keeps its
      // sphere: the Spanish taxes are never changed by the answer).
      minor: operation.minor, purpose: view.purpose, transfer: known.transfers.has(key) || (known.outside.has(key) && view.purpose === "personal"), transferByOwner: known.transfers.get(key)?.byOwner === true,
      transferMixed: known.transfers.get(key)?.mixed === true,
      clientPayment: known.payments.has(key), salary: salary.has(key),
      owner: stored?.owner ?? null, rule: stored?.rule ?? null, hint: hintFor(known, key, operation.minor),
      taxPayment: regionOf(view.country) === "ES" && isAeatTaxPayment(operation.description),
      expense: known.expenses.has(key), exchange: known.deals.has(key),
    });
    return {
      ...operation, accountTitle: accountTitle(view), region: regionOf(view.country), ...label,
      ruleId: label.source === "rule" ? stored?.rule?.ruleId ?? null : null,
      invoice: known.payments.get(key) ?? null, expense: known.expenses.get(key) ?? null, subscription: null,
      ...known.transfers.has(key) && label.sphere !== "transfer" ? { transferSide: true as const } : {},
    };
  }

  /** Each row with its subscription; `all` are every operation, which the subscriptions are found in. */
  function linked(rows: readonly PersonalOperation[], all: readonly PersonalOperation[]) {
    const index = deps.subscriptions?.(all);
    if (!index?.size) return [...rows];
    return rows.map(row => ({ ...row, subscription: index.get(keyOf(row.account, row.id)) ?? null }));
  }

  /**
   * The database's version as this connection sees it: every write of operations, labels, accounts, transfers, payroll
   * marks or ZenMoney links changes it. «Обзор», «Бюджет» and the tax target read every labelled operation: an unchanged
   * base gives them the rows of the last read instead of labelling 20 000 operations again.
   */
  const version = () => dataVersion(db);
  type Rows = { known: Facts; rows: PersonalOperation[]; salary: ReadonlySet<string> };
  // `from` — the version the read started on, `to` — after it (the first read labels new operations, a write of its own).
  // Requests that come while a read is under way (the cashflow and the budget card of «Обзор») share it: one labelling
  // of the operations per data version.
  let cached: { from: string; to: string | null; value: Promise<Rows> } | undefined;
  function allRows(): Promise<Rows> {
    const now = version();
    if (cached && (cached.from === now || cached.to === now)) return cached.value;
    const entry: { from: string; to: string | null; value: Promise<Rows> } = { from: now, to: null, value: Promise.resolve(null as never) };
    entry.value = (async () => {
      const salary = await deps.salary();
      const known = facts();
      const value = { known, rows: known.operations.map(row => rowOf(row, known, salary)), salary };
      entry.to = version();
      return value;
    })();
    entry.value.catch(() => { if (cached === entry) cached = undefined; });
    cached = entry;
    return entry.value;
  }

  function requireCategory(id: string, list: readonly Category[]) {
    const found = list.find(row => row.id === id);
    if (!found) throw new PersonalError("invalid", "Категория не найдена.");
    if (found.hidden) throw new PersonalError("invalid", "Категория скрыта: верните её в «Категориях», чтобы ставить снова.");
    return found;
  }

  /**
   * «Применить к прошлым»: every operation (not a transfer) whose first matching rule is this one gets its label, as on
   * import; the owner's own fields stay above it. `count` is what the owner sees change; the token covers every write.
   */
  /** What a reconciliation decided about the operation, which no rule overrides; `null` — a rule may label it. */
  function strength(operation: Operation, key: string, known: Facts, salary: ReadonlySet<string>) {
    const incoming = !operation.minor.startsWith("-") && operation.minor !== "0";
    if (known.transfers.has(key)) return "transfer" as const;
    if (incoming && known.payments.has(key)) return "client_payment" as const;
    if (incoming && salary.has(key)) return "salary" as const;
    if (known.expenses.has(key)) return "expense" as const;
    return null;
  }

  function preview(id: string, known: Facts, salary: ReadonlySet<string>) {
    const all = store.rules();
    const target = all.find(row => row.id === id);
    if (!target) throw new PersonalError("not_found", "Правило не найдено.");
    const match = ruleMatcher(all, categories());
    const label = labelOf(target);
    const writes: { key: OperationKey; visible: boolean }[] = [];
    const excluded = new Map<NonNullable<ReturnType<typeof strength>>, number>();
    for (const operation of known.operations) {
      const key = keyOf(operation.account, operation.id);
      const stored = known.labels.get(key);
      if (!stored || match(operation)?.id !== id) continue;
      // A reconciliation keeps the sphere only: a rule that sets a category still labels the operation (as before F1).
      const strong = strength(operation, key, known, salary);
      // Small slice 16.2: a rule «обмен» reaches a transfer the sync confirmed — the exchange outranks it; one the owner
      // confirmed or linked stays out of its reach (probe 1).
      if ((strong === "transfer" && (label?.sphere !== "exchange" || known.transfers.get(key)?.byOwner !== false || known.transfers.get(key)?.mixed !== true)) || (strong && strong !== "transfer" && (label?.category ?? null) === null)) {
        excluded.set(strong, (excluded.get(strong) ?? 0) + 1);
        continue;
      }
      if (stored.rule?.ruleId === id && sameRuleLabel(stored.rule, label)) continue;
      writes.push({ key: { account: operation.account, id: operation.id }, visible: visible(stored.rule, label, stored.owner) });
    }
    const shown = writes.filter(row => row.visible).length;
    const byCategory = shown ? [{ sphere: label!.sphere, category: label!.category, count: shown }] : [];
    const token = sha256(JSON.stringify({ rule: ruleBodyOf(target), writes: writes.map(row => row.key) }));
    const reasons = ["transfer", "client_payment", "salary", "expense"] as const;
    return { target, label, writes, result: { ruleId: id, count: shown, byCategory, token,
      excluded: reasons.filter(reason => excluded.has(reason)).map(reason => ({ reason, count: excluded.get(reason)! })) } };
  }

  /**
   * What a changed or removed rule leaves: the operations it labelled are labelled again by the rules in force after
   * the change (another rule that matches, or none — then the defaults).
   */
  function relabel(id: string, after: readonly Rule[], known: Facts) {
    const match = ruleMatcher(after, categories());
    const writes: LabelRow[] = [];
    let shown = 0;
    for (const stored of known.labels.values()) {
      if (stored.rule?.ruleId !== id) continue;
      const operation = known.byKey.get(keyOf(stored.account, stored.id));
      if (!operation) continue;
      const next = labelOf(match(operation));
      if (next?.ruleId === stored.rule.ruleId && sameRuleLabel(next, stored.rule)) continue;
      writes.push({ ...stored, rule: next });
      if (!known.transfers.has(keyOf(stored.account, stored.id)) && visible(stored.rule, next, stored.owner)) shown++;
    }
    return { writes, count: shown };
  }

  function rulesAfter(id: string, change: Rule | null) {
    return store.rules().flatMap(row => {
      if (row.id !== id) return [row];
      return change ? [change] : [];
    });
  }

  const ruleViews = () => store.rules().map(({ applied: _, position: __, ...value }, position) => ({ ...value, position }));

  function checkedRule(input: RuleInput) {
    let value: Rule;
    try {
      value = checkRule(input);
    } catch (error) {
      if (error instanceof RuleError) throw new PersonalError("invalid", error.message);
      throw error;
    }
    if (value.action.category) requireCategory(value.action.category, categories());
    return value;
  }

  function categoryChange(actor: Actor, id: string, change: (current: Category) => Category) {
    return registryTransaction(db, () => {
      const list = categories();
      const current = list.find(row => row.id === id);
      if (!current) throw new PersonalError("not_found", "Категория не найдена.");
      const next = change(current);
      if (list.some(row => row.id !== id && sameName(row.name, next.name))) {
        throw new PersonalError("conflict", "Категория с таким названием уже есть.");
      }
      if (next.name !== current.name || next.hidden !== current.hidden) {
        store.saveCategory(current.builtin ? { id, name: next.name, hidden: next.hidden }
          : { id, name: next.name, type: next.type, hidden: next.hidden });
        store.record(actor.id, "category", { id, name: next.name, hidden: next.hidden });
      }
      return categories().find(row => row.id === id)!;
    });
  }

  return {
    /** Every operation of the owner's accounts with its labels: what the subscriptions are found in. */
    all: async () => (await allRows()).rows,
    /** The same labels now, without the payroll's salary (a write step that cannot wait for the payslips). */
    labelled: () => { const known = facts(); return known.operations.map(row => rowOf(row, known, new Set<string>())); },

    /** For the import hook: after the import has committed, in its own transaction. */
    labelNew: () => registryTransaction(db, sweep),

    async operations(filter: OperationFilter) {
      const { rows, known } = await allRows();
      const needle = filter.search?.toLocaleLowerCase("ru");
      const selected = rows.filter(row => (!filter.region || row.region === filter.region)
        && (!filter.account || row.account === filter.account)
        && (!filter.month || row.date.startsWith(filter.month))
        && (!filter.sphere || row.sphere === filter.sphere)
        && (!filter.category || (filter.category === "none" ? row.category === null : row.category === filter.category))
        && (!needle || row.description.toLocaleLowerCase("ru").includes(needle)));
      const page = filter.page ?? 0;
      return {
        rows: linked(selected.slice(page * operationsPageSize, (page + 1) * operationsPageSize), rows),
        total: selected.length, page, pages: Math.ceil(selected.length / operationsPageSize),
        accounts: [...known.views.values()].filter(view => !view.archived)
          .map(view => ({ id: view.id, title: accountTitle(view), region: regionOf(view.country) })),
      };
    },

    async label(actor: Actor, input: LabelInput) {
      const salary = await deps.salary();
      ensure();
      return registryTransaction(db, () => {
        const known = facts();
        const list = categories();
        const types = new Map<string, CategoryType>(list.map(row => [row.id, row.type]));
        if (input.category) requireCategory(input.category, list);
        if (!input.clear && input.sphere === undefined && input.category === undefined && input.reason === undefined) {
          throw new PersonalError("invalid", "Укажите сферу, категорию или сброс разметки.");
        }
        const byKey = new Map(known.operations.map(row => [keyOf(row.account, row.id), row]));
        const unique = [...new Map(input.operations.map(key => [keyOf(key.account, key.id), key])).values()];
        let changed = 0;
        const next: LabelRow[] = [];
        for (const key of unique) {
          const id = keyOf(key.account, key.id);
          const operation = byKey.get(id);
          if (!operation) throw new PersonalError("not_found", "Операция счёта владельца не найдена.");
          // Small slice 16.2: a confirmed transfer takes «обмен» (and the owner's reset of it) only.
          if (known.transfers.has(id) && !(input.clear || (input.sphere === "exchange" && input.category === undefined && input.reason === undefined))) {
            throw new PersonalError("conflict", "Перевод между своими счетами не размечается: он не доход и не расход.");
          }
          // An operation of an exchange deal keeps «обмен» (review of small slice 18, item 6): another sphere would take
          // half of the deal out of the month's exchange. Nothing of a batch is applied; the refusal names the operation.
          if (!input.clear && input.sphere !== undefined && input.sphere !== "exchange" && known.deals.has(id)) {
            const minor = operation.minor.replace(/^-/u, "").padStart(3, "0");
            const named = `${operation.date.split("-").reverse().join(".")} · ${operation.minor.startsWith("-") ? "-" : ""}${minor.slice(0, -2)},${minor.slice(-2)} `
              + `${operation.currency} · ${operation.description}`;
            throw new PersonalError("conflict", `${unique.length > 1 ? `Операция ${named} в сделке обмена` : "Операция в сделке обмена"}: `
              + "сначала отмените сделку или уберите её из сделки.");
          }
          const stored = known.labels.get(id) ?? { account: key.account, id: key.id, rule: null, owner: null };
          let owner: OwnerLabel | null = null;
          if (!input.clear) {
            owner = { ...stored.owner };
            if (input.sphere !== undefined) owner.sphere = input.sphere;
            if (input.category !== undefined) owner.category = input.category;
            if (input.reason !== undefined) owner.reason = input.reason;
            if (input.reason !== undefined && owner.sphere !== "excluded") {
              throw new PersonalError("invalid", "Причина ставится только со сферой «Не учитывать».");
            }
            if (owner.sphere !== "excluded") delete owner.reason;
            else if (!owner.reason) throw new PersonalError("invalid", "Укажите причину, почему операция не учитывается.");
            // Without a sphere or a category the owner has said nothing: the rules and defaults stay in force.
            if (owner.sphere === undefined && owner.category === undefined) owner = null;
          }
          const category = owner?.category;
          if (category && !signAllows(types.get(category) ?? "expense", operation.minor)) {
            throw new PersonalError("invalid", "Списание не может стоять в категории дохода.");
          }
          if (JSON.stringify(owner) !== JSON.stringify(stored.owner)) {
            changed++;
            next.push({ ...stored, owner });
          }
        }
        for (const row of next) store.saveLabel(row);
        if (changed) {
          store.record(actor.id, "label", { count: changed, sphere: input.sphere ?? null, category: input.category,
            clear: Boolean(input.clear) });
        }
        const after = facts();
        // A fresh search over the base as it is after the change: the answer links the subscription it lands in now.
        const recent = changed && deps.subscriptions ? deps.subscriptions(after.operations.map(row => rowOf(row, after, salary)))
          : deps.recentSubscriptions?.() ?? new Map<string, { id: string; title: string }>();
        return { changed, rows: unique.map(key => {
          const row = rowOf(byKey.get(keyOf(key.account, key.id))!, after, salary);
          return { ...row, subscription: recent.get(keyOf(row.account, row.id)) ?? null };
        }) };
      });
    },

    categories: () => ({ categories: categories() }),

    createCategory(actor: Actor, input: { id: string; name: string; type: CategoryType }) {
      return registryTransaction(db, () => {
        const list = categories();
        const existing = list.find(row => row.id === input.id);
        if (existing) {
          if (existing.name === input.name.trim() && existing.type === input.type && !existing.builtin) return existing;
          throw new PersonalError("conflict", "Категория с этим идентификатором уже есть.");
        }
        if (list.some(row => sameName(row.name, input.name))) throw new PersonalError("conflict", "Категория с таким названием уже есть.");
        store.saveCategory({ id: input.id, name: input.name.trim(), type: input.type, hidden: false });
        store.record(actor.id, "category", { id: input.id, name: input.name.trim(), created: true });
        return categories().find(row => row.id === input.id)!;
      });
    },
    renameCategory: (actor: Actor, id: string, name: string) => categoryChange(actor, id, current => ({ ...current, name: name.trim() })),
    hideCategory: (actor: Actor, id: string, hidden: boolean) => categoryChange(actor, id, current => ({ ...current, hidden })),

    rules: () => ({ rules: ruleViews(), broken: store.brokenRules().map(({ id, text }) => ({ id, text })) }),

    createRule(actor: Actor, input: RuleInput) {
      const value = checkedRule(input);
      return registryTransaction(db, () => {
        // Operations already stored are the past: a changed rule reaches them only through «Применить к прошлым».
        sweep();
        const all = store.rules();
        const existing = all.find(row => row.id === value.id);
        if (existing) {
          const { applied: _, position: __, ...stored } = existing;
          if (JSON.stringify(ruleBodyOf(stored)) !== JSON.stringify(ruleBodyOf(value))) {
            throw new PersonalError("conflict", "Правило с этим идентификатором уже есть.");
          }
        } else {
          store.saveRule(value, all.reduce((top, row) => Math.max(top, row.position + 1), 0), null);
          store.record(actor.id, "rule", { id: value.id, created: true });
        }
        return ruleViews().find(row => row.id === value.id)!;
      });
    },

    updateRule(actor: Actor, input: RuleInput) {
      const value = checkedRule(input);
      ensure();
      return registryTransaction(db, () => {
        // Operations already stored are the past: a changed rule reaches new ones only through «Применить к прошлым».
        sweep();
        const existing = store.rules().find(row => row.id === value.id);
        if (!existing) throw new PersonalError("not_found", "Правило не найдено.");
        const { applied: _, position, ...stored } = existing;
        // A changed rule may be applied to the past again; a repeat of the same change does nothing.
        if (JSON.stringify(ruleBodyOf(stored)) !== JSON.stringify(ruleBodyOf(value))) {
          const { writes, count } = relabel(value.id, rulesAfter(value.id, value), facts());
          store.saveRule(value, position, null);
          for (const row of writes) store.saveLabel(row);
          store.record(actor.id, "rule", { id: value.id, updated: true, relabelled: count });
        }
        return ruleViews().find(row => row.id === value.id)!;
      });
    },

    /** How many operations a change or removal of the rule relabels, before the owner confirms it. */
    ruleImpact(input: { id: string; delete?: true } & Partial<Omit<RuleInput, "id">>) {
      const change = input.delete ? null : checkedRule(input as RuleInput);
      return registryTransaction(db, () => {
        if (!store.rules().some(row => row.id === input.id)) throw new PersonalError("not_found", "Правило не найдено.");
        return { count: relabel(input.id, rulesAfter(input.id, change), facts()).count };
      });
    },

    reorderRules(actor: Actor, order: readonly string[]) {
      return registryTransaction(db, () => {
        // Operations already stored are the past: a changed rule reaches them only through «Применить к прошлым».
        sweep();
        const all = store.rules();
        if (order.length !== all.length || new Set(order).size !== order.length || !all.every(row => order.includes(row.id))) {
          throw new PersonalError("invalid", "Порядок должен перечислять каждое правило один раз.");
        }
        if (all.some((row, index) => row.id !== order[index])) {
          for (const [position, id] of order.entries()) {
            const row = all.find(value => value.id === id)!;
            const { applied, position: _, ...value } = row;
            store.saveRule(value, position, applied);
          }
          store.record(actor.id, "rule", { order });
        }
        return { rules: ruleViews() };
      });
    },

    deleteRule(actor: Actor, id: string) {
      ensure();
      return registryTransaction(db, () => {
        sweep();
        if (!store.rules().some(row => row.id === id)) return { deleted: store.deleteRule(id) };
        const { writes, count } = relabel(id, rulesAfter(id, null), facts());
        store.deleteRule(id);
        for (const row of writes) store.saveLabel(row);
        store.record(actor.id, "rule", { id, deleted: true, relabelled: count });
        return { deleted: true };
      });
    },

    async previewRule(id: string) {
      const salary = await deps.salary();
      return registryTransaction(db, () => preview(id, facts(), salary).result);
    },

    async applyRule(actor: Actor, id: string, confirmation: string) {
      const salary = await deps.salary();
      ensure();
      return registryTransaction(db, () => {
        const existing = store.rules().find(row => row.id === id);
        if (!existing) throw new PersonalError("not_found", "Правило не найдено.");
        // A repeat of the applied request (e.g. after a lost answer) returns what it did then.
        if (existing.applied?.token === confirmation) return { ruleId: id, changed: existing.applied.changed };
        const known = facts();
        const { target, label, writes, result } = preview(id, known, salary);
        if (result.token !== confirmation) throw new PersonalError("conflict", "Предпросмотр правила устарел: посмотрите его снова.");
        for (const write of writes) {
          const stored = known.labels.get(keyOf(write.key.account, write.key.id))!;
          store.saveLabel({ ...stored, rule: label });
        }
        const { applied: _, position, ...value } = target;
        store.saveRule(value, position, { token: confirmation, changed: result.count });
        store.record(actor.id, "applyRule", { id, changed: result.count, written: writes.length });
        return { ruleId: id, changed: result.count };
      });
    },

    async summary(month: string) {
      const { rows, known } = await allRows();
      return monthSummary(month, categories(), rows.map(row => ({
        date: row.date, minor: row.minor, currency: row.currency, country: known.views.get(row.account)!.country,
        sphere: row.sphere, category: row.category,
      })));
    },
  };
}

export type Personal = ReturnType<typeof createPersonal>;
