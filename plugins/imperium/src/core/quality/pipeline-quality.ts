// Статический вердикт и находки по переводам идут в один отчёт карточки.
import { z } from "zod";
import { IMPERIUM_QUALITY_PATH } from "../domain/card-scope.ts";
import type { QualityStep } from "../domain/pipeline-checks.ts";
import { blocksMeasurement, blocksPerformance, performanceAsRemark, retryQualityReason, type QualityFinding } from "../domain/quality-report.ts";
import type { QualityCore, QualityDecision } from "../ports/pipeline-quality.ts";
import { canonicalJson, sha256Hex } from "../storage/hash-chain.ts";
import { findingsOf, measurements, type RankedFinding, type Settings, type Snapshot } from "./pipeline-quality-facts.ts";

const VERSION = "complexity-1";
const profile = { profile: "static", id: null } as const;
const verdict = z.object({ status: z.enum(["passed", "red"]), blocking: z.boolean(), finding_ids: z.array(z.string()) });

function settingsOf(step: QualityStep, policy: Snapshot["policy"]): Settings {
  if (!policy || policy === "invalid") return { ...step, required: true };
  return {
    ...step, required: policy.required ?? true, mode: policy.mode ?? step.mode,
    limits: { ...step.limits, complexity: policy.maxComplexity ?? step.limits.complexity },
    byLanguage: policy.maxComplexity === undefined ? step.byLanguage : {},
  };
}

// Имя в отчёте не меняется. Ядро сопоставляет базу с кандидатом по отдельному ключу для каждого места.
const metricOf = (item: RankedFinding) => ({ path: item.path, symbol: JSON.stringify([item.symbol, item.ordinal ?? 1]), rule: item.metric });
const hashOf = (value: unknown) => sha256Hex(canonicalJson(value));

function gateFacts(snapshot: Snapshot, settings: Settings, findings: readonly RankedFinding[]) {
  // Специальные замечания (старый размер и правка политики) не являются воротами Империума.
  const metrics = findings.filter((item) => item.metric !== "policy_changed" && (item.kind !== "remark" || settings.mode === "observe"));
  const snapshotSha = hashOf([snapshot.base, snapshot.head, snapshot.changed]);
  const policySha = hashOf([settings, snapshot.policy]);
  return {
    snapshot: { base_commit: snapshot.base, candidate_commit: snapshot.head, snapshot_sha256: snapshotSha, changed_paths: snapshot.changed.map((item) => item.path) },
    policy: { revision: VERSION, sha256: policySha, mode: settings.mode, profiles: [{ ...profile, required: settings.required }], exclusions: [], exceptions_now: "0" },
    expected: { base_commit: snapshot.base, policy_sha256: policySha, snapshot_sha256: snapshotSha },
    profiles: [{ ...profile, state: "ran", cause: null, findings: metrics.map((item) => ({
      ...metricOf(item), id: item.id, kind: "violation", observed: item.value, threshold: item.limit, in_base: item.base !== null, line: item.line,
    })) }],
    base_measure: { base_commit: snapshot.base, rules_version: VERSION, profile: "static",
      symbols: metrics.flatMap((item) => item.base === null ? [] : [{ ...metricOf(item), value: item.base }]) },
    core_version: "1", rules_version: VERSION, env_fingerprint: "imperium-pipeline", budget_sha256: hashOf(settings.limits),
  };
}

function repeatedIds(history: readonly (readonly string[])[]): ReadonlySet<string> {
  const count = new Map<string, number>();
  for (const returned of history) {
    for (const id of new Set(returned)) count.set(id, (count.get(id) ?? 0) + 1);
  }
  return new Set([...count].flatMap(([id, n]) => n >= 2 ? [id] : []));
}

function failedSyntax(snapshot: Snapshot): string[] {
  const paths = new Set(snapshot.files.filter((file) => file.head.symbols === null).map((file) => file.path));
  return [...new Set(snapshot.unmeasured.filter(({ path, metric, reason }) =>
    paths.has(path) && metric === "complexity" && reason === "parse_error").map(({ path }) => path))].sort();
}

function translationFindings(snapshot: Snapshot, observe: boolean): QualityFinding[] {
  if (!snapshot.translations) return [];
  const previous = new Set(snapshot.translations.base.map(({ id }) => id));
  return snapshot.translations.head.map(({ id, path, key, locale, rule, kind }) => {
    const debt = previous.has(id);
    return {
      id, path, line: 0, symbol: key, metric: "i18n", value: 1, limit: 0, base: debt ? 1 : null,
      kind: kind === "info" ? "remark" : debt ? "debt" : observe ? "remark" : "new", translation: { locale, rule },
    };
  });
}

function performanceFindings(snapshot: Snapshot, observe: boolean): QualityFinding[] {
  return (snapshot.performance?.findings ?? []).map(({ detail, kind, value, limit, base }) => performanceAsRemark({
    id: hashOf(["performance", detail.scenario, detail.rule]), path: IMPERIUM_QUALITY_PATH, line: 0,
    symbol: detail.scenario, metric: "performance", kind,
    value, limit, base, performance: detail,
  }, observe));
}

function layerFindings(snapshot: Snapshot, mode: Settings["mode"]): QualityFinding[] {
  if (!snapshot.layers) return [];
  const old = new Set(snapshot.layers.base.map(({ id }) => id));
  return snapshot.layers.head.map(({ id, path, line, target, typeOnly, from, to, unknownBase }) => {
    const debt = old.has(id);
    return {
      id, path, line, symbol: target, metric: "layers", value: 1, limit: 0, base: debt ? 1 : null,
      kind: debt ? "debt" : mode === "observe" || (unknownBase && mode !== "strict") ? "remark" : "new",
      layer: { target, typeOnly, from, to },
    };
  });
}

function finishQuality(snapshot: Snapshot, settings: Settings, findings: QualityFinding[], blocked: string[]): QualityDecision {
  const { gaps, report } = measurements(snapshot);
  const syntaxErrors = failedSyntax(snapshot);
  const syntaxPaths = new Set(syntaxErrors);
  const relevantGaps = gaps.filter((gap) => blocksMeasurement(settings, gap));
  const profileGap = relevantGaps.some(({ metric }) => metric === "i18n" || metric === "layers");
  const failed = blocked.length > 0 || (syntaxErrors.length > 0 && settings.mode !== "observe");
  const outcome = failed ? "fail" : relevantGaps.length > 0 ? "unmeasured" : "pass";
  const retry = outcome === "unmeasured" && (profileGap || relevantGaps.some(({ reason, path }) =>
    retryQualityReason(reason) && !(reason === "parse_error" && syntaxPaths.has(path))));
  return { outcome, blocked, retry, report: {
    base: snapshot.base, head: snapshot.head, mode: settings.mode, policy: snapshot.policy === null && snapshot.performance === undefined && snapshot.layers === undefined ? "pipeline" : "repository",
    ...report, findings,
    ...(snapshot.performance ? { performance: [...snapshot.performance.scenarios] } : {}),
    ...(syntaxErrors.length === 0 ? {} : { syntaxErrors }),
    ...(outcome === "unmeasured" ? { status: "unmeasured" } : {}),
  } };
}

export function decidePipelineQuality(core: Pick<QualityCore, "call">, step: QualityStep, snapshot: Snapshot, history: readonly (readonly string[])[]): QualityDecision {
  const settings = settingsOf(step, snapshot.policy);
  const findings = findingsOf(snapshot, settings);
  const decision = verdict.parse(core.call("quality_decide", gateFacts(snapshot, settings, findings)));
  const blocking = new Set(decision.blocking ? decision.finding_ids : []);
  if (decision.blocking && (blocking.size === 0 || decision.finding_ids.some((id) => !findings.some((item) => item.id === id)))) {
    throw new Error("quality_verdict_invalid");
  }
  const repeated = repeatedIds(history);
  const shown = findings.map(({ ordinal: _ordinal, ...item }): QualityFinding => {
    if (!blocking.has(item.id) || !repeated.has(item.id)) return item;
    blocking.delete(item.id);
    return { ...item, kind: "waived" };
  });
  const translations = translationFindings(snapshot, settings.mode === "observe");
  const newTranslations = translations.filter(({ kind }) => kind === "new");
  const layers = layerFindings(snapshot, settings.mode);
  const layerBlockers = layers.filter(({ kind }) => kind === "new" || (kind === "debt" && settings.mode === "strict"));
  const benchmark = performanceFindings(snapshot, settings.mode === "observe");
  const benchmarkBlockers = benchmark.filter(blocksPerformance);
  return finishQuality(snapshot, settings, [...shown, ...translations, ...layers, ...benchmark],
    [...blocking, ...[...newTranslations, ...layerBlockers, ...benchmarkBlockers].map(({ id }) => id)]);
}
