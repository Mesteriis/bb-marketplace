// Wire contract of the owner's subscriptions.
import { z } from "zod";
import { categoryId } from "../personal/categories.ts";
import { forecastSchema, horizon } from "./forecast.ts";
import {
  charge, dayWindow, descriptionMatch, manualDecision, period, region, subscriptionSphere, subscriptionState, subscriptionView, title,
} from "./model.ts";

const id = z.string().min(1).max(64);
const positiveMinor = manualDecision.shape.minor;

export const subscriptionFilter = z.strictObject({
  region: region.optional(), sphere: subscriptionSphere.optional(), state: subscriptionState.optional(),
  /** Only the ones the owner said are not subscriptions. */
  hidden: z.boolean().optional(),
});
export type SubscriptionFilter = z.output<typeof subscriptionFilter>;

/** A manual subscription; without an account the region is required. */
export const manualInput = z.strictObject({
  id: z.uuid(), title, match: descriptionMatch.optional(), account: z.string().min(1).max(256).optional(),
  minor: positiveMinor, currency: manualDecision.shape.currency, region: region.optional(), period,
  nextDate: z.iso.date(), sphere: subscriptionSphere, category: categoryId.nullable(),
  minMinor: manualDecision.shape.minMinor, maxMinor: manualDecision.shape.maxMinor, day: manualDecision.shape.day,
  /** A registry client who reimburses it. */
  reimbursedBy: manualDecision.shape.reimbursedBy,
});
export type ManualInput = z.output<typeof manualInput>;

/** Fields the owner corrects; `nextDate`, `match`, `account` only on a manual subscription. */
export const subscriptionChange = z.strictObject({
  id, title: title.optional(), period: period.optional(), minor: positiveMinor.optional(), sphere: subscriptionSphere.optional(),
  category: categoryId.nullable().optional(), nextDate: z.iso.date().optional(), match: descriptionMatch.nullable().optional(),
  /** Manual only: amount bounds and day of the template; `null` takes the bound away. */
  minMinor: positiveMinor.nullable().optional(), maxMinor: positiveMinor.nullable().optional(), day: dayWindow.nullable().optional(),
  /** Any subscription: the client who reimburses it, `null` — nobody. */
  reimbursedBy: z.string().min(1).max(64).nullable().optional(),
});
export type SubscriptionChange = z.output<typeof subscriptionChange>;

export const subscriptionOperation = charge.extend({ accountTitle: z.string() });
export type SubscriptionOperation = z.output<typeof subscriptionOperation>;

const applyPreview = z.strictObject({
  id,
  /** Operations that will change. */
  count: z.int().nonnegative(),
  /** Of the differing operations, those the owner labelled by hand: changed only with `overwriteManual`. */
  manual: z.int().nonnegative(), overwriteManual: z.boolean(),
  sphere: subscriptionSphere, category: categoryId.nullable(), token: z.hash("sha256"),
});
export type ApplyPreview = z.output<typeof applyPreview>;

export const subscriptionRpcSchemas = {
  "subscriptions.list": {
    input: subscriptionFilter,
    output: z.strictObject({
      today: z.iso.date(), rows: subscriptionView.array(), upcoming: forecastSchema,
      /** Registry clients «Возмещает» chooses from. */
      clients: z.array(z.strictObject({ id: z.string(), name: z.string() })),
    }),
  },
  "subscriptions.get": {
    input: z.strictObject({ id }),
    output: z.strictObject({
      subscription: subscriptionView, operations: subscriptionOperation.array(),
      /** A manual one's template and bounds; `null` for a found one. */
      template: manualDecision.pick({ match: true, minMinor: true, maxMinor: true, day: true }).nullable(),
    }),
  },
  /** `id` comes with the request, so a repeat returns the subscription made the first time. */
  "subscriptions.create": { input: manualInput, output: subscriptionView },
  "subscriptions.update": { input: subscriptionChange, output: subscriptionView },
  /** `other` becomes part of `id`: its charges join, its own subscription is no longer shown. */
  "subscriptions.merge": { input: z.strictObject({ id, other: id }), output: subscriptionView },
  /** «Да, подписка» for one «Похоже на подписку»: a subscription whatever the search thinks; `false` takes it back. */
  "subscriptions.confirm": { input: z.strictObject({ id, confirmed: z.boolean() }), output: subscriptionView },
  /** «Это не подписка» («Нет»): not shown nor forecast; `hidden: false` brings it back. */
  "subscriptions.hide": { input: z.strictObject({ id, hidden: z.boolean() }), output: subscriptionView },
  /** «Отменена» from a date; `date: null` resumes it. */
  "subscriptions.cancel": { input: z.strictObject({ id, date: z.iso.date().nullable() }), output: subscriptionView },
  /** «Разъединить»: the merged part (`part` from `parts`) is shown on its own again. */
  "subscriptions.unmerge": { input: z.strictObject({ id, part: id }), output: subscriptionView },
  /** «Применить к её операциям»: how many of its operations would take its sphere and category. */
  "subscriptions.previewApply": { input: z.strictObject({ id, overwriteManual: z.boolean().optional() }), output: applyPreview },
  "subscriptions.applyToOperations": {
    input: z.strictObject({ id, confirmation: z.hash("sha256"), overwriteManual: z.boolean().optional() }),
    output: z.strictObject({ id, changed: z.int().nonnegative() }),
  },
  "subscriptions.forecast": { input: z.strictObject({ horizon }), output: forecastSchema },
};
