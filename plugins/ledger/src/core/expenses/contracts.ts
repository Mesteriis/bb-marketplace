import { z } from "zod";
import { telegramChatId, telegramHandoff, telegramMessageId, telegramResult, telegramSearchScope } from "./telegram.ts";

export const generalExpenseProject = "_general";
export const expenseVatRates = ["0", "4", "10", "21"] as const;
export const maxOriginalBytes = 5 * 1024 * 1024;
const id = z.string().min(1).max(256);
const name = z.string().min(1).max(255).regex(/^[^/\\\x00-\x1f\x7f]+$/u);
const expenseKind = z.enum(["equipment", "accountant", "tax", "ai_subscription", "other"]);
const documentKind = z.enum(["invoice", "receipt"]);
const documentFormat = z.enum(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
const manualSource = z.strictObject({ kind: z.literal("manual") });
const telegramSource = z.strictObject({
  kind: z.literal("telegram"),
  chatId: telegramChatId,
  messageId: telegramMessageId,
});
const mailSource = z.strictObject({
  kind: z.literal("mail"), accountId: id, messageId: id, attachmentIndex: z.int().nonnegative(),
});

const positiveMinor = z.string().regex(/^[1-9][0-9]{0,17}$/);

const expenseVat = z.strictObject({
  baseMinor: positiveMinor,
  rate: z.enum(expenseVatRates),
  vatMinor: z.union([z.literal("0"), positiveMinor]),
  /** The day the invoice was received (art. 99.Cuatro LIVA): a fact — the deduction stays in the invoice date's quarter (slice A); absent — not set. */
  receivedOn: z.iso.date().optional(),
  /** The share of business use, whole percent (art. 95 LIVA; a car is presumed 50 %); absent — not set (deducted in full). */
  businessPercent: z.int().min(0).max(100).optional(),
});
/** The owner's rate for a foreign-currency invoice at the devengo day: EUR for one unit (art. 79.Once LIVA). */
const expenseFx = z.strictObject({
  rate: z.string().regex(/^(0|[1-9][0-9]{0,5})(\.[0-9]{1,8})?$/u).refine(value => Number(value) > 0, "Курс больше нуля."),
  on: z.iso.date(), source: z.string().trim().min(1).max(500),
});
const expenseAmounts = z.object({ minor: positiveMinor, vat: expenseVat.optional() });

export const expense = z.strictObject({
  projectId: id, id,
  supplier: z.string().trim().min(1).max(255),
  category: expenseKind,
  date: z.iso.date(),
  minor: positiveMinor,
  currency: z.string().regex(/^[A-Z]{3}$/),
  basis: z.string().trim().min(1).max(2000),
  vat: expenseVat.optional(),
  fx: expenseFx.optional(),
}).refine(({ vat, minor }) => !vat || BigInt(vat.baseMinor) + BigInt(vat.vatMinor) === BigInt(minor), {
  path: ["vat"],
  message: "База и IVA должны в сумме совпадать с суммой расхода.",
  when: ({ value }) => expenseAmounts.safeParse(value).success,
});

export const source = z.discriminatedUnion("kind", [manualSource, telegramSource, mailSource]);
const provenance = z.discriminatedUnion("kind", [
  manualSource.extend({ verification: z.literal("manual") }),
  telegramSource.extend({ verification: z.literal("manual") }),
  mailSource.extend({ verification: z.literal("metadata_match") }),
]);

const upload = z.strictObject({
  projectId: id, expenseId: id, kind: documentKind, name, source,
  content: z.string().min(4).max(4 * Math.ceil(maxOriginalBytes / 3)),
});

export const original = z.strictObject({
  id: z.hash("sha256"), projectId: id, expenseId: id, kind: documentKind, name,
  format: documentFormat, size: z.int().min(1).max(maxOriginalBytes), sha256: z.hash("sha256"), provenance,
});

const mailLookup = z.strictObject({ projectId: id, accountId: id, messageId: id });
export const mailHit = z.object({
  id, accountId: id, subject: z.string(), date: z.string().nullable(),
});
export const mailAttachment = z.object({ name: z.string().nullable(), size: z.number(), type: z.string() });
export const mailSearchPage = z.object({ messages: z.array(mailHit).max(20), nextCursor: z.string().max(400).nullable() });

const search = z.discriminatedUnion("source", [
  z.strictObject({
    projectId: id, source: z.literal("mail"), accountId: id,
    query: z.string().trim().min(1).max(480), cursor: z.string().min(1).max(400).optional(),
  }),
  telegramSearchScope,
]);

export const expenseRouteSchemas = {
  expense_create: { input: expense, output: expense },
  expense_save: { input: expense, output: expense },
  expense_list: { input: z.strictObject({ projectId: id, after: id.optional() }), output: z.array(expense) },
  expense_original_upload: { input: upload, output: original },
  expense_mail_attachments: {
    input: mailLookup, output: z.array(mailAttachment.extend({ index: z.int().nonnegative() })),
  },
  expense_source_search: {
    input: search,
    output: z.discriminatedUnion("status", [
      mailSearchPage.extend({ status: z.literal("results") }),
      telegramHandoff,
    ]),
  },
  expense_telegram_search_result: { input: z.strictObject({ projectId: id, requestId: z.uuid() }), output: telegramResult },
};

export type Expense = z.infer<typeof expense>;
export type Original = z.infer<typeof original>;
export type OriginalUpload = z.infer<typeof upload>;

/** An expense id already used in another project (review 3 of the second queue, finding 3): a twin would be counted apart
 *  from a filed composition naming the id; a move has its own path. */
export const duplicateExpenseMessage = (id: string) => `Расход ${id} уже есть в другом проекте: перенести его — «Изменить» → «Где учитывать» у этого расхода.`;
