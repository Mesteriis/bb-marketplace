import { z } from "zod";
import { validateBankKey } from "../reconciliation/csv.ts";
import { organizationCard } from "./card.ts";

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export const id = z.string().regex(idPattern);
/**
 * A Jira instance name for new connections and project links. Every such value also passes the time
 * contract's identifier, so worklogs, targets and calendar answers can carry it. Stored values outside
 * this format are still read (`label`).
 */
export const jiraInstanceName = z.string().regex(idPattern,
  "Имя инстанса Jira: латинские буквы, цифры и знаки _ . : -, без пробелов, до 128 символов.");
export const date = z.iso.date();
const label = z.string().trim().min(1).max(500);
export const contractSurchargeSource = z.string().trim().min(1).max(2000);
export const conversionCurrencyMessage = "Для пересчёта по курсу ЦБ выберите валюту EUR.";
const currency = z.string().regex(/^[A-Z]{3}$/);
const minor = z.string().regex(/^[1-9][0-9]{0,29}$/);
const taxId = z.string().min(1).max(32);
export const decimal = z.string().regex(/^(0|[1-9][0-9]{0,11})(\.[0-9]{1,12})?$/);
const business = z.strictObject({
  kind: z.literal("business"), id, name: label,
  taxId: taxId.optional(), address: label.optional(), bankName: label.optional(),
  iban: label.optional(), bic: label.optional(), timeZone: z.string().min(1).max(64).optional(),
  /** «Реквизиты для договора и оплаты» (card.ts); absent in records made before. */
  card: organizationCard.optional(),
});
const client = z.strictObject({
  kind: z.literal("client"), id, businessId: id, name: label,
  legalName: label.optional(), address: label.optional(), country: z.string().regex(/^[A-Z]{2}$/).optional(),
  taxId: taxId.optional(),
  taxKind: z.enum(["es_business", "es_individual", "eu_business", "eu_individual", "non_eu_business"]).optional(),
  card: organizationCard.optional(),
});
const project = z.strictObject({
  kind: z.literal("project"), id, clientId: id, name: label,
  jiraInstance: label.optional(), jiraProjectKey: z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/).optional(),
}).refine(({ jiraInstance, jiraProjectKey }) => (jiraInstance === undefined) === (jiraProjectKey === undefined),
  "Укажите инстанс Jira и ключ проекта вместе.");
/** An Atlassian Cloud site origin: HTTPS, `<site>.atlassian.net`, no port, path, query or credentials. */
export const jiraOrigin = z.string().max(200).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /^[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/.test(url.hostname)
      && url.port === "" && value === url.origin;
  } catch {
    return false;
  }
}, "Укажите адрес вида https://имя.atlassian.net без пути.");
/**
 * A client's Jira Cloud connection. Projects link to it through `jiraInstance`.
 * The API key is not part of the record: it lives in Credential Vault.
 */
export const jiraConnection = z.strictObject({
  kind: z.literal("jiraConnection"), id, clientId: id, instance: label, origin: jiraOrigin,
  email: z.email("Укажите почту учётной записи Atlassian.").max(254), disabled: z.literal(true).optional(),
});
export type JiraConnection = z.infer<typeof jiraConnection>;
const contract = z.strictObject({
  kind: z.literal("contract"), id, clientId: id, reference: label,
  paymentTermDays: z.int().min(0).max(365).optional(),
  /** The client's IRPF retention on the fees (tax audit 24): 15 % or 7 %; absent — not set, no retention. */
  irpfRetention: z.enum(["15", "7"]).optional(),
  /** The language of its printed invoices and documents (en / es); absent — Spanish for a Spanish client, English otherwise. */
  documentLanguage: z.enum(["en", "es"]).optional(),
  importedArchive: id.optional(),
  conversion: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("none") }),
    z.strictObject({ kind: z.literal("cbr_surcharge"), surcharge: decimal, source: contractSurchargeSource }),
  ]).optional(),
});
export const updateInput = z.discriminatedUnion("kind", [business, client, project, contract, jiraConnection]);
const accountId = z.string().refine(value => {
  try {
    validateBankKey(value);
    return true;
  } catch {
    return false;
  }
}, "Некорректный идентификатор расчётного счёта.");
export const settlementForContract = z.strictObject({ clientId: id, contractId: id });
export const settlementByAccount = z.strictObject({ accountId });
/**
 * Current settlement configuration used by accounting, the client card and documents.
 * The account ID is the stable key used in statement imports. It is unique across
 * the current profile. Both registry lookups return null for an unconfigured key.
 */
export const settlement = settlementForContract.extend({
  contour: z.enum(["employment", "autonomo"]), currency, accountId,
});
export type Settlement = z.infer<typeof settlement>;
const settlementRecord = settlement.extend({ kind: z.literal("settlement"), id });
const contractVersion = z.strictObject({
  kind: z.literal("contractVersion"), id, contractId: id, version: z.number().int().positive(),
  startsOn: date, source: label,
});
export const rate = z.strictObject({
  kind: z.literal("rate"), id, contractId: id, projectId: id, minor, currency,
  unit: z.literal("hour"), source: label, startsOn: date.nullable(), endsBefore: date.nullable(),
});
const originalMetadata = z.strictObject({
  id,
  name: z.string().min(1).max(255).regex(/^[^/\\\x00-\x1f]+$/),
  contentType: z.string().max(128).regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i),
});
const fileMetadata = originalMetadata.extend({ kind: z.literal("signedFile"), versionId: id, signedOn: date });
const personalIncome = z.strictObject({
  kind: z.literal("personalIncome"), id, category: z.enum(["salary", "bonus"]),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), minor, currency, source: label, receivedOn: date.nullable(),
});
const shared = [business, client, project, contract, contractVersion, rate, personalIncome, jiraConnection] as const;
const contentBase64 = z.base64().min(4).max(4 * 1024 * 1024).refine(
  value => !value.endsWith("=") || (value.endsWith("==") ? /[AQgw]==$/.test(value) : /[AEIMQUYcgkosw048]=$/.test(value)),
  "Неканоническая кодировка файла.",
);
const documentType = z.enum(["payslip", "taxCertificate"]);
const documentYear = z.int().min(1).max(9999);
const documentFields = originalMetadata.extend({
  ...settlementForContract.shape, type: documentType, year: documentYear, month: z.int().min(1).max(12).optional(),
});
const validPeriod = ({ type, month }: z.infer<typeof documentFields>) => (type === "payslip") === (month !== undefined);
const periodError = { path: ["month"], message: "Для расчётного листка нужен месяц, для справки достаточно года." };
const fileIntegrity = { sha256: z.hash("sha256"), bytes: z.int().positive() };
export const employmentUpload = documentFields.extend({ contentBase64 }).refine(validPeriod, periodError);
export const employmentDocument = documentFields.extend({ kind: z.literal("employmentDocument"), ...fileIntegrity })
  .refine(validPeriod, periodError);
export const employmentFile = settlementForContract.extend({ id });
export type EmploymentDocument = z.infer<typeof employmentDocument>;
export type EmploymentUpload = z.infer<typeof employmentUpload>;
export const recordInput = z.discriminatedUnion("kind", [...shared, fileMetadata.extend({ contentBase64 })]);
export const registryRecord = z.discriminatedUnion("kind", [
  ...shared, settlementRecord, fileMetadata.extend(fileIntegrity), employmentDocument,
]);
export type RecordInput = z.infer<typeof recordInput>;
export type RegistryRecord = z.infer<typeof registryRecord>;
export type RecordKind = RegistryRecord["kind"];
export type Rate = z.infer<typeof rate>;

export const recordKind = z.enum([...shared.map(schema => schema.shape.kind.value), "signedFile", "settlement"]);
export const rateAt = z.strictObject({ contractId: id, projectId: id, on: date });
export const closeRateInput = z.strictObject({ id, endsBefore: date });
export const page = z.strictObject({
  after: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(100).optional(),
});
/** The journal pages oldest first; `newestFirst` pages from the end, `after` then being the last sequence seen. */
export const journalPage = page.extend({ newestFirst: z.boolean().optional() });
export const employmentList = page.extend({
  clientId: id, type: documentType.optional(), year: documentYear.optional(),
});
export const employmentPage = z.strictObject({ items: employmentDocument.array(), next: z.int().positive().nullable() });
export const originalResponse = z.strictObject({ contentBase64: z.base64() });
export const journalEntry = z.strictObject({
  sequence: z.number().int().positive(), actorId: id, at: z.iso.datetime(), kind: z.enum([...recordKind.options, "employmentDocument"]),
  recordId: id, action: z.enum(["add", "update", "closeRate", "setSettlement"]), before: registryRecord.nullable(), after: registryRecord,
  /** Personal fields this entry changed: the journal keeps their names, never their values. */
  changedPersonal: z.string().array().optional(),
});
export type JournalEntry = z.infer<typeof journalEntry>;
export type Actor = { id: string; role: "owner" | "editor" | "reader" };

export class RegistryError extends Error {
  readonly code: "forbidden" | "not_found" | "conflict" | "invalid";

  constructor(code: RegistryError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export function requireAccess(actor: Actor | null, kind: RecordKind | "journal", write = false): Actor {
  if (!actor || !id.safeParse(actor.id).success || !["owner", "editor", "reader"].includes(actor.role)
    || (actor.role !== "owner" && (kind === "journal" || kind === "signedFile" || kind === "employmentDocument" || kind === "personalIncome"))
    || (write && actor.role === "reader")) {
    throw new RegistryError("forbidden", "Недостаточно прав для операции с реестром.");
  }
  return actor;
}

export function validateRatePeriod(rate: Rate) {
  if (rate.endsBefore && (!rate.startsOn || rate.endsBefore <= rate.startsOn)) {
    throw new RegistryError("invalid", "Окончание периода должно быть позже известной даты начала.");
  }
}
