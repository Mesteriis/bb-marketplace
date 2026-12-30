// Preflight режима среды (P3B-06, ADR-0011 §2.1 п.6): сбор фактов через `HostProbePort` и строка `host_environment`.
// Исключение любой пробы — не отсутствие записи, а запись низшего режима с причиной `probe_failed:<проба>`.
import { computeEnvironment, type EnvironmentResult, type PreflightRecord } from "./mode.ts";
import { factsKey, normalizeCredentials, normalizeFacts, normalizeFiles, normalizePlatform, normalizePortTopology } from "./facts.ts";
import type { CredentialProbeResult, FileProbeResult, HostProbePort, PlatformFacts, PortTopology, ProbeName } from "./probe-port.ts";

const UNKNOWN_TOPOLOGY = (hostId: string): PortTopology => ({ imperiumServerId: null, agentServerId: null, imperiumHosts: [], agentHostId: hostId });

interface Collector {
  readonly failed: ProbeName[];
}

/**
 * Выполняет пробу и проверяет полноту ответа. Исключение и неполный ответ — сбой: имя пробы попадает в `failed`, а значение —
 * заглушка, которая сама Г не даёт; уровень П определяет `failed`, а не заглушка.
 */
function guarded<T>(c: Collector, name: ProbeName, fallback: T, run: () => unknown, norm: (v: unknown) => T | null): T {
  try {
    const v = norm(run());
    if (v !== null) return v;
  } catch {
    // сбой пробы — то же, что неполный ответ
  }
  c.failed.push(name);
  return fallback;
}

const strictBool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

export function runPreflight(port: HostProbePort, hostId: string): PreflightRecord {
  const c: Collector = { failed: [] };
  const topology = guarded(c, "topology", UNKNOWN_TOPOLOGY(hostId), () => port.topology(hostId), normalizePortTopology);
  const files = guarded<FileProbeResult>(c, "files", { method: "unavailable" }, () => port.probeFiles(hostId), normalizeFiles);
  const credentials = guarded<CredentialProbeResult>(c, "creds", { state: "unavailable" }, () => port.probeCredentials(hostId), normalizeCredentials);
  const enforcedConfirmed = guarded(c, "enforced", false, () => port.probeEnforced(hostId), strictBool);
  const platform = guarded<PlatformFacts>(c, "platform", { controller: "unknown", agent: "unknown" }, () => port.platform(hostId), normalizePlatform);
  const raw = { files, credentials, topology: { ...topology, requestedHostId: hostId }, platform, enforcedConfirmed, failed: c.failed };
  const result = computeEnvironment(raw);
  const facts = normalizeFacts(raw);
  const key = factsKey(raw);
  if (facts === null || key === null) return { ...result, hostId, facts: raw as never, factsKey: "" };
  return { ...result, hostId, facts, factsKey: key };
}

export interface HostEnvironmentRow {
  readonly node_id: string;
  readonly host_id: string;
  readonly provider: string | null;
  readonly env_mode: "P" | "G";
  readonly isolation: "gateway_only" | "enforced";
  readonly topology_checked: 0 | 1;
  readonly method: "process" | "thread" | "unavailable";
  readonly evidence_level: "probe" | "model_report" | "none";
  readonly at: number;
}

export interface HostEnvironmentInput {
  readonly node_id: string;
  readonly provider: string | null;
  /** Запись preflight; `host_id` строки берётся из неё, а не задаётся отдельно. */
  readonly result: PreflightRecord;
  readonly at: number;
}

/** Строка таблицы `host_environment` (data-schema §7a): одна запись, две независимые оси. */
export const hostEnvironmentRow = (i: HostEnvironmentInput & { readonly result: EnvironmentResult }): HostEnvironmentRow => ({
  node_id: i.node_id,
  host_id: i.result.hostId,
  provider: i.provider,
  env_mode: i.result.env_mode,
  isolation: i.result.isolation,
  topology_checked: i.result.topology_checked ? 1 : 0,
  method: i.result.method,
  evidence_level: i.result.evidence_level,
  at: i.at,
});
