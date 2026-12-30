// T1552: одна кнопка «Отменить». У идущей попытки сначала остановка, затем ожидание подтверждения BB и только после него
// `task.cancel`; без подтверждения задача не отменяется. Ввод-вывод — у порта: чтение задачи, отправка команды, пауза.
import type { Result } from "../../core/application/result.ts";
import type { PanelCommand, Sent } from "../owner/command-sender.ts";
import type { CancelAnswer } from "../ports.ts";
import { stopCommand } from "../s1/step-table.ts";
import { taskSeen, type TaskSeen } from "../s1/task-facts.ts";

export type CancelDraft = Omit<PanelCommand, "commandId" | "byOwnerKey">;

export interface CancelDeps {
  /** Ответ `view.task`. */
  readonly read: () => Promise<unknown>;
  readonly send: (draft: CancelDraft) => Promise<Sent>;
  /** Пауза между чтениями, пока остановка не подтверждена. */
  readonly wait: (ms: number) => Promise<void>;
  /** Есть кого останавливать: отмена ждёт подтверждения BB. */
  readonly stopping?: () => void;
}

/** Паузы до двух минут: сначала по секунде, затем реже. Не дождались — сказано, что остановка не подтверждена. */
const PAUSES_MS: readonly number[] = [...Array<number>(10).fill(1_000), ...Array<number>(10).fill(2_000), ...Array<number>(18).fill(5_000)];

/** Эти попытки остановить ещё не просили. */
const LIVE: ReadonlySet<string> = new Set(["queued", "dispatching", "running", "awaiting_input", "unknown", "lost"]);
const OVER: ReadonlySet<string> = new Set(["finished", "failed_agent", "failed_infra", "superseded"]);

/** Треда этой попытки нет или он закончил: «stopped» без доказательства хоста сюда не входит (D1047). */
const ended = ({ attempt, stopProven, withdrawn }: TaskSeen): boolean =>
  attempt === null || OVER.has(attempt) || (attempt === "stopped" && (stopProven || withdrawn));

async function seen(deps: CancelDeps): Promise<TaskSeen | null> {
  try {
    return taskSeen(await deps.read());
  } catch {
    return null;
  }
}

/** Отказ команды; `null` — сервер её принял. */
function failure(sent: Sent): CancelAnswer | null {
  if (sent.kind === "not_sent") return { kind: "notSent", reason: sent.reason };
  const { status, error }: Result = sent.result;
  if (status === "ok" || status === "accepted_pending") return null;
  return status === "unknown" ? { kind: "unconfirmed" } : { kind: "refused", error };
}

/** Просит остановку и ждёт, пока попытка не закончится; ответ — последняя прочитанная задача. */
async function stopped(deps: CancelDeps, task: TaskSeen): Promise<TaskSeen | CancelAnswer> {
  deps.stopping?.();
  if (task.attemptId !== null && LIVE.has(task.attempt!)) {
    const failed = failure(await deps.send(stopCommand(task.target, task.attemptId)));
    if (failed !== null) return failed;
  }
  let now = task;
  for (const pause of PAUSES_MS) {
    if (ended(now)) break;
    await deps.wait(pause);
    now = (await seen(deps)) ?? now;
  }
  return ended(now) ? now : { kind: "notStopped" };
}

export async function cancelTask(deps: CancelDeps): Promise<CancelAnswer> {
  let task = await seen(deps);
  if (task === null) return { kind: "unconfirmed" };
  if (!ended(task)) {
    const after = await stopped(deps, task);
    if ("kind" in after) return after;
    task = after;
  }
  const { id, rev } = task.target;
  return failure(await deps.send({ name: "task.cancel", scope: { task: id }, expectedRev: rev, payload: {} })) ?? { kind: "cancelled" };
}
