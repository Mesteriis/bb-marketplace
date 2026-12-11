// The family budget over the plugin's own data: labelled operations, subscriptions, the tax deadlines, credit cards,
// wallets and the owner's limits. Reads write nothing of their own.
import type { CashBalance } from "../../../core/cashflow/balances.ts";
import { dataVersion } from "../data-version.ts";
import { accountTitle, type AccountView } from "../../../core/accounts/model.ts";
import { balanceSummary, type StoredBalance } from "../../../core/accounts/balances.ts";
import type { BudgetMonthView } from "../../../core/budget/contract.ts";
import { budgetCurrency, shiftMonth, type BudgetOperation } from "../../../core/budget/flows.ts";
import { limitsIn, proposeLimits, uncategorizedShare, versionFor, type LimitVersion } from "../../../core/budget/limits.ts";
import { inRegionCurrency, regionCurrency,
  mandatoryByDefault, mandatoryMonth, mandatoryRefs, type CreditDebt, type RecurringPayment, type TaxDue,
} from "../../../core/budget/mandatory.ts";
import { budgetMonth } from "../../../core/budget/month.ts";
import { sumInCurrency } from "../../../core/money.ts";
import type { Category } from "../../../core/personal/categories.ts";
import type { PersonalOperation } from "../../../core/personal/contract.ts";
import { regionOf, type Region } from "../../../core/personal/summary.ts";
import { exchangeMonth, type ExchangePairView } from "../../../core/personal/exchange.ts";
import type { Subscription } from "../../../core/subscriptions/model.ts";
import type { Cash } from "../accounts/cash.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import type { BudgetStore } from "./store.ts";
import type { BudgetTaxes } from "./taxes.ts";

export class BudgetError extends Error {
  readonly code: "invalid" | "not_found" | "conflict";
  constructor(code: BudgetError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

type Actor = { id: string };
export type BudgetDeps = {
  db: ImportDatabase; store: BudgetStore; cash: Cash; today(): string;
  personal: { all(): Promise<PersonalOperation[]>; categories(): { categories: Category[] } };
  subscriptions: { full(): Promise<{ subscriptions: Subscription[]; bounds: ReadonlyMap<string, { minMinor?: string; maxMinor?: string }> }> };
  /** The views and the one source of their balances (`accounts/current.ts`): never the stored statement rows. */
  accounts: { views(): AccountView[]; currentBalances(): CashBalance[] };
  /** Spain's tax deadlines of the month (130, 303, 100), estimates; `notes` say what could not be counted. */
  taxes?: ((month: string) => Promise<BudgetTaxes>) & { ready?(month: string): Promise<BudgetTaxes> | null };
  exchanges?: { list(month?: string, known?: readonly PersonalOperation[]): Promise<{ pairs: ExchangePairView[] }> };
};

const operationOf = (row: PersonalOperation): BudgetOperation => ({
  account: row.account, id: row.id, date: row.date, minor: row.minor, currency: row.currency, region: row.region,
  sphere: row.sphere, category: row.category,
});

export function createBudget(deps: BudgetDeps) {
  const { store } = deps;

  /** Regular payments that can be mandatory: in the forecast, not hidden, cancelled or a twin. */
  function recurring(subscriptions: readonly Subscription[], bounds: ReadonlyMap<string, { minMinor?: string; maxMinor?: string }>): RecurringPayment[] {
    const marks = store.mandatory();
    return subscriptions.filter(row => !row.hidden && !row.duplicateOf && row.confidence === "high"
      && row.state !== "cancelled" && row.state !== "likely_cancelled")
      .map(row => ({
        id: row.id, title: row.title, region: row.region, currency: row.currency, period: row.period, nextDate: row.nextDate,
        expectedMinor: row.expectedMinor, ...bounds.get(row.id), category: row.category, owner: marks.get(row.id) ?? null,
        operations: row.operations.map(charge => ({ account: charge.account, id: charge.id, date: charge.date, minor: charge.minor })),
      }));
  }

  function credits(): CreditDebt[] {
    const open = deps.accounts.views().filter(view => view.kind === "credit" && !view.archived && !view.closedOn);
    return balanceSummary(open, deps.accounts.currentBalances()).flatMap(group => group.accounts.flatMap(({ id, rows }) => {
      const view = open.find(row => row.id === id)!;
      return rows.filter(row => row.debtMinor).map(row => ({ account: id, title: accountTitle(view), region: regionOf(view.country),
        currency: row.currency, debtMinor: row.debtMinor! }));
    }));
  }

  /**
   * The database's version as this connection sees it: any write of operations, labels, subscriptions, limits or marks
   * changes it, so a month read over an unchanged base reuses what was gathered (as «Подписки» do).
   */
  const version = () => dataVersion(deps.db);
  let cached: { version: string; today: string; value: Awaited<ReturnType<typeof gather>> } | undefined;
  async function facts() {
    const today = deps.today();
    if (cached && cached.version === version() && cached.today === today) return cached.value;
    const value = await gather();
    // Taken after the read: the first read of «Личных финансов» may label new operations.
    cached = { version: version(), today, value };
    return value;
  }

  async function gather() {
    const rows = await deps.personal.all();
    const { subscriptions, bounds } = await deps.subscriptions.full();
    const categories = deps.personal.categories().categories;
    const payments = recurring(subscriptions, bounds);
    return { rows, categories, payments, refs: mandatoryRefs(payments, categories), operations: rows.map(operationOf) };
  }

  function requireExpense(id: string, categories: readonly Category[], allowHidden: boolean) {
    const found = categories.find(row => row.id === id);
    if (!found) throw new BudgetError("invalid", "Категория не найдена.");
    if (found.type !== "expense") throw new BudgetError("invalid", "Лимит ставится только категории расхода.");
    if (found.hidden && !allowHidden) throw new BudgetError("invalid", "Категория скрыта.");
  }

  /** Cash deposits waiting for the owner's word: out of income and spending until then. */
  // Counted once per gathered rows (one data version): the month, the card, the plan and the goals ask the same.
  const waiting = new WeakMap<readonly PersonalOperation[], Set<string>>();
  const waitingOf = (rows: readonly PersonalOperation[]) => {
    let found = waiting.get(rows);
    if (!found) {
      found = new Set(deps.cash.suggestionsOf(rows).filter(row => row.kind === "deposit")
        .map(row => JSON.stringify([row.operation.account, row.operation.id])));
      waiting.set(rows, found);
    }
    return found;
  };

  return {
    /** What the forecast builds on: the labelled operations, regular payments, limits and credit cards (read only). */
    async plan() {
      const { rows, categories, payments, refs, operations } = await facts();
      return { today: deps.today(), categories, payments, refs, operations, waitingRefs: waitingOf(rows), limits: store.limits(), credits: credits() };
    },

    /**
     * A cushion's base of this month by region: the regular mandatory payments (paid, expected, overdue; without the tax
     * deadlines and the credit card) and the budget by limits. `null` — neither.
     */
    async cushionBase() {
      const today = deps.today();
      const month = today.slice(0, 7);
      const { categories, payments } = await facts();
      const mandatory = mandatoryMonth({ month, today, categories, recurring: payments, taxes: [], credits: [] });
      const base = (region: Region) => {
        const mandatoryMinor = sumInCurrency(mandatory[region].rows.filter(inRegionCurrency(region)).filter(row => row.kind === "recurring"),
          regionCurrency[region]);
        let budgetMinor = 0n;
        for (const [, limit] of limitsIn(store.limits(), region, month)) budgetMinor += BigInt(limit.minor);
        return mandatoryMinor || budgetMinor ? { mandatoryMinor: mandatoryMinor.toString(), budgetMinor: budgetMinor.toString() } : null;
      };
      return { ES: base("ES"), RU: base("RU") };
    },

    async month(month: string): Promise<BudgetMonthView> {
      const today = deps.today();
      const { rows, categories, payments, refs, operations } = await facts();
      const taxes: BudgetTaxes = deps.taxes ? await deps.taxes(month) : { rows: [], notes: [], reserve: null };
      const mandatory = mandatoryMonth({ month, today, categories, recurring: payments, taxes: taxes.rows, credits: credits() });
      const suggestions = deps.cash.suggestionsOf(rows);
      const waitingRefs = new Set(suggestions.filter(row => row.kind === "deposit")
        .map(row => JSON.stringify([row.operation.account, row.operation.id])));
      const budget = budgetMonth({ month, today, categories, operations, limits: store.limits(), mandatory, mandatoryRefs: refs, waitingRefs,
        ...taxes.reserve ? { taxReserve: { ES: taxes.reserve.minor } } : {} });
      const regular = (region: Region) => payments
        .filter(row => row.region === region && !(row.owner ?? mandatoryByDefault(row.category, categories)))
        .map(row => ({ subscriptionId: row.id, title: row.title, expectedMinor: row.expectedMinor, owner: row.owner }))
        .sort((a, b) => a.title.localeCompare(b.title, "ru"));
      const regionCash = (region: Region) => ({
        regular: regular(region),
        wallets: deps.cash.walletLines(region),
        suggestions: suggestions.filter(row => row.operation.region === region).map(deps.cash.suggestionView),
      });
      const exchange = exchangeMonth(month, operations);
      const extras = (region: Region) => {
        const { regular: list, ...cash } = regionCash(region);
        return { regular: list, cash, exchange: exchange[region] };
      };
      return { month, today, ES: { ...budget.ES, ...extras("ES") }, RU: { ...budget.RU, ...extras("RU") }, categories,
        notes: taxes.notes, exchangePairs: deps.exchanges ? (await deps.exchanges.list(month, rows)).pairs : [],
        exchangeOperations: rows.filter(row => row.sphere === "exchange" && row.date.startsWith(month))
          .map(row => ({ account: row.account, id: row.id, date: row.date, minor: row.minor, currency: row.currency, description: row.description,
            accountTitle: row.accountTitle }))
          .sort((a, b) => a.date.localeCompare(b.date) || a.account.localeCompare(b.account) || a.id.localeCompare(b.id)) };
    },

    /**
     * «Бюджет месяца» on «Обзор»: the same month without rebuilding the taxes — their deadlines only when already counted
     * for this data version and day (`taxes: false` — the card says so).
     */
    async card(month: string) {
      const today = deps.today();
      const { rows, categories, payments, refs, operations } = await facts();
      const waitingRefs = new Set(deps.cash.suggestionsOf(rows).filter(row => row.kind === "deposit")
        .map(row => JSON.stringify([row.operation.account, row.operation.id])));
      const counted = deps.taxes?.ready?.(month) ?? null;
      const taxes = counted ? await counted : null;
      const mandatory = mandatoryMonth({ month, today, categories, recurring: payments, taxes: taxes?.rows ?? [], credits: credits() });
      const budget = budgetMonth({ month, today, categories, operations, limits: store.limits(), mandatory, mandatoryRefs: refs, waitingRefs });
      const exchange = exchangeMonth(month, operations);
      const region = (name: Region) => ({ currency: budget[name].currency, spentMinor: budget[name].spentMinor, budgetMinor: budget[name].budgetMinor,
        mandatoryLeftMinor: budget[name].mandatory.leftMinor, exchange: exchange[name] });
      return { month, taxes: Boolean(taxes) || !deps.taxes, ES: region("ES"), RU: region("RU") };
    },

    async proposeLimits(month: string, region: Region) {
      const { categories, refs, operations } = await facts();
      return { month, region, currency: budgetCurrency[region], months: [shiftMonth(month, -3), shiftMonth(month, -2), shiftMonth(month, -1)],
        rows: proposeLimits({ month, operations, categories, mandatoryRefs: refs })[region],
      uncategorizedPercent: uncategorizedShare({ month, operations, categories, mandatoryRefs: refs })[region] };
    },

    /** Versions from `from` on; only those that differ from the version in force are written. */
    saveLimits(actor: Actor, input: { region: Region; from: string; limits: { category: string; minor: string | null }[] }) {
      const categories = deps.personal.categories().categories;
      const currency = budgetCurrency[input.region];
      const unique = new Map(input.limits.map(row => [row.category, row]));
      if (unique.size !== input.limits.length) throw new BudgetError("invalid", "Категория повторяется в запросе.");
      for (const row of input.limits) requireExpense(row.category, categories, row.minor === null);
      return registryTransaction(deps.db, () => {
        const versions = store.limits();
        let changed = 0;
        for (const row of input.limits) {
          const current = versionFor(versions, input.region, currency, row.category, input.from);
          if ((current?.minor ?? null) === row.minor && (current || row.minor === null)) continue;
          const version: LimitVersion = { region: input.region, currency, category: row.category, from: input.from, minor: row.minor };
          store.saveLimit(actor.id, version);
          changed++;
        }
        if (changed) store.record(actor.id, "limits", { region: input.region, from: input.from, limits: input.limits });
        return { changed };
      });
    },

    limitHistory(region: Region, category?: string) {
      return { rows: store.limits().filter(row => row.region === region && (!category || row.category === category)) };
    },

    async setMandatory(actor: Actor, id: string, mandatory: boolean | null) {
      const { subscriptions } = await deps.subscriptions.full();
      if (!subscriptions.some(row => row.id === id)) throw new BudgetError("not_found", "Регулярный платёж не найден.");
      return registryTransaction(deps.db, () => {
        const before = store.mandatory().get(id) ?? null;
        if (before === mandatory) return { subscriptionId: id, mandatory, changed: false };
        store.setMandatory(actor.id, id, mandatory);
        store.record(actor.id, "mandatory", { id, mandatory });
        return { subscriptionId: id, mandatory, changed: true };
      });
    },
  };
}

export type Budget = ReturnType<typeof createBudget>;
