// P3D-10 (4): записи пуска одной транзакцией вызывающего — назначение, попытка, задача, пакет поручения, снимок
// конфигурации, запись запуска и намерение. Все отказы таблицы уже позади: здесь отказ хранилища или реестра — ошибка
// программы, и единица работы откатывается целиком.
import { buildSnapshot } from "../../capabilities/effective/assemble.ts";
import { recordSnapshot } from "../../capabilities/effective/store.ts";
import { writeBundle } from "../../context/bundle/store.ts";
import { size as utf8Size } from "../../context/sanitizer.ts";
import type { ClockPort } from "../../ports/index.ts";
import { writeAttemptRoleVersion } from "../../storage/role-versions.ts";
import { readMeta } from "../../storage/meta.ts";
import { recordUsagePacket } from "../../storage/pipeline-usage.ts";
import type { EventActor } from "../../storage/journal.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { ExecutorPin } from "../assignment/executor-identity.ts";
import type { LaunchConfig } from "./launch-config.ts";
import { spawnPayloadHash } from "./payload-hash.ts";
import { registerDispatchInTx, type DispatchDeps } from "./registry.ts";
import { runSpawnInTx } from "./spawn-flow.ts";

export interface LaunchContext {
  readonly tx: Tx;
  readonly nodeId: string;
  readonly now: number;
  newId(): string;
}

export interface LaunchCommand {
  readonly taskId: string;
  readonly correlationId: string;
  readonly actor: EventActor;
}

/** Прежняя попытка входа (б) либо (в). */
export interface PriorAttempt {
  readonly id: string;
  readonly attempt_no: number;
  readonly execution_state: string;
  readonly fence_epoch: number;
  readonly fence_attempt: number;
}

export type Entry =
  | { readonly kind: "first" }
  | { readonly kind: "queued"; readonly attempt: PriorAttempt }
  | { readonly kind: "retry"; readonly attempt: PriorAttempt }
  /** Владелец остановил исполнителя, и BB это подтвердил: новая попытка того же назначения (T1561). */
  | { readonly kind: "again"; readonly attempt: PriorAttempt };

export interface Admitted {
  readonly task: { readonly id: string; readonly rev: number; readonly phase: string };
  readonly assignment: { readonly id: string; readonly rev: number; readonly state: string; readonly epoch: number; readonly profile_revision_id: string };
  readonly entry: Entry;
  readonly hostId: string;
}

export interface Launched {
  readonly attemptId: string;
  readonly attemptNo: number;
  readonly dispatchId: string;
  readonly assignmentId: string;
  readonly taskRev: number;
}

const broken = (step: string): never => {
  throw new Error(`Пуск: запись не выполнена (${step}).`);
};

function writeAttempt(context: LaunchContext, command: LaunchCommand, { assignment, entry, hostId }: Admitted, pin: ExecutorPin): PriorAttempt {
  if (entry.kind === "queued") return entry.attempt;
  const { tx, now } = context;
  const last = tx.get<{ n: number | null }>("SELECT MAX(attempt_no) AS n FROM execution_attempt WHERE task_id = ?", [command.taskId])?.n ?? 0;
  const prior = entry.kind === "first" ? undefined : entry.attempt;
  const attempt: PriorAttempt = {
    id: context.newId(), attempt_no: last + 1, execution_state: "queued",
    fence_epoch: prior?.fence_epoch ?? assignment.epoch, fence_attempt: (prior?.fence_attempt ?? 0) + 1,
  };
  tx.run(
    "INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)",
    [attempt.id, command.taskId, assignment.id, attempt.attempt_no, context.nodeId, hostId, attempt.fence_epoch, attempt.fence_attempt, now, now, command.actor.id],
  );
  // Отказы закрепления проверены до первой записи: здесь отказ — ошибка программы, и единица откатывается.
  const refused = pin(tx, { now, actor: command.actor, correlationId: command.correlationId, newId: context.newId }, { taskId: command.taskId, assignmentId: assignment.id, attemptId: attempt.id });
  return refused ? broken("executor") : attempt;
}

/** Назначение принято (первый пуск), задача в работе и указывает на пускаемую попытку. */
function writeOwnership({ tx, now }: LaunchContext, { task, assignment, entry }: Admitted, attemptId: string): void {
  if (entry.kind === "first") {
    tx.updateByRev({ table: "assignment", key: { column: "id", value: assignment.id }, rev: assignment.rev, set: { state: "accepted", updated_at: now } });
  }
  tx.updateByRev({ table: "task", key: { column: "id", value: task.id }, rev: task.rev, set: { phase: "work", current_attempt_id: attemptId, updated_at: now } });
}

function writePacket(context: LaunchContext, command: LaunchCommand, assignmentId: string, config: LaunchConfig): string {
  const { tx, now, nodeId } = context;
  const stored = writeBundle(tx, { bundle: config.bundle, assignmentId }, {
    newId: context.newId,
    event: { actor: command.actor, originNodeId: nodeId, sourceTs: now, receivedTs: now, correlationId: command.correlationId, newEventId: context.newId },
  });
  if (!stored.ok) return broken(stored.error);
  tx.run("UPDATE assignment SET context_bundle_id = ?, rev = rev + 1, updated_at = ? WHERE id = ?", [stored.value.id, now, assignmentId]);
  return stored.value.id;
}

function writeSnapshot(context: LaunchContext, command: LaunchCommand, admitted: Admitted, attemptId: string, config: LaunchConfig): void {
  const { tx, now, nodeId } = context;
  const snapshot = buildSnapshot({
    header: {
      id: context.newId(), attempt_id: attemptId, profile_revision_id: admitted.assignment.profile_revision_id, node_id: nodeId,
      // Версии адаптера и SDK до запуска не наблюдаются.
      host_id: admitted.hostId, adapter_version: "imperium", sdk_version: "unverified", taken_at: now,
    },
    requested: config.ready.requested, observed: {}, registrations: config.ready.registrations,
  });
  const recorded = recordSnapshot(tx, {
    eventId: context.newId(), originNodeId: nodeId, sourceTs: now, receivedTs: now, correlationId: command.correlationId, actor: command.actor,
  }, snapshot);
  if (!recorded.ok) broken(recorded.code);
  tx.run("UPDATE execution_attempt SET effective_config_id = ?, rev = rev + 1, updated_at = ? WHERE id = ?", [snapshot.id, now, attemptId]);
}

/** Запись запуска и намерение — тем же путём, что и обычный запуск; намерение ставится вместе с `queued → dispatching`. */
function writeDispatch(context: LaunchContext, command: LaunchCommand, admitted: Admitted, attempt: PriorAttempt, config: LaunchConfig): string {
  const { tx, now, nodeId } = context;
  const meta = readMeta(tx);
  if (!meta.ok || meta.value === null) return broken("meta");
  const deps: Omit<DispatchDeps, "uow"> = { clock: { now: () => now } as ClockPort, nodeId, newId: context.newId, createdBy: "orchestration" };
  const dispatchId = context.newId();
  const payloadHash = spawnPayloadHash(config.request);
  const { assignment } = admitted;
  const clusterId = meta.value.clusterId ?? meta.value.instanceUuid;
  const registered = registerDispatchInTx(tx, deps, {
    dispatchId, clusterId, assignmentId: assignment.id, attemptId: attempt.id, epoch: assignment.epoch, fenceEpoch: attempt.fence_epoch,
    fenceAttempt: attempt.fence_attempt, correlationId: command.correlationId, payloadHash, side: "executor",
  });
  if (!registered.ok) return broken(registered.error.code);
  const rev = tx.get<{ rev: number }>("SELECT rev FROM execution_attempt WHERE id = ?", [attempt.id])!.rev;
  const spawned = runSpawnInTx(tx, deps, dispatchId, {
    ...config.request,
    metadata: { clusterId, dispatchId, assignmentId: assignment.id, attemptId: attempt.id, epoch: assignment.epoch, fence: attempt.fence_attempt, payloadHash },
  }, { id: attempt.id, rev });
  return spawned.ok ? dispatchId : broken(spawned.error.code);
}

export function writeLaunch(context: LaunchContext, command: LaunchCommand, admitted: Admitted, config: LaunchConfig, pin: ExecutorPin): Launched {
  const attempt = writeAttempt(context, command, admitted, pin);
  writeOwnership(context, admitted, attempt.id);
  const bundleId = writePacket(context, command, admitted.assignment.id, config);
  recordUsagePacket(context.tx, attempt.id, command.taskId, bundleId, config.bundle, utf8Size(config.request.prompt), context.now);
  writeSnapshot(context, command, admitted, attempt.id, config);
  if (config.roleVersion !== undefined) writeAttemptRoleVersion(context.tx, attempt.id, config.roleVersion, { at: context.now, by: command.actor.id });
  const dispatchId = writeDispatch(context, command, admitted, attempt, config);
  return { attemptId: attempt.id, attemptNo: attempt.attempt_no, dispatchId, assignmentId: admitted.assignment.id, taskRev: admitted.task.rev + 1 };
}
