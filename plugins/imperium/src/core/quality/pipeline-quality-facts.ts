// К-Q3: из фактов снимка — метрики кандидата и соответствующие значения базы.
import type { QualityCodeLanguage, QualityStep } from "../domain/pipeline-checks.ts";
import type { QualityFinding, QualityReport, ReportMetric, ReportReason } from "../domain/quality-report.ts";
import type { QualityFileSide, QualityMeasure, QualityMeasuredFile } from "../ports/quality-measure.ts";
import { sha256Hex } from "../storage/hash-chain.ts";
import { codeTest } from "./code-files.ts";

const POLICY = ".bb/quality-guard.json";
const SYMBOL_METRICS = ["complexity", "function_lines"] as const;
type SymbolMetric = (typeof SYMBOL_METRICS)[number];

// К-Q4 добавляет эти поля в порт. До сведения отсутствие поля обозначает незамеренную дополнительную метрику.
type Side = QualityFileSide & { readonly gofmt?: boolean };
type File = QualityMeasuredFile & { readonly base: Side | null; readonly head: Side };
type Vet = { readonly path: string; readonly line: number; readonly message: string };

export type Snapshot = Omit<QualityMeasure, "files" | "unmeasured"> & {
  readonly files: readonly File[];
  readonly unmeasured: readonly { readonly path: string; readonly language: QualityCodeLanguage; readonly metric: ReportMetric; readonly reason: ReportReason }[];
  readonly govet?: readonly Vet[];
};

export type Settings = QualityStep & { readonly required: boolean };
export type RankedFinding = QualityFinding & { readonly ordinal?: number };
type Candidate = Omit<RankedFinding, "id" | "kind">;
type Symbol = NonNullable<Side["symbols"]>[number];

const measure = (symbol: Symbol, metric: SymbolMetric): number =>
  metric === "complexity" ? symbol.complexity : symbol.endLine - symbol.line + 1;

function byName(symbols: readonly Symbol[]): Map<string, Symbol[]> {
  const groups = new Map<string, Symbol[]>();
  for (const row of symbols) {
    const group = groups.get(row.name) ?? [];
    group.push(row);
    groups.set(row.name, group);
  }
  return groups;
}

const ranked = (symbols: readonly Symbol[], metric: SymbolMetric) =>
  symbols.map((row) => ({ row, value: measure(row, metric) }))
    .sort((a, b) => b.value - a.value || a.row.line - b.row.line);

/**
 * Значения базы для одноимённых функций, оба перечня по убыванию: сперва равное к равному, остаток — по порядку. Две
 * одноимённые функции, обменявшиеся значениями, неразличимы: известное ограничение.
 */
function basesOf(current: readonly number[], previous: readonly number[]): (number | null)[] {
  const rest = [...previous];
  const same = current.map((value) => {
    const at = rest.indexOf(value);
    return at < 0 ? undefined : rest.splice(at, 1)[0]!;
  });
  return same.map((value) => value ?? rest.shift() ?? null);
}

function rankedFindings(path: string, metric: SymbolMetric, limit: number, current: readonly Symbol[], previous: readonly Symbol[]): Candidate[] {
  const rows = ranked(current, metric);
  const bases = basesOf(rows.map(({ value }) => value), ranked(previous, metric).map(({ value }) => value));
  return rows.flatMap(({ row, value }, index): Candidate[] => {
    if (value <= limit) return [];
    return [{
      path, line: row.line, symbol: row.name, metric, value, limit, base: bases[index]!,
      ...(index === 0 ? {} : { ordinal: index + 1 }),
    }];
  });
}

function symbolFindings(file: File, limits: Settings["limits"], byLanguage: Settings["byLanguage"]): Candidate[] {
  const { base, head, language, path, isNew, isTest } = file;
  if (head.symbols === null || (!isNew && !base?.symbols)) return [];
  const previous = byName(base?.symbols ?? []);
  const override = language === "other" ? undefined : byLanguage[language]?.complexity;
  const maximum = { complexity: override ?? limits.complexity, function_lines: limits.functionLines };
  return [...byName(head.symbols)].flatMap(([name, group]) => SYMBOL_METRICS.flatMap((metric) => {
    const limit = maximum[metric];
    // Безымянная функция верхнего уровня в тестах — это блок describe: его длина говорит о числе тестов, а не о сложности.
    if (isTest && metric === "function_lines" && /^<anon@\d+:\d+>$/u.test(name)) return [];
    return limit === null ? [] : rankedFindings(path, metric, limit, group, previous.get(name) ?? []);
  }));
}

function fileFindings(file: File, settings: Settings): Candidate[] {
  const { path, base, head, isTest, isNew } = file;
  const found = symbolFindings(file, settings.limits, settings.byLanguage);
  const limit = settings.limits.fileLines;
  if (!isTest && limit !== null && head.lines > limit) {
    found.push({ path, line: 1, symbol: null, metric: "file_lines", value: head.lines, limit, base: base?.lines ?? null });
  }
  if (head.gofmt === false && (isNew || base?.gofmt !== undefined)) {
    const prior = isNew ? null : base?.gofmt === false ? 1 : 0;
    found.push({ path, line: 1, symbol: null, metric: "gofmt", value: 1, limit: 0, base: prior });
  }
  return found;
}

function vetFindings(vet: readonly Vet[]): Candidate[] {
  const grouped = new Map<string, Candidate>();
  for (const { path, line, message } of vet) {
    const key = JSON.stringify([path, message]);
    const prior = grouped.get(key);
    grouped.set(key, { path, line: Math.min(line, prior?.line ?? line), symbol: message, metric: "govet", value: (prior?.value ?? 0) + 1, limit: 0, base: 0 });
  }
  return [...grouped.values()];
}

/** Та же формула, что у `finding_id` ядра. Строка и значения в идентификатор не входят. */
function identifier({ path, symbol, metric, ordinal }: Candidate): string {
  return sha256Hex(["static", metric, path, symbol ?? "", ordinal?.toString() ?? ""].join("\0")).slice(0, 32);
}

function kindOf(candidate: Candidate, settings: Settings): QualityFinding["kind"] {
  const { metric, base, limit, value } = candidate;
  if (metric === "policy_changed" || settings.mode === "observe" || !settings.required) return "remark";
  if (base === null) return "new";
  if (metric === "file_lines" && settings.mode === "no-regression" && base > limit && value > base) return "remark";
  return value > base ? "grown" : "debt";
}

export function findingsOf(snapshot: Snapshot, settings: Settings): RankedFinding[] {
  const changed = snapshot.changed.some((item) => item.path === POLICY || item.previous === POLICY);
  const candidates: Candidate[] = changed ? [{ path: POLICY, line: 1, symbol: null, metric: "policy_changed", value: 1, limit: 0, base: null }] : [];
  if (snapshot.policy !== "invalid") candidates.push(...snapshot.files.flatMap((file) => fileFindings(file, settings)), ...vetFindings(snapshot.govet ?? []));
  const found = new Map<string, RankedFinding>();
  for (const candidate of candidates) {
    const id = identifier(candidate);
    const previous = found.get(id);
    if (previous === undefined || candidate.value > previous.value) found.set(id, { ...candidate, id, kind: kindOf(candidate, settings) });
  }
  return [...found.values()];
}

type Measured = Omit<QualityReport["measured"][number], "files">;
type Unmeasured = Omit<QualityReport["unmeasured"][number], "files">;
type Source<T> = T & { readonly path: string };

function totals<T extends { language: QualityCodeLanguage; metric: ReportMetric }>(items: readonly Source<T>[]) {
  const groups = new Map<string, { values: Omit<Source<T>, "path">; paths: Set<string> }>();
  for (const { path, ...values } of items) {
    const key = JSON.stringify(Object.values(values));
    const group = groups.get(key) ?? { values, paths: new Set<string>() };
    group.paths.add(path);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ values, paths }) => ({ ...values, files: paths.size }));
}

const canCompare = ({ head, base, isNew }: File): boolean => head.symbols !== null && (isNew || !!base?.symbols);
const symbolTool = (language: QualityCodeLanguage): string => language === "go" ? "go/ast" : language === "python" ? "python/ast" : "oxc";

function measuredFile(file: File, vet: boolean): Source<Measured>[] {
  const { path, language } = file;
  const found: Source<Measured>[] = [];
  if (!file.isTest) found.push({ path, language, metric: "file_lines", tool: "git" });
  if (canCompare(file)) found.push(...SYMBOL_METRICS.map((metric) => ({ path, language, metric, tool: symbolTool(language) })));
  if (file.head.gofmt !== undefined && (file.isNew || file.base?.gofmt !== undefined)) found.push({ path, language, metric: "gofmt", tool: "gofmt" });
  if (language === "go" && vet) found.push({ path, language, metric: "govet", tool: "go vet" });
  return found;
}

function missingSymbols(file: File, missing: ReadonlySet<string>): Source<Unmeasured>[] {
  if (canCompare(file)) return [];
  return SYMBOL_METRICS.filter((metric) => !missing.has(JSON.stringify([file.path, metric]))).map((metric) => ({
    path: file.path, language: file.language, metric, reason: "parse_error",
  }));
}

export function measurements(snapshot: Snapshot) {
  const missed = snapshot.unmeasured.filter(({ path, metric }) => metric !== "file_lines" || !codeTest(path))
    .map(({ path, language, metric, reason }) => ({ path, language, metric, reason,
      ...(metric === "i18n" || (metric === "layers" && reason.startsWith("policy_")) ? { location: path } : {}) }));
  const keyOf = ({ path, metric }: Source<Unmeasured | Measured>) => JSON.stringify([path, metric]);
  const missing = new Set(missed.map(keyOf));
  const gaps = [...missed, ...snapshot.files.flatMap((file) => missingSymbols(file, missing))];
  const unmeasured = totals(gaps);
  const measured = totals(snapshot.files.flatMap((file) => measuredFile(file, snapshot.govet !== undefined)).filter((item) => !missing.has(keyOf(item))));
  if (snapshot.layers) measured.push({ language: "other", metric: "layers", tool: "Oxc", files: snapshot.layers.files });
  if (snapshot.translations) measured.push({ language: "other", metric: "i18n", tool: "ICU", files: snapshot.translations.files });
  const skipped = [...new Set(gaps.filter(({ reason }) => !reason.startsWith("architecture_")).map(({ path }) => path))].sort();
  const summarized = skipped.length > 5 || gaps.some(({ metric }) => metric === "layers");
  return { gaps, report: {
    measured, unmeasured, ...(gaps.length === 0 ? {} : { unmeasuredFiles: skipped.length }),
    ...(summarized && skipped.length > 0 ? { unmeasuredExamples: skipped.slice(0, 5) } : {}),
  } };
}
