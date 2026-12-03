// Expected subscription charges ahead: the input of the envelopes and the tax target. Spain and Russia apart, every
// currency on its own, personal and autónomo apart; nothing is converted.
import { z } from "zod";
import { addDays, addMonths, addPeriods } from "./dates.ts";
import { region, subscriptionSphere, subscriptionState, type Subscription } from "./model.ts";

export const horizon = z.enum(["30d", "12m"]);
export type Horizon = z.output<typeof horizon>;

export const expectedPayment = z.strictObject({
  subscriptionId: z.string(), title: z.string(), date: z.iso.date(), minor: z.string(), currency: z.string(), region,
  sphere: subscriptionSphere, state: subscriptionState,
});
export type ExpectedPayment = z.output<typeof expectedPayment>;
export const forecastTotal = z.strictObject({
  region, currency: z.string(), sphere: subscriptionSphere, minor: z.string(), count: z.int().positive(),
});
export const forecastSchema = z.strictObject({
  from: z.iso.date(), to: z.iso.date(), payments: expectedPayment.array(), totals: forecastTotal.array(),
});
export type Forecast = z.output<typeof forecastSchema>;

const regionOrder = { ES: 0, RU: 1 } as const;
const sphereOrder = { personal: 0, business: 1 } as const;

/**
 * Charges expected from today to the horizon (both inclusive): every visible subscription that is not cancelled, from
 * its next date by whole periods; a next date already past moves forward by periods. «Possibly cancelled» ones stay in
 * with their state (the next parts decide); «likely cancelled» ones — three periods without a charge — stay out.
 */
export function forecast(subscriptions: readonly Pick<Subscription, "id" | "title" | "nextDate" | "period" | "expectedMinor"
  | "currency" | "region" | "sphere" | "state" | "hidden">[], today: string, range: Horizon): Forecast {
  const to = range === "30d" ? addDays(today, 30) : addMonths(today, 12);
  const payments: ExpectedPayment[] = [];
  for (const row of subscriptions) {
    if (row.hidden || row.state === "cancelled" || row.state === "likely_cancelled" || row.expectedMinor === "0") continue;
    for (let step = 0, date = row.nextDate; date <= to && step < 5000; date = addPeriods(row.nextDate, row.period, ++step)) {
      if (date < today) continue;
      payments.push({ subscriptionId: row.id, title: row.title, date, minor: row.expectedMinor, currency: row.currency,
        region: row.region, sphere: row.sphere, state: row.state });
    }
  }
  payments.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, "ru") || a.subscriptionId.localeCompare(b.subscriptionId));
  const groups = new Map<string, { region: "ES" | "RU"; currency: string; sphere: "personal" | "business"; minor: bigint; count: number }>();
  for (const row of payments) {
    const key = JSON.stringify([row.region, row.currency, row.sphere]);
    const group = groups.get(key) ?? { region: row.region, currency: row.currency, sphere: row.sphere, minor: 0n, count: 0 };
    group.minor += BigInt(row.minor);
    group.count++;
    groups.set(key, group);
  }
  const totals = [...groups.values()].sort((a, b) => regionOrder[a.region] - regionOrder[b.region]
    || a.currency.localeCompare(b.currency) || sphereOrder[a.sphere] - sphereOrder[b.sphere])
    .map(row => ({ ...row, minor: row.minor.toString() }));
  return { from: today, to, payments, totals };
}
