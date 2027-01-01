// Outbox (C-OUT-1, часть хранения; ADR-0003 §1–§3, data-schema.md §7): намерения во внешний мир пишутся в той же транзакции,
// что и доменное изменение. Модуль не вызывает внешних систем: диспетчер — P3D-01 (единственный драйвер состояний).
// Смена `state` — только условным `UPDATE … WHERE id=? AND state=?` (колонки `lease_owner` нет, ADR-0003 §2).
import { canonicalJson, CanonicalJsonError } from "./hash-chain.ts";
import { cleanerOf } from "./sanitizer.ts";
import { hasArchiveSlot, isTidyIntent, TIDY_PREDICATE, TIDY_RANGE } from "./tidy-intent.ts";
import { isClosedStop } from "./stop-intent.ts";
import { writeOrigin, type IntentOrigin } from "./intent-origin.ts";
import type { SqlReader, StorageResult } from "./sql-port.ts";
import { InvalidArgument, type Tx, type UnitOfWork } from "./unit-of-work.ts";

export const EFFECT_CLASSES = ["read", "idempotent", "mutating"] as const;
export type EffectClass = (typeof EFFECT_CLASSES)[number];
export type OutboxState = "pending" | "inflight" | "done" | "unknown" | "failed" | "cancelled";

export interface OutboxIntent {
  /** Идентификатор строки задаёт вызывающий (ядро не генерирует случайных значений). */
  readonly id: string;
  readonly kind: string;
  readonly effectClass: EffectClass;
  readonly payload: unknown;
  /** Ключ дедупликации намерения: повтор с тем же ключом строки не создаёт. */
  readonly dedupeKey: string;
  readonly targetNodeId?: string;
  readonly correlationId?: string;
  readonly causationId?: string;
  /** Когда строка станет доступна для `claim`; по умолчанию `createdAt`. */
  readonly nextAt?: number;
  /** Мс UTC. */
  readonly createdAt: number;
  readonly createdBy: string;
  /** От чьего имени намерение (P3D-05c). Необязательно только для принятых тестов: в рабочем коде держит сторож. */
  readonly origin?: IntentOrigin;
}

export interface EnqueueOutcome {
  /** Свой `id` либо `id` ранее записанной строки с тем же `dedupeKey`. */
  readonly id: string;
  readonly duplicate: boolean;
}

export interface OutboxRow {
  readonly id: string;
  readonly kind: string;
  readonly effectClass: EffectClass;
  readonly targetNodeId: string | null;
  readonly payload: unknown;
  readonly dedupeKey: string;
  readonly correlationId: string | null;
  readonly causationId: string | null;
  readonly state: OutboxState;
  readonly attempts: number;
  readonly nextAt: number | null;
}

export interface MarkOptions {
  /** Мс UTC. */
  readonly now: number;
  /** Причина отказа или неопределённости; обязательна для `markFailed` и `markUnknown`. */
  readonly error?: string;
  /** Явный результат сверки (ADR-0003 §4); без него строку в `unknown` нельзя перевести в `done`/`failed`. */
  readonly reconciliation?: string;
}

export interface ReleaseOptions extends MarkOptions {
  /** Когда строка снова станет доступна для `claim` (мс UTC). */
  readonly nextAt: number;
}

export interface RecoverOutcome {
  readonly toUnknown: number;
  readonly toPending: number;
}

export interface OutboxRepository {
  /**
   * Родитель `request_stop` не выдаётся никогда (`isStopRequest`).
   * `pending` с `next_at ≤ now` → `inflight`, `attempts + 1`, в одной транзакции; не больше `limit` строк. Строка, которую
   * держит `held` (P3D-01c) или порченая (D748), остаётся `pending` без изменений и места в пределе не занимает.
   */
  claim(now: number, limit: number, held?: (row: OutboxRow) => boolean, previewSpawn?: true): StorageResult<OutboxRow[]>;
  markDone(id: string, options: MarkOptions): StorageResult<void>;
  markFailed(id: string, options: MarkOptions): StorageResult<void>;
  markUnknown(id: string, options: MarkOptions): StorageResult<void>;
  /**
   * Повтор (T192): `inflight→pending` для `read|idempotent` после неопределённого исхода (ADR-0003 §2) и `unknown→pending`
   * для `mutating` только с `reconciliation="absent_confirmed"` (ADR-0003 §4; право на повтор по `retry_on_absence` проверяет вызывающий).
   */
  release(id: string, options: ReleaseOptions): StorageResult<void>;
  /** Отмена (T192): `pending→cancelled` любого класса; `unknown→cancelled` — только с результатом сверки. Нужна причина (`error`). */
  cancel(id: string, options: MarkOptions): StorageResult<void>;
  /** ADR-0003 §2: при старте `inflight mutating` → `unknown`, `inflight read|idempotent` → `pending`. */
  recoverOnStart(now: number): StorageResult<RecoverOutcome>;
}

const refuse = (reason: string, message: string): never => {
  throw new InvalidArgument(message, reason);
};
const blank = (v: unknown): boolean => typeof v !== "string" || v.trim() === "";
const isTime = (v: unknown): boolean => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** Обязательные поля намерения; порядок отказов — id, вид, класс, ключ, автор. */
function requireFields(intent: OutboxIntent): void {
  if (blank(intent.id)) refuse("id_required", "У намерения нет идентификатора.");
  if (blank(intent.kind)) refuse("kind_required", "У намерения не указан вид.");
  if (!(EFFECT_CLASSES as readonly string[]).includes(intent.effectClass)) {
    refuse("effect_class_invalid", "Класс эффекта намерения должен быть read, idempotent или mutating.");
  }
  if (blank(intent.dedupeKey)) refuse("dedupe_key_required", "У намерения нет ключа дедупликации.");
  if (blank(intent.createdBy)) refuse("created_by_required", "У намерения не указан автор записи.");
}

function requireTimes(intent: OutboxIntent): void {
  if (!isTime(intent.createdAt)) refuse("created_at_invalid", "Время создания намерения должно быть целым числом мс.");
  if (intent.nextAt !== undefined && !isTime(intent.nextAt)) refuse("next_at_invalid", "Время доступности намерения должно быть целым числом мс.");
}

function payloadOf(payload: unknown): string {
  try {
    return canonicalJson(payload);
  } catch (error) {
    if (error instanceof CanonicalJsonError) return refuse("payload_not_canonical", `Данные намерения нельзя сохранить без потерь: ${error.message}.`);
    throw error;
  }
}

/** `false` — ключ дедупликации уже занят, строка не добавлена. */
function insertIntent(tx: Tx, intent: OutboxIntent, payloadJson: string): boolean {
  const inserted = tx.run(
    "INSERT INTO outbox (id, kind, target_node_id, effect_class, payload_json, dedupe_key, correlation_id, causation_id, state, attempts, next_at, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?) ON CONFLICT(dedupe_key) DO NOTHING",
    [
      intent.id, intent.kind, intent.targetNodeId ?? null, intent.effectClass, payloadJson, intent.dedupeKey,
      intent.correlationId ?? null, intent.causationId ?? null, intent.nextAt ?? intent.createdAt, intent.createdAt, intent.createdAt, intent.createdBy,
    ],
  );
  return inserted.changes > 0;
}

interface Existing {
  id: string;
  kind: string;
  effect_class: string;
  target_node_id: string | null;
  payload_json: string;
}

/** Сохранённое тело, подготовленное по нынешнему списку значений: строка могла лечь до того, как значение стало известным. */
function preparedNow(tx: Tx, storedJson: string): string {
  const clean = cleanerOf(tx);
  return clean === undefined ? storedJson : canonicalJson(clean.text(JSON.parse(storedJson) as unknown));
}

/** Диагностика перехода перед записью (класс «запись»). */
function noted(tx: Tx, note: string | null): string | null {
  const clean = cleanerOf(tx);
  return clean === undefined ? note : clean.record(note);
}

/** Тот же ключ с другим намерением — ошибка вызывающего, а не штатный повтор: молчаливый duplicate скрыл бы её. */
function requireSameIntent(tx: Tx, existing: Existing, intent: OutboxIntent, payloadJson: string): void {
  if (
    existing.kind !== intent.kind ||
    existing.effect_class !== intent.effectClass ||
    existing.target_node_id !== (intent.targetNodeId ?? null) ||
    (existing.payload_json !== payloadJson && preparedNow(tx, existing.payload_json) !== payloadJson)
  ) {
    refuse("dedupe_conflict", `Ключ дедупликации «${intent.dedupeKey}» уже занят другим намерением (вид, класс эффекта, узел или содержимое отличаются).`);
  }
}

/**
 * Записывает намерение. Повтор `dedupeKey` с тем же видом, классом, узлом и содержимым — `duplicate=true` без записи;
 * с другими — отказ `dedupe_conflict` (`id`, время, correlation и causation повтора не сравниваются). Вызывать внутри `UnitOfWork.run` вместе с доменной записью: откат единицы уберёт и строку. */
export function enqueue(tx: Tx, intent: OutboxIntent): EnqueueOutcome {
  requireFields(intent);
  requireTimes(intent);
  const payloadJson = payloadOf(intent.payload);
  // Остановка из одних идентификаторов ставится всегда — со списком известных значений и без него (D859, D923).
  if (!isClosedStop(intent.kind, intent.payload)) cleanerOf(tx)?.guard(intent.payload);
  cleanerOf(tx)?.literal(intent.correlationId);
  cleanerOf(tx)?.literal(intent.causationId);
  if (insertIntent(tx, intent, payloadJson)) {
    // Повтор ключа дедупликации происхождения не пишет: остаётся происхождение первой постановки.
    if (intent.origin !== undefined) writeOrigin(tx, intent.id, intent.origin, intent);
    return { id: intent.id, duplicate: false };
  }
  const existing = tx.get<Existing>("SELECT id, kind, effect_class, target_node_id, payload_json FROM outbox WHERE dedupe_key = ?", [intent.dedupeKey]);
  if (existing !== undefined) requireSameIntent(tx, existing, intent, payloadJson);
  return { id: existing?.id ?? intent.id, duplicate: true };
}

/**
 * Карантин (ADR-0003 §3 п.2, T141): все нетерминальные `pending|inflight` строки класса `mutating` → `unknown` в переданной
 * транзакции. Синхронна и пишет только через `tx`: вызывается из хука `onQuarantine(reason, tx)` ДО включения запрета записи,
 * в одной единице работы с `restored_from` (ADR-0002 §5). Контракт `(tx: Tx): void`; `updated_at` не меняется (времени в хуке нет).
 */
export function quarantineOutbox(tx: Tx): void {
  tx.run("UPDATE outbox SET state = 'unknown', last_error = 'quarantine' WHERE effect_class = 'mutating' AND state IN ('pending', 'inflight')");
}

interface Row {
  id: string;
  kind: string;
  effect_class: EffectClass;
  target_node_id: string | null;
  payload_json: string;
  dedupe_key: string;
  correlation_id: string | null;
  causation_id: string | null;
  state: OutboxState;
  attempts: number;
  next_at: number | null;
}

const toRow = (r: Row): OutboxRow => ({
  id: r.id, kind: r.kind, effectClass: r.effect_class, targetNodeId: r.target_node_id, payload: JSON.parse(r.payload_json) as unknown,
  dedupeKey: r.dedupe_key, correlationId: r.correlation_id, causationId: r.causation_id, state: r.state, attempts: r.attempts, nextAt: r.next_at,
});

const isText = (v: unknown): boolean => typeof v === "string";
const isTextOrNull = (v: unknown): boolean => v === null || typeof v === "string";

/** Каждая колонка выборки имеет свой тип: SQLite его не держит (BLOB в TEXT, текст в INTEGER, NULL в `id`). */
const typed = (r: Row): boolean =>
  [r.id, r.kind, r.dedupe_key, r.payload_json].every(isText) && [r.target_node_id, r.correlation_id, r.causation_id].every(isTextOrNull) &&
  typeof r.attempts === "number" && (r.next_at === null || typeof r.next_at === "number");

/** Порченая строка (D748) — `null`: её не выдают, остальные идут. */
const readable = (r: Row): OutboxRow | null => {
  if (!typed(r)) return null;
  try {
    return toRow(r);
  } catch {
    return null;
  }
};

const COLUMNS = "id, kind, effect_class, target_node_id, payload_json, dedupe_key, correlation_id, causation_id, state, attempts, next_at";

interface Move {
  readonly to: "done" | "failed" | "unknown";
  /** Состояния-источники; из `unknown` перевод в терминальное — только с результатом сверки. */
  readonly from: readonly OutboxState[];
}

interface Current {
  readonly kind: string;
  readonly dedupeKey: string;
  state: OutboxState;
  effect_class: EffectClass;
}

function currentOf(tx: Tx, id: string): Current {
  return tx.get<Current>("SELECT state, effect_class, kind, dedupe_key AS dedupeKey FROM outbox WHERE id = ?", [id]) ?? refuse("not_found", `Намерение «${id}» не найдено.`);
}

/** Условное обновление не изменило строку: её уже перевёл другой писатель. */
function requireChanged(result: { readonly changes: number }, id: string): void {
  if (result.changes === 0) refuse("illegal_transition", `Намерение «${id}» уже изменено.`);
}

function requireMoveInput(spec: Move, o: MarkOptions): void {
  if (!isTime(o.now)) refuse("now_invalid", "Время перехода должно быть целым числом мс.");
  if (spec.to !== "done" && blank(o.error)) refuse("error_required", "Для перехода нужна причина (error).");
}

function requireMovable(id: string, current: Current, spec: Move, o: MarkOptions): void {
  if (!spec.from.includes(current.state)) {
    refuse("illegal_transition", `Переход ${current.state} → ${spec.to} недопустим для намерения «${id}».`);
  }
  // Архив уборки считается необратимым: владелец мог уже вернуть тред из архива.
  if (spec.to === "unknown" && current.effect_class !== "mutating" && !isTidyIntent(current)) {
    refuse("effect_class_mismatch", `Намерение «${id}» класса ${current.effect_class}: unknown допустим только для mutating, неопределённый исход повторяется.`);
  }
  if (current.state === "unknown" && blank(o.reconciliation)) {
    refuse("reconciliation_required", `Намерение «${id}» в состоянии unknown: нужен явный результат сверки (reconciliation).`);
  }
}

function moveNote(from: OutboxState, to: Move["to"], o: MarkOptions): string | null {
  if (to === "done") return from === "unknown" ? (o.reconciliation as string) : null;
  return from === "unknown" && to === "failed" ? `${o.error as string} (сверка: ${o.reconciliation as string})` : (o.error as string);
}

function move(tx: Tx, id: string, spec: Move, o: MarkOptions): void {
  requireMoveInput(spec, o);
  const current = currentOf(tx, id);
  requireMovable(id, current, spec, o);
  const completedAt = spec.to === "unknown" ? null : o.now;
  const res = tx.run("UPDATE outbox SET state = ?, last_error = ?, completed_at = ?, updated_at = ? WHERE id = ? AND state = ?", [
    spec.to, noted(tx, moveNote(current.state, spec.to, o)), completedAt, o.now, id, current.state,
  ]);
  requireChanged(res, id);
}

/** Выдача придерживается до сверки: ещё не выданное `mutating` намерение уходит в `unknown` (тот же переход, что карантин). */
export function holdInTx(tx: Tx, id: string, o: MarkOptions): void {
  move(tx, id, { to: "unknown", from: ["pending"] }, o);
}

export const ABSENT_CONFIRMED = "absent_confirmed";
/** Результаты сверки, при которых `unknown` можно отменить (ADR-0003 §2 «Политика диспетчера», R-10). */
export const CANCELLABLE_RECONCILIATIONS: readonly string[] = [ABSENT_CONFIRMED, "owner_decided"];

function requireReleaseTimes(o: ReleaseOptions): void {
  if (!isTime(o.now)) refuse("now_invalid", "Время перехода должно быть целым числом мс.");
  if (!isTime(o.nextAt)) refuse("next_at_invalid", "Время следующей попытки должно быть целым числом мс.");
}

/** `true` — повтор после сверки (`unknown` mutating), `false` — повтор прерванной read/idempotent. */
function requireReleasable(id: string, current: Current, o: ReleaseOptions): boolean {
  const fromInflight = current.state === "inflight" && current.effect_class !== "mutating";
  const fromUnknown = current.state === "unknown" && current.effect_class === "mutating";
  if (!fromInflight && !fromUnknown) refuse("illegal_transition", `Повтор из ${current.state} (${current.effect_class}) недопустим для намерения «${id}».`);
  if (fromUnknown && o.reconciliation !== ABSENT_CONFIRMED) {
    refuse("reconciliation_required", `Намерение «${id}» в состоянии unknown: повтор возможен только после сверки absent_confirmed.`);
  }
  return fromUnknown;
}

function release(tx: Tx, id: string, o: ReleaseOptions): void {
  requireReleaseTimes(o);
  const current = currentOf(tx, id);
  const fromUnknown = requireReleasable(id, current, o);
  const lastError = fromUnknown ? ABSENT_CONFIRMED : (blank(o.error) ? null : (o.error as string));
  const res = tx.run("UPDATE outbox SET state = 'pending', next_at = ?, last_error = ?, updated_at = ? WHERE id = ? AND state = ?", [
    o.nextAt, noted(tx, lastError), o.now, id, current.state,
  ]);
  requireChanged(res, id);
}

/** Пуск остаётся pending во время подготовки, в том числе при переходе базы в режим чтения. */
export function claimPreparedSpawn(tx: Tx, row: Pick<OutboxRow, "id" | "attempts">, now: number): boolean {
  if (!isTime(now)) refuse("now_invalid", "Момент выдачи должен быть целым числом мс.");
  return tx.run(`UPDATE outbox SET state='inflight', attempts=attempts+1, updated_at=?
    WHERE id=? AND kind='thread.spawn' AND effect_class='mutating' AND state='pending' AND attempts=?`, [now, row.id, row.attempts]).changes === 1;
}

/** Повтор ещё не взят, а свежая сверка не завершилась. Другие события не должны ускорять опрос. */
export function postponePreparedSpawn(tx: Tx, row: Pick<OutboxRow, "id" | "attempts">, nextAt: number): void {
  tx.run("UPDATE outbox SET next_at = ? WHERE id = ? AND state = 'pending' AND attempts = ?", [nextAt, row.id, row.attempts]);
}

/** Возврат выдачи, которая не дошла до вызова создания треда. Счётчик остаётся числом прежних выдач. */
export function deferUncalledSpawn(tx: Tx, row: Pick<OutboxRow, "id" | "attempts">, o: ReleaseOptions): void {
  requireReleaseTimes(o);
  const updated = tx.run(`UPDATE outbox SET state='pending', attempts=attempts-1, next_at=?, updated_at=?
    WHERE id=? AND kind='thread.spawn' AND effect_class='mutating' AND state='inflight' AND attempts=? AND attempts>0`,
    [o.nextAt, o.now, row.id, row.attempts]);
  requireChanged(updated, row.id);
}

function requireCancelInput(o: MarkOptions): void {
  if (!isTime(o.now)) refuse("now_invalid", "Время перехода должно быть целым числом мс.");
  if (blank(o.error)) refuse("error_required", "Для отмены нужна причина (error).");
}

function requireCancellable(id: string, state: OutboxState, o: MarkOptions): void {
  if (state !== "pending" && state !== "unknown") refuse("illegal_transition", `Отмена из ${state} недопустима для намерения «${id}».`);
  if (state === "unknown" && blank(o.reconciliation)) {
    refuse("reconciliation_required", `Намерение «${id}» в состоянии unknown: отмена только со сверкой (reconciliation).`);
  }
  // Закрытый список (ADR-0003 §2): при `present`/`bound` действие выполнено — строке нужен `done`, а не отмена.
  if (state === "unknown" && !CANCELLABLE_RECONCILIATIONS.includes(o.reconciliation as string)) {
    refuse("illegal_transition", `Намерение «${id}»: результат сверки «${o.reconciliation as string}» не допускает отмену (reconciliation_not_cancellable).`);
  }
}

function cancel(tx: Tx, id: string, o: MarkOptions): void {
  requireCancelInput(o);
  const current = tx.get<{ state: OutboxState }>("SELECT state FROM outbox WHERE id = ?", [id]);
  if (current === undefined) return refuse("not_found", `Намерение «${id}» не найдено.`);
  requireCancellable(id, current.state, o);
  const lastError = current.state === "unknown" ? `${o.error as string} (сверка: ${o.reconciliation as string})` : (o.error as string);
  const res = tx.run("UPDATE outbox SET state = 'cancelled', last_error = ?, completed_at = ?, updated_at = ? WHERE id = ? AND state = ?", [
    noted(tx, lastError), o.now, o.now, id, current.state,
  ]);
  requireChanged(res, id);
}

/** Переходы на переданной транзакции (для урегулирования намерения в одной единице работы с доменной записью; те же проверки, что у репозитория). */
export const cancelInTx = cancel;
export const markDoneInTx = (tx: Tx, id: string, o: MarkOptions): void => move(tx, id, { to: "done", from: ["inflight", "unknown"] }, o);

/** Как назвать строку, идентификатор которой сам порчен. */
const idName = (id: unknown): string =>
  id instanceof Uint8Array ? `x'${Array.from(id, (byte) => byte.toString(16).padStart(2, "0")).join("")}'` : String(id);

/** Родитель `request_stop` — обязательство остановки: его разворачивает разбор остановок (P3D-05b), диспетчер не выдаёт. */
export const isStopRequest = (row: Pick<OutboxRow, "kind">): boolean => row.kind === "request_stop";

export interface QueueView {
  /** Ждущие читаемые строки по возрастанию идентификатора. */
  readonly pending: readonly Pick<OutboxRow, "id" | "kind" | "dedupeKey" | "payload" | "effectClass" | "attempts">[];
  /** Ждущие порченые строки (D748), по возрастанию: не выдаются, снятие удержания их не касается. */
  readonly unreadable: readonly string[];
  readonly unknown: number;
}

/** Очередь для диагностики (P3D-01c): ничего не меняет. */
export function readQueue(reader: SqlReader): QueueView {
  const rows = reader.all<Row>(`SELECT ${COLUMNS} FROM outbox WHERE state = 'pending' ORDER BY id`);
  const unknown = reader.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE state = 'unknown'")?.n ?? 0;
  const pending: QueueView["pending"][number][] = [];
  const unreadable: string[] = [];
  for (const row of rows) {
    const parsed = readable(row);
    if (parsed === null) unreadable.push(idName(row.id));
    else pending.push({ id: parsed.id, kind: parsed.kind, dedupeKey: parsed.dedupeKey, payload: parsed.payload, effectClass: parsed.effectClass, attempts: parsed.attempts });
  }
  return { pending, unreadable: unreadable.sort(), unknown };
}

/** Незакрытые изменяющие намерения, которые уже брали в выдачу до старта. */
export const openIntentIds = (reader: SqlReader): string[] =>
  reader.all<{ id: string }>(
    "SELECT id FROM outbox WHERE state IN ('pending', 'inflight', 'unknown') AND effect_class = 'mutating' AND attempts > 0",
  ).map(({ id }) => id);

export function createOutboxRepository(uow: UnitOfWork, blocked?: (reader: SqlReader, row: OutboxRow) => boolean): OutboxRepository {
  const mark = (id: string, spec: Move, o: MarkOptions): StorageResult<void> => uow.run((tx) => move(tx, id, spec, o));
  return {
    claim(now, limit, held, previewSpawn) {
      return uow.run((tx) => {
        if (!isTime(now)) refuse("now_invalid", "Момент выдачи должен быть целым числом мс.");
        if (!Number.isInteger(limit)) refuse("limit_invalid", "Лимит выдачи должен быть целым числом.");
        if (limit <= 0) return [];
        const sql = `SELECT ${COLUMNS} FROM outbox WHERE state = 'pending' AND (next_at IS NULL OR next_at <= ?) ORDER BY COALESCE(next_at, 0), id`;
        // Предел не в SQL: удержанные и нечитаемые строки заслонили бы остальные.
        let roomForTidy: boolean | undefined;
        let selected = 0;
        const due = tx.all<Row>(sql, [now]).filter((row) => {
          const parsed = readable(row);
          if (parsed === null || isStopRequest(parsed) || held?.(parsed) === true) return false;
          if (selected >= limit) return false;
          if (blocked?.(tx, parsed) === true) return false;
          if (isTidyIntent(parsed) && !(roomForTidy ??= hasArchiveSlot(tx, now))) return false;
          selected += 1;
          return true;
        });
        const claimed: OutboxRow[] = [];
        for (const row of due) {
          if (previewSpawn && row.kind === "thread.spawn" && row.effect_class === "mutating") {
            claimed.push(toRow(row));
            continue;
          }
          // Условное обновление: выдать строку может только тот, у кого оно изменило строку (ADR-0003 §2).
          const res = tx.run("UPDATE outbox SET state = 'inflight', attempts = attempts + 1, updated_at = ? WHERE id = ? AND state = 'pending'", [now, row.id]);
          if (res.changes === 1) claimed.push(toRow({ ...row, state: "inflight", attempts: row.attempts + 1 }));
        }
        return claimed;
      });
    },
    markDone: (id, o) => mark(id, { to: "done", from: ["inflight", "unknown"] }, o),
    markFailed: (id, o) => mark(id, { to: "failed", from: ["inflight", "unknown"] }, o),
    markUnknown: (id, o) => mark(id, { to: "unknown", from: ["inflight"] }, o),
    release: (id, o) => uow.run((tx) => release(tx, id, o)),
    cancel: (id, o) => uow.run((tx) => cancel(tx, id, o)),
    recoverOnStart(now) {
      return uow.run((tx) => {
        if (!isTime(now)) refuse("now_invalid", "Время восстановления должно быть целым числом мс.");
        const toUnknown = tx.run(
          `UPDATE outbox SET state = 'unknown', last_error = 'recovered_on_start', updated_at = ?
           WHERE state = 'inflight' AND (effect_class = 'mutating' OR (${TIDY_PREDICATE}))`,
          [now, ...TIDY_RANGE],
        ).changes;
        const toPending = tx.run(
          "UPDATE outbox SET state = 'pending', next_at = ?, updated_at = ? WHERE state = 'inflight' AND effect_class IN ('read', 'idempotent')",
          [now, now],
        ).changes;
        return { toUnknown, toPending };
      });
    },
  };
}
