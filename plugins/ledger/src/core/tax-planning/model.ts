import { z } from "zod";
import { date, id, page, type Actor } from "../registry/model.ts";

export const reason = z.string().trim().min(1).max(500);
export const minor = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/);
const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/);
const cadence = z.enum(["monthly", "quarterly"]);
const territory = z.enum(["common", "foral", "outside-tai", "unknown"]);
const regime = z.discriminatedUnion("rule", [
  z.strictObject({
    rule: z.literal("irpf-direct"), territory, method: z.enum(["normal", "simplified"]),
    activity: z.enum(["business", "professional", "other"]),
  }),
  z.strictObject({ rule: z.literal("vat-general"), territory, cadence }),
  z.strictObject({ rule: z.literal("vat-cash"), territory, cadence }),
  z.strictObject({ rule: z.literal("vat-group"), territory, groupRole: z.enum(["parent", "member"]) }),
  z.strictObject({ rule: z.literal("vat-annual"), territory }),
  z.strictObject({ rule: z.enum(["vat-simplified", "irpf-modules", "irpf-aeat", "irpf-annual"]), territory }),
]);
export const profile = z.strictObject({
  id, taxpayerId: id, startsOn: date, endsBefore: date.nullable(), regime,
  verification: z.strictObject({ checkedOn: date, gestor: reason, reference: reason }).nullable(),
}).refine(value => !value.endsBefore || value.endsBefore > value.startsOn, "Дата окончания должна быть позже начала.");

export const closeProfile = z.strictObject({ taxpayerId: id, id, endsBefore: date, reason });
const vatEntry = z.strictObject({
  side: z.enum(["output", "deductible"]), recognizedOn: date, vatMinor: minor,
});
const cashEntry = z.strictObject({
  side: z.enum(["output", "deductible"]), occurredOn: date, grossMinor: unsignedMinor, vatMinor: unsignedMinor,
  payments: z.array(z.strictObject({ date, grossMinor: unsignedMinor })).optional(),
});
export const scenario = z.strictObject({
  id, taxpayerId: id, reason, incomeDeltaMinor: minor.optional(), expenseDeltaMinor: minor.optional(),
  vatEntries: z.array(vatEntry).max(1000).readonly().optional(),
  cashEntries: z.array(cashEntry).max(1000).readonly().optional(),
});
const comparison = z.union([
  z.strictObject({ year: z.number().int(), noActivity: z.literal(true) }),
  z.strictObject({
    year: z.number().int(), annualizedTurnoverMinor: unsignedMinor,
    differentialMinor: minor.optional(), advancesMinor: unsignedMinor.optional(),
  }),
]);
const reference = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("start") }),
  z.strictObject({ kind: z.literal("previous-filings"), balanceMinor: minor }),
]);
export const financialSnapshot = z.strictObject({
  source: reason, gaps: z.array(reason).max(100).readonly(),
  data: z.strictObject({
    entries: z.array(vatEntry).readonly().optional(), cashEntries: z.array(cashEntry).readonly().optional(),
    incomeMinor: minor.optional(), expensesMinor: minor.optional(),
    withholdingShareBps: z.number().int().min(0).max(10000).optional(),
    excludeSimplifiedAllowance: z.boolean().optional(), withholdingYtdMinor: unsignedMinor.optional(),
    priorAdvanceBeforeReductionMinor: unsignedMinor.optional(), previousNetIncomeMinor: minor.optional(),
    unusedSmallIncomeReductionMinor: unsignedMinor.optional(), comparison: comparison.optional(),
    previousTurnoverMinor: unsignedMinor.optional(), reference: reference.optional(), advancesMinor: unsignedMinor.optional(),
  }),
});
const correction = z.strictObject({ amountMinor: minor, reason });
export const selection = z.strictObject({
  taxpayerId: id, profileId: id, on: date, scenarioId: id.optional(),
  component: z.enum(["advance", "balance"]).optional(), correction: correction.optional(),
});
export const saveForecast = selection.extend({ id });
export const period = z.strictObject({ year: z.number().int(), from: date, through: date });
export const deadline = z.strictObject({
  status: z.enum(["published", "statutory"]), filingYear: z.number().int(),
  opensOn: date.nullable(), dueOn: date, debitBy: date.nullable(), event: z.enum(["filing", "automatic-charge"]),
});
const basis = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("confirmed") }),
  z.strictObject({ kind: z.literal("scenario"), id }),
  z.strictObject({ kind: z.literal("unconfirmed") }),
]);
const form = z.string().regex(/^\d{3}$/);
const source = z.strictObject({ id, url: z.url(), provision: reason });
const result = z.strictObject({
  basis, applicability: z.enum(["applicable", "not-applicable", "unknown", "unsupported"]),
  period: period.nullable(), form: form.nullable(), forms: z.array(form).readonly(), deadline: deadline.nullable(),
  rule: z.strictObject({
    id: z.string(), version: z.string(), reviewSha: z.hash("sha1"), sources: z.array(source).readonly(),
  }),
  estimate: z.strictObject({ kind: z.enum(["vat-balance", "vat-advance", "irpf-advance"]), amountMinor: z.string() }).nullable(),
  issues: z.array(z.string()).readonly(),
});
export const forecast = z.strictObject({
  selection, profile, scenario: scenario.nullable(), result, checkedOn: date,
  correction: correction.nullable(), reserveMinor: z.string().nullable(),
  dataSource: reason.nullable(), dataGaps: z.array(reason).readonly(),
});
export const savedForecast = forecast.extend({ id, recordedAt: z.iso.datetime(), recordedBy: id });
export const taxpayer = z.strictObject({ taxpayerId: id });
export const forecastPage = taxpayer.extend(page.shape);
export const forecastList = z.strictObject({
  items: z.array(savedForecast), next: z.number().int().positive().nullable(),
});
export const byId = z.strictObject({ id });
export const calendarQuery = taxpayer.extend({ from: date.optional(), through: date.optional() })
  .refine(value => !value.from || !value.through || value.from <= value.through, "Неверный диапазон дат.");
export const calendarEntry = z.strictObject({
  forecastId: id, period, forms: z.array(form).readonly(), deadline,
  sources: z.array(source).readonly(), checkedOn: date, version: z.string(),
});
export const notice = z.strictObject({
  id, forecastId: id, forms: z.array(form).readonly(), dueOn: date,
  kind: z.enum(["filing", "direct-debit", "automatic-charge"]),
  certainty: deadline.shape.status, status: z.enum(["upcoming", "overdue"]),
});
export const acknowledge = taxpayer.extend({ id });
export const matchPayment = z.strictObject({ paymentId: id, account: id, operationId: id, reason });
export const paymentMatch = matchPayment.extend({ confirmedAt: z.iso.datetime(), confirmedBy: id });
export const linkAnnualPayment = byId.extend({ paymentId: id, reason });
export const scopedMatchPayment = matchPayment.extend({ clientId: id.optional() });
export const scopedLinkAnnualPayment = linkAnnualPayment.extend({ clientId: id.optional() });
export const compare = byId.extend({ model: form.optional(), clientId: id.optional() });
export const comparisonResult = z.strictObject({
  estimateMinor: z.string().nullable(), paidMinor: z.string().nullable(), differenceMinor: z.string().nullable(),
  payments: z.array(z.strictObject({ id, paidOn: date, minor, reference: reason, bank: paymentMatch.nullable(), linkReason: reason.nullable() })),
});

export type Profile = z.infer<typeof profile>;
export type Scenario = z.infer<typeof scenario>;
export type Selection = z.infer<typeof selection>;
export type FinancialSnapshot = z.infer<typeof financialSnapshot>;
export type SavedForecast = z.infer<typeof savedForecast>;
export type PaymentMatch = z.infer<typeof paymentMatch>;

export class TaxPlanningError extends Error {
  readonly code: "forbidden" | "not_found" | "conflict" | "invalid";

  constructor(code: TaxPlanningError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export function requirePlanningOwner(actor: Actor | null): Actor {
  if (actor?.role !== "owner" || !id.safeParse(actor.id).success) {
    throw new TaxPlanningError("forbidden", "Недостаточно прав для налогового планирования.");
  }
  return actor;
}

export function regimeFamily(rule: Profile["regime"]["rule"]): string {
  return rule === "irpf-annual" ? rule : rule.split("-")[0]!;
}
