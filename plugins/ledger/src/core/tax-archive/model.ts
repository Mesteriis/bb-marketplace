import { z } from "zod";
import { date, id, type Actor } from "../registry/model.ts";

const label = z.string().trim().min(1).max(500);
const timestamp = z.iso.datetime().regex(/T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/);
const periodCode = z.string().regex(/^(0A|[1-4]T|0[1-9]|1[0-2]|01-02|04-05|07-08|10-11)$/);
const year = z.number().int().min(1).max(9999);
const version = z.number().int().positive();
export const contentBase64 = z.base64().min(4).max(4 * 1024 * 1024).refine(
  value => !value.endsWith("=") || (value.endsWith("==") ? /[AQgw]==$/.test(value) : /[AEIMQUYcgkosw048]=$/.test(value)),
  "Неканоническая кодировка файла.",
);
const file = {
  name: z.string().min(1).max(255).regex(/^[^/\\\x00-\x1f]+$/),
  contentType: z.string().max(128).regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i),
};
const integrity = { sha256: z.hash("sha256"), bytes: z.number().int().positive() };
const scoped = { id, periodId: id };
const hasDocument = { ...scoped, documentId: id };

const period = z.strictObject({
  kind: z.literal("period"), id, taxpayerId: id, year, code: periodCode,
});
const document = z.strictObject({ kind: z.literal("document"), ...scoped, ...file, issuedOn: date.nullable() });
export const declarationInput = z.strictObject({
  kind: z.literal("declaration"), ...hasDocument, model: z.string().regex(/^\d{3}$/), formVersion: label,
  filingYear: year, filingDueOn: date.nullable(), directDebitDueOn: date.nullable(), deadlineSource: label.nullable(),
})
  .refine(value => !value.directDebitDueOn || !value.filingDueOn || value.directDebitDueOn <= value.filingDueOn,
    "Срок domiciliación должен быть не позднее общего срока подачи.")
  .refine(value => !value.filingDueOn || Number(value.filingDueOn.slice(0, 4)) === value.filingYear,
    "Общий срок должен относиться к указанному году подачи.")
  .refine(value => !(value.filingDueOn || value.directDebitDueOn) || value.deadlineSource,
    "Для сохранённого срока нужен источник.");
const exportedPackage = z.strictObject({
  kind: z.literal("package"), ...scoped, ...file, declarationId: id, exportedAt: timestamp,
});
const packageMetadata = exportedPackage.extend({ version, ...integrity });
const submission = z.strictObject({
  kind: z.literal("submission"), ...hasDocument, declarationId: id, packageId: id.nullable(),
  submittedAt: timestamp, channel: label, reference: label,
});
const payment = z.strictObject({
  kind: z.literal("payment"), ...hasDocument, declarationId: id, paidOn: date,
  // AEAT payments are recorded in euro cents as decimal strings; 0 marks a negative or zero result (negativa).
  minor: z.string().regex(/^(0|[1-9][0-9]{0,29})$/), reference: label,
});
const request = z.strictObject({
  kind: z.literal("request"), ...hasDocument, receivedOn: date, dueOn: date.nullable(), reference: label,
}).refine(value => !value.dueOn || value.dueOn >= value.receivedOn, "Срок ответа предшествует получению требования.");
const answer = z.strictObject({
  kind: z.literal("answer"), ...hasDocument, requestId: id, sentOn: date, reference: label,
});

const common = [period, declarationInput, submission, payment, request, answer] as const;
export const archiveInput = z.discriminatedUnion("kind", [
  ...common, document.extend({ contentBase64 }), exportedPackage.extend({ contentBase64 }),
]);
export const archivedQuarter = z.strictObject({ kind: z.literal("quarterExport"), ...scoped, quarterId: id });
export const archiveRecord = z.discriminatedUnion("kind", [
  ...common, document.extend(integrity), packageMetadata, archivedQuarter,
]);
export const archiveKind = z.enum([...common.map(schema => schema.shape.kind.value), "document", "package"]);
export type ArchiveInput = z.infer<typeof archiveInput>;
export type ArchiveRecord = z.infer<typeof archiveRecord>;
export type ArchiveKind = ArchiveRecord["kind"];

export class TaxArchiveError extends Error {
  readonly code: "forbidden" | "not_found" | "conflict" | "invalid";

  constructor(code: TaxArchiveError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export function requireArchiveOwner(actor: Actor | null): Actor {
  if (actor?.role !== "owner" || !id.safeParse(actor.id).success) {
    throw new TaxArchiveError("forbidden", "Недостаточно прав для доступа к архиву AEAT.");
  }
  return actor;
}

type PeriodFrequency = "year" | "quarter" | "month" | "quarterTransition";

// The archive checks period codes for the forms covered by the AEAT/BOE review.
const declarationPeriods = new Map<string, readonly PeriodFrequency[]>([
  ["100", ["year"]],
  ["130", ["quarter"]],
  ["131", ["quarter"]],
  ["303", ["month", "quarter"]],
  // AEAT uses 0A for specific non-periodic transactions on Modelo 309.
  ["309", ["quarter", "year"]],
  ["322", ["month"]],
  ["349", ["month", "quarter", "quarterTransition"]],
  ["353", ["month"]],
  ["369", ["month", "quarter"]],
  ["390", ["year"]],
]);

function periodFrequency(code: string): PeriodFrequency {
  if (code === "0A") return "year";
  if (code.endsWith("T")) return "quarter";
  if (code.includes("-")) return "quarterTransition";
  return "month";
}

export function validateDeclarationPeriod(model: string, taxPeriod: Pick<z.infer<typeof period>, "year" | "code">): void {
  const allowed = declarationPeriods.get(model);
  if (!allowed) return;
  const frequency = periodFrequency(taxPeriod.code);
  // Orden HAC/174/2020 removed the annual option for tax years from 2020.
  if (model === "349" && frequency === "year" && taxPeriod.year < 2020) return;
  if (!allowed.includes(frequency)) {
    throw new TaxArchiveError("invalid", `Период ${taxPeriod.code} за ${taxPeriod.year} недопустим для Modelo ${model}.`);
  }
}

const dayText = (day: string) => day.split("-").reverse().join(".");
const monthEnd = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
/** The last day of a tax period by its code: «nT» a quarter, «MM» a month, «MM-MM» two months, «0A» the year. */
export function periodEnd(year: number, code: string): string {
  if (code === "0A") return `${year}-12-31`;
  if (code.endsWith("T")) return monthEnd(year, Number(code[0]) * 3);
  return monthEnd(year, Number(code.slice(-2)));
}
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The models whose declaration closes a period in Ledger («подано»: F3, K3c, IRPF, «Периоды»). */
export const closingModels = new Set(["130", "303", "349", "100"]);
/** K3d-6b, decision 1: what loading a declaration that closes a period fixes, takes off and finds — shown before it writes. */
export const declarationPreview = z.strictObject({ title: z.string(), fixed: z.array(z.string()), superseded: z.string().nullable(),
  findings: z.array(z.string()), token: z.string() });
export type DeclarationPreview = z.output<typeof declarationPreview>;

/**
 * K3d-6b, decision 3: a declaration that closes a period (spec §7.4, item 6: it would close it before its end), for a period
 * not ended by `today` (Spain's civil day), is refused for a new load; the period's last day refuses, the next one takes
 * it. Other models (an annual regime's advances, 390…) close nothing in Ledger and are taken as before.
 */
export function validateDeclarationEnded(model: string, taxPeriod: { year: number; code: string }, today: string): void {
  if (!closingModels.has(model)) return;
  const end = periodEnd(taxPeriod.year, taxPeriod.code);
  if (today <= end) throw new TaxArchiveError("invalid", `Период ${taxPeriod.code} ${taxPeriod.year} ещё не закончился (последний день — ${dayText(end)}): `
    + `декларацию Modelo ${model} за него не загрузить до ${dayText(nextDay(end))}.`);
}

/** A declaration an earlier build let in before its period ended (`loadedOn` — Spain's day of its record): said, not changed. */
export function loadedEarly(row: { model: string; year: number; code: string; loadedOn: string }): string | null {
  if (!closingModels.has(row.model)) return null;
  const end = periodEnd(row.year, row.code);
  return row.loadedOn <= end ? `Декларация Modelo ${row.model} за ${row.code} ${row.year} загружена в архив ${dayText(row.loadedOn)}, до конца периода `
    + `(${dayText(end)}): квартал закрыт раньше срока — сверьте с поданной формой.` : null;
}

export const submissionPayload = z.strictObject({
  schemaVersion: z.literal(1), period, declaration: declarationInput, package: packageMetadata, contentBase64,
});
export type SubmissionPayload = z.infer<typeof submissionPayload>;

export const submissionProof = z.strictObject({
  submittedAt: timestamp, channel: label, reference: label,
  proof: z.strictObject({ ...file, contentBase64 }),
});

/** A future transport submits the immutable package and returns the original proof issued by the authority. */
export interface TaxSubmissionTransport {
  submit(payload: SubmissionPayload): Promise<z.infer<typeof submissionProof>>;
}
