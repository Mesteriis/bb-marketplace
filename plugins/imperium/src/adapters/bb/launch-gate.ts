// T1529: чтение допуска пуска для кнопки «Запустить». Зависимости — те же, что у команды `attempt.start`: их подаёт участок
// пуска при регистрации операций. Право и форму входа проверяет RPC.
import { OperationError } from "../../core/application/errors.ts";
import { launchRefusal, type GateDeps, type Named } from "../../core/orchestration/dispatch/launch.ts";
import { newerRevision, type NewerRevision } from "../../core/orchestration/assignment/newer-revision.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";

export interface LaunchGate extends Named {
  readonly allowed: boolean;
  /** Код отказа из перечня `attempt.start`; `null` — допуск есть. */
  readonly reason: string | null;
  /** Только при `executor_not_attested`: задача держит прежнюю ревизию, а опубликованную можно пустить (T1572). */
  readonly newer?: NewerRevision;
}

/** Отказ порта настроек (`team_limits_invalid`) команда получает кодом, поэтому кодом его называет и чтение. */
function refusalOf(reader: SqlReader, nodeId: string, taskId: string, deps: GateDeps): ReturnType<typeof launchRefusal> {
  try {
    return launchRefusal({ tx: reader, nodeId }, taskId, deps);
  } catch (error) {
    if (!(error instanceof OperationError)) throw error;
    return { code: error.body.code };
  }
}

export function createLaunchGate() {
  let bound: GateDeps | undefined;
  return {
    bind(deps: GateDeps): void {
      bound = deps;
    },
    read(reader: SqlReader, nodeId: string, taskId: string): LaunchGate {
      if (bound === undefined) throw new Error("launch_gate_not_started");
      const refusal = refusalOf(reader, nodeId, taskId, bound);
      if (refusal === null) return { allowed: true, reason: null };
      const { code, ...named } = refusal;
      const newer = code === "executor_not_attested" ? newerRevision(reader, bound.settings.attestedProviders(reader), taskId) : undefined;
      return { allowed: false, reason: code, ...named, ...(newer === undefined ? {} : { newer }) };
    },
  };
}
