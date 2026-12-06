import { z } from "zod";
import { month } from "../billing/contracts.ts";
import { settlement } from "../registry/model.ts";
import { payrollPendingSchema } from "../payroll/overview.ts";

const minor = z.string().regex(/^-?\d+$/);

/** The owner's overview of one contract and month; read-only, from data Ledger already keeps. */
export const overviewSummary = z.strictObject({
  currency: settlement.shape.currency,
  contour: settlement.shape.contour,
  /** The chosen month and the five before it, oldest first, in the contract's currency. */
  months: z.array(z.strictObject({ id: month, receivedMinor: minor, spentMinor: minor })),
  /** The chosen month's expenses in other currencies: shown apart, never added to the contract's currency. */
  otherExpenses: z.array(z.strictObject({ currency: z.string(), minor })),
  /** Incoming operations on the contract's account not yet reconciled, by month (the chosen and the previous). */
  bank: z.array(z.strictObject({ month, count: z.int().positive(), minor })),
  /** The chosen month's close for an autónomo contract once the month is over. */
  close: z.strictObject({ version: z.int().positive().nullable(), step: z.enum(["time", "meetings", "calculation", "closed"]) }).nullable(),
  /** Calendar meetings of the month still waiting for the owner; null without the time scope or for employment. */
  meetings: z.int().nonnegative().nullable(),
  /** Meetings of the month without a task: information only, they do not hold the close. */
  unassignedMeetings: z.int().nonnegative().nullable(),
  /**
   * The business's general expenses of the chosen month in the contract's currency: `included` when they are this
   * client's (the business's only autónomo client), otherwise shown apart and not deducted; null when not this
   * client's to see.
   */
  general: z.strictObject({ minor, included: z.boolean(), among: z.literal("businesses").optional() }).nullable(),
  /** Closed months without an issued invoice, up to the chosen month. */
  invoicesToIssue: z.array(z.strictObject({ month, version: z.int().positive(),
    /** A Ledger draft already holds the month's calculation (K1c): «черновик счёта есть». */
    draft: z.literal(true).optional() })),
  /** The month's open checks other than time and meetings (those have their own rows), e.g. «Проверить чек». */
  checks: z.array(z.strictObject({ id: z.enum(["expenses", "bank"]), title: z.string() })),
  /**
   * The contract's client's expenses «к компенсации» and «в счёте», still unpaid, per currency (never summed across
   * currencies); null without the expenses right.
   */
  compensation: z.strictObject({ client: z.string(), due: z.array(z.strictObject({ currency: z.string(), minor })) }).nullable().optional(),
  /**
   * What the client owes on this contract by the settlements register (K1), per currency; a negative rest is an
   * advance. Absent without the archive right.
   */
  receivable: z.array(z.strictObject({ currency: z.string(), minor: z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u), advanceMinor: minor })).optional(),
  /** «Взаиморасчёты не сверены…»: the receivable above is the posted register's, a correction waits for the owner. */
  receivableWarning: z.string().optional(),
  /** Parts that could not be read: they are empty above, and the screen says so where they would be. */
  problems: z.array(z.strictObject({ part: z.enum(["money", "bank", "close", "meetings", "checks"]), message: z.string() })),
  /** An employment contract's payroll reconciliation: what waits for the owner. Absent for autónomo. */
  payroll: payrollPendingSchema.optional(),
});
export type OverviewSummary = z.output<typeof overviewSummary>;

export const overviewInput = z.strictObject({ clientId: z.string(), contractId: z.string(), month });

/** The chosen month and the five months before it, oldest first. */
export function overviewMonths(last: string, count = 6) {
  const [year, number] = last.split("-").map(Number);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(year, number - 1 - (count - 1 - index), 1));
    return date.toISOString().slice(0, 7);
  });
}

/**
 * Expenses by month in the contract's currency, and the chosen month's expenses in other currencies apart:
 * amounts in different currencies are never summed together.
 */
export function expenseTotals(rows: readonly { date: string; minor: string; currency: string }[], currency: string,
  months: readonly string[], chosen: string) {
  const spent = new Map<string, bigint>();
  const other = new Map<string, bigint>();
  for (const row of rows) {
    const period = row.date.slice(0, 7);
    if (!months.includes(period)) continue;
    if (row.currency === currency) spent.set(period, (spent.get(period) ?? 0n) + BigInt(row.minor));
    else if (period === chosen) other.set(row.currency, (other.get(row.currency) ?? 0n) + BigInt(row.minor));
  }
  return {
    spent,
    other: [...other].sort(([a], [b]) => a.localeCompare(b)).map(([code, value]) => ({ currency: code, minor: value.toString() })),
  };
}

/**
 * Whose general expenses these are. A general expense carries no business: it is the autónomo business's cost when
 * there is one such business, and its only autónomo client bears it; with several autónomo clients it is shown but
 * not split. With several autónomo businesses it is shown apart at every autónomo client, deducted from none.
 * Employment contracts do not see them.
 */
export function generalShare({ contour, business, client, autonomo }: {
  contour: string; business: string; client: string; autonomo: readonly { business: string; client: string }[];
}): "included" | "unallocated" | "unassigned" | "hidden" {
  if (contour !== "autonomo" || !autonomo.some(row => row.business === business && row.client === client)) return "hidden";
  const owners = new Set(autonomo.map(row => row.business));
  // Several autónomo businesses: whose they are is unknown, so every autónomo client sees them apart, never silently lost.
  if (owners.size > 1) return "unassigned";
  const clients = new Set(autonomo.map(row => row.client));
  return clients.size === 1 ? "included" : "unallocated";
}

/** Where an unclosed month stands on the close path, from its checks. The rate is known only to the close screen. */
export function closeStepOf(version: number | null, checks: readonly { id: string; completed: boolean }[]) {
  if (version !== null) return "closed" as const;
  const open = (id: string) => checks.some(check => check.id === id && !check.completed);
  return open("time") ? "time" as const : open("meetings") ? "meetings" as const : "calculation" as const;
}
