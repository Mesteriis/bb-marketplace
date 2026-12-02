import type { Deadline, Period } from "./types.ts";

function iso(year: number, month: number, day: number): string {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

export function validDate(value: string): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function periodFor(year: number, month: number, cadence: "monthly" | "quarterly" | "annual"): Period {
  const size = cadence === "annual" ? 12 : cadence === "quarterly" ? 3 : 1;
  const finalMonth = Math.ceil(month / size) * size;
  return { year, from: iso(year, finalMonth - size + 1, 1), through: iso(year, finalMonth + 1, 0) };
}

// AEAT 2026 calendar, monthly periods with a deadline in filing year 2026.
const monthly2026 = [
  ["2026-03-02", "2026-02-25"], ["2026-03-30", "2026-03-25"],
  ["2026-04-30", "2026-04-27"], ["2026-06-01", "2026-05-27"],
  ["2026-06-30", "2026-06-25"], ["2026-07-30", "2026-07-27"],
  ["2026-08-31", "2026-08-26"], ["2026-09-30", "2026-09-25"],
  ["2026-10-30", "2026-10-27"], ["2026-11-30", "2026-11-25"],
  ["2026-12-30", "2026-12-24"],
] as const;

export function filingDeadline(period: Period, cadence: "monthly" | "quarterly" | "annual",
  debitAvailable = true): Deadline {
  const endMonth = Number(period.through.slice(5, 7));
  const next = new Date(Date.UTC(period.year, endMonth, 1));
  const filingYear = next.getUTCFullYear();
  const month = next.getUTCMonth() + 1;
  const monthly = cadence === "monthly";
  const dueDay = monthly || endMonth === 12 ? 30 : 20;
  const published = monthly && filingYear === 2026 ? monthly2026[endMonth - 1] : undefined;
  return {
    status: filingYear === 2026 ? "published" : "statutory",
    filingYear,
    opensOn: iso(filingYear, month, 1),
    dueOn: published?.[0] ?? (monthly && endMonth === 1
      ? iso(filingYear, month + 1, 0)
      : iso(filingYear, month, dueDay)),
    debitBy: debitAvailable ? published?.[1] ?? iso(filingYear, month, dueDay - 5) : null,
    event: "filing",
  };
}

export function automaticCharge(year: number, month: number): Deadline {
  return {
    status: "statutory", filingYear: year, opensOn: null, dueOn: iso(year, month, 20),
    debitBy: null, event: "automatic-charge",
  };
}
