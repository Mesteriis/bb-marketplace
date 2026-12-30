// P3C-06: общее у обёрток транспортов — предел тела запроса, свидетельство панели, отказ до `execute`, неизвестный исход,
// ответ без оригинала ошибки и вид метода RPC.
import type { OwnerProof } from "../../core/application/assurance/owner-proof.ts";
import type { ChannelEvidence } from "../../core/application/envelope.ts";
import { operationError } from "../../core/application/errors.ts";
import type { Result } from "../../core/application/result.ts";
import type { TransportsContext } from "./imperium-start.ts";

/** `signal` обрывается, когда вызывающий перестал ждать. */
export type RpcMethod = (input: Readonly<Record<string, unknown>>, signal?: AbortSignal) => unknown;

/** Предел тела запроса транспорта в байтах UTF-8. Предел отдельной строки — у записи (P7-08b). */
export const MAX_BODY_BYTES = 1024 * 1024;

/** Не сериализуется — тоже за пределом. */
function bodyBytes(input: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(input) ?? "", "utf8");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Отказ телу за пределом: называет предел и ничего из содержимого. Зовётся на входе, до разбора и записей. */
export const oversized = (input: unknown): NonNullable<Result["error"]> | undefined =>
  bodyBytes(input) <= MAX_BODY_BYTES ? undefined : operationError("invalid_payload", { limit_bytes: MAX_BODY_BYTES });

/** Ответ наружу — строгий JSON без `original_detail`: там текст SQL и хоста. */
export const outward = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (key, item: unknown) => (key === "original_detail" ? undefined : item)));

/** Отказ до `execute` той же формой, что и отказ приложения. */
export const refused = (error: NonNullable<Result["error"]>): Result => ({ status: "rejected", entity_refs: [], event_id: null, error });

/**
 * Команда упала непредвиденно: запись могла пройти. Отказом это не называется — по окончательному отказу вызывающий берёт
 * новый `command_id` и выполняет действие второй раз; с прежним он получит сохранённый исход.
 */
export const unknownOutcome = (): Result =>
  ({ status: "unknown", entity_refs: [], event_id: null, error: operationError("outcome_unknown", {}, { retryable: true }) });

/** Свидетельство панели этого запуска; без границы транспорты не подключаются вовсе. */
export function panelEvidence(context: TransportsContext, proof?: unknown): ChannelEvidence {
  const issue = context.boundary!.evidence("rpc", proof === undefined ? {} : { proof: proof as OwnerProof });
  if (!issue.ok) throw new Error(issue.error.code);
  return issue.evidence;
}
