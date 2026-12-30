// Намерения пуска главного треда заявки в очереди выдачи: по ним видно, стоит ли пуск, сколько раз BB отказал и когда
// можно снова. Читают и шаг конвейера, и вид заявки.
import { RUN_NOT_RUNNING } from "./launch-run.ts";
import type { SqlReader } from "./sql-port.ts";

export interface MainIntent {
  readonly state: string;
  readonly created_at: number;
  readonly updated_at: number;
  /** Поставлен после последнего «Продолжить»: только такие идут в счёт отказов. */
  readonly counted: number;
}

/** Пауза после первого, второго… отказа; попыток на заявку — на одну больше. */
export const MAIN_PAUSES = [5_000, 15_000, 60_000, 300_000] as const;

/** Ключ каждого намерения начинается с идентификатора его заявки. */
export const MAIN_INTENT_PREFIX = "main:spawn:";
export const mainIntentPrefix = (campaignId: string): string => `${MAIN_INTENT_PREFIX}${campaignId}:`;

/** Метка «Продолжить»: номер последней строки очереди на тот момент. */
export const mainResetKey = (campaignId: string): string => `main:reset:${campaignId}`;

/** Снятый из-за паузы или остановки пуск не считается ни отказом, ни ожидающим: «Продолжить» ставит новый сразу. */
export const mainIntents = (reader: SqlReader, campaignId: string): MainIntent[] => reader.all<MainIntent & object>(
  "SELECT state, created_at, updated_at, rowid > COALESCE((SELECT CAST(value AS INTEGER) FROM meta WHERE key = ?), 0) AS counted " +
  "FROM outbox WHERE substr(dedupe_key, 1, length(?)) = ? AND instr(COALESCE(last_error, ''), ?) = 0",
  [mainResetKey(campaignId), mainIntentPrefix(campaignId), mainIntentPrefix(campaignId), RUN_NOT_RUNNING],
);

/** Пуски после последнего «Продолжить», что не состоялись либо с неизвестным исходом. */
export const mainRefusals = (intents: readonly MainIntent[]): number =>
  intents.filter(({ state, counted }) => counted === 1 && (state === "failed" || state === "unknown")).length;

/** Попытки кончились: дальше заявка идёт без главного треда. */
export const mainGivenUp = (intents: readonly MainIntent[]): boolean => mainRefusals(intents) > MAIN_PAUSES.length;
