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
  /** The client who reimburses it: the charge comes back («к возмещению»). */
  reimbursedBy: z.string().nullable(),
});
export type ExpectedPayment = z.output<typeof expectedPayment>;
export const forecastTotal = z.strictObject({
  region, currency: z.string(), sphere: subscriptionSphere, minor: z.string(), count: z.int().positive(),
  /** Of `minor`, what clients reimburse. */
  reimbursableMinor: z.string(),
});
export const forecastSchema = z.strictObject({
  from: z.iso.date(), to: z.iso.date(), payments: expectedPayment.array(),
  /** Active subscriptions only. */
  totals: forecastTotal.array(),
  /** «Под вопросом»: subscriptions possibly cancelled, kept apart from the totals. */
  doubtful: forecastTotal.array(),
});
export type Forecast = z.output<typeof forecastSchema>;

const regionOrder = { ES: 0, RU: 1 } as const;
const sphereOrder = { personal: 0, business: 1 } as const;

/**
 * Charges expected from today to the horizon (both inclusive): every visible subscription not cancelled, from its next
 * date by whole periods (a next date already past moves forward by periods), before its cancellation day if the owner set
 * one ahead. «Possibly cancelled» ones count apart («под вопросом») and only up to three periods after their last charge —
 * after that they are «likely cancelled» and out, like cancelled ones.
 */
export function forecast(subscriptions: readonly Pick<Subscription, "id" | "title" | "nextDate" | "period" | "expectedMinor"
  | "currency" | "region" | "sphere" | "state" | "hidden" | "lastDate" | "cancelledOn" | "confidence" | "reimbursedBy" | "clientGone" | "duplicateOf">[], today: string,
  range: Horizon): Forecast {
  const to = range === "30d" ? addDays(today, 30) : addMonths(today, 12);
  const payments: ExpectedPayment[] = [];
  for (const row of subscriptions) {
    // «Похоже на подписку» waits for the owner's word: out of the forecast until he confirms it.
    // A manual twin of a found subscription: the found one is in the forecast, not both.
    if (row.hidden || row.duplicateOf || row.confidence !== "high" || row.state === "cancelled" || row.state === "likely_cancelled"
      || row.expectedMinor === "0") continue;
    const lifetime = row.state === "maybe_cancelled" && row.lastDate ? addPeriods(row.lastDate, row.period, 3) : null;
    for (let step = 0, date = row.nextDate; date <= to && step < 5000; date = addPeriods(row.nextDate, row.period, ++step)) {
      if (date < today) continue;
      if ((lifetime && date > lifetime) || (row.cancelledOn && date >= row.cancelledOn)) break;
      payments.push({ subscriptionId: row.id, title: row.title, date, minor: row.expectedMinor, currency: row.currency,
        region: row.region, sphere: row.sphere, state: row.state, reimbursedBy: row.clientGone ? null : row.reimbursedBy });
    }
  }
  payments.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, "ru") || a.subscriptionId.localeCompare(b.subscriptionId));
  const total = (rows: readonly ExpectedPayment[]) => {
    const groups = new Map<string, { region: "ES" | "RU"; currency: string; sphere: "personal" | "business"; minor: bigint; count: number;
      reimbursable: bigint }>();
    for (const row of rows) {
      const key = JSON.stringify([row.region, row.currency, row.sphere]);
      const group = groups.get(key) ?? { region: row.region, currency: row.currency, sphere: row.sphere, minor: 0n, count: 0, reimbursable: 0n };
      group.minor += BigInt(row.minor);
      if (row.reimbursedBy) group.reimbursable += BigInt(row.minor);
      group.count++;
      groups.set(key, group);
    }
    return [...groups.values()].sort((a, b) => regionOrder[a.region] - regionOrder[b.region]
      || a.currency.localeCompare(b.currency) || sphereOrder[a.sphere] - sphereOrder[b.sphere])
      .map(({ reimbursable, ...row }) => ({ ...row, minor: row.minor.toString(), reimbursableMinor: reimbursable.toString() }));
  };
  return { from: today, to, payments, totals: total(payments.filter(row => row.state !== "maybe_cancelled")),
    doubtful: total(payments.filter(row => row.state === "maybe_cancelled")) };
}
