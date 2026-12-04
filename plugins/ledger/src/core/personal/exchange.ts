// Currency exchange with the owner's own money: roubles sent to someone in Russia, euros back in cash or by transfer.
// Neither income nor spending; shown apart, and a linked pair shows the deal's rate for reference. Sums of the two
// currencies are never added up.
import { z } from "zod";
import type { Region } from "./summary.ts";

const main: Record<Region, string> = { ES: "EUR", RU: "RUB" };

/** Roubles per euro of a pair, to two decimals rounded half up: «95,24»; `null` without euros. */
export function exchangeRate(rubMinor: string, eurMinor: string) {
  const rub = BigInt(rubMinor.replace(/^-/u, ""));
  const eur = BigInt(eurMinor.replace(/^-/u, ""));
  if (eur === 0n) return null;
  const hundredths = (rub * 200n + eur) / (2n * eur);
  return `${hundredths / 100n},${String(hundredths % 100n).padStart(2, "0")}`;
}

export type ExchangeRow = { date: string; minor: string; currency: string; region: Region; sphere: string };
export type ExchangeRegion = { currency: string; outMinor: string; inMinor: string; count: number };

/** The month's exchange in each region's own currency: what left and what came. */
export function exchangeMonth(month: string, rows: readonly ExchangeRow[]): Record<Region, ExchangeRegion> {
  const totals: Record<Region, { out: bigint; in: bigint; count: number }> = { ES: { out: 0n, in: 0n, count: 0 }, RU: { out: 0n, in: 0n, count: 0 } };
  for (const row of rows) {
    if (row.sphere !== "exchange" || !row.date.startsWith(month) || row.currency !== main[row.region]) continue;
    const value = BigInt(row.minor);
    const own = totals[row.region];
    if (value < 0n) own.out -= value;
    else own.in += value;
    own.count++;
  }
  const view = (region: Region) => ({ currency: main[region], outMinor: totals[region].out.toString(), inMinor: totals[region].in.toString(),
    count: totals[region].count });
  return { ES: view("ES"), RU: view("RU") };
}

const operationKey = z.strictObject({ account: z.string().min(1).max(256), id: z.string().min(1).max(256) });
export const exchangePairView = z.strictObject({
  from: operationKey.extend({ date: z.iso.date(), minor: z.string(), currency: z.string(), description: z.string() }),
  to: operationKey.extend({ date: z.iso.date(), minor: z.string(), currency: z.string(), description: z.string() }),
  /** Units of the sent currency per unit of the received one, «95,24»; for reference. */
  rate: z.string().nullable(), at: z.iso.datetime(),
});
export type ExchangePairView = z.output<typeof exchangePairView>;
export const exchangeRegion = z.strictObject({
  currency: z.string(), outMinor: z.string(), inMinor: z.string(), count: z.int().nonnegative(),
});

export const exchangeRpcSchemas = {
  /** Links a debit marked «обмен» with a credit in another currency marked «обмен»: the deal's rate is kept. */
  "personal.linkExchange": { input: z.strictObject({ from: operationKey, to: operationKey }), output: exchangePairView },
  "personal.unlinkExchange": { input: z.strictObject({ from: operationKey, to: operationKey }), output: z.strictObject({ changed: z.boolean() }) },
  "personal.exchanges": {
    input: z.strictObject({ month: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/u).optional() }),
    output: z.strictObject({ pairs: exchangePairView.array() }),
  },
};
