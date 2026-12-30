// Чтение режима среды (P3C-10, P4-14): только чтение, по собственному узлу. Два запроса в одном снимке: строки
// `host_environment` и события preflight узла по порядку журнала — без запроса на каждый host. Режиму из строки чтение не
// верит: отдаётся П и `gateway_only`. Диагностика видит и историю (`current: false`); решения читают только
// `readCurrentEnvironment`.
import { z } from "zod";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";
import { HOST_PROBE_STATES, PREFLIGHT_ACTION, type HostProbeState } from "../assurance/environment/record.ts";

export interface HostEnvironmentView {
  /** Последнее событие этого host записано текущим запуском; иначе это история. */
  readonly current: boolean;
  readonly hostId: string;
  readonly envMode: "P";
  readonly isolation: "gateway_only";
  readonly method: string | null;
  readonly evidenceLevel: string | null;
  /** `null` — события об этом host нет. */
  readonly hostProbe: HostProbeState | null;
  readonly at: number;
  readonly reasons: readonly string[];
  readonly unverified: readonly string[];
}

export interface NodeEnvironmentView {
  readonly current: boolean;
  readonly result: string;
  readonly reasons: readonly string[];
  readonly at: number;
}

export interface EnvironmentView {
  /** Попытки этого запуска по всем host ещё не завершены: показанное — история. */
  readonly pending: boolean;
  readonly hosts: readonly HostEnvironmentView[];
  /** Есть, только если последнее событие узла — без host. */
  readonly node: NodeEnvironmentView | null;
}

const BodySchema = z.object({
  host_id: z.string().nullable(),
  host_probe: z.enum(HOST_PROBE_STATES),
  reasons: z.array(z.string()),
  unverified: z.array(z.string()),
});

interface StoredRow {
  readonly host_id: string;
  readonly env_mode: string;
  readonly isolation: string;
  readonly method: string | null;
  readonly evidence_level: string | null;
  readonly at: number;
}

interface Latest {
  readonly body: z.infer<typeof BodySchema>;
  readonly result: string;
  readonly bootId: string;
  readonly at: number;
}

const parsedBody = (json: string): z.infer<typeof BodySchema> | undefined => {
  try {
    return BodySchema.safeParse(JSON.parse(json)).data;
  } catch {
    return undefined;
  }
};

/** Последнее событие по каждому host и последнее событие узла вообще. */
function latestEvents(reader: SqlReader, nodeId: string): { readonly hosts: ReadonlyMap<string, Latest>; readonly last: Latest | undefined } {
  const events = reader.all<{ payload_json: string; result: string; correlation_id: string; source_ts: number }>(
    "SELECT payload_json, result, correlation_id, source_ts FROM event WHERE origin_node_id = ? AND action = ? ORDER BY seq",
    [nodeId, PREFLIGHT_ACTION],
  );
  const hosts = new Map<string, Latest>();
  let last: Latest | undefined;
  for (const event of events) {
    const body = parsedBody(event.payload_json);
    if (body === undefined) continue;
    last = { body, result: event.result, bootId: event.correlation_id, at: event.source_ts };
    if (body.host_id !== null) hosts.set(body.host_id, last);
  }
  return { hosts, last };
}

const ROW_COLUMNS = "host_id, env_mode, isolation, method, evidence_level, at";

function hostView(row: StoredRow, latest: Latest | undefined, bootId: string): HostEnvironmentView {
  const stored = row.env_mode === "P" && row.isolation === "gateway_only" ? [] : ["stored_mode_ignored"];
  return {
    current: latest?.bootId === bootId,
    hostId: row.host_id,
    envMode: "P",
    isolation: "gateway_only",
    method: row.method,
    evidenceLevel: row.evidence_level,
    hostProbe: latest?.body.host_probe ?? null,
    at: row.at,
    reasons: [...(latest?.body.reasons ?? []), ...stored],
    unverified: latest?.body.unverified ?? [],
  };
}

const nodeView = (last: Latest | undefined, bootId: string): NodeEnvironmentView | null =>
  last !== undefined && last.body.host_id === null
    ? { current: last.bootId === bootId, result: last.result, reasons: last.body.reasons, at: last.at }
    : null;

/** Для диагностики: все записи узла, история помечена `current: false`. */
export function readEnvironment(uow: Pick<UnitOfWork, "read">, nodeId: string, bootId: string, pending: boolean): EnvironmentView {
  return uow.read((reader) => {
    const rows = reader.all<StoredRow>(`SELECT ${ROW_COLUMNS} FROM host_environment WHERE node_id = ? ORDER BY host_id`, [nodeId]);
    const { hosts, last } = latestEvents(reader, nodeId);
    return { pending, hosts: rows.map((row) => hostView(row, hosts.get(row.host_id), bootId)), node: nodeView(last, bootId) };
  });
}

/** Для решений (выбор host, подготовка пуска): запись только текущего запуска, история не годится. */
export function readCurrentEnvironment(reader: SqlReader, nodeId: string, bootId: string, hostId: string): HostEnvironmentView | null {
  const row = reader.get<StoredRow>(`SELECT ${ROW_COLUMNS} FROM host_environment WHERE node_id = ? AND host_id = ?`, [nodeId, hostId]);
  if (row === undefined) return null;
  const view = hostView(row, latestEvents(reader, nodeId).hosts.get(hostId), bootId);
  return view.current ? view : null;
}
