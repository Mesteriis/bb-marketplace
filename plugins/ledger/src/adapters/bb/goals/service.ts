// The savings goals over the owner's accounts and the family budget: saved by balance or allocation, the monthly
// contribution, the state; every change a version with a journal; reads write nothing.
import type { CashBalance } from "../../../core/cashflow/balances.ts";
import { accountTitle, type AccountView } from "../../../core/accounts/model.ts";
import type { StoredBalance } from "../../../core/accounts/balances.ts";
import { regionLines } from "../../../core/cashflow/balances.ts";
import type { GoalInput, GoalsListView } from "../../../core/goals/contract.ts";
import { goalBody, goalCurrency, type Goal } from "../../../core/goals/model.ts";
import { allocationError, goalViews, type CushionBase, type GoalBalance } from "../../../core/goals/progress.ts";
import { regionOf, type Region } from "../../../core/personal/summary.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import type { GoalStore } from "./store.ts";

export class GoalError extends Error {
  readonly code: "invalid" | "not_found";
  constructor(code: GoalError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

type Actor = { id: string };
export type GoalsDeps = {
  db: ImportDatabase; store: GoalStore; today(): string;
  /** The views and the one source of their balances (`accounts/current.ts`): never the stored statement rows. */
  accounts: { views(): AccountView[]; currentBalances(): CashBalance[] };
  /** The region's mandatory payments and budget of this month for a cushion; `null` — nothing to count from. */
  cushionBase(): Promise<Record<Region, CushionBase | null>>;
};

const sameBody = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);

export function createGoals(deps: GoalsDeps) {
  const { store } = deps;

  function openAccounts() {
    const today = deps.today();
    return deps.accounts.views().filter(view => !view.archived && (!view.closedOn || view.closedOn > today) && view.kind !== "credit");
  }

  /** The latest balance of every open account in each of its currencies (the cashflow's lines). */
  function balances(): Map<string, GoalBalance> {
    const views = deps.accounts.views();
    const lines = regionLines(views.map(view => ({ id: view.id, title: accountTitle(view), country: view.country, kind: view.kind, purpose: view.purpose,
      currencies: view.currencies, closedOn: view.closedOn, archived: view.archived })), deps.accounts.currentBalances(), deps.today());
    const result = new Map<string, GoalBalance>();
    for (const region of ["ES", "RU"] as const) {
      for (const line of lines[region].lines) {
        if (line.currency === goalCurrency[region]) result.set(line.account, { currency: line.currency, minor: line.minor, on: line.on });
      }
    }
    return result;
  }

  async function views(includeArchived: boolean) {
    const today = deps.today();
    const current = store.current();
    const goals: Goal[] = current.map(row => ({ id: row.id, ...row.body }));
    const titles = new Map(deps.accounts.views().map(view => [view.id, accountTitle(view)]));
    const versions = new Map(current.map(row => [row.id, row.version]));
    const cushion = goals.some(row => row.kind === "cushion" && !row.archived) ? await deps.cushionBase() : { ES: null, RU: null };
    return goalViews({ today, goals, balances: balances(), cushion })
      .filter(row => includeArchived || !row.archived)
      .map(row => ({ ...row, accountTitle: titles.get(row.account) ?? row.account, version: versions.get(row.id)! }));
  }

  function requireAccount(id: string, region: Region) {
    const view = openAccounts().find(row => row.id === id);
    if (!view) throw new GoalError("invalid", "Счёт не найден или закрыт: цель копится на открытом счёте или в кошельке владельца.");
    if (regionOf(view.country) !== region) throw new GoalError("invalid", "Счёт другого региона: Испания и Россия не смешиваются.");
    if (!view.currencies.includes(goalCurrency[region])) throw new GoalError("invalid", `У счёта нет ${goalCurrency[region]}: цель в валюте своего региона.`);
  }

  function write(actor: Actor, id: string, body: Omit<Goal, "id">, action: string) {
    const parsed = goalBody.safeParse(body);
    if (!parsed.success) throw new GoalError("invalid", parsed.error.issues.map(issue => issue.message).join(" "));
    const history = store.history(id);
    const last = history[history.length - 1];
    if (last && sameBody(last.body, parsed.data)) return { id, version: last.version, changed: false };
    const version = (last?.version ?? 0) + 1;
    store.add(actor.id, id, version, parsed.data);
    store.record(actor.id, action, { id, version, body: parsed.data });
    return { id, version, changed: true };
  }

  /** Allocations of an account may not pass its balance. */
  function checkAllocations(account: string, goals: readonly Goal[]) {
    const rows = goals.filter(row => row.account === account && !row.archived && row.allocatedMinor !== null).map(row => row.allocatedMinor!);
    if (!rows.length) return;
    const error = allocationError(balances().get(account)?.minor ?? null, rows);
    if (error) throw new GoalError("invalid", error);
  }

  const current = (): Goal[] => store.current().map(row => ({ id: row.id, ...row.body }));

  return {
    async list(includeArchived = false): Promise<GoalsListView> {
      const goals = await views(includeArchived);
      const accounts = openAccounts().flatMap(view => {
        const region = regionOf(view.country);
        return view.currencies.includes(goalCurrency[region]) ? [{ id: view.id, title: accountTitle(view), region, currency: goalCurrency[region] }] : [];
      });
      return { today: deps.today(), goals, accounts };
    },
    /** Goal views for the forecast (active only). */
    active: () => views(false),

    save(actor: Actor, input: GoalInput) {
      requireAccount(input.account, input.region);
      return registryTransaction(deps.db, () => {
        const previous = current().find(row => row.id === input.id);
        // Moving to another account drops the allocation: it was a share of the old balance.
        const allocatedMinor = previous && previous.account === input.account ? previous.allocatedMinor : null;
        const body: Omit<Goal, "id"> = { title: input.title.trim(), kind: input.kind, region: input.region, targetMinor: input.targetMinor,
          cushionMonths: input.cushionMonths, deadline: input.deadline, account: input.account, contributionMinor: input.contributionMinor, allocatedMinor,
          startedOn: previous?.startedOn ?? deps.today(), archived: previous?.archived ?? false };
        return write(actor, input.id, body, previous ? "goals.change" : "goals.create");
      });
    },

    archive(actor: Actor, id: string, archived: boolean) {
      return registryTransaction(deps.db, () => {
        const previous = current().find(row => row.id === id);
        if (!previous) throw new GoalError("not_found", "Цель не найдена.");
        const { id: _, ...body } = previous;
        if (!archived) {
          checkAllocations(previous.account, [...current().filter(row => row.id !== id), { ...previous, archived: false }]);
        }
        const result = write(actor, id, { ...body, archived }, archived ? "goals.archive" : "goals.restore");
        return { id, changed: result.changed };
      });
    },

    allocate(actor: Actor, input: { account: string; rows: { goal: string; minor: string | null }[] }) {
      return registryTransaction(deps.db, () => {
        const goals = current();
        const unique = new Set(input.rows.map(row => row.goal));
        if (unique.size !== input.rows.length) throw new GoalError("invalid", "Цель повторяется в распределении.");
        const next = goals.map(row => {
          const change = input.rows.find(item => item.goal === row.id);
          return change ? { ...row, allocatedMinor: change.minor } : row;
        });
        for (const row of input.rows) {
          const found = goals.find(item => item.id === row.goal);
          if (!found || found.archived) throw new GoalError("not_found", "Цель не найдена или в архиве.");
          if (found.account !== input.account) throw new GoalError("invalid", `Цель «${found.title}» копится на другом счёте.`);
        }
        checkAllocations(input.account, next);
        let changed = 0;
        for (const row of next) {
          if (!unique.has(row.id)) continue;
          const { id, ...body } = row;
          if (write(actor, id, body, "goals.allocate").changed) changed++;
        }
        return { changed };
      });
    },

    history(id: string) {
      const rows = store.history(id);
      if (!rows.length) throw new GoalError("not_found", "Цель не найдена.");
      return { rows: rows.map(row => ({ version: row.version, at: row.at, author: row.author, body: row.body })) };
    },
  };
}

export type Goals = ReturnType<typeof createGoals>;
