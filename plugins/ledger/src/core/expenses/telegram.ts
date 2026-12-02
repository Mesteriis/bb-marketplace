import { z } from "zod";

export const telegramChatId = z.string().regex(/^-?[1-9]\d{0,15}$/);
export const telegramMessageId = z.string().regex(/^[1-9]\d{0,18}$/);
export const telegramSearchTool = "makosh_telegram_search_messages";
export const telegramResultTool = "ledger_expense_telegram_result";

const forumTopicId = z.int().min(1).max(2147483647);
export const telegramSearchArguments = z.object({
  chatId: telegramChatId, query: z.string().trim().min(1).max(128),
  dateFrom: z.iso.date(), dateTo: z.iso.date(), forumTopicId: forumTopicId.optional(),
  cursor: z.uuid().optional(),
});
export const telegramSearchScope = telegramSearchArguments.extend({
  source: z.literal("telegram"), projectId: z.string().min(1).max(256), threadId: z.string().min(1).max(256),
}).strict().refine(value => value.dateFrom <= value.dateTo, { path: ["dateTo"], message: "Дата конца предшествует началу." });

const reference = z.object({ id: telegramMessageId, date: z.int().nonnegative(), forumTopicId: forumTopicId.optional() });
const page = z.object({ messages: z.array(reference).max(25), next: z.uuid().nullable() });

export const telegramHandoff = z.object({
  status: z.literal("telegram_pending"), requestId: z.uuid(), tool: z.literal(telegramSearchTool),
  arguments: telegramSearchArguments,
});
export const telegramResult = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("unavailable") }),
  page.extend({ status: z.literal("results"), chatId: telegramChatId, verification: z.literal("thread_reported") }),
]);
export const telegramReport = z.strictObject({
  requestId: z.uuid(), result: z.union([z.strictObject({ error: z.string().min(1).max(1000) }), page]),
});

export type TelegramSearchScope = z.infer<typeof telegramSearchScope>;
export type TelegramSearchResult = z.infer<typeof telegramResult>;
