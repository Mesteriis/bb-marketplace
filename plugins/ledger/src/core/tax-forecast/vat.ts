import { validDate } from "./calendar.ts";
import { ratio, readMinor } from "./money.ts";
import type { CashVatEntry, Period, VatEntry } from "./types.ts";

function contains(period: Period, date: string): boolean {
  return period.from <= date && date <= period.through;
}

export function vatBalance(entries: readonly VatEntry[] | undefined, period: Period, issues: string[]): bigint {
  if (!entries) {
    issues.push("entries");
    return 0n;
  }
  return entries.reduce((balance, entry, i) => {
    const field = `entries[${i}]`;
    if (!validDate(entry.recognizedOn)) {
      issues.push(`invalid-${field}.recognizedOn`);
      return balance;
    }
    if (!contains(period, entry.recognizedOn)) return balance;
    const quota = readMinor(entry.vatMinor, `${field}.vatMinor`, issues, true);
    if (quota === null) return balance;
    return balance + (entry.side === "output" ? quota : -quota);
  }, 0n);
}

export function cashVatBalance(entries: readonly CashVatEntry[] | undefined, period: Period, issues: string[]): bigint {
  if (!entries) {
    issues.push("entries");
    return 0n;
  }
  return entries.reduce((balance, entry, i) => {
    const field = `entries[${i}]`;
    if (!validDate(entry.occurredOn)) {
      issues.push(`invalid-${field}.occurredOn`);
      return balance;
    }
    const cutOff = `${Number(entry.occurredOn.slice(0, 4)) + 1}-12-31`;
    if (entry.occurredOn > period.through || cutOff < period.from) return balance;
    const gross = readMinor(entry.grossMinor, `${field}.grossMinor`, issues);
    const quota = readMinor(entry.vatMinor, `${field}.vatMinor`, issues);
    if (gross === null || quota === null) return balance;
    if (gross === 0n || quota > gross) {
      issues.push(`invalid-${field}.grossMinor`);
      return balance;
    }
    if (!entry.payments) {
      issues.push(`${field}.payments`);
      return balance;
    }

    let totalPaid = 0n;
    let paidBefore = 0n;
    let paidThrough = 0n;
    for (const [j, payment] of entry.payments.entries()) {
      if (!validDate(payment.date) || payment.date < entry.occurredOn) {
        issues.push(`invalid-${field}.payments[${j}].date`);
        continue;
      }
      const amount = readMinor(payment.grossMinor, `${field}.payments[${j}].grossMinor`, issues);
      if (amount === null) continue;
      totalPaid += amount;
      if (payment.date < period.from) paidBefore += amount;
      if (payment.date <= period.through) paidThrough += amount;
    }
    if (totalPaid > gross) {
      issues.push(`invalid-${field}.payments-total`);
      return balance;
    }
    // Cumulative rounding avoids losing or adding cents across partial payments.
    const recognizedThrough = cutOff <= period.through ? quota : ratio(quota, paidThrough, gross);
    const recognized = recognizedThrough - ratio(quota, paidBefore, gross);
    return balance + (entry.side === "output" ? recognized : -recognized);
  }, 0n);
}
