// Мир приёмки (P7-06, P7-06b): мир проверки P7-14 с операциями задач и проверки на том же стороже прав, источником
// качества из композиции и историей авторства — исполнитель `exec-7` закреплён за попыткой и сам передал задачу в проверку.
import { acceptanceDeps } from "../../src/composition/context-quality.ts";
import type { CommandActor } from "../../src/core/application/envelope.ts";
import { authorizeWithGuard, createReviewOperations, createTaskCampaignOperations, registerCatalogOperations } from "../../src/core/application/ops/register.ts";
import type { Result } from "../../src/core/application/result.ts";
import type { CheckObservation, FileAnswer } from "../../src/core/ports/file-check.ts";
import { appendEvent } from "../../src/core/storage/journal.ts";
import { checksWorld, profileOfActor, type Register, type Send, type WorldOptions } from "./checks-kit.ts";
import { agent, PINNED, REAL_FREEZE } from "./ops-kit.ts";
import { attemptProgress } from "../../src/core/orchestration/dispatch/attempt-progress.ts";
import { shownPayload } from "./shown-payload.ts";

export const SCOPE = { task: "t1", project: "p1", campaign: "c1" };

/** Агент-исполнитель попытки: с постоянным идентификатором и тредом. */
export const worker = (id = "exec-7", attempt = "at1", thread = "th1"): CommandActor => ({ ...agent(id, "A1attested", thread), attempt_id: attempt, id_permanent: true });

/** Операции задач и проверки с источником качества из композиции — на стороже и ячейке мира. */
export const acceptanceOperations: Register = (registry, guard, observation) => {
  const deps = {
    authorize: authorizeWithGuard(guard), profileIdOf: profileOfActor, freeze: REAL_FREEZE, attempts: attemptProgress, executorPin: PINNED, ...acceptanceDeps(observation),
  };
  registerCatalogOperations(registry, createTaskCampaignOperations(deps));
  registerCatalogOperations(registry, createReviewOperations(deps));
};

/** История авторства и команды задачи поверх любого мира проверки с `acceptanceOperations`. */
export function withHistory<W extends ReturnType<typeof checksWorld>>(w: W) {
  const run = w.run;
  run("INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, body_json, created_at, updated_at, created_by) VALUES ('rev-1', 'prof-exec-7', 1, 'published', ?, '{}', 1, 1, 'seed')", ["a".repeat(64)]);

  let events = 0;
  /** Связь «попытка — исполнитель», которую пуск пишет событием `executor.assigned` (P3D-11). */
  const bind = (attempt: string, actor = "exec-7") => w.k.uow.run((tx) => appendEvent(tx, {
    id: `01930000-0000-7000-800e-${String(++events).padStart(12, "0")}`, originNodeId: "n1", sourceTs: 1, receivedTs: 1, confidence: "observed",
    actor: { kind: "user", id: "dispatcher" }, action: "executor.assigned", result: "ok", correlationId: "corr",
    entityRefs: [{ type: "task", id: "t1", rev: w.rev() }], payload: { task_id: "t1", assignment_id: "as-t1", attempt_id: attempt, actor_id: actor },
  }));

  /** Команда задачи в полной области с ревизией задачи — так её подаёт панель. */
  const command = (name: string, payload: unknown = {}, over: Send = {}): Result => w.send(name, payload, { scope: SCOPE, ...over });

  /** Попытка `at1` идёт; исполнитель закреплён и сам передаёт задачу в проверку. */
  const submitted = (by: CommandActor = worker(), name = "task.transition", payload: unknown = { to: "review" }) => {
    w.k.seedAttempt("t1", "at1", "running", { no: 1 });
    run("UPDATE execution_attempt SET host_id = 'h1', thread_node_id = 'n1', thread_id = 'th1', effective_config_id = 'cfg-at1' WHERE id = 'at1'");
    run("INSERT INTO effective_agent_config (id, attempt_id, config_hash, snapshot_json, created_at, updated_at, created_by) VALUES ('cfg-at1', 'at1', 'hash-at1', '{}', 1, 1, 'seed')");
    run("UPDATE task SET phase = 'work' WHERE id = 't1'");
    bind("at1");
    return w.send(name, payload, { actor: by });
  };

  return { ...w, bind, command, submitted };
}

export function acceptanceWorld(options: Pick<WorldOptions, "agentActions" | "ownerProofEnabled"> = {}) {
  const w = withHistory(checksWorld({ register: acceptanceOperations, ...options }));
  const { command } = w;

  /** Команда со свежим наблюдением этой же команды — то, что делает адаптер подготовки. */
  const prepared = (name: string, answers: Readonly<Record<string, FileAnswer>>, over: Send & { payload?: unknown; cell?: Partial<CheckObservation> | null }): Result => {
    const command_id = over.command_id ?? w.nextId();
    w.setCell(over.cell === null ? undefined : w.observe(command_id, answers, over.cell));
    try {
      return command(name, over.payload ?? {}, { ...over, command_id });
    } finally {
      w.setCell(undefined);
    }
  };
  const check = (answers: Readonly<Record<string, FileAnswer>> = {}, over: Send = {}) => prepared("check.run", answers, over);
  const verify = (result = "pass", over: Send = {}) => command("review.verify", { result }, over);
  const accept = (answers: Readonly<Record<string, FileAnswer>> = {}, over: Send & { payload?: unknown; cell?: Partial<CheckObservation> | null } = {}) =>
    prepared("task.accept", answers, { payload: shownPayload(w.k.st.port), ...over });

  const task = (id = "t1") => w.k.row<{ phase: string; rev: number }>("SELECT phase, rev FROM task WHERE id = ?", [id])!;
  /** Записи, которые приёмка вправе добавить: строка приёмки, событие, ссылка на запуск. */
  const accepted = () => [w.count("acceptance"), w.k.rows("SELECT 1 AS x FROM event WHERE action = 'task.accept'").length, w.k.rows("SELECT 1 AS x FROM check_run_basis WHERE subject_kind = 'acceptance'").length];

  return { ...w, prepared, check, verify, accept, task, accepted };
}
