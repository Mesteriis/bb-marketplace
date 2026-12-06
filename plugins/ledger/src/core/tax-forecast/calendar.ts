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

/** Easter Sunday of a year (the Gregorian computus): Good Friday is two days before. */
function easter(year: number) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return iso(year, month, ((h + l - 7 * m + 114) % 31) + 1);
}
/** National holidays common to all of Spain (fixed ones and Good Friday); regional and local ones are not known here. */
const nationalHolidays = ["01-01", "01-06", "05-01", "08-15", "10-12", "11-01", "12-06", "12-08", "12-25"];
const shift = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);

/**
 * The day itself when it is a working day, else the next one: a deadline on a Saturday, a Sunday or a national holiday moves
 * on (Ley 39/2015 art. 30.5; the IV quarter of 2026 is due on 01.02.2027). Only national holidays are known here. The AEAT
 * calendar also says «Si el vencimiento coincide con una festividad local o autonómica, el plazo finaliza el primer día hábil
 * siguiente … excepto para el modelo 369» (sede.agenciatributaria.gob.es, calendario del contribuyente 2026, «Vencimientos
 * en días inhábiles», checked 2026-12-06) without naming whose locality: a regional or local holiday may move a deadline
 * one day later than shown — a question for the accountant.
 */
export function nextWorkingDay(day: string): string {
  let own = day;
  for (;;) {
    const weekday = new Date(`${own}T00:00:00Z`).getUTCDay();
    const year = Number(own.slice(0, 4));
    if (weekday !== 0 && weekday !== 6 && !nationalHolidays.includes(own.slice(5)) && own !== shift(easter(year), -2)) return own;
    own = shift(own, 1);
  }
}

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
    dueOn: published?.[0] ?? nextWorkingDay(monthly && endMonth === 1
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
