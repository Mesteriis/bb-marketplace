// P3D-05b: то, что композиция только связывает: порт остановки и заморозки и обработчик исхода выданной остановки.
import type { FreezeCheck, StopRules } from "../../ports/stop.ts";
import type { OutboxRow } from "../../storage/outbox.ts";
import type { Tx, UnitOfWork } from "../../storage/unit-of-work.ts";
import type { DispatchOutcome, HostRefusal } from "../dispatcher/dispatcher.ts";
import { freezeNew, isFrozen } from "./freeze.ts";
import { requestStop, returnStop, settleStop, type StopDeps } from "./request-stop.ts";
import { unfreeze } from "./thaw.ts";

/** Порт сверки для `task.assign`: его подаёт тот, кто регистрирует операции задач. */
export const freezeRules: FreezeCheck<Tx> = { assignmentFrozen: isFrozen };

export const stopRules = (deps: StopDeps): StopRules<Tx> => ({
  ...freezeRules,
  returnStop: (tx, attemptId, command) => returnStop(tx, deps, attemptId, command),
  freezeNew: (tx, scope, now) => void freezeNew(tx, scope, now),
  unfreeze: (tx, scope, now) => unfreeze(tx, scope, deps.nodeId, now),
  requestStop: (tx, attemptId, command) => requestStop(tx, deps, attemptId, command),
});

/** Доставка сама по себе не доказывает остановку: ответ хоста сверяется в новой единице работы. */
export const stopOutcomeHandler = (uow: UnitOfWork, deps: StopDeps) => (row: OutboxRow, outcome: DispatchOutcome, refusal?: HostRefusal): void => {
  const settled = uow.run((tx) => settleStop(tx, deps, row, outcome, refusal));
  if (!settled.ok) throw new Error(`stop_outcome_not_recorded: ${settled.error.code}`);
};
