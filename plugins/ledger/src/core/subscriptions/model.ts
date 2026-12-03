// Subscriptions: what is found in the owner's operations and what the owner decided about it.
import { z } from "zod";
import { categoryId } from "../personal/categories.ts";
import { sphere as operationSphere } from "../personal/label.ts";

export const period = z.enum(["week", "month", "quarter", "year"]);
export type Period = z.output<typeof period>;
export const subscriptionSphere = z.enum(["personal", "business"]);
export type SubscriptionSphere = z.output<typeof subscriptionSphere>;
export const region = z.enum(["ES", "RU"]);
export type Region = z.output<typeof region>;
export const subscriptionState = z.enum(["active", "maybe_cancelled", "likely_cancelled", "cancelled"]);
export type SubscriptionState = z.output<typeof subscriptionState>;
const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,17})$/u);
const positiveMinor = z.string().regex(/^[1-9][0-9]{0,17}$/u);
const currency = z.string().regex(/^[A-Z]{3}$/u);

/** A debit of an owner account with its labels from «Личные финансы». */
export const charge = z.strictObject({
  account: z.string(), id: z.string(), date: z.iso.date(), minor: z.string(), currency: z.string(), description: z.string(),
  region, sphere: operationSphere, category: categoryId.nullable(),
});
export type Charge = z.output<typeof charge>;

export const amountKind = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("stable") }),
  z.strictObject({ kind: z.literal("variable"), trend: z.enum(["up", "down", "flat"]) }),
]);
export const priceChange = z.strictObject({ date: z.iso.date(), fromMinor: unsignedMinor, toMinor: unsignedMinor });

/** A subscription as the owner sees it: found or manual, with the owner's decisions applied. */
export const subscriptionView = z.strictObject({
  id: z.string(), origin: z.enum(["detected", "manual"]), title: z.string(), key: z.string().nullable(),
  currency: z.string(), region, period, sphere: subscriptionSphere, category: categoryId.nullable(),
  amount: amountKind, expectedMinor: unsignedMinor, lastDate: z.iso.date().nullable(), lastMinor: unsignedMinor.nullable(),
  nextDate: z.iso.date(), state: subscriptionState, priceRise: z.boolean(), priceHistory: priceChange.array(),
  total12mMinor: unsignedMinor, hidden: z.boolean(), cancelledOn: z.iso.date().nullable(),
  /** Days with a second charge of the same subscription: a double charge to look at, the run goes on. */
  doubleCharges: z.iso.date().array(),
  /** Charges dated after the owner's cancellation date. */
  afterCancel: z.int().nonnegative(),
  /** Found subscriptions merged into this one; `part` is what «Разъединить» takes. */
  parts: z.array(z.strictObject({ part: z.string(), title: z.string(), operations: z.int().nonnegative() })),
  /** A decision whose operations are all gone: kept among the hidden ones, «операции не найдены». */
  orphan: z.boolean(),
  /** `high` — «Подписка» (in the forecast); `medium` — «Похоже на подписку», shown in «Проверьте», out of the forecast. */
  confidence: z.enum(["high", "medium"]),
  /** The client who reimburses it (a registry client id): its charges are «к возмещению», its sphere is autónomo. */
  reimbursedBy: z.string().nullable(),
  /** The «Возмещает» client is gone from the registry: kept for the owner to see, not counted as reimbursable. */
  clientGone: z.boolean(),
  /** A manual one that took no charge while a found one of its payee stands: shown, out of the forecast. */
  duplicateOf: z.strictObject({ id: z.string(), title: z.string() }).nullable(),
  /** How many charges it has (the view carries no operations). */
  operationsCount: z.int().nonnegative(),
  /** Fields the owner set himself: a recount does not touch them. */
  edited: z.array(z.enum(["title", "period", "minor", "sphere", "category"])),
});
export type SubscriptionView = z.output<typeof subscriptionView>;
export type Subscription = Omit<SubscriptionView, "operationsCount"> & { operations: Charge[] };

export const opRef = z.tuple([z.string().min(1).max(256), z.string().min(1).max(256)]);
export const title = z.string().trim().min(1).max(120);
export const descriptionMatch = z.strictObject({ kind: z.enum(["contains", "pattern"]), text: z.string().min(1).max(200) });
const applied = z.strictObject({ token: z.hash("sha256"), changed: z.int().nonnegative() });

/**
 * The owner's word on a found subscription. `anchor` — the operations it was about when he first decided: a recount finds
 * the subscription by the most shared operations, never by the computed id, so older statements, new descriptions or
 * another split of tariffs do not move the decision. `merged` — anchors of found subscriptions joined into this one
 * (`from` is the id the owner saw; «Разъединить» removes the part).
 */
export const detectedDecision = z.strictObject({
  id: z.string().min(1).max(64), kind: z.literal("detected"), anchor: opRef.array().min(1).max(5000),
  merged: z.array(z.strictObject({ from: z.string().min(1).max(64), anchor: opRef.array().min(1).max(5000) })).max(50).optional(),
  /** What the owner saw when he first decided: names the subscription if its operations are ever all gone. */
  seen: z.strictObject({ title, currency, region, period }).optional(),
  title: title.optional(), period: period.optional(), minor: positiveMinor.optional(),
  sphere: subscriptionSphere.optional(), category: categoryId.nullable().optional(),
  hidden: z.literal(true).optional(), cancelled: z.iso.date().optional(),
  /** «Да, подписка»: a subscription whatever the search thinks of it. */
  confirmed: z.literal(true).optional(),
  reimbursedBy: z.string().min(1).max(64).optional(),
  applied: applied.optional(),
});
/** A subscription the owner added himself; with a template its operations are the debits that match it. */
/** A day of the period with a tolerance: the template takes only charges this close to it (the 31st and the 1st are neighbours). */
export const dayWindow = z.strictObject({ day: z.int().min(1).max(31), tolerance: z.int().min(0).max(10) });
export const manualDecision = z.strictObject({
  id: z.uuid(), kind: z.literal("manual"), title, match: descriptionMatch.optional(), account: z.string().min(1).max(256).optional(),
  /** Bounds of the charge's amount (minor units, both inclusive) and its day: four subscriptions on one template share nothing. */
  minMinor: positiveMinor.optional(), maxMinor: positiveMinor.optional(), day: dayWindow.optional(),
  reimbursedBy: z.string().min(1).max(64).optional(),
  minor: positiveMinor, currency, region, period, nextDate: z.iso.date(), sphere: subscriptionSphere, category: categoryId.nullable(),
  hidden: z.literal(true).optional(), cancelled: z.iso.date().optional(), applied: applied.optional(),
});
export const decision = z.discriminatedUnion("kind", [detectedDecision, manualDecision]);
export type Decision = z.output<typeof decision>;
export type DetectedDecision = z.output<typeof detectedDecision>;
export type ManualDecision = z.output<typeof manualDecision>;
