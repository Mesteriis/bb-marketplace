// Журнал событий (C-EVT-1 версия 1, data-schema.md §7): append-only `event`, локальная последовательность `origin_seq`,
// хэш-цепочка по источнику. UPDATE/DELETE/REPLACE запрещены триггерами миграции 0001; эта функция пишет только `INSERT`.
//
// Дедупликация пары (origin_node_id, origin_seq) — `SELECT`, затем `INSERT` в одной единице работы: `INSERT OR IGNORE` и
// `ON CONFLICT DO NOTHING` отвергает триггер `event_no_replace` (повтор, дошедший до схемы, — сигнал ошибки кода).
// Единица работы здесь — объект `Tx` внутри `UnitOfWork.run`: запись события разделяет транзакцию с доменной записью.
import { EVENT_CONFIDENCE, type EventConfidence } from "../domain/index.ts";
import {
  canonicalJson, checkRecord, computeEventHashV2, EVENT_HASH_FORMAT, GENESIS_HASH, scanChain, type ChainCheckpoint, type EntityRef,
  type EventFacts,
} from "./hash-chain.ts";
import { CanonicalJsonError } from "./hash-chain.ts";
import { putMeta } from "./meta.ts";
import { cleanerOf } from "./sanitizer.ts";
import { isClosedStopEvent } from "./stop-intent.ts";
import type { SqlReader } from "./sql-port.ts";
import { InvalidArgument, type Tx, type UnitOfWork } from "./unit-of-work.ts";

export interface EventActor {
  readonly kind: string;
  readonly id: string;
  readonly [extra: string]: unknown;
}

export interface EventInput {
  readonly id: string;
  readonly originNodeId: string;
  /** Для событий, полученных от другого узла. Не задан — присваивается следующий номер источника (1, 2, 3 …). */
  readonly originSeq?: number | undefined;
  readonly sourceTs: number;
  readonly receivedTs: number;
  readonly confidence: EventConfidence;
  readonly actor: EventActor;
  readonly action: string;
  readonly reason?: string | undefined;
  readonly permission?: unknown;
  readonly commandId?: string | undefined;
  /** Обязателен: связывает событие с командой или наблюдением, которое его вызвало. */
  readonly correlationId: string;
  readonly causationId?: string | undefined;
  readonly entityRefs: readonly EntityRef[];
  readonly result: string;
  readonly payload?: unknown;
}

export interface AppendOutcome {
  /** Идентификатор записи: свой, либо существующий при дубле пары (origin_node_id, origin_seq). */
  readonly id: string;
  readonly originSeq: number;
  readonly duplicate: boolean;
}

export function findEventByOrigin(reader: SqlReader, originNodeId: string, originSeq: number): { readonly id: string } | undefined {
  return reader.get<{ id: string }>("SELECT id FROM event WHERE origin_node_id = ? AND origin_seq = ?", [originNodeId, originSeq]);
}

const refuse = (reason: string, message: string): never => {
  throw new InvalidArgument(message, reason);
};
const blank = (v: unknown): boolean => typeof v !== "string" || v.trim() === "";

function validateRefs(refs: unknown): void {
  const ok =
    Array.isArray(refs) &&
    refs.every((r: unknown) => {
      const x = r as Partial<EntityRef> | null;
      return x !== null && typeof x === "object" && !blank(x.type) && !blank(x.id) && Number.isInteger(x.rev) && (x.rev as number) >= 0;
    });
  if (!ok) refuse("entity_refs_invalid", "Ссылки события на сущности должны быть списком {type, id, rev}.");
}

function validateOriginSeq(originSeq: number | undefined): void {
  if (originSeq !== undefined && (!Number.isInteger(originSeq) || originSeq < 1)) {
    refuse("origin_seq_invalid", "Номер события источника должен быть целым числом от 1.");
  }
}

function validateActor(e: EventInput): void {
  if (blank(e.actor?.id) || blank(e.actor?.kind)) refuse("actor_required", "У события нет автора (actor).");
}

function validate(e: EventInput): void {
  if (blank(e.id)) refuse("id_required", "У события нет идентификатора.");
  if (blank(e.originNodeId)) refuse("origin_required", "У события не указан узел-источник.");
  if (blank(e.correlationId)) refuse("correlation_id_required", "У события нет correlation_id: запись журнала отвергнута.");
  if (blank(e.action)) refuse("action_required", "У события нет действия.");
  validateActor(e);
  if (!(EVENT_CONFIDENCE as readonly string[]).includes(e.confidence)) refuse("confidence_invalid", "Недопустимая достоверность события.");
  validateOriginSeq(e.originSeq);
  validateRefs(e.entityRefs);
}

/** Каноническая запись или отказ записи: данные, которые нельзя представить без потерь, в журнал не попадают. */
function canonical(value: unknown, what: string): string {
  try {
    return canonicalJson(value);
  } catch (error) {
    if (error instanceof CanonicalJsonError) refuse("payload_not_canonical", `${what}: ${error.message}.`);
    throw error;
  }
}

/**
 * Добавляет событие; повтор пары `(originNodeId, originSeq)` строки не создаёт и возвращает существующий `id`.
 * Отказ проверки БРОСАЕТ `InvalidArgument` (см. unit-of-work.ts): единица работы откатывается целиком, `UnitOfWork.run`
 * возвращает `invalid_argument` с `reason`. Гонки SELECT→INSERT нет: `run` синхронна, писатель один, а вторая вставка той же
 * пары или того же `origin_seq` упёрлась бы в UNIQUE/`event_no_replace` и откатила бы единицу (отказ вместо дубля).
 */
export function appendEvent(tx: Tx, event: EventInput): AppendOutcome {
  return append(tx, event, false);
}

/**
 * Событие остановки, ставит только код остановки (`orchestration/stop`; сторож — `tests/security/short-values.test.ts`).
 * Собранное по закрытой схеме пишется дословно, без очистки и сторожа; всё иное — обычным путём `appendEvent`.
 */
export function appendStopEvent(tx: Tx, event: Omit<EventInput, "reason" | "permission" | "commandId" | "causationId">): AppendOutcome {
  return append(tx, event, event.actor.kind === "system" && isClosedStopEvent(event.correlationId, event.payload));
}

function append(tx: Tx, event: EventInput, verbatim: boolean): AppendOutcome {
  validate(event);

  if (event.originSeq !== undefined) {
    const existing = findEventByOrigin(tx, event.originNodeId, event.originSeq);
    if (existing !== undefined) return { id: existing.id, originSeq: event.originSeq, duplicate: true };
  }
  const last = tx.get<{ origin_seq: number; hash: string | null }>(
    "SELECT origin_seq, hash FROM event WHERE origin_node_id = ? ORDER BY origin_seq DESC LIMIT 1",
    [event.originNodeId],
  );
  const originSeq = event.originSeq ?? (last?.origin_seq ?? 0) + 1;
  if (last !== undefined && originSeq <= last.origin_seq) {
    refuse("origin_seq_out_of_order", "Номер события источника меньше уже записанного: цепочка источника не допускает вставку в середину.");
  }
  insertEvent(tx, verbatim ? event : cleanedEvent(tx, event), originSeq, last?.hash ?? GENESIS_HASH);
  return { id: event.id, originSeq, duplicate: false };
}

/** Очищенная копия (класс «запись»): в канонику и в хэш цепочки идёт только она. Представимость проверяется на исходном. */
function cleanedEvent(tx: Tx, raw: EventInput): EventInput {
  const clean = cleanerOf(tx);
  if (clean === undefined) return raw;
  clean.literal(raw.correlationId);
  clean.literal(raw.causationId);
  for (const [value, what] of [[raw.actor, "actor"], [raw.payload, "payload"], [raw.permission, "permission"]] as const) {
    if (value !== undefined) canonical(value, what);
  }
  return { ...raw, actor: clean.record(raw.actor), reason: clean.record(raw.reason), payload: clean.record(raw.payload), permission: clean.record(raw.permission) };
}

/** Факты источника в том виде, в каком они пишутся в строку и входят в хэш. */
const factsOfEvent = (event: EventInput): EventFacts => ({
  actor: event.actor,
  reason: event.reason ?? null,
  permission: event.permission ?? null,
  commandId: event.commandId ?? null,
  correlationId: event.correlationId,
  causationId: event.causationId ?? null,
  result: event.result,
  confidence: event.confidence,
  sourceTs: event.sourceTs,
});

function insertEvent(tx: Tx, event: EventInput, originSeq: number, prevHash: string): void {
  const actorJson = canonical(event.actor, "actor");
  const refsJson = canonical(event.entityRefs, "entity_refs");
  const payloadJson = event.payload === undefined ? null : canonical(event.payload, "payload");
  const permissionJson = event.permission === undefined ? null : canonical(event.permission, "permission");
  canonical(event.sourceTs, "source_ts");
  const facts = factsOfEvent(event);
  const hash = computeEventHashV2({
    ...facts, prevHash, id: event.id, originNodeId: event.originNodeId, originSeq, action: event.action,
    entityRefs: event.entityRefs, payload: event.payload ?? null,
  });
  tx.run(
    `INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, prev_hash, hash, actor_json, action, reason, permission_json, command_id, correlation_id, causation_id, entity_refs_json, result, payload_json, created_at, updated_at, created_by, hash_format) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${EVENT_HASH_FORMAT})`,
    [
      event.id, event.originNodeId, originSeq, facts.sourceTs, event.receivedTs, facts.confidence, prevHash, hash,
      actorJson, event.action, facts.reason, permissionJson,
      facts.commandId, facts.correlationId, facts.causationId, refsJson, facts.result,
      payloadJson, event.receivedTs, event.receivedTs, event.actor.id,
    ],
  );
}

// ── Проверка журнала при старте и по расписанию ──────────────────────────────────────────────────

/** Точка проверки: последняя проверенная запись источника. */
export interface JournalCheckpoint extends ChainCheckpoint {
  readonly originNodeId: string;
}

export interface JournalVerdict {
  readonly ok: boolean;
  readonly badOrigins: readonly { readonly originNodeId: string; readonly firstBadSeq: number }[];
  /** Источник → `origin_seq` последней проверенной записи (только проверенные без расхождений). */
  readonly verifiedUpTo: Readonly<Record<string, number>>;
  /** Точки, которые стоит сохранить (`seq` выросла относительно сохранённой); пишет `saveJournalCheckpoints` монитора P3D-07. */
  readonly points: readonly JournalCheckpoint[];
}

export interface VerifyOptions {
  /** Полная проверка с начала, игнорируя точки (при старте и реже по расписанию — `long-run-parameters.md`). */
  readonly full?: boolean;
}

export const CHECKPOINT_PREFIX = "journal_verified_seq:";
const CHECKPOINT_ACTOR = "journal-verifier";

/**
 * Проверка журнала (карточка P3A-05b): только чтение в `UnitOfWork.read`, вердикт возвращается и в безопасном режиме.
 * Пишет не она: health, событие `journal.tamper_suspected` и точки — монитор P3D-07 (`saveJournalCheckpoints`).
 * Сохранённая точка `meta[journal_verified_seq:<origin>]` = `{seq, hash}` проверяется всегда (запись на месте, её hash
 * тот же и пересчитывается из содержимого, N-9/N-10): иначе источник — в `badOrigins` с `firstBadSeq = point.seq`.
 * Без `full` цепочка проверяется от точки, с `full` — с начала.
 */
export function verifyJournal(uow: Pick<UnitOfWork, "read">, options: VerifyOptions = {}): JournalVerdict {
  return uow.read((reader) => {
    const origins = reader.all<{ origin_node_id: string }>("SELECT DISTINCT origin_node_id FROM event ORDER BY origin_node_id");
    const saved = new Map(
      reader.all<{ key: string; value: string }>("SELECT key, value FROM meta WHERE substr(key, 1, ?) = ?", [CHECKPOINT_PREFIX.length, CHECKPOINT_PREFIX]).map(
        (r) => [r.key.slice(CHECKPOINT_PREFIX.length), parsePoint(r.value)] as const,
      ),
    );
    const badOrigins: { originNodeId: string; firstBadSeq: number }[] = [];
    // без прототипа: «__proto__», «constructor» и т. п. — обычные имена источников, отсутствующий источник даёт undefined
    const verifiedUpTo: Record<string, number> = Object.create(null) as Record<string, number>;
    const markVerified = (name: string, seq: number): void => {
      verifiedUpTo[name] = seq;
    };
    const points: JournalCheckpoint[] = [];
    const seen = new Set<string>();
    const consider = (originNodeId: string): void => {
      seen.add(originNodeId);
      const point = saved.get(originNodeId);
      if (point !== undefined && checkRecord(reader, originNodeId, point.seq, point.hash) !== "ok") {
        badOrigins.push({ originNodeId, firstBadSeq: point.seq });
        return;
      }
      const scan = scanChain(reader, originNodeId, options.full === true ? undefined : point);
      if (!scan.ok) {
        badOrigins.push({ originNodeId, firstBadSeq: scan.firstBadSeq });
        return;
      }
      if (scan.last === undefined) return;
      markVerified(originNodeId, scan.last.seq);
      if (point === undefined || scan.last.seq > point.seq) points.push({ originNodeId, ...scan.last });
    };
    for (const { origin_node_id } of origins) consider(origin_node_id);
    // источник с точкой, но без единой записи — удалён весь журнал источника (P9)
    for (const [originNodeId, point] of saved) {
      if (!seen.has(originNodeId) && point !== undefined) badOrigins.push({ originNodeId, firstBadSeq: point.seq });
    }
    return { ok: badOrigins.length === 0, badOrigins, verifiedUpTo, points };
  });
}

function parsePoint(value: string): ChainCheckpoint | undefined {
  try {
    const p = JSON.parse(value) as Partial<ChainCheckpoint>;
    return typeof p.seq === "number" && Number.isInteger(p.seq) && p.seq >= 1 && typeof p.hash === "string" ? { seq: p.seq, hash: p.hash } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Сохраняет точки проверки — вызывает монитор P3D-07 в одной единице работы с health. Пишется только точка, чья `seq`
 * выросла (понижение и повтор не пишут, `updated_at` не меняется, N-12); запись — только через `putMeta`.
 */
export function saveJournalCheckpoints(tx: Tx, points: readonly JournalCheckpoint[], now: number): void {
  for (const point of points) {
    const key = CHECKPOINT_PREFIX + point.originNodeId;
    const current = tx.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key]);
    const existing = current === undefined ? undefined : parsePoint(current.value);
    if (existing !== undefined && existing.seq >= point.seq) continue;
    putMeta(tx, key, canonicalJson({ seq: point.seq, hash: point.hash }), { now, createdBy: CHECKPOINT_ACTOR });
  }
}
