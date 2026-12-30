// P4-13 (4): диагностика узла — состояние владельца, среды, число тредов и открытых намерений. Только чтение, `node.view`.
// О проектах ничего не отдаёт. Причины режима среды и непроверенное — коды из события preflight (P3C-10) этого запуска
// (T1531, D1061); текстов ошибок host в них нет.
import { z } from "zod";
import { ref } from "../../domain/vocab.ts";
import type { DispatcherHealth } from "../../ports/dispatcher-health.ts";
import type { StorageSizes } from "../../domain/storage-sizes.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { ownerState, type OwnerState } from "../assurance/setup.ts";
import { readCurrentEnvironment } from "./environment-read.ts";
import { INVALID_INPUT, type ReadResult } from "./journal-read.ts";

export type { DispatcherCause } from "../../ports/dispatcher-health.ts";

export interface EnvironmentView {
  readonly hostId: string;
  readonly envMode: string;
  readonly isolation: string;
  readonly topologyChecked: boolean;
  readonly method: string | null;
  readonly evidenceLevel: string | null;
  readonly at: number;
  /** Относится ли запись к текущему запуску (P3C-10); запуск не назван — `null`, «неизвестно». */
  readonly current: boolean | null;
  /** Коды причин и непроверенного у записи текущего запуска; у прочих — `null`: прошлые причины за нынешние не выдаются. */
  readonly reasons: readonly string[] | null;
  readonly unverified: readonly string[] | null;
}

/**
 * Разделы, чьи поставщики — другие карточки (P3D-01c, P3C-10, P31-05b, обёртка P3C-06). Значение порта идёт в ответ
 * как есть; порта нет — `null`, «источник не подключён»: ноль и «нет» вместо него не подставляются.
 */
export interface DiagnosticsSources {
  readonly start?: (nodeId: string) => object;
  readonly pairs?: (nodeId: string) => object;
  readonly hold?: (nodeId: string) => object;
  readonly node?: (nodeId: string) => object;
  readonly sizes?: (nodeId: string) => StorageSizes | undefined;
  readonly dispatcher?: (nodeId: string) => DispatcherHealth | null;
  /** Заменяет строки `host_environment` чтением P3C-10. */
  readonly environment?: (nodeId: string) => readonly EnvironmentView[];
  readonly ownerProofEnabled?: (nodeId: string) => boolean;
  /** Идентификатор этого запуска: по нему запись среды называется текущей. */
  readonly bootId?: () => string;
  /** Проверка среды этого запуска ещё идёт: этот признак в базе не хранится. */
  readonly environmentPending?: () => boolean;
}

export interface Diagnostics {
  readonly owner: { readonly state: OwnerState };
  readonly start: object | null;
  readonly pairs: object | null;
  readonly hold: object | null;
  readonly node: object | null;
  readonly sizes?: StorageSizes;
  readonly dispatcher: DispatcherHealth | null;
  readonly ownerProofEnabled: boolean | null;
  readonly environment: readonly EnvironmentView[];
  readonly environmentPending: boolean | null;
  readonly threadsBound: number;
  readonly outboxOpen: number;
}

const count = (reader: SqlReader, sql: string): number => reader.get<{ n: number }>(sql)?.n ?? 0;

function environmentOf(reader: SqlReader, nodeId: string, bootId: string | undefined): EnvironmentView[] {
  const record = (hostId: string) => (bootId === undefined ? undefined : readCurrentEnvironment(reader, nodeId, bootId, hostId));
  const rows = reader.all<EnvironmentView & { topologyChecked: number | boolean }>(
    `SELECT host_id AS hostId, env_mode AS envMode, isolation, topology_checked AS topologyChecked, method, evidence_level AS evidenceLevel, at
     FROM host_environment WHERE node_id = ? ORDER BY host_id`,
    [nodeId],
  );
  return rows.map((row) => {
    const now = record(row.hostId);
    return {
      ...row, topologyChecked: Boolean(row.topologyChecked), current: now === undefined ? null : now !== null,
      reasons: now?.reasons ?? null, unverified: now?.unverified ?? null,
    };
  });
}

const InputSchema = z.strictObject({ nodeId: ref });

export function readDiagnostics(reader: SqlReader, input: unknown, sources: DiagnosticsSources = {}): ReadResult<Diagnostics> {
  const request = InputSchema.safeParse(input);
  if (!request.success) return INVALID_INPUT;
  const { nodeId } = request.data;
  const sizes = sources.sizes?.(nodeId);
  return {
    ok: true,
    value: {
      owner: { state: ownerState(reader) },
      start: sources.start?.(nodeId) ?? null,
      pairs: sources.pairs?.(nodeId) ?? null,
      hold: sources.hold?.(nodeId) ?? null,
      node: sources.node?.(nodeId) ?? null,
      dispatcher: sources.dispatcher?.(nodeId) ?? null,
      ...(sizes ? { sizes } : {}),
      ownerProofEnabled: sources.ownerProofEnabled?.(nodeId) ?? null,
      environment: sources.environment?.(nodeId) ?? environmentOf(reader, nodeId, sources.bootId?.()),
      environmentPending: sources.environmentPending?.() ?? null,
      threadsBound: count(reader, "SELECT COUNT(*) AS n FROM execution_attempt WHERE thread_id IS NOT NULL AND thread_id <> ''"),
      outboxOpen: count(reader, "SELECT COUNT(*) AS n FROM outbox WHERE state IN ('pending','inflight','unknown')"),
    },
  };
}
