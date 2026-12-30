// P3D-11: постоянный идентификатор исполнителя — реестр (D370: узел, провайдер, модель), закрепление за попыткой в
// транзакции её создания и порт транспорта (D376). Значения берутся из строк базы, не из тела команды. Запись события
// `executor.assigned` подаётся снаружи: она принадлежит приложению.
import { AgentProfileRevisionSchema } from "../../organization/revision.ts";
import type { EventActor } from "../../storage/journal.ts";
import { readMeta } from "../../storage/meta.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { intentOf, modelEvent, type DispatchRow } from "../dispatch/registry.ts";

export interface ExecutorFacts {
  readonly nodeId: string;
  readonly providerId: string;
  readonly model: string;
}

export interface PinSource {
  readonly taskId: string;
  readonly assignmentId: string;
}

export type PinLink = PinSource & { readonly attemptId: string };

export interface PinStamp {
  readonly now: number;
  readonly actor: EventActor;
  readonly correlationId: string;
  newId(): string;
}

/** Почему закрепить не по чему; `reason` — параметр отказа `executor_unresolved`. */
export interface PinRefusal {
  readonly reason?: "profile_archived";
}

/** Закрепление в переданной транзакции; отказ — значение, и создавать попытку тогда нельзя. */
export type ExecutorPin = (tx: Tx, stamp: PinStamp, link: PinLink) => PinRefusal | undefined;

export type RecordExecutor = (
  tx: Tx,
  event: { readonly id: string; readonly originNodeId: string; readonly sourceTs: number; readonly receivedTs: number; readonly actor: EventActor; readonly correlationId: string },
  link: { readonly task_id: string; readonly assignment_id: string; readonly attempt_id: string; readonly actor_id: string },
) => unknown;

/** Ключ реестра: канонический JSON тройки; написание модели не приводится. */
const subjectKey = ({ nodeId, providerId, model }: ExecutorFacts): string => JSON.stringify([nodeId, providerId, model]);

const registered = (reader: SqlReader, facts: ExecutorFacts): string | undefined =>
  reader.get<{ actor_id: string }>("SELECT actor_id FROM executor_identity WHERE subject_key = ?", [subjectKey(facts)])?.actor_id;

/** Существующий идентификатор ключа либо новый `exec:…`. */
export function resolveExecutor(tx: Tx, facts: ExecutorFacts, stamp: PinStamp): string {
  const known = registered(tx, facts);
  if (known !== undefined) return known;
  const actorId = `exec:${stamp.newId()}`;
  tx.run(
    "INSERT INTO executor_identity (actor_id, key_kind, subject_key, created_at, updated_at, created_by) VALUES (?, 'node_provider_model', ?, ?, ?, ?)",
    [actorId, subjectKey(facts), stamp.now, stamp.now, stamp.actor.id],
  );
  return actorId;
}

function modelIn(body: string): { readonly provider_id: string; readonly model_id: string } | undefined {
  try {
    return AgentProfileRevisionSchema.safeParse(JSON.parse(body)).data?.model;
  } catch {
    return undefined;
  }
}

/** Приставки производных идентификаторов (D367): постоянным такой не является. */
const derived = (actorId: string): boolean => actorId.startsWith("attempt:") || actorId.startsWith("thread:");

/**
 * Узел назначения, провайдер и модель его ревизии. Только опубликованная ревизия: архив — намеренное изъятие владельцем,
 * и на возврате тоже (D924).
 */
function factsOf(reader: SqlReader, source: PinSource): ExecutorFacts | PinRefusal {
  const row = reader.get<{ node: string | null; state: string; body: string }>(
    "SELECT s.assignee_node_id AS node, r.state AS state, r.body_json AS body FROM assignment s JOIN agent_profile_revision r ON r.id = s.profile_revision_id WHERE s.id = ? AND s.task_id = ?",
    [source.assignmentId, source.taskId],
  );
  if (row?.state === "archived") return { reason: "profile_archived" };
  const model = row?.state === "published" ? modelIn(row.body) : undefined;
  return row?.node && model !== undefined ? { nodeId: row.node, providerId: model.provider_id, model: model.model_id } : {};
}

/** То же с отказом, когда в реестре под ключом лежит производный идентификатор. */
function usableFacts(reader: SqlReader, source: PinSource): ExecutorFacts | PinRefusal {
  const found = factsOf(reader, source);
  return "model" in found && derived(registered(reader, found) ?? "") ? {} : found;
}

/** Отказ закрепления до первой записи: строки 1 и 2 таблицы карточки. */
export function executorBlocked(reader: SqlReader, source: PinSource): PinRefusal | undefined {
  const found = usableFacts(reader, source);
  return "model" in found ? undefined : found;
}

const ownNode = (reader: SqlReader): string => {
  const meta = readMeta(reader);
  // Идентичность создаёт старт: без неё это ошибка программы, а не отказ.
  if (!meta.ok || meta.value === null) throw new Error("executor.assigned: meta не читается.");
  return meta.value.nodeId;
};

export const executorPin = (record: RecordExecutor): ExecutorPin => (tx, stamp, link) => {
  const facts = usableFacts(tx, link);
  if (!("model" in facts)) return facts;
  const actorId = resolveExecutor(tx, facts, stamp);
  tx.run("UPDATE execution_attempt SET provider_id = ?, model = ?, updated_at = ? WHERE id = ?", [facts.providerId, facts.model, stamp.now, link.attemptId]);
  record(
    tx,
    { id: stamp.newId(), originNodeId: ownNode(tx), sourceTs: stamp.now, receivedTs: stamp.now, actor: stamp.actor, correlationId: stamp.correlationId },
    { task_id: link.taskId, assignment_id: link.assignmentId, attempt_id: link.attemptId, actor_id: actorId },
  );
  return undefined;
};

/** Наблюдение хоста: тред запуска этой попытки ведётся с её моделью и расхождения не было. */
function modelConfirmed(reader: SqlReader, attemptId: string, model: string): boolean {
  const row = reader.get<DispatchRow>("SELECT * FROM remote_dispatch WHERE attempt_id = ? AND side = 'executor'", [attemptId]);
  return row !== undefined && intentOf(reader, row.dispatch_id).model === model &&
    modelEvent(reader, row, "dispatch.model_verified") && !modelEvent(reader, row, "dispatch.model_mismatch");
}

/** Единственный идентификатор связей попытки. */
function linkedActor(reader: SqlReader, attemptId: string): string | undefined {
  const rows = reader.all<{ actor: string }>(
    "SELECT DISTINCT json_extract(payload_json, '$.actor_id') AS actor FROM event WHERE action = 'executor.assigned' AND json_extract(payload_json, '$.attempt_id') = ?",
    [attemptId],
  );
  return rows.length === 1 ? rows[0]!.actor : undefined;
}

/**
 * Порт транспорта: идентификатор отдаётся, только когда связь есть и называет исполнителя ключа самой попытки, провайдер
 * свидетельства канала равен её провайдеру, а модель подтверждена наблюдением. Иначе субъект остаётся производным.
 */
export function executorActorId(reader: SqlReader, attemptId: string, provider: string): string | undefined {
  const attempt = reader.get<{ node: string; provider: string | null; model: string | null }>(
    "SELECT node_id AS node, provider_id AS provider, model FROM execution_attempt WHERE id = ?", [attemptId],
  );
  if (attempt === undefined || attempt.provider !== provider || !attempt.model) return undefined;
  if (!modelConfirmed(reader, attemptId, attempt.model)) return undefined;
  const actorId = linkedActor(reader, attemptId);
  return actorId === registered(reader, { nodeId: attempt.node, providerId: provider, model: attempt.model }) ? actorId : undefined;
}
