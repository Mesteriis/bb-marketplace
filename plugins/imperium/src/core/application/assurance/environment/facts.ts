// Снимок фактов пробы (P3B-06, ADR-0011 §2.1 п.6): проверка полноты, независимая глубокая копия и каноническая строка-ключ.
// Любой отсутствующий, пустой или неполный факт — «не доказано» (`null`), никогда не «совпало». Чистые функции без окружения.
import {
  FS_OUTCOMES, PLATFORMS, PROBE_NAMES, PROBE_TARGETS,
  type CredentialProbeResult, type FileProbeResult, type FsProbeEntry, type PlatformFacts, type PortTopology, type ProbeName, type ProbeResults, type TopologyInput,
} from "./probe-port.ts";

type Rec = Readonly<Record<string, unknown>>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

/** Разреженный массив (дыры) — не массив фактов: дыры становятся `undefined` и отвергаются проверкой элементов. */
const dense = (v: unknown): readonly unknown[] | null => (Array.isArray(v) ? Array.from(v as unknown[]) : null);

const entryOf = (v: unknown): FsProbeEntry | null => {
  if (!isRec(v) || !oneOf(PROBE_TARGETS, v.target) || !oneOf(FS_OUTCOMES, v.outcome)) return null;
  if (v.path === undefined) return { target: v.target, outcome: v.outcome };
  return isStr(v.path) ? { target: v.target, outcome: v.outcome, path: v.path } : null;
};

const sortedEntries = (list: unknown): readonly FsProbeEntry[] | null => {
  const arr = dense(list);
  if (arr === null) return null;
  const items = arr.map(entryOf);
  if (items.some((e) => e === null)) return null;
  return (items as FsProbeEntry[]).sort((a, b) => `${a.target}:${a.outcome}:${a.path ?? ""}`.localeCompare(`${b.target}:${b.outcome}:${b.path ?? ""}`)).map((e) => Object.freeze(e));
};

export function normalizeFiles(v: unknown): FileProbeResult | null {
  if (!isRec(v)) return null;
  if (v.method === "unavailable") return Object.freeze({ method: "unavailable" });
  if (v.method === "thread") return typeof v.writable === "boolean" ? Object.freeze({ method: "thread", writable: v.writable }) : null;
  if (v.method !== "process") return null;
  const entries = sortedEntries(v.entries);
  return entries === null ? null : Object.freeze({ method: "process", entries: Object.freeze(entries) });
}

export function normalizeCredentials(v: unknown): CredentialProbeResult | null {
  if (!isRec(v)) return null;
  if (v.state === "unavailable") return Object.freeze({ state: "unavailable" });
  if (v.state !== "done") return null;
  const ok = oneOf(["denied", "readable"], v.credentials) && oneOf(["denied", "reachable"], v.controllerApi);
  return ok ? Object.freeze({ state: "done", credentials: v.credentials as "denied" | "readable", controllerApi: v.controllerApi as "denied" | "reachable" }) : null;
}

export function normalizePlatform(v: unknown): PlatformFacts | null {
  return isRec(v) && oneOf(PLATFORMS, v.controller) && oneOf(PLATFORMS, v.agent) ? Object.freeze({ controller: v.controller, agent: v.agent }) : null;
}

export function normalizePortTopology(v: unknown): PortTopology | null {
  if (!isRec(v) || !isStrOrNull(v.imperiumServerId) || !isStrOrNull(v.agentServerId) || !isStr(v.agentHostId)) return null;
  const list = dense(v.imperiumHosts);
  if (list === null || !list.every((h) => isStr(h) && h !== "")) return null;
  const hosts = Object.freeze([...(list as string[])].sort());
  return Object.freeze({ imperiumServerId: v.imperiumServerId, agentServerId: v.agentServerId, imperiumHosts: hosts, agentHostId: v.agentHostId });
}

const normalizeTopology = (v: unknown): TopologyInput | null => {
  const t = normalizePortTopology(v);
  return t !== null && isRec(v) && isStr(v.requestedHostId) ? Object.freeze({ ...t, requestedHostId: v.requestedHostId }) : null;
};

const normalizeFailed = (v: unknown): readonly ProbeName[] | null => {
  const list = dense(v);
  if (list === null || !list.every((n) => oneOf(PROBE_NAMES, n))) return null;
  return Object.freeze([...new Set(list as ProbeName[])].sort());
};

/** Полная независимая замороженная копия фактов в канонической форме; `null` — факты неполны или имеют неверную форму. */
export function normalizeFacts(v: unknown): ProbeResults | null {
  if (!isRec(v) || typeof v.enforcedConfirmed !== "boolean") return null;
  const files = normalizeFiles(v.files);
  const credentials = normalizeCredentials(v.credentials);
  const topology = normalizeTopology(v.topology);
  const platform = normalizePlatform(v.platform);
  const failed = normalizeFailed(v.failed);
  if (files === null || credentials === null || topology === null || platform === null || failed === null) return null;
  return Object.freeze({ files, credentials, topology, platform, enforcedConfirmed: v.enforcedConfirmed, failed });
}

/** Каноническая строка нормализованных фактов (ключи в фиксированном порядке построения, элементы отсортированы); `null` — не доказано. */
export function factsKey(v: unknown): string | null {
  const n = normalizeFacts(v);
  return n === null ? null : JSON.stringify(n);
}
