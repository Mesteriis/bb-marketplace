// P3D-01d: снятие удержания эффектов командой владельца. Обработчик состояния процесса не меняет: сверяет в транзакции
// запуск, допуск узла, журнал и отпечаток списка и пишет событие; удержание снимает наблюдатель после фиксации. Порядок
// отказов — таблица карточки; `not_ready` и `journal_down` временные: зависят от состояния запуска (D910).
import { z } from "zod";
import type { HeldEffects } from "../../ports/effects.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { OperationContext, OperationHandler } from "../registry.ts";
import { reject, rejectTemporary } from "./codes.ts";
import { isLocalNodeAdmitted, readNodeRows, type NodeLocalDeps, type NodeRows } from "./node-local.ts";
import { parsePayload } from "./shared.ts";

export interface EffectsReleaseDeps extends NodeLocalDeps {
  /** `status().boot_id` этого запуска. */
  readonly bootId: string;
  journal(): "ok" | "down" | null;
  /** Сверка этого запуска пройдена. */
  reconciled(): boolean;
  /** Удержание ещё включено. */
  held(): boolean;
  queue(reader: SqlReader): HeldEffects;
}

const Payload = z.strictObject({ boot_id: z.string().min(1), pending_hash: z.string().regex(/^[0-9a-f]{64}$/) });

/** Тело и область — собственный узел. */
function releaseRequest(ctx: OperationContext, rows: NodeRows): z.output<typeof Payload> {
  const payload = parsePayload(Payload, ctx);
  if (ctx.envelope.expected_rev !== undefined) reject("invalid_payload", { field: "expected_rev" });
  const { scope } = ctx.envelope;
  if (Object.keys(scope).length !== 1 || scope.node === undefined || scope.node !== rows.meta?.nodeId) reject("scope_mismatch");
  return payload;
}

export function effectsRelease(deps: EffectsReleaseDeps): OperationHandler {
  return (ctx) => {
    const rows = readNodeRows(ctx.tx);
    const { boot_id, pending_hash } = releaseRequest(ctx, rows);
    if (boot_id !== deps.bootId) reject("boot_changed");
    if (!deps.reconciled()) rejectTemporary("not_ready");
    if (!isLocalNodeAdmitted(rows, deps.identity(), deps.fingerprintOf)) reject("node_not_admitted");
    if (deps.journal() === "down") rejectTemporary("journal_down");
    if (!deps.held()) reject("already_released");
    const { ids, hash, unknown } = deps.queue(ctx.tx);
    if (pending_hash !== hash) reject("pending_changed", { pending_hash: hash, pending: ids.length });
    return { entityRefs: [], payload: { boot_id, pending_hash, pending: ids.length, unknown } };
  };
}
