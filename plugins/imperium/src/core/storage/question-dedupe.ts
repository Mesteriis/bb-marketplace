// P6B-07 (1), (2): идентификатор вопроса по ключу дедупликации и «тот же ли это вопрос». Сравниваются только колонки,
// которые задают открытие: ответ и срок меняют статус и ревизию, но не сам вопрос.
import { canonicalJson } from "./hash-chain.ts";

export const questionIdOf = (campaignId: string, dedupeKey: string): string => `ask:${canonicalJson([campaignId, dedupeKey])}`;

const OPENING_COLUMNS = ["campaign_id", "addressee", "text", "options_json", "recommendation", "blocks_json", "expires_policy", "created_by"] as const;

export type Opening = Readonly<Record<(typeof OPENING_COLUMNS)[number], unknown>>;

/** Тот же нормализованный вход и тот же автор. */
export const sameQuestion = (existing: Opening, candidate: Opening): boolean =>
  OPENING_COLUMNS.every((column) => existing[column] === candidate[column]);
