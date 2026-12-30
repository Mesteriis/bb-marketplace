// Вычисление режима среды по результатам проб (P3B-06, ADR-0011 §2.1). Режим Г — только когда подтверждено ВСЁ: отказ ОС на
// записи в каталоги данных, кода и BB и на чтении `secrets/` (Г1), отказ на учётные данные и вызов управляющего маршрута (п.4а),
// топология Г2. Всё неподтверждённое — П. Ось `isolation` (процесс/сеть) независима от оси файлов.
import type { EnvMode } from "../../envelope.ts";
import { PROBE_TARGETS, type FileProbeResult, type FsProbeEntry, type ProbeResults } from "./probe-port.ts";
import { normalizeFacts, factsKey } from "./facts.ts";
import { checkTopology } from "./topology.ts";

export type Isolation = "gateway_only" | "enforced";
/** `probe` — процесс-проба; `model_report` — пробный тред (слабее); `none` — пробы не было. */
export type EvidenceLevel = "probe" | "model_report" | "none";
export type ProbeMethod = FileProbeResult["method"];

export interface EnvironmentResult {
  readonly env_mode: EnvMode;
  readonly isolation: Isolation;
  readonly topology_checked: boolean;
  readonly evidence_level: EvidenceLevel;
  readonly method: ProbeMethod;
  /** Каталога плагина нет на этом host (`ENOENT`): Г1 пробой не доказана. */
  readonly unavailable_on_host: boolean;
  /** Коды причин, по которым Г не присвоено (журнал): `g2_unverified`, `write_succeeded` и т. п. */
  readonly reasons: readonly string[];
}

const DENIALS: readonly string[] = ["EACCES", "EPERM"];

interface FileVerdict {
  readonly denied: boolean;
  readonly unavailable: boolean;
  readonly reasons: readonly string[];
}

const denialClass = (o: string): string => (DENIALS.includes(o) ? "denied" : o);

/** Исходы по каждой цели; порядок записей и повторы не влияют на вывод. */
const processVerdict = (entries: readonly FsProbeEntry[]): FileVerdict => {
  const groups = PROBE_TARGETS.map((t) => entries.filter((e) => e.target === t).map((e) => e.outcome));
  const all = groups.flat();
  const reasons: string[] = [];
  if (all.includes("ENOENT")) reasons.push("host_unavailable");
  if (all.includes("ok")) reasons.push("write_succeeded");
  if (groups.some((g) => new Set(g.map(denialClass)).size > 1)) reasons.push("probe_contradictory");
  const denied = groups.every((g) => g.length > 0 && g.every((o) => DENIALS.includes(o)));
  if (!denied && reasons.length === 0) reasons.push("files_unconfirmed");
  return { denied, unavailable: all.includes("ENOENT") && !all.includes("ok"), reasons };
};

const fileVerdict = (files: FileProbeResult): FileVerdict => {
  switch (files.method) {
    case "process": return processVerdict(files.entries);
    // Проба тредом — только model_report: Г по ней одной не присваивается (п.5).
    case "thread": return { denied: false, unavailable: false, reasons: files.writable ? ["probe_thread_only", "write_succeeded"] : ["probe_thread_only"] };
    default: return { denied: false, unavailable: false, reasons: ["probe_unavailable"] };
  }
};

const credentialReasons = (c: ProbeResults["credentials"]): readonly string[] => {
  if (c.state === "unavailable") return ["g2_unverified"];
  return [...(c.credentials === "readable" ? ["credentials_readable"] : []), ...(c.controllerApi === "reachable" ? ["controller_api_reachable"] : [])];
};

const platformReasons = (p: ProbeResults["platform"]): readonly string[] =>
  p.controller === "linux" && p.agent === "linux" ? [] : ["platform_not_linux"];

const EVIDENCE: Readonly<Record<ProbeMethod, EvidenceLevel>> = { process: "probe", thread: "model_report", unavailable: "none" };

const INVALID: EnvironmentResult = {
  env_mode: "P", isolation: "gateway_only", topology_checked: false, evidence_level: "none", method: "unavailable", unavailable_on_host: false, reasons: ["facts_invalid"],
};

export function computeEnvironment(input: ProbeResults): EnvironmentResult {
  const probe = normalizeFacts(input);
  if (probe === null) return INVALID;
  const files = fileVerdict(probe.files);
  const creds = credentialReasons(probe.credentials);
  const topology = checkTopology(probe.topology);
  const blockers = [...platformReasons(probe.platform), ...probe.failed.map((n) => `probe_failed:${n}`)];
  const topologyReasons = topology.reason === null ? [] : [topology.reason];
  const isG = files.denied && creds.length === 0 && topology.confirmed && blockers.length === 0;
  return {
    env_mode: isG ? "G" : "P",
    isolation: probe.enforcedConfirmed === true && blockers.length === 0 ? "enforced" : "gateway_only",
    topology_checked: topology.confirmed,
    evidence_level: EVIDENCE[probe.files.method],
    method: probe.files.method,
    unavailable_on_host: files.unavailable,
    reasons: [...files.reasons, ...creds, ...topologyReasons, ...blockers],
  };
}

export interface PreflightRecord extends EnvironmentResult {
  readonly hostId: string;
  /** Независимая замороженная копия фактов, на которых вычислена запись (для журнала). */
  readonly facts: ProbeResults;
  /** Каноническая строка этих фактов: нужна только для признака «изменились ли факты», уровень по ней не определяется. */
  readonly factsKey: string;
}

export interface EffectiveEnvironment {
  readonly env_mode: EnvMode;
  readonly isolation: Isolation;
  /** `fresh` — уровень вычислен из свежих фактов; `default` — свежих полных фактов нет, действует низший уровень. */
  readonly source: "fresh" | "default";
  /** Ключ свежих фактов отличается от ключа сохранённой записи (только для журнала; на уровень не влияет). */
  readonly changed: boolean;
}

export interface EffectiveInput {
  /** Декларация режима в настройках: никогда не повышает режим и в решении не участвует. */
  readonly declared?: EnvMode;
  /** Предыдущая запись: читается только для признака `changed`; уровень не повышает и не сохраняет (D109). */
  readonly record: PreflightRecord | null;
  /** Свежие факты текущего прогона; `null`/неполные — доказательства нет. */
  readonly current: ProbeResults | null;
}

const changedSince = (record: PreflightRecord | null, key: string | null): boolean =>
  record !== null && (key === null || typeof record.factsKey !== "string" || record.factsKey !== key);

/** Уровень подтверждений — только из свежих полных фактов этого прогона; нет фактов — П и `gateway_only`. */
export function effectiveEnvironment(input: EffectiveInput): EffectiveEnvironment {
  const key = factsKey(input.current);
  const changed = changedSince(input.record, key);
  if (key === null) return { env_mode: "P", isolation: "gateway_only", source: "default", changed };
  const proven = computeEnvironment(input.current as ProbeResults);
  return { env_mode: proven.env_mode, isolation: proven.isolation, source: "fresh", changed };
}
