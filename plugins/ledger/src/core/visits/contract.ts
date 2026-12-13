// «С прошлого визита»: what the owner saw on «Обзор» is kept from visit to visit, and the next visit is told what moved.
// The figures are the server's own answers as the screen read them (the cashflow's envelopes, the forecast's row, the
// counts of «Требует внимания»); the count of operations is the server's.
import { z } from "zod";

const signedMinor = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u);
export const visitFigureIds = ["free:ES", "free:RU", "accounts:ES", "accounts:RU", "forecast:ES", "forecast:RU"] as const;
/** The sources of «Требует внимания», in the card's order. */
export const visitCountIds = ["zenmoney", "transfers", "periods", "dry", "reviews", "deadlines", "radar"] as const;

/** `month` — the month a rolling figure stands for (the forecast's end): it is compared only with the same month. */
const figure = z.strictObject({ id: z.enum(visitFigureIds), minor: signedMinor, currency: z.string().regex(/^[A-Z]{3}$/u),
  month: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/u).optional() });
const count = z.strictObject({ id: z.enum(visitCountIds), count: z.int().min(0).max(1_000_000) });
/** What the screen read; a source that was not read is absent. */
export const visitSeen = z.strictObject({ figures: figure.array().max(visitFigureIds.length), counts: count.array().max(visitCountIds.length) });
export const visitSnapshot = visitSeen.extend({ at: z.iso.datetime(), operations: z.int().nonnegative() });
export type VisitSnapshot = z.output<typeof visitSnapshot>;
export const visitState = z.strictObject({ baseline: visitSnapshot.nullable(), latest: visitSnapshot });
export type VisitState = z.output<typeof visitState>;

export const visitChange = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("figure"), id: z.enum(visitFigureIds), currency: z.string(), beforeMinor: signedMinor, afterMinor: signedMinor, deltaMinor: signedMinor }),
  z.strictObject({ kind: z.literal("count"), id: z.enum(["operations", ...visitCountIds]), before: z.int(), after: z.int(), delta: z.int() }),
]);
export type VisitChange = z.output<typeof visitChange>;

export const visitsRpcSchemas = {
  /** «Обзор» was opened with these figures: they are kept, and what moved since the visit before is answered. */
  "visits.open": { input: visitSeen, output: z.strictObject({ since: z.iso.datetime().nullable(), changes: visitChange.array() }) },
  /** «Скрыть»: nothing more is told until the next visit. */
  "visits.dismiss": { input: z.strictObject({}), output: z.strictObject({ dismissed: z.literal(true) }) },
} as const;
