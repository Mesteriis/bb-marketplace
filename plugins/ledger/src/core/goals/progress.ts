// What a goal has saved, what it needs a month and how it goes. Saved: the account's balance when the goal is alone on it,
// otherwise the owner's allocation. Contributions round up to 10 € / 1 000 ₽; a cushion's sum follows the budget.
import { daysBetween } from "../subscriptions/dates.ts";
import { goalCurrency, type Goal } from "./model.ts";

type Region = Goal["region"];
/** Rounded up to 10 € or 1 000 ₽ (as the budget's limit proposals). */
export const contributionStep: Record<Region, bigint> = { ES: 1_000n, RU: 100_000n };

const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;

/** Contributions left: the months from this one to the deadline's, both included (04.12.2026 → 30.06.2027 is 7). */
export function contributionsLeft(today: string, deadline: string) {
  return Math.max(0, monthIndex(deadline) - monthIndex(today) + 1);
}

/** «Осталось ÷ взносов до срока», rounded up to the region's step; `null` — no deadline, or it is past. */
export function requiredContribution(input: { region: Region; remainingMinor: string; today: string; deadline: string | null }) {
  const remaining = BigInt(input.remainingMinor);
  if (remaining <= 0n) return "0";
  if (input.deadline === null) return null;
  const count = BigInt(contributionsLeft(input.today, input.deadline));
  if (count === 0n) return null;
  const step = contributionStep[input.region];
  return ((remaining + count * step - 1n) / (count * step) * step).toString();
}

/** A cushion: N × (the month's mandatory payments + the month's budget). */
export function cushionTarget(input: { months: number; mandatoryMinor: string; budgetMinor: string }) {
  return (BigInt(input.months) * (BigInt(input.mandatoryMinor) + BigInt(input.budgetMinor))).toString();
}

const grouped = (minor: bigint) => {
  const negative = minor < 0n;
  const value = negative ? -minor : minor;
  const whole = (value / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/gu, " ");
  return `${negative ? "−" : ""}${whole},${(value % 100n).toString().padStart(2, "0")}`;
};

/** An allocation over an account: its sum may not pass the balance. `null` — fine. */
export function allocationError(balanceMinor: string | null, rows: readonly string[]) {
  if (balanceMinor === null) return "У счёта нет остатка: распределять нечего.";
  const total = rows.reduce((sum, row) => sum + BigInt(row), 0n);
  const balance = BigInt(balanceMinor);
  return total > balance ? `Распределено ${grouped(total)} больше остатка счёта ${grouped(balance < 0n ? 0n : balance)}.` : null;
}

export type GoalBalance = { currency: string; minor: string | null; on: string | null };
export type CushionBase = { mandatoryMinor: string; budgetMinor: string };
export type GoalState = "reached" | "overdue" | "behind" | "on_track";
export type GoalView = Goal & {
  currency: string;
  /** The goal's sum: its own, or the cushion's from the budget; `null` — a cushion without a budget to count from. */
  targetMinor: string | null;
  cushion: CushionBase | null;
  /** `null` — the account has no balance («нет данных»). */
  savedMinor: string | null;
  leftMinor: string | null;
  contribution: { minor: string; source: "owner" | "computed" } | null;
  /** Saved by today on an even schedule; `null` when reached or without a schedule. */
  expectedByTodayMinor: string | null;
  state: GoalState;
  storage: { id: string; balanceMinor: string | null; on: string | null; goals: number; allocatedMinor: string; unallocatedMinor: string | null;
    /** The allocations pass the balance (it fell after they were made). */
    over: boolean };
  note: string | null;
};

/** Every goal with what it saved, needs and how it goes; archived goals too (the screen filters them). */
export function goalViews(input: { today: string; goals: readonly Goal[]; balances: ReadonlyMap<string, GoalBalance>;
  cushion: Record<Region, CushionBase | null> }): GoalView[] {
  const active = input.goals.filter(row => !row.archived);
  const byAccount = new Map<string, Goal[]>();
  for (const row of active) byAccount.set(row.account, [...byAccount.get(row.account) ?? [], row]);
  return input.goals.map(row => {
    const currency = goalCurrency[row.region];
    const raw = input.balances.get(row.account);
    const balance = raw && raw.currency === currency ? raw : null;
    const neighbours = byAccount.get(row.account) ?? [row];
    const allocated = neighbours.reduce((sum, item) => sum + BigInt(item.allocatedMinor ?? "0"), 0n);
    const balanceMinor = balance?.minor ?? null;
    const alone = neighbours.length === 1;
    const saved = row.allocatedMinor !== null ? row.allocatedMinor
      : balanceMinor === null ? null
      : alone ? (BigInt(balanceMinor) > 0n ? balanceMinor : "0") : "0";
    const cushion = row.kind === "cushion" ? input.cushion[row.region] : null;
    const target = row.kind === "cushion"
      ? cushion ? cushionTarget({ months: row.cushionMonths!, mandatoryMinor: cushion.mandatoryMinor, budgetMinor: cushion.budgetMinor }) : null
      : row.targetMinor;
    const left = target === null || saved === null ? null : (() => {
      const value = BigInt(target) - BigInt(saved);
      return (value > 0n ? value : 0n).toString();
    })();
    const reached = left === "0";
    const contribution = reached ? { minor: "0", source: "computed" as const }
      : row.contributionMinor ? { minor: row.contributionMinor, source: "owner" as const }
      : left === null ? null
      : (() => {
        const minor = requiredContribution({ region: row.region, remainingMinor: left, today: input.today, deadline: row.deadline });
        return minor === null ? null : { minor, source: "computed" as const };
      })();
    let expected: bigint | null = null;
    if (!reached && target !== null) {
      if (row.deadline) {
        const total = daysBetween(row.startedOn, row.deadline);
        const gone = Math.min(Math.max(daysBetween(row.startedOn, input.today), 0), Math.max(total, 0));
        expected = total <= 0 ? BigInt(target) : BigInt(target) * BigInt(gone) / BigInt(total);
      } else if (row.contributionMinor) {
        const months = Math.max(0, monthIndex(input.today) - monthIndex(row.startedOn));
        const value = BigInt(row.contributionMinor) * BigInt(months);
        expected = value < BigInt(target) ? value : BigInt(target);
      }
    }
    const state: GoalState = reached ? "reached"
      : row.deadline && row.deadline < input.today ? "overdue"
      : expected !== null && saved !== null && BigInt(saved) < expected ? "behind" : "on_track";
    const unallocated = balanceMinor === null ? null : BigInt(balanceMinor) - allocated;
    const note = balance === null && raw ? `Счёт не в ${currency}: цель видит только ${currency}.`
      : saved === null ? "Нет данных: у счёта нет остатка."
      : !alone && row.allocatedMinor === null ? "На счёте несколько целей: распределите остаток."
      : contribution === null && !reached ? "Задайте взнос или срок."
      : target === null ? "Подушке не из чего считаться: нет обязательных платежей и бюджета." : null;
    return {
      ...row, currency, targetMinor: target, cushion, savedMinor: saved, leftMinor: left, contribution,
      expectedByTodayMinor: expected === null ? null : expected.toString(), state,
      storage: { id: row.account, balanceMinor, on: balance?.on ?? null, goals: neighbours.length, allocatedMinor: allocated.toString(),
        unallocatedMinor: unallocated === null ? null : (unallocated > 0n ? unallocated : 0n).toString(), over: unallocated !== null && unallocated < 0n },
      note,
    };
  });
}
