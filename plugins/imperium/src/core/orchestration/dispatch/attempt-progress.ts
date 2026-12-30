// Ход текущей попытки по командам (T1530, D1047). Исполнитель подал принятую команду — попытка работает; задачу приняли —
// попытка и назначение закрыты, место по пределу пуска свободно. Тред не останавливается и не архивируется.
import { transitionAssignment } from "../../domain/assignment-machine.ts";
import { transitionAttempt } from "../../domain/attempt-machine.ts";
import type { AssignmentState, ExecutionState } from "../../domain/vocab.ts";
import type { AttemptProgressPort } from "../../ports/attempt-progress.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { changeCurrentWork } from "./current-work.ts";

/** Путь до закрытия по словарю переходов: из `dispatching` и `awaiting_input` прямого перехода в `finished` нет. */
const ATTEMPT_CLOSING: Partial<Record<ExecutionState, readonly ExecutionState[]>> = {
  queued: ["superseded"],
  dispatching: ["running", "finished"],
  running: ["finished"],
  awaiting_input: ["running", "finished"],
  lost: ["finished"],
};

/** Назначение, по которому не начинали (`offered`), завершённым не объявляется: такого перехода нет. */
const ASSIGNMENT_CLOSING: Partial<Record<AssignmentState, readonly AssignmentState[]>> = {
  accepted: ["active", "completed"],
  active: ["completed"],
};

function executorActed(tx: Tx, attemptId: string, now: number): void {
  const attempt = tx.get<{ execution_state: string; assignment_id: string; fence_epoch: number; fence_attempt: number; epoch: number }>(
    "SELECT a.execution_state, a.assignment_id, a.fence_epoch, a.fence_attempt, s.epoch FROM execution_attempt a JOIN assignment s ON s.id = a.assignment_id WHERE a.id = ?",
    [attemptId],
  );
  if (attempt?.execution_state !== "dispatching") return;
  const { assignment_id, epoch, fence_epoch, fence_attempt } = attempt;
  changeCurrentWork(tx, { attempt_id: attemptId, assignment_id, epoch, fence_epoch, fence_attempt }, { attemptTo: "running" }, now);
}

interface Closing<S extends string> {
  readonly table: "execution_attempt" | "assignment";
  readonly column: "execution_state" | "state";
  readonly paths: Partial<Record<S, readonly S[]>>;
  readonly step: (from: S, to: S) => { readonly ok: boolean };
}

/** Проходит путь закрытия по одному переходу; состояние вне таблицы не трогает. */
function close<S extends string>(tx: Tx, { table, column, paths, step }: Closing<S>, row: { id: string; state: string; rev: number } | undefined, now: number): void {
  if (row === undefined) return;
  let from = row.state as S;
  let rev = row.rev;
  for (const to of paths[from] ?? []) {
    if (!step(from, to).ok) return;
    tx.updateByRev({ table, key: { column: "id", value: row.id }, rev, set: { [column]: to, updated_at: now } });
    from = to;
    rev += 1;
  }
}

function closeReturned(tx: Tx, taskId: string, now: number): void {
  close<ExecutionState>(tx, { table: "execution_attempt", column: "execution_state", paths: ATTEMPT_CLOSING, step: transitionAttempt },
    tx.get("SELECT a.id, a.execution_state AS state, a.rev FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE t.id = ?", [taskId]), now);
}

function closeForAcceptance(tx: Tx, taskId: string, now: number): void {
  closeReturned(tx, taskId, now);
  close<AssignmentState>(tx, { table: "assignment", column: "state", paths: ASSIGNMENT_CLOSING, step: transitionAssignment },
    tx.get("SELECT s.id, s.state, s.rev FROM task t JOIN assignment s ON s.id = t.current_assignment_id WHERE t.id = ?", [taskId]), now);
}

export const attemptProgress: AttemptProgressPort<Tx> = { executorActed, closeForAcceptance, closeReturned };
