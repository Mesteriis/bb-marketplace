// Inbox (ТЗ R18, ADR-0003 §3 п.3, data-schema.md §7): дедупликация входящих по `(source, source_key)`.
// `changes = 0` у `INSERT … ON CONFLICT DO NOTHING` означает «уже получено»: повторная обработка не запускается.
import { canonicalJson, CanonicalJsonError } from "./hash-chain.ts";
import { cleanerOf } from "./sanitizer.ts";
import { InvalidArgument, type Tx } from "./unit-of-work.ts";

export interface InboxInput {
  readonly id: string;
  /** `bb` или `node:<id>`. */
  readonly source: string;
  /** `node:<origin_node_id>:<origin_seq>` или `bb:<kind>:<threadId>:<observedRev>`. */
  readonly sourceKey: string;
  readonly payload: unknown;
  /** Мс UTC. */
  readonly receivedTs: number;
}

export interface InboxPutOutcome {
  /** Свой `id` либо `id` ранее принятой строки с той же парой `(source, sourceKey)`. */
  readonly id: string;
  readonly duplicate: boolean;
}

const refuse = (reason: string, message: string): never => {
  throw new InvalidArgument(message, reason);
};
const blank = (v: unknown): boolean => typeof v !== "string" || v.trim() === "";
const isTime = (v: unknown): boolean => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const validSource = (s: unknown): boolean => typeof s === "string" && (s === "bb" || (/^node:\S+$/.test(s)));

/** Принимает входящее; повтор пары строки не создаёт и не меняет прежнюю. Вызывать внутри `UnitOfWork.run`. */
export function putInbox(tx: Tx, input: InboxInput): InboxPutOutcome {
  if (blank(input.id)) refuse("id_required", "У входящего нет идентификатора.");
  if (!validSource(input.source)) refuse("source_invalid", "Источник входящего должен быть «bb» или «node:<id>».");
  if (blank(input.sourceKey)) refuse("source_key_required", "У входящего нет ключа источника.");
  if (!isTime(input.receivedTs)) refuse("received_ts_invalid", "Время получения должно быть целым числом мс.");
  let payloadJson: string;
  try {
    payloadJson = canonicalJson(input.payload);
    const clean = cleanerOf(tx); // представимость проверена на исходном
    if (clean !== undefined) payloadJson = canonicalJson(clean.text(input.payload));
  } catch (error) {
    if (error instanceof CanonicalJsonError) return refuse("payload_not_canonical", `Данные входящего нельзя сохранить без потерь: ${error.message}.`);
    throw error;
  }
  const inserted = tx.run(
    "INSERT INTO inbox (id, source, source_key, payload_json, received_ts, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source, source_key) DO NOTHING",
    [input.id, input.source, input.sourceKey, payloadJson, input.receivedTs, input.receivedTs, input.receivedTs, input.source],
  );
  if (inserted.changes > 0) return { id: input.id, duplicate: false };
  const existing = tx.get<{ id: string }>("SELECT id FROM inbox WHERE source = ? AND source_key = ?", [input.source, input.sourceKey]);
  return { id: existing?.id ?? input.id, duplicate: true };
}

/** Отмечает входящее обработанным один раз; повторная отметка отвергается. */
export function markInboxProcessed(tx: Tx, id: string, options: { readonly now: number; readonly result: string }): void {
  if (!isTime(options.now)) refuse("now_invalid", "Время обработки должно быть целым числом мс.");
  const res = tx.run("UPDATE inbox SET processed_at = ?, result = ?, updated_at = ? WHERE id = ? AND processed_at IS NULL", [
    options.now, cleanerOf(tx)?.record(options.result) ?? options.result, options.now, id,
  ]);
  if (res.changes > 0) return;
  if (tx.get("SELECT 1 AS x FROM inbox WHERE id = ?", [id]) === undefined) refuse("not_found", `Входящее «${id}» не найдено.`);
  refuse("already_processed", `Входящее «${id}» уже обработано.`);
}
