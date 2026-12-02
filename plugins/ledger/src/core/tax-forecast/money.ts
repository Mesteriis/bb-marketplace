import type { Minor } from "./types.ts";

export function readMinor(value: Minor | undefined, field: string, issues: string[], signed = false): bigint | null {
  if (value === undefined) {
    issues.push(field);
    return null;
  }
  if (typeof value !== "string" || !/^-?\d+$/.test(value)) {
    issues.push(`invalid-${field}`);
    return null;
  }
  const amount = BigInt(value);
  if (!signed && amount < 0n) {
    issues.push(`invalid-${field}`);
    return null;
  }
  return amount;
}

export function nonnegative(amount: bigint): bigint {
  return amount > 0n ? amount : 0n;
}

/** Forecast rounding to the nearest cent, ties away from zero. */
export function ratio(amount: bigint, numerator: bigint, denominator: bigint): bigint {
  if (amount < 0n) return -ratio(-amount, numerator, denominator);
  return (amount * numerator * 2n + denominator) / (denominator * 2n);
}
