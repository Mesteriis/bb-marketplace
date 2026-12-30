// P3D-05b: `freeze_new` и `request_stop` на штатном пути `execute`. Право проверил guard; здесь — область, форма, ревизия,
// затем одна запись через порт. Фазу задачи не меняют. Признак подтверждения идёт в тело события операции.
import { z } from "zod";
import type { FreezeScope, StopCommand, StopRules } from "../../ports/stop.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { OperationError, operationError } from "../errors.ts";
import { ownerProven, type OperationContext, type OperationHandler } from "../registry.ts";
import { reject } from "./codes.ts";
import { actionOf } from "./operation-actions.ts";
import type { OperationDef } from "./register.ts";
import { proveScope, type TargetContext } from "./scope.ts";
import { loadTask, parsePayload } from "./shared.ts";
import type { TaskOperationDeps } from "./task.ts";

export interface StopOperationDeps {
  readonly rules: StopRules<Tx>;
  readonly authorize: NonNullable<TaskOperationDeps["authorize"]>;
  /** Узел этого экземпляра: он принадлежит кластеру и без строки `cluster_node`. */
  readonly nodeId: string;
}

/** Остановка по команде: намерение идёт от имени того, кто её подал (D810). */
export const commandStop = (ctx: OperationContext): StopCommand =>
  ({ kind: "command", subjectKind: ctx.actor.kind, subjectId: ctx.actor.id, commandId: ctx.envelope.command_id });

const nonEmpty = z.string().refine((value) => value.trim() !== "");
const AREAS = ["campaign", "project", "node"] as const;

/** Ровно одна область из трёх, без задачи. */
function areaOf(ctx: OperationContext): FreezeScope {
  const scope = ctx.envelope.scope;
  const named = AREAS.filter((kind) => scope[kind] !== undefined);
  const kind = named[0];
  if (kind === undefined || named.length > 1 || scope.task !== undefined) return reject("invalid_payload", { field: "scope" });
  return { kind, id: scope[kind]! };
}

const exists = (ctx: OperationContext, sql: string, id: string): boolean => ctx.tx.get(sql, [id]) !== undefined;

/** Принадлежность области и право на неё целиком; скрытая цель неотличима от чужой. */
function proveArea(ctx: TargetContext, deps: StopOperationDeps, { kind, id }: FreezeScope): void {
  if (kind === "campaign") return void proveScope(ctx, { kind: "campaign" });
  const known = kind === "project"
    ? exists(ctx, "SELECT 1 AS x FROM project WHERE id = ?", id)
    : id === deps.nodeId || exists(ctx, "SELECT 1 AS x FROM cluster_node WHERE node_id = ?", id);
  if (!known || ctx.allowsTarget?.({ [kind]: id }) !== true) reject("scope_mismatch");
}

const freezeOperation = (deps: StopOperationDeps, remove = false): OperationHandler => (ctx) => {
  if (remove && (ctx.actor.kind !== "user" || !ownerProven(ctx))) reject("owner_required");
  const area = areaOf(ctx);
  parsePayload(z.object({}).strict(), ctx);
  if (ctx.envelope.expected_rev !== undefined) throw new OperationError(operationError("rev_unchecked"));
  proveArea(ctx, deps, area);
  if (remove) deps.rules.unfreeze(ctx.tx, area, ctx.now);
  else deps.rules.freezeNew(ctx.tx, area, ctx.now);
  return { entityRefs: [{ type: area.kind, id: area.id, rev: 0 }], payload: { scope_kind: area.kind, scope_id: area.id, outcome: "confirmed" } };
};

/**
 * Завершённые и заменённые попытки (их закрывает приёмка): останавливать нечего. `stopped` и `failed_infra` отвечают как
 * прежде — повтор остановки запуска, снятого до отправки, остаётся «подтверждено» (T1420-r1).
 */
const CLOSED_ATTEMPT: readonly string[] = ["finished", "superseded"];

function requireSomethingToStop(ctx: OperationContext, attemptId: string): void {
  const state = ctx.tx.get<{ execution_state: string }>("SELECT execution_state FROM execution_attempt WHERE id = ?", [attemptId])!.execution_state;
  if (CLOSED_ATTEMPT.includes(state)) reject("nothing_to_stop", { state });
}

const requestStopOperation = (deps: StopOperationDeps): OperationHandler => (ctx) => {
  const task = loadTask(ctx);
  const { attempt_id } = parsePayload(z.object({ attempt_id: nonEmpty }).strict(), ctx);
  if (ctx.envelope.expected_rev === undefined) reject("invalid_payload", { field: "expected_rev" });
  // Только своя текущая попытка задачи: чужая либо устаревшая связь не раскрывается.
  const own = ctx.tx.get("SELECT 1 AS x FROM execution_attempt a JOIN task t ON t.current_attempt_id = a.id AND t.id = a.task_id WHERE a.id = ? AND t.id = ?", [attempt_id, task.id]);
  if (own === undefined) reject("scope_mismatch");
  ctx.checkRev(task.rev);
  requireSomethingToStop(ctx, attempt_id);
  const { outcome, previous } = deps.rules.requestStop(ctx.tx, attempt_id, commandStop(ctx));
  const rev = ctx.tx.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task.id])!.rev;
  const attempt = ctx.tx.get<{ rev: number }>("SELECT rev FROM execution_attempt WHERE id = ?", [attempt_id])!.rev;
  return {
    entityRefs: [{ type: "task", id: task.id, rev }, { type: "execution_attempt", id: attempt_id, rev: attempt }], newRev: rev,
    payload: { attempt_id, outcome, ...(previous === undefined ? {} : { previous }) },
  };
};

/** Набор определений для `registerCatalogOperations`. */
export function createStopOperations(deps: StopOperationDeps): OperationDef[] {
  const freezeErrors = ["invalid_payload", "rev_unchecked", "scope_required", "scope_mismatch", "campaign_not_found"] as const;
  const defs: OperationDef[] = [
    { name: "freeze_new", handler: freezeOperation(deps), errors: freezeErrors },
    { name: "launch.unfreeze", handler: freezeOperation(deps, true), errors: [...freezeErrors, "owner_required"] },
    { name: "request_stop", handler: requestStopOperation(deps), errors: ["invalid_payload", "scope_required", "scope_mismatch", "task_not_found", "nothing_to_stop"] },
  ];
  return defs.map((def) => ({
    ...def,
    handler(ctx) {
      const scoped: TargetContext = {
        ...ctx,
        allowsTarget: (scope) => deps.authorize({ ...ctx, envelope: { ...ctx.envelope, scope } }, actionOf(def.name)).allowed === true,
      };
      return def.handler(scoped);
    },
  }));
}
