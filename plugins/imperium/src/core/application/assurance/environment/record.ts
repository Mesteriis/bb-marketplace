// Запись preflight среды (P3C-10, data-schema §7a): строка `host_environment` и событие `environment.preflight` одной единицей
// работы. Режим здесь всегда П и `gateway_only` (закрытый вариант D418): ответ ядра на эти два поля не влияет. В событие идут
// только коды и значения закрытых перечней — не объекты отчёта, не пути и не тексты ошибок.
import type { ClockPort } from "../../../ports/clock.ts";
import { appendEvent } from "../../../storage/journal.ts";
import type { StorageResult } from "../../../storage/sql-port.ts";
import type { Tx, UnitOfWork } from "../../../storage/unit-of-work.ts";
import type { PreflightRecord } from "./mode.ts";
import { hostEnvironmentRow, type HostEnvironmentRow } from "./preflight.ts";
import { PROBE_TARGETS } from "./probe-port.ts";

export const PREFLIGHT_ACTION = "environment.preflight";
export const PREFLIGHT_ACTOR = "environment-preflight";

export type CollectFailure = "collect_failed" | "collect_timeout";
export type HostListFailure = "hosts_list_failed" | "hosts_list_timeout" | "hosts_list_empty";
export const HOST_PROBE_STATES = ["disabled", "no_answer", "answered", "unavailable"] as const;
export type HostProbeState = (typeof HOST_PROBE_STATES)[number];

const PERMISSIONS: readonly string[] = ["allowed", "denied", "missing", "unknown"];
const CALLS: readonly string[] = ["plugins.list", "system.config", "hosts.list", "host.probeEnvironment", "threadProbe"];
const TARGETS: readonly string[] = PROBE_TARGETS;
/** Двоеточие не входит в класс: разбор однозначен. */
const REASON_CODE = /^[a-z0-9_]+(:[a-z0-9_]+)?$/;

/** Часть отчёта сбора, из которой берётся содержимое события. */
export interface CollectedReport {
  readonly unverified: readonly string[];
  readonly permissions: readonly { readonly target: string; readonly permission: string }[];
  readonly unanswered: readonly { readonly call: string }[];
}

export interface PreflightWriter {
  readonly uow: Pick<UnitOfWork, "run">;
  readonly nodeId: string;
  /** Идентификатор запуска: корреляция событий. */
  readonly bootId: string;
  readonly clock: ClockPort;
  readonly newId: () => string;
}

export interface HostPreflight {
  readonly preflight: PreflightRecord;
  /** Отчёт сбора либо код того, почему его нет. */
  readonly collected: CollectedReport | CollectFailure;
  readonly hostProbe?: "disabled" | undefined;
}

interface EventBody {
  readonly node_id: string;
  readonly host_id: string | null;
  readonly env_mode: "P";
  readonly isolation: "gateway_only";
  readonly topology_checked: boolean;
  readonly method: string;
  readonly evidence_level: string;
  readonly host_probe: HostProbeState;
  readonly reasons: readonly string[];
  readonly unverified: readonly string[];
  readonly permissions: readonly { readonly target: string; readonly permission: string }[];
  readonly unanswered: readonly string[];
}

const NOTHING: CollectedReport = { unverified: [], permissions: [], unanswered: [] };

function reasonsOf(preflight: PreflightRecord, failure: CollectFailure | undefined): string[] {
  const reasons = [...preflight.reasons, ...(failure === undefined ? [] : [failure])].filter((r) => REASON_CODE.test(r));
  if (!reasons.includes("g2_unverified")) reasons.push("g2_unverified");
  if (preflight.env_mode === "G" || preflight.isolation === "enforced") reasons.push("closed_variant");
  return reasons;
}

/** Первая подходящая строка перечня. */
function hostProbeOf(hostProbe: "disabled" | undefined, unanswered: readonly string[], method: string): HostProbeState {
  if (hostProbe === "disabled") return "disabled";
  if (unanswered.includes("host.probeEnvironment")) return "no_answer";
  return method === "process" ? "answered" : "unavailable";
}

function bodyOf(writer: PreflightWriter, input: HostPreflight): EventBody {
  const { preflight, collected } = input;
  const failure = typeof collected === "string" ? collected : undefined;
  const report = typeof collected === "string" ? NOTHING : collected;
  const unanswered = report.unanswered.map((u) => u.call).filter((call) => CALLS.includes(call));
  return {
    node_id: writer.nodeId,
    host_id: preflight.hostId,
    env_mode: "P",
    isolation: "gateway_only",
    topology_checked: preflight.topology_checked,
    method: preflight.method,
    evidence_level: preflight.evidence_level,
    host_probe: hostProbeOf(input.hostProbe, unanswered, preflight.method),
    reasons: reasonsOf(preflight, failure),
    unverified: [...report.unverified],
    permissions: report.permissions
      .filter((p) => TARGETS.includes(p.target) && PERMISSIONS.includes(p.permission))
      .map(({ target, permission }) => ({ target, permission })),
    unanswered,
  };
}

function appendPreflight(tx: Tx, writer: PreflightWriter, now: number, result: string, entity: { type: string; id: string }, body: EventBody): void {
  appendEvent(tx, {
    id: writer.newId(),
    originNodeId: writer.nodeId,
    sourceTs: now,
    receivedTs: now,
    confidence: "observed",
    actor: { kind: "system", id: PREFLIGHT_ACTOR },
    action: PREFLIGHT_ACTION,
    correlationId: writer.bootId,
    entityRefs: [{ ...entity, rev: 0 }],
    result,
    payload: body,
  });
}

/** Добавление либо замена по паре «узел, host»; время и автор первой записи сохраняются. */
function upsertRow(tx: Tx, row: HostEnvironmentRow): void {
  tx.run(
    `INSERT INTO host_environment (node_id, host_id, provider, env_mode, isolation, topology_checked, method, evidence_level, at, created_at, updated_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (node_id, host_id) DO UPDATE SET provider = excluded.provider, env_mode = excluded.env_mode, isolation = excluded.isolation,
       topology_checked = excluded.topology_checked, method = excluded.method, evidence_level = excluded.evidence_level, at = excluded.at,
       updated_at = excluded.updated_at`,
    [
      row.node_id, row.host_id, row.provider, row.env_mode, row.isolation, row.topology_checked, row.method, row.evidence_level, row.at,
      row.at, row.at, PREFLIGHT_ACTOR,
    ],
  );
}

export function recordHostPreflight(writer: PreflightWriter, input: HostPreflight): StorageResult<void> {
  return writer.uow.run(
    (tx) => {
      const now = writer.clock.now();
      const hostId = input.preflight.hostId;
      upsertRow(tx, {
        ...hostEnvironmentRow({ node_id: writer.nodeId, provider: null, result: input.preflight, at: now }),
        env_mode: "P",
        isolation: "gateway_only",
      });
      const result = typeof input.collected === "string" ? input.collected : "ok";
      appendPreflight(tx, writer, now, result, { type: "host_environment", id: `${writer.nodeId}:${hostId}` }, bodyOf(writer, input));
    },
    { immediate: true },
  );
}

/** Список host не получен: строки таблицы нет (ключ требует host), причина — в событии уровня узла. */
export function recordHostsUnavailable(
  writer: PreflightWriter,
  input: { readonly reason: HostListFailure; readonly hostProbe?: "disabled" | undefined },
): StorageResult<void> {
  return writer.uow.run(
    (tx) => {
      appendPreflight(tx, writer, writer.clock.now(), "hosts_unavailable", { type: "node", id: writer.nodeId }, {
        node_id: writer.nodeId,
        host_id: null,
        env_mode: "P",
        isolation: "gateway_only",
        topology_checked: false,
        method: "unavailable",
        evidence_level: "none",
        host_probe: hostProbeOf(input.hostProbe, [], "unavailable"),
        reasons: [input.reason],
        unverified: [],
        permissions: [],
        unanswered: [],
      });
    },
    { immediate: true },
  );
}
