// Outbox (C-OUT-1, часть хранения; ADR-0003 §1–§3, data-schema.md §7): намерения во внешний мир пишутся в той же транзакции,
// что и доменное изменение. Модуль не вызывает внешних систем: диспетчер — P3D-01 (единственный драйвер состояний).
// Смена `state` — только условным `UPDATE … WHERE id=? AND state=?` (колонки `lease_owner` нет, ADR-0003 §2).
import { canonicalJson, CanonicalJsonError } from "./hash-chain.ts";
import type { StorageResult } from "./sql-port.ts";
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
  /** `pending` с `next_at ≤ now` → `inflight`, `attempts + 1`, в одной транзакции; не больше `limit` строк. */
  claim(now: number, limit: number): StorageResult<OutboxRow[]>;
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

/**
 * Записывает намерение. Повтор `dedupeKey` с тем же видом, классом, узлом и содержимым — `duplicate=true` без записи;
 * с другими — отказ `dedupe_conflict` (`id`, время, correlation и causation повтора не сравниваются). Вызывать внутри `UnitOfWork.run` вместе с доменной записью: откат единицы уберёт и строку. */
export function enqueue(tx: Tx, intent: OutboxIntent): EnqueueOutcome {
  if (blank(intent.id)) refuse("id_required", "У намерения нет идентификатора.");
  if (blank(intent.kind)) refuse("kind_required", "У намерения не указан вид.");
  if (!(EFFECT_CLASSES as readonly string[]).includes(intent.effectClass)) {
    refuse("effect_class_invalid", "Класс эффекта намерения должен быть read, idempotent или mutating.");
  }
  if (blank(intent.dedupeKey)) refuse("dedupe_key_required", "У намерения нет ключа дедупликации.");
  if (blank(intent.createdBy)) refuse("created_by_required", "У намерения не указан автор записи.");
  if (!isTime(intent.createdAt)) refuse("created_at_invalid", "Время создания намерения должно быть целым числом мс.");
  if (intent.nextAt !== undefined && !isTime(intent.nextAt)) refuse("next_at_invalid", "Время доступности намерения должно быть целым числом мс.");
  let payloadJson: string;
  try {
    payloadJson = canonicalJson(intent.payload);
  } catch (error) {
    if (error instanceof CanonicalJsonError) return refuse("payload_not_canonical", `Данные намерения нельзя сохранить без потерь: ${error.message}.`);
    throw error;
  }
  const inserted = tx.run(
    "INSERT INTO outbox (id, kind, target_node_id, effect_class, payload_json, dedupe_key, correlation_id, causation_id, state, attempts, next_at, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?) ON CONFLICT(dedupe_key) DO NOTHING",
    [
      intent.id, intent.kind, intent.targetNodeId ?? null, intent.effectClass, payloadJson, intent.dedupeKey,
      intent.correlationId ?? null, intent.causationId ?? null, intent.nextAt ?? intent.createdAt, intent.createdAt, intent.createdAt, intent.createdBy,
    ],
  );
  if (inserted.changes > 0) return { id: intent.id, duplicate: false };
  const existing = tx.get<{ id: string; kind: string; effect_class: string; target_node_id: string | null; payload_json: string }>(
    "SELECT id, kind, effect_class, target_node_id, payload_json FROM outbox WHERE dedupe_key = ?",
    [intent.dedupeKey],
  );
  // Тот же ключ с другим намерением — ошибка вызывающего, а не штатный повтор: молчаливый duplicate скрыл бы её.
  if (
    existing !== undefined &&
    (existing.kind !== intent.kind ||
      existing.effect_class !== intent.effectClass ||
      existing.target_node_id !== (intent.targetNodeId ?? null) ||
      existing.payload_json !== payloadJson)
  ) {
    refuse("dedupe_conflict", `Ключ дедупликации «${intent.dedupeKey}» уже занят другим намерением (вид, класс эффекта, узел или содержимое отличаются).`);
  }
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

const COLUMNS = "id, kind, effect_class, target_node_id, payload_json, dedupe_key, correlation_id, causation_id, state, attempts, next_at";

interface Move {
  readonly to: "done" | "failed" | "unknown";
  /** Состояния-источники; из `unknown` перевод в терминальное — только с результатом сверки. */
  readonly from: readonly OutboxState[];
}

function move(tx: Tx, id: string, spec: Move, o: MarkOptions): void {
  if (!isTime(o.now)) refuse("now_invalid", "Время перехода должно быть целым числом мс.");
  if (spec.to !== "done" && blank(o.error)) refuse("error_required", "Для перехода нужна причина (error).");
  const current = tx.get<{ state: OutboxState; effect_class: EffectClass }>("SELECT state, effect_class FROM outbox WHERE id = ?", [id]);
  if (current === undefined) return refuse("not_found", `Намерение «${id}» не найдено.`);
  if (!spec.from.includes(current.state)) {
    return refuse("illegal_transition", `Переход ${current.state} → ${spec.to} недопустим для намерения «${id}».`);
  }
  // Неопределённый исход read/idempotent — повтор (ADR-0003 §2); `unknown` и сверка зарезервированы за mutating.
  if (spec.to === "unknown" && current.effect_class !== "mutating") {
    return refuse("effect_class_mismatch", `Намерение «${id}» класса ${current.effect_class}: unknown допустим только для mutating, неопределённый исход повторяется.`);
  }
  const reconciled = !blank(o.reconciliation);
  if (current.state === "unknown" && !reconciled) {
    return refuse("reconciliation_required", `Намерение «${id}» в состоянии unknown: нужен явный результат сверки (reconciliation).`);
  }
  let lastError: string | null = null;
  if (spec.to === "done") lastError = current.state === "unknown" ? (o.reconciliation as string) : null;
  else lastError = current.state === "unknown" && spec.to === "failed" ? `${o.error as string} (сверка: ${o.reconciliation as string})` : (o.error as string);
  const completedAt = spec.to === "unknown" ? null : o.now;
  const res = tx.run("UPDATE outbox SET state = ?, last_error = ?, completed_at = ?, updated_at = ? WHERE id = ? AND state = ?", [
    spec.to, lastError, completedAt, o.now, id, current.state,
  ]);
  if (res.changes === 0) refuse("illegal_transition", `Намерение «${id}» уже изменено.`);
}

export const ABSENT_CONFIRMED = "absent_confirmed";
/** Результаты сверки, при которых `unknown` можно отменить (ADR-0003 §2 «Политика диспетчера», R-10). */
export const CANCELLABLE_RECONCILIATIONS: readonly string[] = [ABSENT_CONFIRMED, "owner_decided"];

function release(tx: Tx, id: string, o: ReleaseOptions): void {
  if (!isTime(o.now)) refuse("now_invalid", "Время перехода должно быть целым числом мс.");
  if (!isTime(o.nextAt)) refuse("next_at_invalid", "Время следующей попытки должно быть целым числом мс.");
  const current = tx.get<{ state: OutboxState; effect_class: EffectClass }>("SELECT state, effect_class FROM outbox WHERE id = ?", [id]);
  if (current === undefined) return refuse("not_found", `Намерение «${id}» не найдено.`);
  const fromInflight = current.state === "inflight" && current.effect_class !== "mutating";
  const fromUnknown = current.state === "unknown" && current.effect_class === "mutating";
  if (!fromInflight && !fromUnknown) refuse("illegal_transition", `Повтор из ${current.state} (${current.effect_class}) недопустим для намерения «${id}».`);
  if (fromUnknown && o.reconciliation !== ABSENT_CONFIRMED) {
    refuse("reconciliation_required", `Намерение «${id}» в состоянии unknown: повтор возможен только после сверки absent_confirmed.`);
  }
  const lastError = fromUnknown ? ABSENT_CONFIRMED : (blank(o.error) ? null : (o.error as string));
  const res = tx.run("UPDATE outbox SET state = 'pending', next_at = ?, last_error = ?, updated_at = ? WHERE id = ? AND state = ?", [
    o.nextAt, lastError, o.now, id, current.state,
  ]);
  if (res.changes === 0) refuse("illegal_transition", `Намерение «${id}» уже изменено.`);
}

function cancel(tx: Tx, id: string, o: MarkOptions): void {
  if (!isTime(o.now)) refuse("now_invalid", "Время перехода должно быть целым числом мс.");
  if (blank(o.error)) refuse("error_required", "Для отмены нужна причина (error).");
  const current = tx.get<{ state: OutboxState }>("SELECT state FROM outbox WHERE id = ?", [id]);
  if (current === undefined) return refuse("not_found", `Намерение «${id}» не найдено.`);
  if (current.state !== "pending" && current.state !== "unknown") refuse("illegal_transition", `Отмена из ${current.state} недопустима для намерения «${id}».`);
  if (current.state === "unknown" && blank(o.reconciliation)) {
    refuse("reconciliation_required", `Намерение «${id}» в состоянии unknown: отмена только со сверкой (reconciliation).`);
  }
  // Закрытый список (ADR-0003 §2): при `present`/`bound` действие выполнено — строке нужен `done`, а не отмена.
  if (current.state === "unknown" && !CANCELLABLE_RECONCILIATIONS.includes(o.reconciliation as string)) {
    refuse("illegal_transition", `Намерение «${id}»: результат сверки «${o.reconciliation as string}» не допускает отмену (reconciliation_not_cancellable).`);
  }
  const lastError = current.state === "unknown" ? `${o.error as string} (сверка: ${o.reconciliation as string})` : (o.error as string);
  const res = tx.run("UPDATE outbox SET state = 'cancelled', last_error = ?, completed_at = ?, updated_at = ? WHERE id = ? AND state = ?", [
    lastError, o.now, o.now, id, current.state,
  ]);
  if (res.changes === 0) refuse("illegal_transition", `Намерение «${id}» уже изменено.`);
}

export function createOutboxRepository(uow: UnitOfWork): OutboxRepository {
  const mark = (id: string, spec: Move, o: MarkOptions): StorageResult<void> => uow.run((tx) => move(tx, id, spec, o));
  return {
    claim(now, limit) {
      return uow.run((tx) => {
        if (!isTime(now)) refuse("now_invalid", "Момент выдачи должен быть целым числом мс.");
        if (!Number.isInteger(limit)) refuse("limit_invalid", "Лимит выдачи должен быть целым числом.");
        if (limit <= 0) return [];
        const due = tx.all<Row>(
          `SELECT ${COLUMNS} FROM outbox WHERE state = 'pending' AND (next_at IS NULL OR next_at <= ?) ORDER BY COALESCE(next_at, 0), id LIMIT ?`,
          [now, limit],
        );
        const claimed: OutboxRow[] = [];
        for (const row of due) {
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
          "UPDATE outbox SET state = 'unknown', last_error = 'recovered_on_start', updated_at = ? WHERE state = 'inflight' AND effect_class = 'mutating'",
          [now],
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
