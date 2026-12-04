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

/**
 * What each active goal of an account holds. Alone without an allocation — the balance up to the goal's sum (the rest is
 * free money); otherwise its allocation, never above its sum. When the balance fell below the allocations, each goal is cut
 * in proportion to its allocation so that together they hold the balance (cents left go to the goals in order).
 */
function savedOnAccount(goals: readonly { id: string; allocatedMinor: string | null; target: bigint | null }[], balance: bigint | null) {
  const result = new Map<string, bigint | null>();
  if (balance === null) {
    for (const row of goals) result.set(row.id, row.allocatedMinor === null ? null : BigInt(row.allocatedMinor));
  } else if (goals.length === 1 && goals[0].allocatedMinor === null) {
    const [row] = goals;
    const held = balance > 0n ? balance : 0n;
    result.set(row.id, row.target === null ? 0n : held < row.target ? held : row.target);
  } else {
    const shares = goals.map(row => {
      const own = BigInt(row.allocatedMinor ?? "0");
      return { id: row.id, minor: row.target !== null && own > row.target ? row.target : own };
    });
    const total = shares.reduce((sum, row) => sum + row.minor, 0n);
    const held = balance > 0n ? balance : 0n;
    if (total <= held) for (const row of shares) result.set(row.id, row.minor);
    else {
      const cut = shares.map(row => ({ id: row.id, minor: total === 0n ? 0n : row.minor * held / total }));
      let rest = held - cut.reduce((sum, row) => sum + row.minor, 0n);
      for (const row of cut) {
        if (rest > 0n && shares.find(item => item.id === row.id)!.minor > row.minor) {
          row.minor += 1n;
          rest -= 1n;
        }
        result.set(row.id, row.minor);
      }
    }
  }
  return result;
}

/** Every goal with what it saved, needs and how it goes; archived goals too (the screen filters them). */
export function goalViews(input: { today: string; goals: readonly Goal[]; balances: ReadonlyMap<string, GoalBalance>;
  cushion: Record<Region, CushionBase | null> }): GoalView[] {
  const targetOf = (row: Goal) => {
    if (row.kind !== "cushion") return row.targetMinor;
    const base = input.cushion[row.region];
    return base ? cushionTarget({ months: row.cushionMonths!, mandatoryMinor: base.mandatoryMinor, budgetMinor: base.budgetMinor }) : null;
  };
  const balanceOf = (row: Goal) => {
    const raw = input.balances.get(row.account);
    return raw && raw.currency === goalCurrency[row.region] ? raw : null;
  };
  const active = input.goals.filter(row => !row.archived);
  const byAccount = new Map<string, Goal[]>();
  for (const row of active) byAccount.set(row.account, [...byAccount.get(row.account) ?? [], row]);
  const held = new Map<string, bigint | null>();
  for (const [, goals] of byAccount) {
    const balance = balanceOf(goals[0])?.minor ?? null;
    for (const [id, minor] of savedOnAccount(goals.map(row => {
      const target = targetOf(row);
      return { id: row.id, allocatedMinor: row.allocatedMinor, target: target === null ? null : BigInt(target) };
    }), balance === null ? null : BigInt(balance))) held.set(id, minor);
  }
  return input.goals.map(row => {
    const currency = goalCurrency[row.region];
    const raw = input.balances.get(row.account);
    const balance = balanceOf(row);
    const neighbours = byAccount.get(row.account) ?? [row];
    const allocated = neighbours.reduce((sum, item) => sum + BigInt(item.allocatedMinor ?? "0"), 0n);
    // What the goals of the account hold by their allocations, each up to its sum: the rest of the balance is unallocated.
    const claimed = neighbours.reduce((sum, item) => {
      if (item.allocatedMinor === null) return sum;
      const own = BigInt(item.allocatedMinor);
      const sumOf = targetOf(item);
      return sum + (sumOf !== null && own > BigInt(sumOf) ? BigInt(sumOf) : own);
    }, 0n);
    const balanceMinor = balance?.minor ?? null;
    const alone = neighbours.length === 1;
    const target = targetOf(row);
    const cushion = row.kind === "cushion" ? input.cushion[row.region] : null;
    // An archived goal holds nothing: its allocation as it was, for the history.
    const savedValue = row.archived ? (row.allocatedMinor === null ? null : BigInt(row.allocatedMinor)) : held.get(row.id) ?? null;
    const saved = savedValue === null ? null : savedValue.toString();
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
    const overdue = !reached && row.deadline !== null && row.deadline < input.today;
    const state: GoalState = reached ? "reached"
      : overdue ? "overdue"
      : expected !== null && saved !== null && BigInt(saved) < expected ? "behind" : "on_track";
    const unallocated = balanceMinor === null ? null : BigInt(balanceMinor) - claimed;
    const short = !alone || row.allocatedMinor !== null ? (unallocated !== null && unallocated < 0n ? -unallocated : 0n) : 0n;
    const note = overdue ? "Срок прошёл: задайте новый."
      : row.kind === "cushion" && target === null ? "Подушке не из чего считаться: задайте лимиты или обязательные платежи."
      : balance === null && raw ? `Счёт не в ${currency}: цель видит только ${currency}.`
      : saved === null ? "Нет данных: у счёта нет остатка."
      : short > 0n ? `На счёте меньше, чем распределено: ${grouped(short)} — накоплено уменьшено пропорционально.`
      : !alone && row.allocatedMinor === null ? "На счёте несколько целей: распределите остаток."
      : contribution === null && !reached ? "Задайте взнос или срок." : null;
    return {
      ...row, currency, targetMinor: target, cushion, savedMinor: saved, leftMinor: left, contribution,
      expectedByTodayMinor: expected === null ? null : expected.toString(), state,
      storage: { id: row.account, balanceMinor, on: balance?.on ?? null, goals: neighbours.length, allocatedMinor: allocated.toString(),
        unallocatedMinor: unallocated === null ? null : (unallocated > 0n ? unallocated : 0n).toString(), over: short > 0n },
      note,
    };
  });
}
